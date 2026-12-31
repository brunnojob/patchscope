import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { fetchGitHub } from "../scripts/cli-input.mjs";
import { isGitPath } from "../scripts/cli-watch.mjs";

const cli = fileURLToPath(new URL("../bin/patchscope.js", import.meta.url));
const pkg = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
const invoke = (cwd, args, env = {}) => spawnSync(process.execPath, [cli, ...args], {
  cwd, encoding: "utf8", timeout: 15_000, env: { ...process.env, ...env },
});
const json = (run, status = 0) => {
  assert.equal(run.status, status, run.stderr);
  assert.equal(run.stderr, "");
  return JSON.parse(run.stdout);
};

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), "patchscope-cli-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const directory = join(root, "repo with spaces");
  await mkdir(directory);
  const git = (...args) => execFileSync("git", args, { cwd: directory, encoding: "utf8" });
  git("init", "-q");
  git("config", "user.name", "PatchScope Test");
  git("config", "user.email", "patchscope@example.invalid");
  git("config", "core.autocrlf", "false");
  git("config", "commit.gpgsign", "false");
  return { root, directory, git };
}

test("explicit repositories use their own worktree and index even inside a Git hook", async (t) => {
  const caller = await fixture(t);
  const target = await fixture(t);
  await writeFile(join(target.directory, "demo.sql"), "DROP TABLE example;\n");
  target.git("add", ".");
  const env = {
    GIT_DIR: join(caller.directory, ".git"),
    GIT_WORK_TREE: caller.directory,
    GIT_INDEX_FILE: join(caller.directory, ".git", "index"),
  };
  for (const args of [["--repo", target.directory], [target.directory]]) {
    const report = json(invoke(caller.directory, [...args, "--staged", "--json"], env));
    assert.ok(report.findings.some(({ rule, path }) => rule === "destructive-sql" && path === "demo.sql"));
  }
  // An implicit scan must still use the temporary index supplied by a hook.
  const implicit = json(invoke(target.directory, ["--staged", "--json"], { GIT_INDEX_FILE: env.GIT_INDEX_FILE }));
  assert.equal(implicit.files.length, 0);
});

test("stdin patches give the same review with diff.mnemonicPrefix", async (t) => {
  const { directory, git } = await fixture(t);
  const workflow = join(directory, ".github", "workflows", "ci.yml");
  await mkdir(join(directory, ".github", "workflows"), { recursive: true });
  await writeFile(workflow, "on: push\n");
  git("add", ".");
  git("commit", "-qm", "Initial");
  await writeFile(workflow, "on: pull_request_target\n");
  const review = (prefix, ...args) => {
    const input = git("-c", "diff.noprefix=false", "-c", `diff.mnemonicPrefix=${prefix}`, "diff", ...args);
    assert.match(input, prefix ? /^diff --git [ci]\/\.github/ : /^diff --git a\/\.github/);
    return json(spawnSync(process.execPath, [cli, "-", "--json"], { cwd: directory, input, encoding: "utf8", timeout: 15_000 }));
  };
  for (const args of [[], ["HEAD"]]) {
    const report = review(true, ...args);
    assert.ok(report.findings.some(({ rule, path }) => rule === "workflow-privilege" && path === ".github/workflows/ci.yml"));
    assert.deepEqual(report.findings, review(false, ...args).findings);
  }
});

test("stdin patches give the same review with diff.suppressBlankEmpty", async (t) => {
  const { directory, git } = await fixture(t);
  const source = (value) => `const https = require("node:https");\n\nconst options = {\n  rejectUnauthorized: ${value},\n};\n`;
  await writeFile(join(directory, "client.js"), source(true));
  git("add", ".");
  git("commit", "-qm", "Initial");
  await writeFile(join(directory, "client.js"), source(false));
  const review = (suppress) => {
    const input = git("-c", `diff.suppressBlankEmpty=${suppress}`, "diff");
    assert.match(input, suppress ? /;\n\n const/ : /;\n \n const/);
    return json(spawnSync(process.execPath, [cli, "-", "--json"], { cwd: directory, input, encoding: "utf8", timeout: 15_000 }));
  };
  const report = review(true);
  assert.ok(report.findings.some(({ rule, line }) => rule === "tls" && line === 4));
  assert.deepEqual(report, review(false));
});

