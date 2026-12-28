import { test } from "node:test";
import assert from "node:assert/strict";
import { analyzeDiff } from "../src/engine.js";

// Lines start with "-", "+" or " ", as in a patch.
const patch = (lines, path = ".gitignore") => {
  const count = (sign) => lines.filter((line) => line[0] !== sign).length;
  return `diff --git a/${path} b/${path}
--- a/${path}
+++ b/${path}
@@ -5,${count("+")} +5,${count("-")} @@
${lines.join("\n")}`;
};
const findings = (diff, options) =>
  analyzeDiff(diff, options).findings.filter(({ rule }) => rule === "gitignore-secret");

test("removing an ignore pattern for secrets is flagged at the removed line", () => {
  for (const pattern of [
    ".env", ".env*", ".env.local", "/.env", "config/.env", "**/.env", "*.pem", "*.key", "id_rsa", "id_*", "deploy.pem",
    ".env.staging", "credentials.json", "*.tfvars", ".npmrc",
  ]) {
    const result = findings(patch([" node_modules/", `-${pattern}`, " dist/"]));
    assert.equal(result.length, 1, pattern);
    assert.equal(result[0].severity, "high");
    assert.equal(result[0].path, ".gitignore");
    assert.equal(result[0].line, 6);
  }
  assert.equal(findings(patch([" dist/", "-.env"], "packages/api/.gitignore")).length, 1);
});

test("a pattern that still covers the same files keeps the rule quiet", () => {
  for (const lines of [
    ["-.env", "+.env*"],
    ["-.env", "+.env  "],
    ["-/.env", "+.env"],
    ["-config/.env", "+.env"],
    ["-config/.env", "+/config/.env"],
    ["-id_rsa", "+id_*"],
    ["-deploy.pem", " *.pem"],
    [" .env", "-.env"],
    ["-*.pem", "-*.key", "+*.pem", "+*.key"],
  ]) assert.deepEqual(findings(patch(lines)), [], lines.join(" "));
});

test("a narrower or negated pattern does not replace the removed one", () => {
  for (const lines of [
    ["-.env*", "+.env"],
    ["-.env", "+.env.*"],
    ["-.env", "+config/.env"],
    ["-.env", "+/.env"],
    ["-.env", "+!.env"],
    ["-.env", "+# .env"],
    ["-*.pem", "+*.key"],
  ]) assert.equal(findings(patch(lines)).length, 1, lines.join(" "));
});

test("unchanged, added and unrelated patterns are not flagged", () => {
  for (const lines of [
    [" .env", "+dist/"],
    ["+.env"],
    ["-node_modules/", "-*.log", "-*.json", "-*", "-.*", "-# .env", "-!.env.example", "-.env.example", "-", "-.DS_Store"],
  ]) assert.deepEqual(findings(patch(lines)), [], lines.join(" "));
  assert.deepEqual(findings(patch(["-.env"], ".dockerignore")), []);
  assert.deepEqual(findings(patch(["-.env"], "tests/fixtures/app/.gitignore")), []);
});

test("deleting .gitignore is covered and one file gives one finding", () => {
  const deleted = `diff --git a/.gitignore b/.gitignore
deleted file mode 100644
--- a/.gitignore
+++ /dev/null
@@ -1,3 +0,0 @@
-dist/
-.env
-*.pem`;
  const result = findings(deleted);
  assert.equal(result.length, 1);
  assert.equal(result[0].line, 2);
});

test("the rule can be configured and turned off", () => {
  const diff = patch(["-.env"]);
  assert.equal(findings(diff, { rules: { "gitignore-secret": "low" } })[0]?.severity, "low");
  assert.deepEqual(findings(diff, { rules: { "gitignore-secret": "off" } }), []);
});

test("long patterns are matched in linear time", () => {
  const start = performance.now();
  findings(patch(Array.from({ length: 200 }, () => `-${"*a".repeat(2000)}`)));
  assert.ok(performance.now() - start < 2000);
});
