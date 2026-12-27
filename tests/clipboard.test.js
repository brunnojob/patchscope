import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { copyText } from "../scripts/cli-clipboard.mjs";

const cli = fileURLToPath(new URL("../scripts/cli.mjs", import.meta.url));

async function sandbox(t) {
  const directory = await mkdtemp(join(tmpdir(), "patchscope-copy-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  // PATH holds only this directory, so the real desktop clipboard is never used.
  const env = { ...process.env, PATH: directory, COPIED: join(directory, "copied.txt") };
  delete env.WAYLAND_DISPLAY;
  const run = (...args) => spawnSync(process.execPath, [cli, "--demo", ...args], { env, encoding: "utf8" });
  return { directory, env, run };
}

test("--copy copies the Markdown report and keeps stdout and the exit code", { skip: process.platform !== "linux" }, async (t) => {
  const { directory, env, run } = await sandbox(t);
  const command = join(directory, "xclip");
  await writeFile(command, '#!/bin/sh\n/bin/cat > "$COPIED"\n');
  await chmod(command, 0o700);
  const markdown = run("--markdown").stdout;
  for (const args of [["--json", "--fail-on", "low"], ["--ci"], ["--markdown"]]) {
    const plain = run(...args);
    const copied = run(...args, "--copy");
    assert.equal(copied.status, plain.status, copied.stderr);
    assert.equal(copied.stdout, plain.stdout);
    assert.equal(copied.stderr, plain.stderr);
    assert.equal(await readFile(env.COPIED, "utf8") + "\n", markdown);
    await rm(env.COPIED);
  }
});

test("--copy without a clipboard command only adds a notice to stderr", { skip: process.platform !== "linux" }, async (t) => {
  const { run } = await sandbox(t);
  const plain = run("--json", "--fail-on", "low");
  const copied = run("--json", "--fail-on", "low", "--copy");
  assert.equal(plain.status, 2);
  assert.equal(copied.status, 2);
  assert.equal(copied.stdout, plain.stdout);
  assert.match(copied.stderr, /nothing was copied/);
});

test("--copy cannot be combined with --watch", () => {
  const run = spawnSync(process.execPath, [cli, "--watch", "--copy"], { encoding: "utf8" });
  assert.equal(run.status, 1);
  assert.match(run.stderr, /--watch requires terminal output/);
});

test("clipboard commands follow the platform and stop at the first that works", () => {
  const attempts = (options, works) => {
    const names = [];
    const copied = copyText("é ✓", { env: { PATH: "/usr/bin", SystemRoot: "C:\\Windows" }, ...options, run: (name, args, { input }) => {
      names.push(name);
      const windows = options.platform === "win32";
      assert.equal(input.toString(windows ? "utf16le" : "utf8"), windows ? "\uFEFFé ✓" : "é ✓");
      return name === works ? { status: 0 } : { status: null, error: new Error("ENOENT") };
    } });
    return [copied, names];
  };
  assert.deepEqual(attempts({ platform: "darwin" }, "/usr/bin/pbcopy"), [true, ["/usr/bin/pbcopy"]]);
  const clip = "C:\\Windows\\System32\\clip.exe";
  assert.deepEqual(attempts({ platform: "win32" }, clip), [true, [clip]]);
  assert.deepEqual(attempts({ platform: "linux", wayland: true }, "xclip"), [true, ["wl-copy", "xclip"]]);
  assert.deepEqual(attempts({ platform: "linux", wayland: false }), [false, ["xclip", "xsel", "wl-copy"]]);
});

test("clipboard helpers are resolved without repository-relative search paths", () => {
  assert.equal(copyText("report", { platform: "linux", env: { PATH: ".:bin::/usr/bin:/bin" }, run: (_, __, { env }) => {
    assert.equal(env.PATH, "/usr/bin:/bin");
    return { status: 0 };
  } }), true);
  const unexpected = () => assert.fail("expected no clipboard helper to run");
  assert.equal(copyText("report", { platform: "linux", env: { PATH: ".:bin:" }, run: unexpected }), false);
  assert.equal(copyText("report", { platform: "win32", env: {}, run: unexpected }), false);
});