test("help and version work outside Git", async (t) => {
  const { root } = await fixture(t);
  const help = invoke(root, ["--help"]);
  assert.equal(help.status, 0, help.stderr);
  assert.match(help.stdout, /^Usage: patchscope/);
  assert.match(help.stdout, /--staged/);
  assert.match(help.stdout, /--diff-staged/);
  assert.match(help.stdout, /--commit SHA/);
  assert.match(help.stdout, /--range BASE\.\.HEAD/);
  const version = invoke(root, ["--version"]);
  assert.equal(version.status, 0, version.stderr);
  assert.equal(version.stdout.trim(), pkg.version);
  const missing = invoke(root, []);
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /not a git repository/i);
});

test("analyzes staged and unstaged files, ranges, and clean repositories", async (t) => {
  const { root, directory, git } = await fixture(t);
  const module = join(directory, "packages", "web");
  await mkdir(module, { recursive: true });
  const code = join(module, "router.js");
  const old = 'router.get("/users", handler);\n';
  await writeFile(code, old);
  git("add", ".");
  const firstStage = json(invoke(directory, ["--staged", "--json"]));
  assert.equal(firstStage.files[0].status, "added");
  await writeFile(code, old + "const value = 1;\n");
  assert.equal(json(invoke(directory, ["--json"])).summary.additions, 2);

  git("commit", "-qm", "base");
  git("restore", ".");
  assert.equal(json(invoke(module, ["--json"])).summary.level, "clear");
  await writeFile(code, 'router.get("/members", handler);\n');
  await writeFile(join(directory, "untracked.md"), "untracked\n");
  const working = json(invoke(module, ["--json", "--ci", "--fail-on", "high"]), 2);
  assert.equal(working.summary.files, 1);
  assert.equal(working.modules[0].name, "packages/web");
  assert.equal(working.findings[0].rule, "breaking-route");
  assert.equal(json(invoke(directory, ["--staged", "--json"])).summary.files, 0);

  git("add", "--", "packages/web/router.js");
  const staged = json(invoke(root, ["--repo", directory, "--staged", "--json"]));
  assert.deepEqual(staged, working);
  const markdown = invoke(root, [directory, "--markdown", "--ci"]);
  assert.equal(markdown.status, 0, markdown.stderr);
  assert.match(markdown.stdout, /\| <code>packages\/web<\/code> \| 1 \| 1 \| 1 \| 0 \| HIGH \|/);
  assert.match(markdown.stdout, /A public route may break clients/);
  assert.doesNotMatch(markdown.stdout, /router\.get|\x1b/);

  git("commit", "-qm", "change routes");
  assert.deepEqual(json(invoke(directory, ["HEAD", "--json"])), working);
  assert.deepEqual(json(invoke(root, ["HEAD~1..HEAD", "--repo", directory, "--json"])), working);
  assert.deepEqual(json(invoke(directory, ["HEAD~1...HEAD", "--json"])), working);
  assert.equal(json(invoke(directory, ["--json", "--fail-on", "info"])).summary.files, 0);
});

