import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { analyzeDiff } from "../src/engine.js";
import { escapeHtml, toHtml } from "../src/html-report.js";

const added = (path, lines) => [
  `diff --git a/${path} b/${path}`,
  "new file mode 100644",
  "--- /dev/null",
  `+++ b/${path}`,
  `@@ -0,0 +1,${lines.length} @@`,
  ...lines.map((line) => `+${line}`),
].join("\n");

test("the HTML report carries the summary, modules and every finding grouped by severity", () => {
  const report = analyzeDiff(added("src/db.js", ["const q = `SELECT * FROM users WHERE id = ${id}`;", "eval(input);"]));
  const html = toHtml(report);
  assert.match(html, /^<!doctype html>/);
  assert.match(html, /<h1>PatchScope review checklist<\/h1>/);
  assert.ok(html.includes(`${report.summary.files} files · +${report.summary.additions} / -0 · ${report.summary.findings} review prompts`));
  assert.ok(html.includes("<h2>Changed modules</h2>"));
  for (const finding of report.findings) {
    assert.ok(html.includes(escapeHtml(finding.title)), finding.rule);
    assert.ok(html.includes(`<code>${finding.rule}</code>`), finding.rule);
    assert.ok(html.includes(`<code>src/db.js${finding.line ? `:${finding.line}` : ""}</code>`), finding.rule);
  }
  const severities = [...new Set(report.findings.map(({ severity }) => severity.toUpperCase()))];
  const order = severities.map((severity) => html.indexOf(`<h2>${severity} (`));
  assert.ok(order.every((index) => index > 0));
  assert.deepEqual(order, [...order].sort((a, b) => a - b));
});

test("a clean patch and suppressed prompts are reported", () => {
  const clean = toHtml(analyzeDiff(added("README.md", ["Hello"])));
  assert.ok(clean.includes("No active heuristic flags."));
  const report = analyzeDiff(added("src/a.js", ["eval(x); // patchscope-ignore dynamic-code -- Reviewed sandbox"]),
    { inlineSuppressions: ["dynamic-code"] });
  assert.equal(report.suppressed.length, 1);
  const html = toHtml(report);
  assert.ok(html.includes("<h2>Suppressed prompts</h2>"));
  assert.ok(html.includes("<li><code>dynamic-code</code> · <code>src/a.js:1</code>: Suppressed by an inline patchscope-ignore directive.</li>"));
  assert.ok(!html.includes("Reviewed sandbox"), "the comment text stays out of reports");
});

test("paths, titles, reasons, actions, rules, modules and warnings are escaped", () => {
  const hostile = "<img src=x onerror=alert(1)>\"'&";
  const report = {
    summary: { files: 1, additions: 1, deletions: 0, findings: 1 },
    modules: [{ name: hostile, files: 1, additions: 1, deletions: 0, criticalFiles: 0, level: "<b>low</b>" }],
    scope: hostile,
    configuration: { disabledRules: [hostile] },
    warnings: [`Warning ${hostile}`],
    findings: [{ rule: hostile, severity: "<script>", path: `src/${hostile}.js`, line: "3 onmouseover=x", title: hostile, reason: hostile, action: hostile }],
    suppressed: [{ rule: hostile, path: hostile, line: 1, justification: hostile }],
  };
  const html = toHtml(report);
  assert.ok(!html.includes("<img"), "raw tag");
  assert.ok(!html.includes("<script"), "raw script");
  assert.ok(!html.includes("<b>"), "raw markup");
  assert.ok(!/<[^>]*\son\w+\s*=/.test(html), "event handler attribute");
  assert.ok(html.includes(`<code>src/${escapeHtml(hostile)}.js</code>`), "a line that is not a number is left out");
  assert.ok(html.includes("&lt;img src=x onerror=alert(1)&gt;&quot;&#39;&amp;"));
  assert.ok(html.includes('class="finding low"'), "unknown severity falls back to a known class");
  assert.ok(html.includes('<p class="note">Warning &lt;img src=x'), "warnings are shown");
  assert.equal(escapeHtml("a\u0000b\u001bc"), "a b c");
});

test("the page is self-contained: no script, no external asset, a blocking policy and both color schemes", () => {
  const html = toHtml(analyzeDiff(added("src/a.js", ["eval(x);"])));
  assert.ok(!/<script\b/i.test(html));
  assert.ok(!/\b(?:src|href)\s*=/i.test(html));
  assert.ok(!/https?:\/\//i.test(html));
  assert.ok(!/@import|url\(/i.test(html));
  assert.match(html, /<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">/);
  assert.match(html, /<meta name="color-scheme" content="light dark">/);
  assert.match(html, /@media \(prefers-color-scheme: dark\)/);
});

test("the Workbench offers the HTML download and caches the module offline", () => {
  const page = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  const app = readFileSync(new URL("../src/app.js", import.meta.url), "utf8");
  const worker = readFileSync(new URL("../sw.js", import.meta.url), "utf8");
  assert.match(page, /<button id="downloadHtml">HTML ↓<\/button>/);
  assert.match(app, /import \{ toHtml \} from "\.\/html-report\.js";/);
  assert.match(app, /\$\("downloadHtml"\)\.onclick = \(\) => \{\s*if \(report\)\s*download\(\s*toHtml\(report\),\s*"text\/html;charset=utf-8",\s*"patchscope-review\.html",/);
  assert.match(worker, /"\.\/src\/html-report\.js"/);
});
