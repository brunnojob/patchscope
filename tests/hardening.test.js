import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { analyzeDiff, toMarkdown, toSarif } from "../src/index.js";
import { reviewAction } from "../scripts/action.mjs";
import { githubPullRequest } from "../scripts/github-review.mjs";
import { fetchGitHub } from "../scripts/cli-input.mjs";
import { readTextFile } from "../scripts/read-text.mjs";
import { parseConfig } from "../scripts/config.mjs";
import { setupWorkflow } from "../scripts/init.mjs";

const patch = (name, value) => `--- /dev/null\n+++ b/${name}\n@@ -0,0 +1 @@\n+${value}\n`;
const cli = (input, ...args) => spawnSync(process.execPath, ["bin/patchscope.js", "-", ...args],
  { input, encoding: "utf8", timeout: 5000 });

test("rejects malformed, oversized and ambiguous inputs before analysis", async () => {
  for (const value of ["PK\x03\x04", "\0", Buffer.of(255), "a".repeat(2_000_001),
    "\n".repeat(60_001), "diff --git a/a b/a\n".repeat(501), "x".repeat(65537)]) {
    assert.equal(cli(value).status, 1);
  }
  for (const value of ["__proto__", "constructor", "prototype"])
    assert.throws(() => parseConfig(`{"rules":{"${value}":{}}}`));
  assert.throws(() => parseConfig('{"rules":' + "[".repeat(5000) + "]".repeat(5000) + "}"));
  for (const value of ["../outside", "C:\\..\\target", "\\\\server\\share"])
    await assert.rejects(readTextFile(value, 1, "Test"), /Unsafe/);
  const input = patch("a.js", "export function" + " ".repeat(60_000) + "!");
  assert.equal(cli(input).status, 0);
  assert.equal(cli(patch("a", "x"), "--synthetic-private").stderr.includes("synthetic-private"), false);
});

test("local CLI is deterministic with network and subprocesses blocked", () => {
  const guard = `import net from 'node:net';import cp from 'node:child_process';
    globalThis.fetch=net.Socket.prototype.connect=cp.execFile=cp.spawn=()=>process.exit(99);
    (await import('node:module')).syncBuiltinESMExports();`;
  const input = patch("a.js", "eval(1)");
  for (const path of ["docs/example.diff", "-"]) {
    const run = (input) => spawnSync(process.execPath, ["--import", "data:text/javascript," + encodeURIComponent(guard),
      "bin/patchscope.js", path, "--json"], { input, encoding: "utf8" });
    const first = run(input);
    assert.equal(first.status, 0);
    assert.equal(first.stdout, run(input.replaceAll("\n", "\r\n")).stdout);
    assert.equal(JSON.parse(first.stdout).version, 2);
  }
  const pipe = 'process.stdout.write=()=>process.stdout.emit("error",{code:"EPIPE"})';
  assert.equal(spawnSync(process.execPath, ["--import", "data:text/javascript," + encodeURIComponent(pipe),
    "bin/patchscope.js", "--help"]).status, 0);
});

test("file action confines inputs and omits sensitive source in every report", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "patchscope-privacy-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, "input.diff");
  const canary = "Synthetic" + "Evidence".repeat(3);
  const source = patch("a.js", "Authorization: Bearer " + canary) + patch("b.js", "-----BEGIN PRIVATE KEY-----");
  await writeFile(file, source);
  const env = { INPUT_DIFF_FILE: file, GITHUB_WORKSPACE: dir, GITHUB_OUTPUT: join(dir, "out"),
    GITHUB_STEP_SUMMARY: join(dir, "summary") };
  await assert.rejects(reviewAction({ ...env, INPUT_DIFF_FILE: "docs/example.diff" }), /workspace/);
  if (process.platform !== "win32") {
    const link = join(dir, "link");
    await symlink(file, link);
    await assert.rejects(readTextFile(link, 2000, "Test"), /regular/);
  }
  const alias = join(dir, "linked-folder");
  await symlink(dir, alias, process.platform === "win32" ? "junction" : "dir");
  await assert.rejects(readTextFile(join(alias, "input.diff"), 2000, "Test"), /directory links/);
  assert.equal(await reviewAction(env, () => assert.fail()), 0);
  const paths = (await readFile(env.GITHUB_OUTPUT, "utf8")).split("\n")
    .filter((line) => line.startsWith("report-")).map((line) => line.slice(line.indexOf("=") + 1));
  assert.equal(paths.length, 3);
  for (const path of [...paths, env.GITHUB_STEP_SUMMARY]) {
    const contents = await readFile(path, "utf8");
    assert.ok(!contents.includes(canary));
    assert.doesNotMatch(contents, /Authorization:|BEGIN PRIVATE KEY/);
  }
  await rm(join(paths[0], ".."), { recursive: true, force: true });
  assert.equal(await readFile("examples/workflows/patchscope.yml", "utf8").then(s => s.replaceAll("\r\n","\n")), setupWorkflow());
});