test("opt-in cache follows the patch and config and tolerates a corrupt cache", async (t) => {
  const { root, directory, git } = await fixture(t);
  await writeFile(join(directory, "permissions.js"), "export function check() {}\n");
  git("add", ".");
  const env = { XDG_CACHE_HOME: join(root, "cache") };
  const args = ["--cache", "--json"];
  const cached = json(invoke(directory, args, env));
  assert.equal(cached.summary.criticalFiles, 1);
  const path = join(env.XDG_CACHE_HOME, "patchscope", "report.json");
  assert.deepEqual(JSON.parse(await readFile(path, "utf8")).report, cached);
  assert.deepEqual(json(invoke(directory, args, env)), cached);
  const stale = JSON.parse(await readFile(path, "utf8"));
  stale.report.scope = "stale cache entry";
  await writeFile(path, JSON.stringify(stale));
  const expired = new Date(Date.now() - 25 * 60 * 60 * 1000);
  await utimes(path, expired, expired);
  assert.deepEqual(json(invoke(directory, args, env)), cached);
  assert.deepEqual(JSON.parse(await readFile(path, "utf8")).report, cached);
  await writeFile(path, "corrupt");
  assert.deepEqual(json(invoke(directory, args, env)), cached);
  const config = join(root, "config.json");
  await writeFile(config, JSON.stringify({ rules: { "critical-file": "off" } }));
  assert.equal(json(invoke(directory, [...args, "--config", config], env)).summary.counts.medium, 0);
  await writeFile(join(directory, "permissions.js"), "export function check() {}\n// changed\n");
  assert.equal(json(invoke(directory, args, env)).summary.additions, 2);
});

test("input and format conflicts fail before analysis", () => {
  for (const args of [
    ["--json", "--markdown"], ["--ci", "--interactive"], ["--interactive"],
    ["--staged", "HEAD~1..HEAD"], ["--pr", "https://example.com/test/test/pull/1"],
    ["--repo", "brunnojob/patchscope", "--staged"], ["--", "--output=/tmp/out"],
  ]) {
    const run = invoke(process.cwd(), args);
    assert.equal(run.status, 1, run.stderr);
    assert.match(run.stderr, /^PatchScope:/);
    assert.equal(run.stdout, "");
  }
});

test("GitHub patch fetch follows only GitHub redirects and rejects API errors", async () => {
  const responses = [
    new Response(null, { status: 302, headers: { location: "https://patch-diff.githubusercontent.com/raw/example/demo/pull/1.diff" } }),
    new Response("diff --git a/a b/a\n", { headers: { "content-type": "text/plain" } }),
  ];
  const source = "https://github.com/example/demo/pull/1.diff";
  const patch = await fetchGitHub(source, async (_url, options) => {
    assert.equal(options.redirect, "manual");
    assert.equal(options.headers.Authorization, undefined);
    return responses.shift();
  });
  assert.match(patch, /^diff --git/);
  await assert.rejects(fetchGitHub(source, async () => new Response(null, {
    status: 302, headers: { location: "https://example.org/diff" },
  })), /unsupported destination/);
  await assert.rejects(fetchGitHub(source, async () => new Response(null, { status: 404 })), /HTTP 404/);
});

test("scan chooses staged, unstaged or merge-base changes and validates conflicts", async (t) => {
  const { directory, git } = await fixture(t);
  await writeFile(join(directory, "README.md"), "initial\n");
  git("add", ".");
  git("commit", "-qm", "initial");
  git("branch", "base");
  git("switch", "-qc", "feature");
  await writeFile(join(directory, "committed.md"), "feature commit\n");
  git("add", "committed.md");
  git("commit", "-qm", "feature");
  await writeFile(join(directory, "staged.md"), "staged\n");
  git("add", "staged.md");
  await writeFile(join(directory, "README.md"), "unstaged\n");
  const paths = (...flags) => json(invoke(directory, ["scan", "--format", "json", ...flags])).files.map((file) => file.path);
  assert.deepEqual(paths("--staged"), ["staged.md"]);
  assert.deepEqual(paths("--unstaged"), ["README.md"]);
  assert.deepEqual(paths("--base", "base"), ["README.md", "committed.md", "staged.md"]);
  assert.deepEqual(paths(), ["README.md", "staged.md"]);
  const table = invoke(directory, ["scan", "--format", "table"]);
  assert.equal(table.status, 0, table.stderr);
  assert.match(table.stdout, /Impact\s+Files\s+Added/);
  for (const flags of [["--base", "base", "--staged"], ["--base", "--help"], ["--staged", "--unstaged"], ["--base=-n"]])
    assert.equal(invoke(directory, ["scan", ...flags]).status, 1);
});

