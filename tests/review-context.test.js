import { test } from "node:test";
import assert from "node:assert/strict";
import { analyzeDiff, toMarkdown } from "../src/engine.js";

const added = (path, text) => `diff --git a/${path} b/${path}\nnew file mode 100644\n--- /dev/null\n+++ b/${path}\n@@ -0,0 +1,${text.split("\n").length} @@\n${text.split("\n").map((l) => `+${l}`).join("\n")}`;
const deleted = (path, text) => `diff --git a/${path} b/${path}\ndeleted file mode 100644\n--- a/${path}\n+++ /dev/null\n@@ -1,${text.split("\n").length} +0,0 @@\n${text.split("\n").map((l) => `-${l}`).join("\n")}`;
const workflow = (text) => added(".github/workflows/review.yml", text);
const review = (text) => analyzeDiff(workflow(text));
const privilege = (text) => review(text).findings.find((f) => f.rule === "workflow-privilege");
const head = "${{ github.event.pull_request.head.sha }}";
const pin = "0123456789abcdef0123456789abcdef01234567";
const checkout = `      - uses: actions/checkout@${pin}\n        with:\n          ref: ${head}`;
const job = (steps) => `jobs:\n  check:\n    runs-on: ubuntu-latest\n    steps:\n${steps}`;
const risky = (trigger = "on: pull_request_target") => `${trigger}\n${job(`${checkout}\n      - run: npm test`)}`;

