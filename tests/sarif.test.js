import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { analyzeDiff, toSarif } from "../src/index.js";
import { examples } from "../src/examples.js";

const text = (value) => typeof value === "string" && value.length > 0;

// The parts of the SARIF 2.1.0 schema that PatchScope writes, plus the
// locations that GitHub code scanning needs to place an alert.
function assertSarif(log) {
  assert.deepEqual(Object.keys(log).sort(), ["$schema", "runs", "version"]);
  assert.equal(log.version, "2.1.0");
  assert.match(log.$schema, /^https:\/\/.+sarif-schema-2\.1\.0\.json$/);
  assert.equal(log.runs.length, 1);
  const [run] = log.runs;
  const { driver } = run.tool;
  assert.ok(text(driver.name));
  assert.equal(new URL(driver.informationUri).protocol, "https:");
  assert.equal(new Set(driver.rules.map(({ id }) => id)).size, driver.rules.length);
  for (const rule of driver.rules) assert.ok(text(rule.id) && text(rule.shortDescription.text));
  for (const { executionSuccessful, toolExecutionNotifications } of run.invocations) {
    assert.equal(typeof executionSuccessful, "boolean");
    for (const { level, message } of toolExecutionNotifications)
      assert.ok(level === "warning" && text(message.text));
  }
  for (const result of run.results) {
    assert.equal(driver.rules[result.ruleIndex]?.id, result.ruleId);
    assert.ok(["error", "warning", "note"].includes(result.level), result.level);
    assert.ok(text(result.message.text));
    assert.equal(result.locations.length, 1);
    const { artifactLocation, region } = result.locations[0].physicalLocation;
    assert.equal(artifactLocation.uriBaseId, "%SRCROOT%");
    // A relative reference that stays inside the checkout.
    const root = "https://checkout.invalid/root/";
    assert.ok(new URL(artifactLocation.uri, root).href.startsWith(root), artifactLocation.uri);
    assert.doesNotMatch(artifactLocation.uri, /[\s\\]/);
    if (region) assert.ok(Number.isInteger(region.startLine) && region.startLine >= 1);
    for (const { kind, status, justification } of result.suppressions ?? [])
      assert.ok(kind === "external" && status === "accepted" && text(justification));
  }
}

test("reports are structurally valid SARIF 2.1.0", () => {
  const unusual = `diff --git "a/a b/\\303\\247 #1?.js" "b/a b/\\303\\247 #1?.js"
new file mode 100644
--- /dev/null
+++ "b/a b/\\303\\247 #1?.js"
@@ -0,0 +1 @@
+eval(input);
diff --git a/logo.png b/logo.png
new file mode 100644
index 0000000..1234567
Binary files /dev/null and b/logo.png differ`;
  for (const diff of [...Object.values(examples), unusual]) {
    const report = analyzeDiff(diff);
    const log = JSON.parse(JSON.stringify(toSarif(report)));
    assertSarif(log);
    assert.equal(log.runs[0].results.length, report.findings.length);
  }
});

test("each finding keeps its rule, level, path and line", () => {
  const report = analyzeDiff(examples.hotfix);
  const { results } = toSarif(report).runs[0];
  const levels = { critical: "error", high: "error", medium: "warning", low: "note" };
  assert.ok(report.findings.some(({ line }) => line));
  assert.deepEqual(
    results.map(({ ruleId, level, locations: [{ physicalLocation }] }) =>
      [ruleId, level, physicalLocation.artifactLocation.uri, physicalLocation.region?.startLine ?? null]),
    report.findings.map(({ rule, severity, path, line }) => [rule, levels[severity], path, line]),
  );
});

test("the CLI writes the same SARIF log to stdout", () => {
  const run = spawnSync(process.execPath, ["bin/patchscope.js", "scan", "-", "--format", "sarif"], {
    cwd: new URL("..", import.meta.url), input: examples.hotfix, encoding: "utf8",
  });
  assert.equal(run.status, 0, run.stderr);
  const log = JSON.parse(run.stdout);
  assertSarif(log);
  assert.deepEqual(log.runs[0].results, JSON.parse(JSON.stringify(toSarif(analyzeDiff(examples.hotfix)).runs[0].results)));
});

test("the code scanning example uploads the Action's SARIF with pinned Actions", () => {
  const workflow = readFileSync(new URL("../examples/workflows/code-scanning.yml", import.meta.url), "utf8");
  assert.match(workflow, /security-events: write/);
  assert.match(workflow, /sarif_file: \$\{\{ steps\.patchscope\.outputs\.report-sarif \}\}/);
  const actions = [...workflow.matchAll(/uses: (\S+)/g)].map(([, action]) => action);
  assert.equal(actions.length, 3);
  for (const action of actions) assert.match(action, /^[\w./-]+@[0-9a-f]{40}$/);
});
