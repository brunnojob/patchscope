import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const scratch = await mkdtemp(join(tmpdir(), "patchscope-package-"));
const options = {
  encoding: "utf8",
  timeout: 30_000,
  env: {
    ...process.env,
    npm_config_cache: join(scratch, "npm-cache"),
    npm_config_update_notifier: "false",
    npm_config_loglevel: "silent",
  },
};
function run(command, args, cwd = scratch) {
  const result = spawnSync(command, args, { ...options, cwd });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, "", result.stderr);
  return result.stdout;
}

try {
  const npm = process.env.npm_execpath;
  assert.ok(npm, "Run this script with npm run test:package.");
  const npx = join(dirname(npm), "npx-cli.js");
  const packResult = JSON.parse(run(process.execPath, [npm, "pack", "--json", "--pack-destination", scratch], process.cwd()));
  // npm 10 returns an array; npm 12 returns an object keyed by package name.
  const packed = Array.isArray(packResult) ? packResult[0] : Object.values(packResult)[0];
  assert.ok(packed && Array.isArray(packed.files), "npm pack --json returned an unsupported result.");
  const tarball = join(scratch, packed.filename);
  const files = packed.files.map(({ path }) => path);
  assert.ok(files.includes("bin/patchscope.js"));
  assert.ok(files.includes("scripts/cli.mjs"));
  assert.ok(files.includes("src/index.d.ts"));
  assert.ok(files.includes("schemas/patchscoperc.schema.json"));
  assert.ok(!files.some((path) => /^(tests|docs|\.github)\//.test(path)));
  assert.equal(packed.entryCount, files.length);

  const invoke = (...args) => run(process.execPath, [npx, "--yes", "--offline", "--package", tarball, "patchscope", ...args]);
  assert.equal(invoke("--version").trim(), packed.version);
  assert.match(invoke("--help"), /^Usage: patchscope/);
  assert.equal(JSON.parse(invoke("--demo", "--format", "json")).summary.files, 4);

  assert.match(invoke("--demo", "--format", "github", "--quiet"), /^::error /m);
  assert.match(invoke("--demo", "--format", "junit"), /^<\?xml .*<\/testsuites>\s*$/s);

  run("git", ["init", "-q"]);
  run("git", ["config", "core.autocrlf", "false"]);
  await writeFile(join(scratch, "readme.md"), "# Test\n");
  run("git", ["add", "--", "readme.md"]);
  assert.equal(JSON.parse(invoke("--staged", "--json")).summary.files, 1);
  assert.match(invoke("scan", "--format", "markdown"), /PatchScope review checklist/);
  assert.match(invoke("hook", "install"), /^Created .*pre-commit$/m);
  assert.match(invoke("init"), /Created \.github\/workflows\/patchscope\.yml/);

  run(process.execPath, [npm, "install", "--offline", "--no-audit", "--no-fund", tarball]);
  const api = run(process.execPath, ["--input-type=module", "-e",
    "import { analyzeDiff, toSarif, toGitHubAnnotations } from 'patchscope'; const report = analyzeDiff('', {}, {allowEmpty:true}); console.log(toSarif(report).version + String(toGitHubAnnotations(report)));"]);
  assert.equal(api.trim(), "2.1.0");
  console.log("Packed CLI and ESM API passed in an isolated directory.");
} finally {
  await rm(scratch, { recursive: true, force: true });
}