test("scan --diff-staged aliases --staged and reports an empty index", async (t) => {
  const { directory, git } = await fixture(t);
  await writeFile(join(directory, "README.md"), "initial\n");
  git("add", ".");
  git("commit", "-qm", "initial");
  const empty = invoke(directory, ["scan", "--diff-staged"]);
  assert.equal(empty.status, 0, empty.stderr);
  assert.match(empty.stdout, /No changes to review\./);
  assert.deepEqual(json(invoke(directory, ["scan", "--diff-staged", "--json"])), json(invoke(directory, ["scan", "--staged", "--json"])));
  await writeFile(join(directory, "staged.md"), "staged\n");
  git("add", "staged.md");
  const files = (flag) => json(invoke(directory, ["scan", "--json", flag])).files.map((file) => file.path);
  assert.deepEqual(files("--diff-staged"), ["staged.md"]);
  assert.deepEqual(files("--diff-staged"), files("--staged"));
  for (const flags of [["--diff-staged", "--staged"], ["--diff-staged", "--unstaged"], ["--diff-staged", "HEAD~1..HEAD"], ["--diff-staged", "--watch"]]) {
    const run = invoke(directory, ["scan", ...flags]);
    assert.equal(run.status, 1, flags.join(" "));
    assert.match(run.stderr, /^PatchScope:/);
    assert.equal(run.stdout, "");
  }
});

test("scan --commit selects only the commit's patch, not the index or working tree", async (t) => {
  const { root, directory, git } = await fixture(t);
  await writeFile(join(directory, "first.md"), "first\n");
  git("add", ".");
  git("commit", "-qm", "initial");
  const initial = git("rev-parse", "HEAD").trim();
  await writeFile(join(directory, "second.md"), "second\n");
  git("add", ".");
  git("commit", "-qm", "second");
  const second = git("rev-parse", "HEAD").trim();
  await writeFile(join(directory, "first.md"), "unstaged\n");
  await writeFile(join(directory, "staged.md"), "staged\n");
  git("add", "staged.md");
  const files = (cwd, ...flags) => json(invoke(cwd, ["scan", "--json", ...flags])).files.map((file) => file.path);
  git("config", "log.showRoot", "false");
  assert.deepEqual(files(directory, "--commit", initial), ["first.md"]);
  assert.deepEqual(files(root, "--repo", directory, "--commit", second.slice(0, 12)), ["second.md"]);
  assert.deepEqual(files(directory, "--staged"), ["staged.md"]);

  git("branch", "deadbeef", initial);
  assert.deepEqual(files(directory, "deadbeef"), ["first.md"]);
  const prefix = second.slice(0, 12);
  git("branch", prefix, initial);
  assert.deepEqual(files(directory, "--commit", prefix.toUpperCase()), ["second.md"]);

  const blob = git("rev-parse", "HEAD:first.md").trim();
  for (const flags of [
    ["--commit"], ["--commit=--help"], ["--commit", "HEAD"], ["--commit", "deadbeef"], ["--commit", blob],
    ["--commit", second, "--staged"], ["--commit", second, "--unstaged"],
    ["--commit", second, "--base", "HEAD"], ["--commit", second, "HEAD"],
    ["--commit", second, "-"], ["--commit", second, "--repo", "some-owner/some-repo"],
  ]) assert.equal(invoke(directory, ["scan", ...flags]).status, 1, flags.join(" "));
});

