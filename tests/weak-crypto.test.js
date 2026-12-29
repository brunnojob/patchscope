import { test } from "node:test";
import assert from "node:assert/strict";
import { analyzeDiff } from "../src/engine.js";

const added = (path, line) => `diff --git a/${path} b/${path}
new file mode 100644
--- /dev/null
+++ b/${path}
@@ -0,0 +1 @@
+${line}`;
const found = (line, path = "src/app.js", options) =>
  analyzeDiff(added(path, line), options).findings.filter(({ rule }) => rule === "weak-crypto");

test("MD5 and SHA-1 hashes in JavaScript and TypeScript are flagged", () => {
  for (const extension of ["js", "mjs", "cjs", "ts", "mts", "cts", "tsx", "jsx"]) {
    for (const line of [
      "const id = crypto.createHash('md5').update(data).digest('hex');",
      'const id = createHash("sha1").update(data).digest("hex");',
      "const id = createHash(`MD5`);",
      'const id = createHash( "sha-1", options );',
    ]) {
      const findings = found(line, `src/app.${extension}`);
      assert.equal(findings.length, 1, `${extension}: ${line}`);
      assert.equal(findings[0].line, 1);
      assert.equal(findings[0].severity, "medium");
      assert.match(findings[0].action, /SHA-256.*randomBytes.*randomUUID/);
    }
  }
});

test("Math.random() beside a token, password, session or secret name is flagged", () => {
  for (const line of [
    "const token = Math.random().toString(36).slice(2);",
    "const resetTokens = users.map(() => Math.random());",
    "user.tempPassword = Math.random().toString(36);",
    "const sessionId = `s-${Math.random()}`;",
    "const API_SECRET = String(Math.random());",
  ]) assert.equal(found(line).length, 1, line);
});

test("MD5 and SHA-1 hashes in Python are flagged", () => {
  for (const line of [
    "digest = hashlib.md5(data).hexdigest()",
    "digest = hashlib.sha1(data).hexdigest()",
    "digest = hashlib.md5(data, usedforsecurity=True)",
  ]) assert.equal(found(line, "app/auth.py").length, 1, line);
});

test("strong algorithms, unrelated randomness, comments and strings are not flagged", () => {
  for (const line of [
    "const id = createHash('sha256').update(data).digest('hex');",
    "const id = createHash(algorithm);",
    "const token = crypto.randomBytes(32).toString('hex');",
    "const sessionId = crypto.randomUUID();",
    "const angle = Math.random() * 360;",
    "const tokenizer = pick(Math.random());",
    "const label = pick('token', Math.random());",
    "// const token = Math.random();",
    "const angle = Math.random(); // not a secret",
    "const help = \"createHash('md5') is weak\";",
  ]) assert.equal(found(line).length, 0, line);
  for (const line of [
    "digest = hashlib.sha256(data).hexdigest()",
    "digest = hashlib.md5(data, usedforsecurity=False)",
    "# hashlib.md5(data)",
    'message = "hashlib.md5(data)"',
  ]) assert.equal(found(line, "app/auth.py").length, 0, line);
});

test("tests, docs and other languages are skipped, and the rule can be configured", () => {
  const line = "const token = Math.random();";
  for (const path of ["tests/app.test.js", "docs/example.js", "src/app.txt"]) assert.equal(found(line, path).length, 0, path);
  assert.equal(found(line, "src/app.js", { rules: { "weak-crypto": "off" } }).length, 0);
  assert.equal(found(line, "src/app.js", { rules: { "weak-crypto": "high" } })[0].severity, "high");
});
