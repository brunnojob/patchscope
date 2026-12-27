import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { analyzeDiff, toMarkdown } from "../src/engine.js";

const example = await readFile("docs/example.diff", "utf8");
const headings = (markdown) => markdown.split("\n").filter((line) => /^#{2,3} /.test(line) && line !== "## Changed modules");

test("the Markdown report groups its findings by severity", () => {
  const markdown = toMarkdown(analyzeDiff(example));
  assert.deepEqual(headings(markdown), [
    "## HIGH (1)",
    "### Potentially destructive SQL",
    "## MEDIUM (3)",
    "### Review this workflow privilege boundary",
    "### Check dependency reproducibility",
    "### A test file was removed",
  ]);
  assert.match(markdown, /src\/db\/migrate\.sql<\/code> · new line 1\n/);
});

test("groups follow the configured severity", () => {
  const report = analyzeDiff(example, { rules: { "deleted-tests": "critical", lockfile: "off", "destructive-sql": "low" } });
  assert.deepEqual(headings(toMarkdown(report)).filter((line) => line.startsWith("## ")), ["## CRITICAL (1)", "## MEDIUM (1)", "## LOW (1)"]);
});

test("a shortened report has no severity heading without a finding below it", () => {
  const report = analyzeDiff(example);
  for (let maxLength = 400; maxLength < 2500; maxLength += 20) {
    const markdown = toMarkdown(report, { maxLength });
    assert.ok(new TextEncoder().encode(markdown).length <= maxLength || maxLength < 500);
    const found = headings(markdown);
    found.forEach((line, index) => {
      if (line.startsWith("## ")) assert.match(found[index + 1] ?? "", /^### /, `maxLength ${maxLength}`);
    });
  }
});

test("a report without findings has the pass message and no severity heading", () => {
  const markdown = toMarkdown(analyzeDiff("diff --git a/notes.txt b/notes.txt\n--- a/notes.txt\n+++ b/notes.txt\n@@ -1 +1 @@\n-a\n+b"));
  assert.match(markdown, /No active heuristic flags/);
  assert.deepEqual(headings(markdown), []);
});
