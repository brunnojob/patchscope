import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { analyzeDiff } from "../src/engine.js";
import { renderSummary } from "../scripts/cli-report.mjs";

const sampleDiff = `diff --git a/src/auth.js b/src/auth.js
--- a/src/auth.js
+++ b/src/auth.js
@@ -1,2 +1,4 @@
 export function login(req) {
+  const token = "ghp_1234567890abcdef1234567890abcdef1234";
+  console.log(token);
   return true;
 }
diff --git a/src/db.js b/src/db.js
--- a/src/db.js
+++ b/src/db.js
@@ -1,2 +1,3 @@
 export function query(sql) {
+  console.log(sql);
   return sql;
 }
diff --git a/src/a.js b/src/a.js
--- a/src/a.js
+++ b/src/a.js
@@ -1,2 +1,3 @@
 export const a = 1;
+export const b = 2;
diff --git a/src/c.js b/src/c.js
--- a/src/c.js
+++ b/src/c.js
@@ -1,2 +1,3 @@
 export const c = 1;
+export const d = 2;
`;

test("renderSummary prints files, lines, severity counts, and top 3 riskiest files", () => {
  const report = analyzeDiff(sampleDiff);
  const plain = renderSummary(report, { color: false });
  assert.doesNotMatch(plain, /\x1b\[/);
  assert.match(plain, /4 files/);
  assert.match(plain, /\+5 \/ -0/);
  assert.match(plain, /Critical/);
  assert.match(plain, /High/);
  assert.match(plain, /Medium/);
  assert.match(plain, /Low/);
  assert.match(plain, /Top 3 riskiest files/);
  assert.match(plain, /src\/auth\.js/);
  assert.match(plain, /src\/db\.js/);

  const colored = renderSummary(report, { color: true });
  assert.match(colored, /\x1b\[/);
});

test("CLI --summary-only respects NO_COLOR and rejects conflicting flags", () => {
  const out = execFileSync(process.execPath, ["scripts/cli.mjs", "--demo", "--summary-only"], {
    encoding: "utf8",
    env: { ...process.env, NO_COLOR: "1" },
  });
  assert.doesNotMatch(out, /\x1b\[/);
  assert.match(out, /Critical/);
  assert.match(out, /Top 3 riskiest files/);

  const conflict = spawnSync(process.execPath, ["scripts/cli.mjs", "--demo", "--summary-only", "--json"], {
    encoding: "utf8",
  });
  assert.equal(conflict.status, 1);
  assert.match(conflict.stderr, /--summary-only/);
});

test("summary uses the engine's file severity and preserves incomplete patch warnings", () => {
  const patch = "diff --git a/src/auth.js b/src/auth.js\n--- a/src/auth.js\n+++ b/src/auth.js\n@@ -1,3 +1,4 @@\n+const enabled = true;";
  const report = analyzeDiff(patch, { criticalPaths: ["src/auth.js"] });
  assert.equal(report.files[0].level, "medium");
  assert.equal(report.incomplete, true);
  const summary = renderSummary(report, { color: false });
  assert.match(summary, /1\. \[MEDIUM\] src\/auth\.js/);
  assert.ok(summary.includes(report.warnings[0]));
});
