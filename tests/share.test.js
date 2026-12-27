import { test } from "node:test";
import assert from "node:assert/strict";
import { analyzeDiff, toMarkdown, toSarif } from "../src/index.js";
import { examples, productionHotfixPolicy } from "../src/examples.js";
import { decodeReview, encodeReview, isReviewLink, shareLimit } from "../src/share.js";

const encoded = (value) => encodeReview(value);

test("a shared link restores the identical review", async () => {
  for (const [name, diff] of Object.entries(examples)) {
    const report = analyzeDiff(diff, name === "hotfix" ? productionHotfixPolicy : undefined);
    const hash = await encodeReview(report);
    assert.match(hash, /^#review=[\w-]+$/);
    assert.ok(hash.length < shareLimit, `${name}: ${hash.length}`);
    const restored = await decodeReview(hash);
    assert.deepEqual(restored, report);
    assert.deepEqual(restored.findings, report.findings);
    assert.equal(toMarkdown(restored), toMarkdown(report));
    assert.deepEqual(toSarif(restored), toSarif(report));
  }
});

test("suppressions, overrides, warnings and non-ASCII paths survive the round trip", async () => {
  const diff = `diff --git "a/src/\\303\\247a\\304\\237r\\304\\261.js" "b/src/\\303\\247a\\304\\237r\\304\\261.js"
new file mode 100644
--- /dev/null
+++ "b/src/\\303\\247a\\304\\237r\\304\\261.js"
@@ -0,0 +1,2 @@
+eval(input);
+debugger;
diff --git a/a b/a
index 123..456 100644`;
  const report = analyzeDiff(diff, {
    rules: { "dynamic-code": "critical", "test-coverage": "off" },
    suppressions: [{ rule: "debug-leftover", path: "src/çağrı.js", reason: "İnceleme için gerekli" }],
  });
  assert.ok(report.suppressed.length && report.warnings.length && report.findings[0].severity === "critical");
  assert.deepEqual(await decodeReview(await encodeReview(report)), report);
});

test("the link does not contain the source code or a credential", async () => {
  const secret = ["ghp", "a".repeat(36)].join("_");
  const report = analyzeDiff(`diff --git a/a.js b/a.js
new file mode 100644
--- /dev/null
+++ b/a.js
@@ -0,0 +1 @@
+const token = "${secret}"; // private note`);
  assert.ok(report.findings.some(({ rule }) => rule === "credential"));
  const restored = JSON.stringify(await decodeReview(await encodeReview(report)));
  assert.ok(!restored.includes(secret) && !restored.includes("private note"));
});

test("damaged, foreign and altered links are rejected", async () => {
  const report = analyzeDiff(examples.hotfix);
  const hash = await encodeReview(report);
  for (const value of ["", "#hotfix-demo", "#review=", "#review=<b>", hash.slice(0, -20), "#review=AAAA"])
    await assert.rejects(decodeReview(value), /link/, value);
  assert.ok(isReviewLink(hash) && !isReviewLink("#hotfix-demo") && !isReviewLink("#workspace"));

  const html = "<img src=x onerror=alert(1)>";
  const alter = (change) => {
    const copy = structuredClone(report);
    change(copy);
    return encoded(copy);
  };
  for (const change of [
    (copy) => { copy.version = 3; },
    (copy) => { copy.summary.level = html; },
    (copy) => { copy.summary.additions = html; },
    (copy) => { copy.findings[0].severity = html; },
    (copy) => { copy.findings[0].rule = html; },
    (copy) => { copy.findings[0].line = html; },
    (copy) => { copy.findings[0].line = -1; },
    (copy) => { copy.findings[0].extra = true; },
    (copy) => { delete copy.findings[0].title; },
    (copy) => { copy.files[0].additions = html; },
    (copy) => { copy.files = {}; },
    (copy) => { copy.configuration.severityOverrides = { [html]: "low" }; },
  ]) await assert.rejects(decodeReview(await alter(change)), /incompatible/, String(change));
  await assert.rejects(decodeReview(await encoded(null)), /incompatible/);
});

test("a link that expands beyond the report limit is rejected", async () => {
  const report = analyzeDiff(examples.small);
  const hash = await encoded({ ...report, scope: "a".repeat(2_000_001) });
  assert.ok(hash.length < shareLimit);
  await assert.rejects(decodeReview(hash), /damaged/);
});

test("oversized links are rejected before decoding", async () => {
  await assert.rejects(decodeReview("#review=" + "A".repeat(8001)), /too long/);
});
