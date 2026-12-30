import { test } from "node:test";
import assert from "node:assert/strict";
import { analyzeDiff } from "../src/engine.js";

function findings(hunk, path = "package.json") {
  const diff = `diff --git a/${path} b/${path}
--- a/${path}
+++ b/${path}
${hunk}`;
  return analyzeDiff(diff).findings.filter(f => f.rule === "install-script");
}

test("new and changed install hooks prompt one review without exposing the command", () => {
  for (const hook of ["preinstall", "install", "postinstall"]) {
    const result = findings(`@@ -8,3 +8,3 @@
   "scripts": {
-    "${hook}": "old"
+    "${hook}": "private-command"
   }`, "packages/app/package.json");
    assert.equal(result.length, 1);
    assert.equal(result[0].line, 9);
    assert.equal(result[0].severity, "medium");
    assert.doesNotMatch(JSON.stringify(result), /private-command/);
  }
});

test("only changed hooks count when the key and command span lines", () => {
  const result = findings(`@@ -2,5 +2,5 @@
   "scripts": {
     "install": "unchanged",
     "postinstall":
-      "old"
+      "new"
   }`);
  assert.equal(result.length, 1);
  assert.equal(result[0].line, 5);
});

test("compact scripts and braces in commands", () => {
  const result = findings('@@ -0,0 +1 @@\n+{"scripts":{"test":"echo }","install":"run","postinstall":"after"}}');
  assert.equal(result.length, 1);
});

test("ignore unrelated fields, removed hooks, missing context and other files", () => {
  for (const body of [
    '{"dependencies":{"install":"1.0.0"}}',
    '{"config":{"scripts":{"install":"other"}}}',
    '{"scripts":{"uninstall":"run"},"install":"other"}',
    '"install":"run"',
    '{"scripts":{"install":""}}',
  ])
    assert.deepEqual(findings(`@@ -0,0 +1 @@\n+${body}`), []);
  assert.deepEqual(findings(`@@ -1,3 +1,2 @@
   "scripts": {
-    "install": "removed",
     "test": "run"
@@ -9,0 +9 @@
+    "postinstall": "outside"`), []);
  for (const path of ["package-lock.json", "tests/package.json", "docs/package.json", "fixtures/package.json"])
    assert.deepEqual(findings('@@ -0,0 +1 @@\n+{"scripts":{"install":"run"}}', path), []);
});