test("privileged PR checkout followed by execution is high and has no generic duplicate", () => {
  for (const trigger of ["on: pull_request_target", "on: [push, pull_request_target]", "on:\n  pull_request_target:", '"on": {pull_request_target: {}}']) {
    const report = review(risky(trigger));
    assert.equal(report.findings.length, 1);
    assert.equal(report.findings[0].severity, "high");
    assert.equal(report.findings[0].rule, "workflow-privilege");
    assert.match(report.findings[0].reason, /same pull_request_target job/);
  }
});
test("privileged workflow changes without execution evidence remain medium", () => {
  for (const text of ["permissions: write-all", "on: pull_request_target", `on: pull_request_target\n${job(checkout)}`,
    `on: pull_request_target\n${job(`      - uses: actions/github-script@${pin}`)}`]) {
    assert.equal(privilege(text).severity, "medium");
  }
});
test("ordinary, read-only and narrow permission changes are informational", () => {
  for (const text of ["permissions:\n  contents: read", "permissions:\n  issues: write", "on: push", risky("on: pull_request")]) {
    assert.equal(review(text).summary.level, "low");
    assert.equal(privilege(text), undefined);
  }
});
test("workflow-looking content outside workflow YAML and comments do not trigger privilege prompts", () => {
  assert.equal(analyzeDiff(added("README.md", "permissions: write-all\npull_request_target:")).findings.length, 0);
  assert.equal(privilege("# on: pull_request_target\n# permissions: write-all"), undefined);
  assert.equal(privilege('name: pull_request_target\non: push'), undefined);
});
test("script literals and env fields are not parsed as workflow settings", () => {
  for (const text of [
    `on: push\n${job('      - run: |\n          permissions: write-all\n          on: pull_request_target')}`,
    `on: push\nenv:\n  permissions: write-all\n${job('      - run: echo ok')}`,
  ]) assert.equal(privilege(text), undefined);
});
test("checkout and execution in different jobs or reversed order do not escalate", () => {
  assert.equal(privilege(`on: pull_request_target\n${job(checkout)}\n  other:\n    steps:\n      - run: npm test`).severity, "medium");
  assert.equal(privilege(`on: pull_request_target\n${job(`      - run: npm test\n${checkout}`)}`).severity, "medium");
  assert.equal(privilege(`on: pull_request_target\n${job(`${checkout}\n      - uses: actions/checkout@${pin}\n      - run: npm test`)}`).severity, "medium");
});
test("untrusted PR expressions in run commands and local actions are high", () => {
  assert.equal(privilege(`on: pull_request_target\n${job('      - run: |\n          echo "${{ github.event.pull_request.title }}"')}`).severity, "high");
  assert.equal(privilege(`on: pull_request_target\n${job(`${checkout}\n      - uses: ./.github/actions/test`)}`).severity, "high");
});
test("zero-indented step sequences are supported", () => {
  assert.equal(privilege(risky().replaceAll("      -", "    -").replace("        with:", "      with:").replace("          ref:", "        ref:")).severity, "high");
});
test("missing diff context cannot join an execution path across gaps", () => {
  const diff = `--- a/.github/workflows/test.yml\n+++ b/.github/workflows/test.yml\n@@ -1 +1 @@\n-on: push\n+on: pull_request_target\n@@ -20,1 +20,1 @@\n-old\n+      - run: echo "\${{ github.event.pull_request.title }}"`;
  assert.equal(analyzeDiff(diff).findings.find(({ rule }) => rule === "workflow-privilege").severity, "medium");
});
const body = "import assert from 'node:assert/strict';\ntest('logout', () => {\n  assert.equal(logout(), true);\n});";
test("complete unchanged test moves are quiet with a traceable suppression", () => {
  const report = analyzeDiff(`${deleted("tests/old.test.js", body)}\n${added("tests/new.test.js", body)}`);
  assert.equal(report.findings.length, 0);
  assert.equal(report.suppressed.length, 1);
  assert.match(report.suppressed[0].justification, /tests\/new.test.js/);
  assert.match(toMarkdown(report), /Suppressed prompts/);
});
test("rename metadata does not claim a test deletion", () => {
  const report = analyzeDiff("diff --git a/tests/old.test.js b/tests/new.test.js\nsimilarity index 100%\nrename from tests/old.test.js\nrename to tests/new.test.js");
  assert.equal(report.findings.length, 0);
});
test("different setup, literals, disabled tests or partial assertions retain the warning", () => {
  for (const replacement of [body.replace('true', 'false'), body.replace('test(', 'test.skip('), body.replace('logout()', 'login()'), 'assert.equal(logout(), true);']) {
    const report = analyzeDiff(`${deleted("tests/old.test.js", body)}\n${added("tests/new.test.js", replacement)}`);
    assert.equal(report.findings.find((f) => f.rule === "deleted-tests").severity, "medium");
    assert.equal(report.suppressed.length, 0);
  }
});
test("documentation copies, empty files and duplicate deletions cannot hide lost tests", () => {
  const report = analyzeDiff(`${deleted("tests/old.test.js", body)}\n${added("docs/example.js", body)}`);
  assert.ok(report.findings.some((f) => f.rule === "deleted-tests"));
  const duplicates = analyzeDiff(`${deleted("tests/a.js", body)}\n${deleted("tests/b.js", body)}\n${added("tests/c.js", body)}`);
  assert.equal(duplicates.suppressed.length, 1);
  assert.equal(duplicates.findings.filter((f) => f.rule === "deleted-tests").length, 1);
});
test("workflow boundary sorts before removed tests even when paths sort the other way", () => {
  const report = analyzeDiff(`${deleted("!tests/test_a.py", "assert True")}\n${workflow("permissions: write-all")}`);
  assert.equal(report.findings[0].rule, "workflow-privilege");
  const high = analyzeDiff(`${deleted("!tests/test_a.py", "assert True")}\n${workflow(risky())}`);
  assert.equal(high.findings[0].severity, "high");
});
test("a harmless command after checkout is not treated as execution of PR code", () => {
  assert.equal(privilege(`on: pull_request_target\n${job(`${checkout}\n      - run: echo ok`)}`).severity, "medium");
});
test("incomplete deletion hunks and empty contents cannot suppress a deletion", () => {
  const truncated = deleted("tests/old.js", body).replace('@@ -1,4 +0,0 @@', '@@ -1,9 +0,0 @@');
  assert.equal(analyzeDiff(`${truncated}\n${added("tests/new.js", body)}`).suppressed.length, 0);
  assert.equal(analyzeDiff(`${deleted("tests/old.js", " ")}\n${added("tests/new.js", " ")}`).suppressed.length, 0);
});
test("context trigger and checkout are considered when only execution is added", () => {
  const text = risky();
  const lines = text.split("\n");
  const diff = `--- a/.github/workflows/test.yml\n+++ b/.github/workflows/test.yml\n@@ -1,${lines.length - 1} +1,${lines.length} @@\n${lines.map((l, i) => (i === lines.length - 1 ? '+' : ' ') + l).join('\n')}`;
  assert.equal(analyzeDiff(diff).summary.level, "high");
});

