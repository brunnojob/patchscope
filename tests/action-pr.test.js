import { test } from "node:test";
import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { reviewAction } from "../scripts/action.mjs";

const base = "1".repeat(40);
const head = "2".repeat(40);
const event = { number: 9, pull_request: { base: { sha: base }, head: { sha: head } } };
const diff = "--- /dev/null\n+++ b/config/<b>@reviewer.js\n@@ -0,0 +1 @@\n+eval(fixture);";
const marker = "<!-- patchscope:pr-review -->";
const workflowBot = { type: "Bot", login: "github-actions[bot]" };
const comment = (id, user) => ({ id, user, body: marker + "\nPrevious review" });

async function fixture(t, { comments = [], changes = {}, staleAt = Infinity, patch = diff } = {}) {
  const folder = await mkdtemp(join(tmpdir(), "patchscope-pr-test-"));
  const output = join(folder, "outputs");
  const eventPath = join(folder, "event.json");
  await writeFile(eventPath, JSON.stringify(event));
  t.after(async () => {
    const reports = await readFile(output, "utf8").catch(() => "");
    const json = /^report-json=(.+)$/m.exec(reports)?.[1];
    if (json) await rm(dirname(json), { recursive: true, force: true });
    await rm(folder, { recursive: true, force: true });
  });
  const env = {
    GITHUB_API_URL: "https://api.github.com",
    GITHUB_REPOSITORY: "base/repo",
    GITHUB_EVENT_NAME: "pull_request_target",
    GITHUB_EVENT_PATH: eventPath,
    GITHUB_OUTPUT: output,
    INPUT_GITHUB_TOKEN: "synthetic-token",
    INPUT_COMMENT: "true",
    INPUT_FAIL_ON: "high",
  };
  const mutations = [];
  let metadataReads = 0;
  async function request(url, options) {
    const endpoint = new URL(url);
    assert.equal(endpoint.origin, "https://api.github.com");
    assert.ok(endpoint.pathname.startsWith("/repos/base/repo/"));
    assert.equal(options.redirect, "error");
    assert.equal(options.headers.Authorization, "Bearer synthetic-token");
    if (options.method !== "GET") {
      mutations.push({ path: endpoint.pathname, method: options.method, body: JSON.parse(options.body).body });
      return Response.json({});
    }
    if (endpoint.pathname.endsWith("/pulls/9")) {
      if (options.headers.Accept === "application/vnd.github.diff") return new Response(patch);
      metadataReads++;
      return Response.json({
        state: "open",
        base: { sha: base },
        head: { sha: metadataReads < staleAt ? head : "3".repeat(40) },
        changed_files: 1, additions: 1, deletions: 0, ...changes,
      });
    }
    if (endpoint.pathname.endsWith("/contents/.patchscoperc.json")) {
      assert.equal(endpoint.searchParams.get("ref"), base);
      const config = Buffer.from('{"rules":{"dynamic-code":"high"}}');
      return Response.json({ type: "file", encoding: "base64", content: config.toString("base64"), size: config.length });
    }
    assert.ok(endpoint.pathname.endsWith("/issues/9/comments"));
    return Response.json(comments);
  }
  return { env, request, output, mutations };
}

test("PR review reads base policy, posts inert Markdown and reports before failing the gate", async (t) => {
  const { env, request, output, mutations } = await fixture(t, {
    comments: [comment(30, { type: "User", login: "contributor" })],
  });
  assert.equal(await reviewAction(env, request), 2);
  assert.equal(mutations.length, 1);
  assert.equal(mutations[0].method, "POST");
  assert.match(mutations[0].body, /Reviewed commit: /);
  assert.match(mutations[0].body, /&#60;b&#62;&#64;reviewer/);
  assert.doesNotMatch(mutations[0].body, /@reviewer|<b>|eval\(fixture\)/);
  const paths = await readFile(output, "utf8");
  assert.match(paths, /high-count=1/);
  assert.match(paths, /report-sarif=/);
});

test("PR review updates a previous workflow-bot comment instead of duplicating it", async (t) => {
  const { env, request, mutations } = await fixture(t, { comments: [comment(31, workflowBot)] });
  assert.equal(await reviewAction({ ...env, INPUT_FAIL_ON: "critical" }, request), 0);
  assert.deepEqual(mutations.map(({ method, path }) => [method, path]),
    [["PATCH", "/repos/base/repo/issues/comments/31"]]);
});

test("PR review stops before publishing a changed revision or incomplete diff", async (t) => {
  for (const [options, error] of [
    [{ staleAt: 3 }, /changed during review/],
    [{ changes: { changed_files: 2 } }, /totals do not match/],
    [{ patch: diff.replace("+1 @@", "+1,2 @@") }, /incomplete or malformed diff/],
  ]) {
    const { env, request, mutations } = await fixture(t, options);
    await assert.rejects(reviewAction(env, request), error);
    assert.deepEqual(mutations, []);
  }
});
