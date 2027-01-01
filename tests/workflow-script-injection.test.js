import { test } from "node:test";
import assert from "node:assert/strict";
import { analyzeDiff, toMarkdown } from "../src/engine.js";

const workflow = ".github/workflows/triage.yml";
const diff = (steps, { path = workflow, on = "issues" } = {}) => {
  const lines = [`on: ${on}`, "jobs:", "  triage:", "    runs-on: ubuntu-latest", "    steps:", ...steps];
  return [`diff --git a/${path} b/${path}`, "new file mode 100644", "--- /dev/null", `+++ b/${path}`,
    `@@ -0,0 +1,${lines.length} @@`, ...lines.map((line) => `+${line}`)].join("\n");
};
const findings = (steps, options, config) =>
  analyzeDiff(diff(steps, options), config).findings.filter(({ rule }) => rule === "workflow-script-injection");
const run = (expression) => [`      - run: echo "\${{ ${expression} }}"`];

test("untrusted event fields in a run script are a high finding", () => {
  for (const expression of [
    "github.event.issue.title", "github.event.issue.body", "github.event.pull_request.title", "github.event.pull_request.body",
    "github.event.comment.body", "github.event.review.body", "github.event.discussion.title", "github.head_ref",
    "github.event.pull_request.head.ref", "github.event.pull_request.head.label", "github.event.pull_request.head.repo.default_branch",
    "github.event.head_commit.message", "github.event.head_commit.author.name", "github.event.commits[0].message",
    "github.event.commits.*.author.email", "github.event.workflow_run.head_branch", "github.event.pages.*.page_name",
    "github.event.issue['title']", "GitHub.Event.Issue.Title", "github.head_ref || github.ref_name",
    "github.event_name == 'pull_request' && github.head_ref || github.ref_name",
    "format('title: {0}', github.event.issue.title)", "toJSON(github.event.comment.body)",
  ]) {
    const [finding, ...others] = findings(run(expression));
    assert.ok(finding, expression);
    assert.equal(others.length, 0);
    assert.equal(finding.severity, "high");
    assert.equal(finding.line, 6);
  }
});

test("a block script is reported on the line that holds the expression", () => {
  const steps = ["      - name: Label", "        run: |", "          set -e", "          title='${{ github.event.issue.title }}'", "          echo \"$title\""];
  assert.equal(findings(steps)[0].line, 9);
});

test("an expression added to an existing script is reported, and an unchanged one is not", () => {
  const patch = (marker, other) => [`diff --git a/${workflow} b/${workflow}`, `--- a/${workflow}`, `+++ b/${workflow}`, "@@ -5,3 +5,4 @@",
    "     steps:", "       - run: |", `${marker}          echo "\${{ github.head_ref }}"`, `${other}          echo done`].join("\n");
  const report = (marker, other) => analyzeDiff(patch(marker, other)).findings.filter(({ rule }) => rule === "workflow-script-injection");
  assert.equal(report("+", " ")[0].line, 7);
  assert.equal(report(" ", "+").length, 0);
});

test("environment variables, tests of a field, trusted fields and comments are not findings", () => {
  for (const steps of [
    ["      - run: echo \"$TITLE\"", "        env:", "          TITLE: ${{ github.event.issue.title }}"],
    ["      - env:", "          TITLE: ${{ github.event.issue.title }}", "        run: |", "          echo \"$TITLE\""],
    ["      - if: ${{ github.head_ref }}", "        run: echo ready"],
    ["      - uses: ./label", "        with:", "          title: ${{ github.event.issue.title }}"],
    ["      - run: |", "          # ${{ github.event.issue.title }}", "          echo ready"],
    run("github.head_ref == 'main'"), run("'main' != github.head_ref"), run("github.head_ref && 'pull request' || 'push'"),
    run("contains(github.event.comment.body, '/deploy')"), run("startsWith(github.head_ref, 'release/') && 'yes' || 'no'"),
    run("github.event.issue.number"), run("github.event.pull_request.head.sha"), run("github.event.pull_request.head.repo.id"),
    run("github.event.comment.id"), run("github.ref_name"), run("github.sha"), run("'github.event.issue.title'"),
    run("steps.github.event.issue.title"), ["      - run: echo github.event.issue.title"],
  ]) assert.equal(findings(steps).length, 0, steps.join("\n"));
});

test("only workflow files are read", () => {
  for (const path of ["docs/triage.yml", "config/triage.yml", ".github/dependabot.yml"])
    assert.equal(findings(run("github.event.issue.title"), { path }).length, 0, path);
});

test("a step that workflow-privilege reports is not repeated", () => {
  const options = { on: "pull_request_target" };
  const both = analyzeDiff(diff(run("github.event.pull_request.title"), options)).findings.map(({ rule }) => rule);
  assert.ok(both.includes("workflow-privilege"));
  assert.ok(!both.includes("workflow-script-injection"));
  assert.equal(findings(run("github.event.pull_request.title"), options, { rules: { "workflow-privilege": "off" } }).length, 1);
  assert.equal(findings([...run("github.event.pull_request.title"), ...run("github.event.comment.body")], options)[0].line, 7);
});

test("the finding replaces the generic workflow prompt and repeats nothing from the script", () => {
  const report = analyzeDiff(diff(["      - run: notify-team \"${{ github.event.issue.title }}\""]));
  assert.ok(!report.findings.some(({ rule }) => rule === "workflow"));
  assert.ok(!toMarkdown(report).includes("notify-team"));
});

test("long lines with many expressions are read quickly", () => {
  const field = "github.event.issue.title";
  for (const script of [`\${{ ${field} == 1 }} `.repeat(600), `"\${{ ${"contains(".repeat(1800)} }}"`,
    `"\${{ ${`${field} `.repeat(600)}== 1 }}"`, `"\${{ ${" ".repeat(16_000)} }}"`, `"\${{ ${"= ".repeat(8000)} }}"`]) {
    const start = performance.now();
    findings([`      - run: echo ${script}`]);
    assert.ok(performance.now() - start < 1000, script.slice(0, 60));
  }
});