const unpinned = (report) => report.findings.filter((f) => f.rule === "unpinned-action");
test("mutable tags, branches and missing refs in added action steps are medium findings", () => {
  for (const [uses, line] of [["actions/checkout@v4", 5], ["actions/checkout@main", 5], ["actions/checkout", 5], ['"actions/checkout@v4"', 5]]) {
    const report = review(`jobs:\n  check:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: ${uses}`);
    assert.equal(unpinned(report).length, 1);
    assert.equal(unpinned(report)[0].severity, "medium");
    assert.equal(unpinned(report)[0].line, line);
    assert.equal(report.findings.some((f) => f.rule === "workflow"), false);
  }
});
test("actions pinned to a full commit SHA and local or docker actions are not flagged", () => {
  for (const uses of [`actions/checkout@${pin}`, "actions/checkout@" + pin.toUpperCase(),
    "./.github/actions/test", "docker://alpine:3.20"]) {
    const report = review(job(`      - uses: ${uses}`));
    assert.equal(unpinned(report).length, 0);
  }
});
test("unchanged action context lines and pinned-to-mutable changes are handled", () => {
  const file = ".github/workflows/test.yml";
  const context = `--- a/${file}\n+++ b/${file}\n@@ -1,5 +1,6 @@\n jobs:\n   check:\n     runs-on: ubuntu-latest\n     steps:\n       - uses: actions/checkout@v4\n+      - run: echo ok`;
  assert.equal(unpinned(analyzeDiff(context)).length, 0);
  const changed = `--- a/${file}\n+++ b/${file}\n@@ -1,5 +1,5 @@\n jobs:\n   check:\n     runs-on: ubuntu-latest\n     steps:\n-      - uses: actions/checkout@${pin}\n+      - uses: actions/checkout@v4`;
  const report = analyzeDiff(changed);
  assert.equal(unpinned(report).length, 1);
  assert.equal(unpinned(report)[0].line, 5);
});
test("uses keys outside job steps are ignored", () => {
  const text = `name: ci\non:\n  push:\nuses: actions/checkout@v4\njobs:\n  check:\n    uses: owner/repo/.github/workflows/build.yml@v1`;
  assert.equal(unpinned(review(text)).length, 0);
});

test("action pinning checks recognize changed steps in partial workflow hunks", () => {
  const header = "--- a/.github/workflows/test.yml\n+++ b/.github/workflows/test.yml\n";
  for (const diff of [
    "@@ -70 +70 @@\n-      - uses: actions/checkout@v3\n+      - uses: actions/checkout@v4",
    "@@ -70,2 +70,2 @@\n     steps:\n-      - uses: actions/checkout@v3\n+      - uses: actions/checkout@v4",
    "@@ -70,2 +70,2 @@\n       - name: Checkout\n-        uses: actions/checkout@v3\n+        uses: actions/checkout@v4",
  ]) assert.equal(unpinned(analyzeDiff(header + diff)).length, 1);
  assert.equal(unpinned(analyzeDiff(header +
    "@@ -70 +70 @@\n-    uses: owner/repo/.github/workflows/build.yml@v1\n+    uses: owner/repo/.github/workflows/build.yml@v2",
  )).length, 0);
});
