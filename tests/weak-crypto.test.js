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
      "const digest = await crypto.subtle.digest('SHA-1', data);",
      'const digest = await subtle.digest({ name: "sha-1" }, data);',
    ]) {
      const findings = found(line, `src/app.${extension}`);
      assert.equal(findings.length, 1, `${extension}: ${line}`);
      assert.equal(findings[0].line, 1);
      assert.equal(findings[0].severity, "medium");
      assert.match(findings[0].action, /SHA-256.*randomBytes.*randomUUID/);
    }
  }
});

test("createCipher() and createDecipher() from Node.js are flagged", () => {
  for (const line of [
    "const cipher = crypto.createCipher('aes-256-cbc', password);",
    "const decipher = crypto.createDecipher('aes192', secret);",
    "  .pipe(crypto.createCipher(algorithm, key))",
    "const c = this.nodeCrypto?.createCipher('aes256', this.secret);",
    "const c = require('crypto').createCipher('aes256', key);",
    'const c = require("node:crypto").createCipher(name, key);',
    "const cipher = createCipher('aes-256-cbc', password);",
  ]) {
    const findings = found(line);
    assert.equal(findings.length, 1, line);
    assert.equal(findings[0].line, 1);
    assert.equal(findings[0].severity, "medium");
    assert.match(findings[0].action, /createCipheriv.*scrypt/);
  }
  assert.equal(found("const c: Cipher = crypto.createCipher('aes256', key);", "src/app.ts").length, 1);
});

test("createCipheriv(), node-forge ciphers and other createCipher functions are not flagged", () => {
  for (const line of [
    "const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);",
    "const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);",
    "const cipher = require('other-provider').createCipher('AES-GCM', key);",
    "const cipher = forge.cipher.createCipher('AES-GCM', key);",
    "const decipher = forge.cipher.createDecipher('AES-CBC', key);",
    "const cipher = require('node-forge').cipher.createCipher('AES-GCM', key);",
    "export function createCipher(algorithm, password) {",
    "  createCipher(algorithm: string, key: Buffer): Cipher;",
    "const cipher = await this.createCipher();",
    "const cipher = createCipher();",
    "const supported = typeof crypto.createCipher === 'function';",
    "// crypto.createCipher('aes256', key)",
    "const help = \"crypto.createCipher('aes256', key) was removed\";",
  ]) assert.equal(found(line).length, 0, line);
  const line = "const cipher = crypto.createCipher('aes256', key);";
  for (const path of ["tests/app.test.js", "docs/example.js", "app/auth.py"]) assert.equal(found(line, path).length, 0, path);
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
    "digest = hashlib.new('md5', data).hexdigest()",
    'digest = hashlib.new("sha1").hexdigest()',
    'digest = hashlib.new("SHA-1", data)',
    'digest = hashlib.new(name="md5", data=buf)',
  ]) assert.equal(found(line, "app/auth.py").length, 1, line);
});

test("strong algorithms, unrelated randomness, comments and strings are not flagged", () => {
  for (const line of [
    "const id = createHash('sha256').update(data).digest('hex');",
    "const id = createHash(algorithm);",
    "const digest = await crypto.subtle.digest('SHA-256', data);",
    "const digest = await subtle.digest({ name: 'SHA-256' }, data);",
    "const digest = await crypto.subtle.digest(algorithm, data);",
    "const token = crypto.randomBytes(32).toString('hex');",
    "const sessionId = crypto.randomUUID();",
    "const angle = Math.random() * 360;",
    "const tokenizer = pick(Math.random());",
    "const label = pick('token', Math.random());",
    "// const token = Math.random();",
    "// await crypto.subtle.digest('SHA-1', data);",
    "const angle = Math.random(); // not a secret",
    "const help = \"createHash('md5') is weak\";",
    "const note = \"crypto.subtle.digest('SHA-1', data)\";",
  ]) assert.equal(found(line).length, 0, line);
  for (const line of [
    "digest = hashlib.sha256(data).hexdigest()",
    "digest = hashlib.new('sha256', data).hexdigest()",
    "digest = hashlib.new(algorithm, data)",
    "digest = hashlib.md5(data, usedforsecurity=False)",
    "digest = hashlib.new('md5', data, usedforsecurity=False)",
    "# hashlib.md5(data)",
    "# hashlib.new('md5', data)",
    'message = "hashlib.md5(data)"',
    'message = "hashlib.new(\'md5\', data)"',
  ]) assert.equal(found(line, "app/auth.py").length, 0, line);
});

test("tests, docs and other languages are skipped, and the rule can be configured", () => {
  const line = "const token = Math.random();";
  for (const path of ["tests/app.test.js", "docs/example.js", "src/app.txt"]) assert.equal(found(line, path).length, 0, path);
  assert.equal(found(line, "src/app.js", { rules: { "weak-crypto": "off" } }).length, 0);
  assert.equal(found(line, "src/app.js", { rules: { "weak-crypto": "high" } })[0].severity, "high");
});

test("long weak-crypto lines are read in linear time", () => {
  const start = performance.now();
  for (const [path, text] of [
    ["src/app.js", "crypto.subtle.digest('SHA-256', " + "x + ".repeat(2000) + "y);"],
    ["app/auth.py", "hashlib.new('sha256', " + "x + ".repeat(2000) + "y)"],
  ]) found(text, path);
  assert.ok(performance.now() - start < 3000);
});