test("scan --range reviews a multi-commit range and rejects invalid ranges", async (t) => {
  const { root, directory, git } = await fixture(t);
  await writeFile(join(directory, "first.md"), "first\n");
  git("add", ".");
  git("commit", "-qm", "initial");
  git("branch", "base");
  await writeFile(join(directory, "second.md"), "second\n");
  git("add", ".");
  git("commit", "-qm", "second");
  await writeFile(join(directory, "third.md"), "third\n");
  git("add", ".");
  git("commit", "-qm", "third");
  const files = (cwd, ...flags) => json(invoke(cwd, ["scan", "--json", ...flags])).files.map((file) => file.path);
  assert.deepEqual(files(directory, "--range", "base..HEAD"), ["second.md", "third.md"]);
  assert.deepEqual(files(root, "--repo", directory, "--range=base...HEAD"), ["second.md", "third.md"]);
  assert.deepEqual(files(directory, "--range", "HEAD..HEAD"), []);
  assert.deepEqual(files(directory, "--range", "base@{1 second ago}..HEAD"), ["second.md", "third.md"]);
  git("branch", "feature");
  git("checkout", "-qb", "other", "base");
  await writeFile(join(directory, "other.md"), "other");
  git("add", ".");
  git("commit", "-qm", "divergent tip");
  assert.deepEqual(files(directory, "--range", "HEAD..feature"), ["other.md", "second.md", "third.md"]);
  assert.deepEqual(files(directory, "--range", "HEAD...feature"), ["second.md", "third.md"]);
  for (const flags of [
    ["--range"], ["--range", "HEAD"], ["--range", "..HEAD"], ["--range", "base.."],
    ["--range", "no-such-ref..HEAD"], ["--range", "base..no-such-ref"],
    ["--range", "base..HEAD", "--staged"], ["--range", "base..HEAD", "--commit", "abcdef"],
    ["--range", "base..HEAD", "HEAD"], ["--range", "--help..HEAD"],
  ]) {
    const run = invoke(directory, ["scan", ...flags]);
    assert.equal(run.status, 1, flags.join(" "));
    assert.match(run.stderr, /PatchScope:/);
    assert.equal(run.stdout, "");
  }
  assert.match(invoke(directory, ["scan", "--range", "no-such-ref..HEAD"]).stderr, /Invalid --range/);
});

test("init installs a least-privilege workflow and never replaces existing files", async (t) => {
  const { directory } = await fixture(t);
  const inside = join(directory, "src");
  await mkdir(inside);
  const ref = "a".repeat(40);
  const setup = invoke(inside, ["init", "--action-ref", ref]);
  assert.equal(setup.status, 0, setup.stderr);
  const workflow = join(directory, ".github", "workflows", "patchscope.yml");
  const config = join(directory, ".patchscoperc.json");
  const first = await readFile(workflow, "utf8");
  assert.match(first, /^permissions:\n  contents: read\nconcurrency:/m);
  assert.match(first, /^    permissions:\n      contents: read\n      pull-requests: write$/m);
  assert.match(first, new RegExp(`uses: brunnojob/patchscope@${ref}`));
  assert.match(first, /cancel-in-progress: true/);
  assert.doesNotMatch(first, /actions\/checkout|\b(?:secrets\.|run:)/);
  assert.deepEqual(JSON.parse(await readFile(config, "utf8")), {
    rules: {}, suppressions: [], criticalPaths: [], criticalRoutes: [],
  });
  await writeFile(config, '{"criticalPaths":["src/"]}');
  const retry = invoke(inside, ["init"]);
  assert.equal(retry.status, 0, retry.stderr);
  assert.equal(await readFile(config, "utf8"), '{"criticalPaths":["src/"]}');
  assert.equal(await readFile(workflow, "utf8"), first);
  assert.equal(invoke(inside, ["init", "--action-ref", "a\n  run: test"]).status, 1);
});

