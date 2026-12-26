import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("../bin/patchscope.js", import.meta.url));
const run = (command, args, cwd, env) => spawnSync(command, args, { cwd, encoding: "utf8", timeout: 30_000, env: { ...process.env, ...env } });
const dangerous = "DROP TABLE users;\n";

async function fixture(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "patchscope-hook-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const directory = join(root, "it's a repo");
  await mkdir(directory);
  const git = (...args) => run("git", args, directory);
  const ok = (...args) => {
    const result = git(...args);
    assert.equal(result.status, 0, result.stderr);
    return result.stdout;
  };
  ok("init", "-q");
  for (const [key, value] of [["user.name", "PatchScope Test"], ["user.email", "patchscope@example.invalid"],
    ["core.autocrlf", "false"], ["commit.gpgsign", "false"]]) ok("config", key, value);
  const hook = (...args) => run(process.execPath, [cli, "hook", ...args], directory);
  return { root, directory, git, ok, hook, path: join(directory, ".git", "hooks", "pre-commit") };
}

test("hook install blocks risky commits and lets others through", async (t) => {
  const { directory, git, ok, hook, path } = await fixture(t);
  await mkdir(join(directory, "src"));
  const installed = run(process.execPath, [cli, "hook", "install"], join(directory, "src"));
  assert.equal(installed.status, 0, installed.stderr);
  assert.equal(installed.stdout.trim(), `Created ${path}`);
  assert.deepEqual((await readdir(join(directory, ".git", "hooks"))).filter((name) => name.endsWith(".tmp")), []);

  await writeFile(join(directory, "notes.md"), "notes\n");
  ok("add", ".");
  ok("commit", "-qm", "safe");
  await writeFile(join(directory, "down.sql"), dangerous);
  ok("add", ".");
  const blocked = git("commit", "-qm", "risky");
  assert.notEqual(blocked.status, 0);
  assert.match(blocked.stdout + blocked.stderr, /Potentially destructive SQL/);
  assert.equal(ok("rev-list", "--count", "HEAD").trim(), "1");

  // A partial commit uses a temporary index, so only the named file is reviewed.
  await writeFile(join(directory, "notes.md"), "more notes\n");
  ok("commit", "-qm", "partial", "--", "notes.md");
  assert.equal(ok("rev-list", "--count", "HEAD").trim(), "2");

  assert.equal(hook("install").stdout.trim(), `Replaced ${path}`);
  assert.equal(hook("uninstall").stdout.trim(), `Removed ${path}`);
  ok("commit", "-qm", "unchecked");
  const missing = hook("uninstall");
  assert.equal(missing.status, 0, missing.stderr);
  assert.equal(missing.stdout.trim(), `No hook found at ${path}`);
});

test("the hook passes on exit codes 0, 1, and 2", async (t) => {
  const { directory, ok, hook } = await fixture(t);
  assert.equal(hook("install").status, 0);
  const status = () => run("git", ["hook", "run", "pre-commit"], directory).status;
  await writeFile(join(directory, "notes.md"), "notes\n");
  ok("add", ".");
  assert.equal(status(), 0);
  await writeFile(join(directory, ".patchscoperc.json"), "{");
  assert.equal(status(), 1);
  await rm(join(directory, ".patchscoperc.json"));
  await writeFile(join(directory, "down.sql"), dangerous);
  ok("add", ".");
  assert.equal(status(), 2);
});

test("hook install and uninstall keep hooks from other tools", async (t) => {
  const { directory, hook, path } = await fixture(t);
  await mkdir(join(directory, ".git", "hooks"), { recursive: true });
  const other = "#!/bin/sh\nnpm test\n";
  await writeFile(path, other);
  for (const action of ["install", "uninstall"]) {
    const kept = hook(action);
    assert.equal(kept.status, 1);
    assert.ok(kept.stderr.includes(path), kept.stderr);
    assert.equal(await readFile(path, "utf8"), other);
  }
  const forced = hook("install", "--force");
  assert.equal(forced.status, 0, forced.stderr);
  assert.equal(forced.stdout.trim(), `Replaced ${path}`);
  assert.match(await readFile(path, "utf8"), /scan --staged --fail-on high/);
});

test("hook install replaces a linked hook without writing to its target", { skip: process.platform === "win32" }, async (t) => {
  const { root, directory, hook, path } = await fixture(t);
  await mkdir(join(directory, ".git", "hooks"), { recursive: true });
  const target = join(root, "shared-hook");
  await writeFile(target, "shared\n");
  await symlink(target, path);
  assert.equal(hook("install").status, 1);
  assert.equal(hook("install", "--force").status, 0);
  assert.equal(await readFile(target, "utf8"), "shared\n");
});

test("hook install covers linked worktrees and respects core.hooksPath", async (t) => {
  const { root, directory, ok, hook, path } = await fixture(t);
  ok("commit", "-qm", "base", "--allow-empty");
  const worktree = join(root, "worktree");
  ok("worktree", "add", "-q", worktree);
  const installed = run(process.execPath, [cli, "hook", "install"], worktree);
  assert.equal(installed.stdout.trim(), `Created ${path}`, installed.stderr);
  await writeFile(join(worktree, "down.sql"), dangerous);
  assert.equal(run("git", ["add", "."], worktree).status, 0);
  assert.notEqual(run("git", ["commit", "-qm", "risky"], worktree).status, 0);
  assert.equal(hook("uninstall").status, 0);

  ok("config", "core.hooksPath", ".husky/_");
  const redirected = hook("install");
  assert.equal(redirected.status, 1);
  assert.match(redirected.stderr, /core\.hooksPath.*\.husky[\\/]_[\\/]pre-commit\).*patchscope scan --staged --fail-on high/);
  await assert.rejects(readFile(path), { code: "ENOENT" });
  ok("config", "core.hooksPath", join(directory, ".git", "hooks"));
  assert.equal(hook("install").status, 0);
});

test("the hook falls back to the PATH and explains a missing CLI", { skip: process.platform === "win32" }, async (t) => {
  const { root, directory, hook, path } = await fixture(t);
  assert.equal(hook("install").status, 0);
  const script = await readFile(path, "utf8");
  await writeFile(path, script.replace(/^cli=.*$/m, "cli='/missing/patchscope.js'"));
  const bin = join(root, "bin");
  await mkdir(bin);
  const env = { PATH: bin };
  const missing = run("/bin/sh", [path], directory, env);
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /CLI not found.*hook install/);
  await writeFile(join(bin, "patchscope"), "#!/bin/sh\necho \"found $*\"\nexit 2\n");
  await chmod(join(bin, "patchscope"), 0o755);
  const found = run("/bin/sh", [path], directory, env);
  assert.equal(found.status, 2);
  assert.equal(found.stdout.trim(), "found scan --staged --fail-on high");
});

test("hook rejects unknown actions and options", async (t) => {
  const { directory, hook } = await fixture(t);
  for (const args of [[], ["remove"], ["install", "extra"], ["install", "--staged"], ["uninstall", "--force"]]) {
    const result = hook(...args);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Use patchscope hook install/);
  }
  assert.match(hook("--help").stdout, /patchscope hook install \[--force\]/);
  assert.match(run(process.execPath, [cli, "scan", "--force"], directory).stderr, /--force is only available with hook install/);
});
