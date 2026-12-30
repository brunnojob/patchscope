import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { analyzeDiff, toMarkdown } from "../src/engine.js";
import { toSarif } from "../src/sarif.js";

// Synthetic values only: realistic provider shapes, no usable credentials.
const tokens = {
  aws: "AKIA" + "SYNTHETIC7K2M94Q",
  stripe: "sk_live_" + "51Nx7oq2v8Kd4mQp3wZt9Lr6",
  github: "ghp_" + "aB3dE6gH9jK2mN5pQ8rS1tU4vW7xY0zA2bC9",
  slack: "xoxb-" + "123456789012" + "-234567890123" + "-SyntheticSlackToken9",
};

const placeholders = [
  "AKIAIOSFODNN7EXAMPLE",
  "AKIA0000000000000000",
  "sk_live_XXXXXXXXXXXXXXXXXXXX",
  "sk_live_CHANGEME1234567890",
  "ghp_XXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX",
  "xoxb-XXXXXXXXXXXX-XXXXXXXXXXXX-XXXXXXXXXXXX",
  "xoxb-123456789012-234567890123-dummy-secret",
];

const change = (path, sign, text) =>
  `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -1 +1,2 @@\n line\n${sign}${text}`;

test("high-confidence provider prefixes in added lines are reported once per file", () => {
  for (const [provider, token] of Object.entries(tokens)) {
    const report = analyzeDiff(change("src/config.js", "+", `  const value = "${token}";`));
    const findings = report.findings.filter(({ rule }) => rule === "credential");
    assert.equal(findings.length, 1, provider);
    assert.equal(findings[0].severity, "high", provider);
    assert.equal(findings[0].line, 2, provider);
    assert.equal(report.summary.counts.high, 1, provider);
  }
});

test("documented placeholder examples are not reported as credentials", () => {
  for (const placeholder of placeholders) {
    const report = analyzeDiff(change("src/config.js", "+", `  const value = "${placeholder}";`));
    assert.equal(report.findings.filter(({ rule }) => rule === "credential").length, 0, placeholder);
    const assignment = analyzeDiff(change("config.yml", "+", `  api_key: "${placeholder}"`));
    assert.equal(assignment.findings.filter(({ rule }) => rule === "credential").length, 0);
  }
});

test("partial matches do not establish that a credential is a placeholder", () => {
  const token = tokens.stripe + "sample";
  const report = analyzeDiff(change("src/config.js", "+", `  const value = "${token}";`));
  assert.equal(report.findings.filter(({ rule }) => rule === "credential").length, 1);
});

test("provider token detection only reads added lines", () => {
  for (const sign of ["-", " "]) {
    for (const token of Object.values(tokens))
      assert.equal(analyzeDiff(change("src/config.js", sign, `  "${token}"`))
        .findings.filter(({ rule }) => rule === "credential").length, 0, sign + token);
  }
});

test("a real provider token beside a placeholder example is still reported", () => {
  const report = analyzeDiff(change("src/config.js", "+",
    `  const example = "AKIAIOSFODNN7EXAMPLE"; const value = "${tokens.aws}";`));
  assert.equal(report.findings.filter(({ rule }) => rule === "credential").length, 1);
  const placeholdersOnly = analyzeDiff(change("src/config.js", "+",
    `  const example = "AKIAIOSFODNN7EXAMPLE"; const dummy = "ghp_XXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX";`));
  assert.equal(placeholdersOnly.findings.filter(({ rule }) => rule === "credential").length, 0);
});

test("CLI, JSON, Markdown and SARIF outputs never contain provider token values", () => {
  const lines = Object.values(tokens).map((token) => `+  "${token}"`).join("\n");
  const input = `diff --git a/src/config.js b/src/config.js\n--- a/src/config.js\n+++ b/src/config.js\n@@ -1 +1,5 @@\n line\n${lines}\n`;
  const report = analyzeDiff(input);
  assert.equal(report.findings.filter(({ rule }) => rule === "credential").length, 1);
  for (const output of [JSON.stringify(report), toMarkdown(report), JSON.stringify(toSarif(report))])
    for (const token of Object.values(tokens)) assert.ok(!output.includes(token), token);

  for (const format of ["table", "json", "markdown", "sarif"]) {
    const result = spawnSync(process.execPath, ["bin/patchscope.js", "scan", "-", "--format", format],
      { input, encoding: "utf8" });
    assert.equal(result.status, 0, `${format}: ${result.stderr}`);
    const output = result.stdout + result.stderr;
    assert.match(output, format === "table" ? /A possible credential was added/ : /credential/, format);
    for (const token of Object.values(tokens)) assert.ok(!output.includes(token), `${format}: ${token}`);
  }
});