test("scan discovers config at the repository root and supports an explicit override", async (t) => {
  const { directory, git } = await fixture(t);
  const src = join(directory, "src");
  await mkdir(src);
  await writeFile(join(src, "path.js"), "const x = 1;\n");
  git("add", "src/path.js");
  await writeFile(join(directory, ".patchscoperc.json"), JSON.stringify({
    criticalPaths: ["src/"], rules: { "critical-file": "critical" },
  }));
  assert.equal(json(invoke(src, ["scan", "--json", "--fail-on", "critical"]), 2).summary.level, "critical");
  await writeFile(join(src, "other.json"), "{}");
  assert.equal(json(invoke(src, ["scan", "--json", "--fail-on", "critical", "--config", "other.json"])).summary.level, "low");
});

test("local scanning disables Git clean and process filters for working-tree changes", async (t) => {
  const { directory, git } = await fixture(t);
  const marker = join(directory, "filter-ran.txt");
  await writeFile(join(directory, ".gitattributes"), "*.txt filter=probe\n");
  await writeFile(join(directory, "data.txt"), "first\n");
  git("add", ".");
  git("commit", "-qm", "tracked");
  git("config", "filter.probe.clean", "echo executed > filter-ran.txt; cat");
  git("config", "filter.probe.process", "echo executed > filter-ran.txt; cat");
  git("config", "filter.probe.required", "true");
  await writeFile(join(directory, "data.txt"), "updated fixture content\n");
  assert.equal(json(invoke(directory, ["scan", "--unstaged", "--format", "json"])).summary.files, 1);
  await assert.rejects(readFile(marker), { code: "ENOENT" });
});

test("watch paths inside .git are ignored", () => {
  for (const path of [".git", ".git/index", ".git\\index.lock", "vendor/lib/.git/HEAD"]) assert.ok(isGitPath(path), path);
  for (const path of [".gitignore", ".github/workflows/ci.yml", "src/a.git.js"]) assert.ok(!isGitPath(path), path);
});

test("watch rejects targets and formats that it cannot follow", async (t) => {
  const { directory } = await fixture(t);
  for (const args of [["--staged"], ["--base", "main"], ["--commit", "abcdef"], ["HEAD"], ["-"], ["--repo", "a/b"],
    ["--pr", "https://github.com/a/b/pull/1"], ["--json"], ["--fail-on", "high"]]) {
    const run = invoke(directory, ["--watch", ...args]);
    assert.equal(run.status, 1, args.join(" "));
    assert.match(run.stderr, /--watch|cannot be combined/);
  }
});

test("watch reviews again after a change, ignores .git and survives an invalid policy", { timeout: 30_000 }, async (t) => {
  const { directory, git } = await fixture(t);
  const file = join(directory, "a.js");
  await writeFile(file, "const a = 1;\n");
  git("add", ".");
  const child = spawn(process.execPath, [cli, "--watch"], { cwd: directory, windowsHide: true });
  const closed = once(child, "close");
  let output = "";
  for (const stream of [child.stdout, child.stderr]) stream.setEncoding("utf8").on("data", (text) => { output += text; });
  const until = async (pattern) => {
    while (!pattern.test(output)) await delay(20, undefined, { signal: t.signal });
    const seen = output;
    output = "";
    return seen;
  };

  try {
    await until(/No changes to review\./);
    await writeFile(file, "const a = 1;\nconst b = 2;\n");
    await until(/1 files {2}\+1 \/ -0/);

    await writeFile(join(directory, ".git", "churn"), "x");
    await writeFile(join(directory, "untracked.txt"), "x");
    await delay(1000);
    assert.equal(output, "");

    await writeFile(join(directory, ".patchscoperc.json"), "{");
    await until(/PatchScope: /);
    await rm(join(directory, ".patchscoperc.json"));
    await until(/1 files {2}\+1 \/ -0/);

    // Windows cannot deliver SIGINT to another process: kill() ends it at once.
    if (process.platform === "win32") return;
    child.kill("SIGINT");
    assert.deepEqual(await closed, [0, null]);
  } finally {
    // Windows cannot remove the directory while the watcher has it open.
    child.kill("SIGKILL");
    await closed;
  }
});
