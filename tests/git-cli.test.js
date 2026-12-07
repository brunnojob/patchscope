import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { fetchGitHub } from "../scripts/cli-input.mjs";

const cli = fileURLToPath(new URL("../scripts/cli.mjs", import.meta.url));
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

test("help and version work outside Git", async (t) => {
  const { root } = await fixture(t);
  const help = invoke(root, ["--help"]);
  assert.equal(help.status, 0, help.stderr);
  assert.match(help.stdout, /^Usage: patchscope/);
  assert.match(help.stdout, /--staged/);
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
  assert.match(markdown.stdout, /\| packages\/web \| 1 \| 1 \| 1 \| 0 \| HIGH \|/);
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
