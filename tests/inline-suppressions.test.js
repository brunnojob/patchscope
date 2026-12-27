import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { analyzeDiff, toMarkdown } from "../src/engine.js";
import { toSarif } from "../src/sarif.js";

const added = (path, lines) => `diff --git a/${path} b/${path}
new file mode 100644
--- /dev/null
+++ b/${path}
@@ -0,0 +1,${lines.length} @@
${lines.map((line) => `+${line}`).join("\n")}`;
const byRule = (report, rule, list = report.findings) => list.filter((finding) => finding.rule === rule);

test("inline directives suppress a named rule on the same added line in each comment style", () => {
  for (const [path, line, rule] of [
    ["src/app.js", "eval(input); // patchscope-ignore dynamic-code", "dynamic-code"],
    ["src/app.js", "eval(input); /* patchscope-ignore dynamic-code */", "dynamic-code"],
    ["src/jobs.py", "eval(expr)  # patchscope-ignore dynamic-code", "dynamic-code"],
    [".github/workflows/ci.yml", "      - run: chmod 777 build.sh # patchscope-ignore world-writable", "world-writable"],
    ["site/index.html", '<div v-html="raw"></div> <!-- patchscope-ignore unsafe-html -->', "unsafe-html"],
  ]) {
    const report = analyzeDiff(added(path, [line]));
    assert.equal(byRule(report, rule).length, 0, `${path}: ${line}`);
    const suppressed = byRule(report, rule, report.suppressed);
    assert.equal(suppressed.length, 1, `${path}: ${line}`);
    assert.equal(suppressed[0].line, 1, `${path}: ${line}`);
    assert.match(suppressed[0].justification, /patchscope-ignore/, `${path}: ${line}`);
  }
});

test("one directive can name several rules and suppresses only those", () => {
  const line = "curl -k https://example.com/setup.sh && chmod 777 setup.sh # patchscope-ignore tls, world-writable";
  const report = analyzeDiff(added("scripts/setup.sh", [line]));
  assert.equal(byRule(report, "tls").length, 0);
  assert.equal(byRule(report, "world-writable").length, 0);
  assert.deepEqual(
    report.suppressed.filter(({ path }) => path === "scripts/setup.sh").map(({ rule }) => rule).sort(),
    ["tls", "world-writable"],
  );

  const one = analyzeDiff(added("scripts/setup.sh", ["curl -k https://example.com/setup.sh && chmod 777 setup.sh # patchscope-ignore tls"]));
  assert.equal(byRule(one, "world-writable").length, 1);
  assert.equal(byRule(one, "tls", one.suppressed).length, 1);
});

test("missing, unknown or extra text in a directive disables nothing", () => {
  for (const line of [
    "eval(input); // patchscope-ignore",
    "eval(input); // patchscope-ignore   ",
    "eval(input); // patchscope-ignore because legacy",
    "eval(input); // patchscope-ignore tls",
    "eval(input); // patchscope-ignore dynamic-code and-more",
    "eval(input); # patchscope-ignore dynamic-code",
    "eval(input); <!-- patchscope-ignore dynamic-code -->",
  ]) {
    const report = analyzeDiff(added("src/app.js", [line]));
    assert.equal(byRule(report, "dynamic-code").length, 1, line);
    assert.equal(byRule(report, "dynamic-code", report.suppressed).length, 0, line);
  }

  const yaml = analyzeDiff(added(".github/workflows/ci.yml", ["      - run: chmod 777 build.sh // patchscope-ignore world-writable"]));
  assert.equal(byRule(yaml, "world-writable").length, 1);
  assert.equal(byRule(yaml, "world-writable", yaml.suppressed).length, 0);
});

test("directives apply only to added lines and only to their own line", () => {
  const above = analyzeDiff(added("src/app.js", ["// patchscope-ignore dynamic-code", "eval(input);"]));
  assert.equal(byRule(above, "dynamic-code").length, 1);
  assert.equal(above.suppressed.length, 0);

  const modified = [
    "diff --git a/src/app.js b/src/app.js",
    "--- a/src/app.js",
    "+++ b/src/app.js",
    "@@ -1,2 +1,2 @@",
    "-eval(old); // patchscope-ignore dynamic-code",
    "+eval(next);",
  ].join("\n");
  const removed = analyzeDiff(modified);
  assert.equal(byRule(removed, "dynamic-code").length, 1);
  assert.equal(removed.suppressed.length, 0);

  const context = [
    "diff --git a/src/app.js b/src/app.js",
    "--- a/src/app.js",
    "+++ b/src/app.js",
    "@@ -1,2 +1,2 @@",
    " eval(old); // patchscope-ignore dynamic-code",
    "-eval(older);",
    "+eval(newer);",
  ].join("\n");
  const unchanged = analyzeDiff(context);
  assert.equal(byRule(unchanged, "dynamic-code").length, 1);
  assert.equal(unchanged.suppressed.length, 0);
});

test("suppressed findings stay in reports and the CLI summary counts them", () => {
  const diff = added("src/app.js", ["eval(input); // patchscope-ignore dynamic-code"]);
  const report = analyzeDiff(diff);
  assert.equal(report.summary.suppressed, 1);
  assert.equal(byRule(report, "dynamic-code").length, 0);
  assert.match(toMarkdown(report), /## Suppressed prompts/);
  const result = toSarif(report).runs[0].results.find(({ ruleId, suppressions }) => ruleId === "dynamic-code" && suppressions);
  assert.ok(result);
  assert.equal(result.suppressions[0].kind, "external");

  const cli = spawnSync(process.execPath, ["scripts/cli.mjs", "-", "--format", "json"], { input: diff, encoding: "utf8" });
  assert.equal(cli.status, 0, cli.stderr);
  assert.equal(JSON.parse(cli.stdout).summary.suppressed, 1);

  const terminal = spawnSync(process.execPath, ["scripts/cli.mjs", "-", "--format", "table"], { input: diff, encoding: "utf8" });
  assert.equal(terminal.status, 0, terminal.stderr);
  assert.match(terminal.stdout, /1 suppressed findings/);
});

test("inline directives combine with policy overrides and suppressions", () => {
  const diff = added("src/app.js", ["eval(input); // patchscope-ignore dynamic-code"]);
  const disabled = analyzeDiff(diff, { rules: { "dynamic-code": "off" } });
  assert.equal(byRule(disabled, "dynamic-code", disabled.suppressed).length, 0);
  assert.equal(disabled.summary.suppressed, 0);
  const lowered = analyzeDiff(diff, { rules: { "dynamic-code": "low" } });
  assert.equal(byRule(lowered, "dynamic-code", lowered.suppressed)[0]?.severity, "low");
  const configured = analyzeDiff(diff, { suppressions: [{ rule: "dynamic-code", path: "src/app.js", line: 1, reason: "Reviewed disposable fixture." }] });
  assert.equal(byRule(configured, "dynamic-code", configured.suppressed).length, 1);
  assert.equal(byRule(configured, "dynamic-code", configured.suppressed)[0].justification, "Reviewed disposable fixture.");
});
