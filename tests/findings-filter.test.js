import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { analyzeDiff } from "../src/index.js";
import { examples, productionHotfixPolicy } from "../src/examples.js";
import { filterFindings, ruleIds } from "../src/findings-filter.js";

const { findings } = analyzeDiff(examples.hotfix, productionHotfixPolicy);
const ids = (list) => list.map((finding) => finding.id);

test("no search, severity or rule keeps every finding in order", () => {
  assert.ok(findings.length > 2);
  assert.deepEqual(filterFindings(findings, {}), findings);
  assert.deepEqual(filterFindings(findings, { query: "  ", severity: "all", rule: "all" }), findings);
});

test("the search matches file names, ignoring case", () => {
  const path = findings[0].path;
  const result = filterFindings(findings, { query: path.toUpperCase() });
  assert.ok(result.length > 0);
  assert.ok(result.every((finding) => finding.path === path || `${finding.title} ${finding.reason} ${finding.action}`.toUpperCase().includes(path.toUpperCase())));
  assert.ok(result.includes(findings[0]));
});

test("the search matches keywords in the title, reason and action", () => {
  const result = filterFindings(findings, { query: "rotate" });
  assert.deepEqual(ids(result), ids(findings.filter((finding) => /rotate/i.test(finding.action))));
  assert.ok(result.length > 0);
});

test("the search matches rule IDs", () => {
  const rule = findings[0].rule;
  const result = filterFindings(findings, { query: rule });
  assert.ok(result.some((finding) => finding.rule === rule));
});

test("every search term must match", () => {
  const first = findings[0];
  assert.ok(filterFindings(findings, { query: `${first.rule} ${first.path}` }).includes(first));
  assert.deepEqual(filterFindings(findings, { query: `${first.rule} no-such-word-anywhere` }), []);
});

test("the rule filter keeps only findings of that rule", () => {
  const rule = findings[0].rule;
  const result = filterFindings(findings, { rule });
  assert.ok(result.length > 0);
  assert.ok(result.every((finding) => finding.rule === rule));
});

test("search, severity and rule filters combine", () => {
  const first = findings[0];
  const all = { query: first.path, severity: first.severity, rule: first.rule };
  assert.ok(filterFindings(findings, all).includes(first));
  const other = findings.find((finding) => finding.rule !== first.rule);
  assert.deepEqual(filterFindings(findings, { query: first.path, rule: other.rule }).filter((finding) => finding.rule !== other.rule), []);
  assert.deepEqual(filterFindings(findings, { ...all, severity: "no-such-severity" }), []);
});

test("an empty result is an empty list, and the input is not changed", () => {
  const before = structuredClone(findings);
  assert.deepEqual(filterFindings(findings, { query: "zzz-no-match" }), []);
  assert.deepEqual(filterFindings([], { query: "a", rule: "x" }), []);
  assert.deepEqual(findings, before);
});

test("rule IDs for the dropdown are unique and sorted", () => {
  const list = ruleIds(findings);
  assert.deepEqual(list, [...new Set(findings.map((finding) => finding.rule))].sort());
  assert.deepEqual(ruleIds([]), []);
});

test("the Workbench has the search box and rule dropdown, works offline and keeps both controls usable on narrow screens", () => {
  const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  const css = readFileSync(new URL("../src/style.css", import.meta.url), "utf8");
  const app = readFileSync(new URL("../src/app.js", import.meta.url), "utf8");
  const worker = readFileSync(new URL("../sw.js", import.meta.url), "utf8");
  assert.match(html, /<input[^>]*id="search"[^>]*type="search"|<input[^>]*type="search"[^>]*id="search"/);
  assert.match(html, /<select[^>]*id="ruleFilter"/);
  assert.match(html, /id="clearFilters"/);
  assert.match(app, /from "\.\/findings-filter\.js"/);
  assert.match(worker, /"\.\/src\/findings-filter\.js"/);
  assert.match(css, /\.finding-tools/);
  assert.match(css, /@media \(max-width: 720px\)[^@]*\.finding-tools/);
  assert.match(css, /html\[data-theme="dark"\][^{]*\.finding-tools/);
});