test("unsafe labels are inert in Markdown and SARIF", () => {
  for (const path of ["../x.js", "C:\\x.js", "/outside.js", "a/../x.js"]) {
    const report = analyzeDiff(patch(path, "eval(foo)"));
    const result = toSarif(report).runs[0].results[0];
    assert.equal(result.locations[0].physicalLocation.artifactLocation.uri, "invalid-path");
    assert.equal(result.level, "warning");
  }
  const malicious = "<script>|[x](javascript:alert(1))" + "`".repeat(3) + ".js";
  assert.doesNotMatch(toMarkdown(analyzeDiff(patch(malicious, "eval(foo)"))), /<script>|javascript:|```|\[x\]/);
});

test("authenticated API is fixed, requests time out and streamed bytes are bounded", async (t) => {
  const pull = { sha: "a".repeat(40) };
  const event = { number: 1, pull_request: { head: pull, base: pull } };
  for (const url of ["http://api.github.com", "https://127.0.0.1", "https://api.github.com.invalid"])
    assert.throws(() => githubPullRequest({ GITHUB_REPOSITORY: "test/repo", INPUT_GITHUB_TOKEN: "fixture",
      GITHUB_EVENT_NAME: "pull_request_target", GITHUB_API_URL: url }, event), /API URL/);
  const url = "https://github.com/test/repo";
  await assert.rejects(fetchGitHub(url, async () => new Response(new Uint8Array(2_000_001))), /exceeds/);
  t.mock.method(AbortSignal, "timeout", () => AbortSignal.abort());
  await assert.rejects(fetchGitHub(url, async (_, opts) => opts.signal.throwIfAborted()), /timed out/);
});

test("Clear discards delayed imports and derived data", async (t) => {
  const elements = new Map();
  const getElementById = (id) => {
    if (!elements.has(id)) elements.set(id, { value: "", classList: { add() {}, remove() {} },
      focus() {}, replaceChildren() { this.innerHTML = this.textContent = ""; } });
    return elements.get(id);
  };
  const attributes = new Map();
  const documentElement = {
    setAttribute: (key, value) => attributes.set(key, value),
    getAttribute: (key) => attributes.get(key),
  };
  const storage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const accesses = [];
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
    getItem(key) { accesses.push(["get", key]); return null; },
    setItem(key, value) { accesses.push(["set", key, value]); },
  } });
  globalThis.window = { matchMedia: (query) => ({ matches: query === "(prefers-color-scheme: dark)" }) };
  globalThis.document = { documentElement, getElementById, querySelectorAll: () => [], addEventListener() {} };
  globalThis.location = { hash: "" };
  t.after(() => {
    delete globalThis.document;
    delete globalThis.location;
    delete globalThis.window;
    if (storage) Object.defineProperty(globalThis, "localStorage", storage);
    else delete globalThis.localStorage;
  });
  t.mock.method(globalThis, "setTimeout", () => 0);
  await import("../src/app.js");
  const input = getElementById("patch");
  input.value = patch("<i>.js", "<script>");
  getElementById("analyze").onclick();
  assert.match(getElementById("diff").innerHTML, /&lt;script&gt;/);
  assert.equal(attributes.get("data-theme"), "dark");
  getElementById("themeToggle").onclick();
  assert.equal(attributes.get("data-theme"), "light");
  const file = new Blob([input.value]);
  const pending = getElementById("fileInput").onchange({ target: { files: [file] } });
  getElementById("clear").onclick();
  await pending;
  assert.equal(input.value, "");
  for (const id of ["diff", "stats", "filePicker", "findings", "warnings"]) assert.equal(getElementById(id).innerHTML, "");
  assert.deepEqual(accesses, [["get", "patchscope-theme"], ["set", "patchscope-theme", "light"]]);
  const source = await readFile("src/app.js", "utf8");
  const withoutThemeStorage = source.replace("localStorage.getItem(themeKey)", "")
    .replace("localStorage.setItem(themeKey, theme)", "");
  assert.doesNotMatch(withoutThemeStorage, /localStorage|sessionStorage|indexedDB|document\.cookie|fetch\(/);
});
