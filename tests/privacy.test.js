import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { analyzeDiff, toMarkdown, toSarif, toJUnit } from "../src/index.js";
import { redactReport } from "../src/redact.js";
import { decodeReview, encodeReview } from "../src/share.js";
import { examples } from "../src/examples.js";

test("redaction rebuilds a shareable report without retaining free text or extra fields", async () => {
  const report = analyzeDiff(examples.hotfix);
  const marker = "PRIVATE_MARKER";
  const item = report.findings[0];
  Object.assign(item, { path: marker, id: marker, title: marker, action: marker, reason: marker });
  report.suppressed.push({ ...item, justification: marker });
  Object.assign(report.files[0], { path: marker, previousPath: marker, module: marker, status: marker });
  Object.assign(report, { warnings: [marker], scope: marker, extra: marker, incomplete: true });
  const before = structuredClone(report);
  const safe = redactReport(report);
  assert.deepEqual(report, before);
  assert.equal(safe.findings[0].path, safe.files[0].path);
  assert.equal(safe.suppressed.at(-1).path, safe.files[0].path);
  assert.equal(safe.findings[0].line, null);
  assert.equal(safe.incomplete, true);
  assert.deepEqual(await decodeReview(await encodeReview(safe)), safe);
  for (const value of [JSON.stringify(safe), toMarkdown(safe), JSON.stringify(toSarif(safe)), toJUnit(safe)])
    assert.doesNotMatch(value, /PRIVATE/);
});

function cli(...args) {
  return spawnSync(process.execPath, ["scripts/cli.mjs", ...args], {
    input: examples.hotfix, encoding: "utf8", timeout: 5000,
  });
}

test("redacted CLI formats preserve the severity gate and omit original paths", () => {
  const original = analyzeDiff(examples.hotfix);
  for (const format of ["json", "markdown", "junit", "sarif", "github", "table"]) {
    const result = cli("-", "--redact", "--format", format, "--fail-on", "low");
    assert.equal(result.status, 2, result.stderr);
    assert.match(result.stdout, /file-\d/);
    for (const file of original.files) assert.ok(!result.stdout.includes(file.path));
  }
});

test("redaction rejects incompatible options before reading data", () => {
  for (const flag of ["--cache", "--interactive", "--list-rules"]) {
    const result = cli("--redact", flag);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /--redact cannot/);
  }
});
