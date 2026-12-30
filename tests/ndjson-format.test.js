import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { analyzeDiff } from "../src/index.js";

const cli = (...args) => spawnSync(process.execPath, ["scripts/cli.mjs", ...args], { encoding: "utf8", timeout: 5000 });

test("CLI --format ndjson emits one compact JSON object per finding", () => {
  const report = analyzeDiff(readFileSync("docs/example.diff", "utf8"));
  const result = cli("docs/example.diff", "--format", "ndjson");
  assert.equal(result.status, 0, result.stderr);
  assert.ok(report.findings.length > 0);
  assert.ok(result.stdout.endsWith("\n"));
  const findings = result.stdout.trimEnd().split("\n").map((line) => JSON.parse(line));
  assert.equal(findings.length, report.findings.length);
  assert.deepEqual(findings[0], report.findings[0]);
  assert.ok(findings.every((finding) => finding.rule && finding.path));
  assert.doesNotMatch(result.stdout, /\n\s+[\"{]/);
});

test("CLI --format ndjson keeps warnings on stderr and emits nothing for no findings", () => {
  const incomplete = "--- a/readme.md\n+++ b/readme.md\n@@ -1 +1,2 @@\n-old\n+new\n";
  const result = spawnSync(process.execPath, ["scripts/cli.mjs", "-", "--format", "ndjson"], {
    input: incomplete, encoding: "utf8", timeout: 5000,
  });
  assert.equal(result.status, 0);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /Warning: Some hunks are incomplete or malformed/);
});

