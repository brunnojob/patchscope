import { test } from "node:test";
import assert from "node:assert/strict";
import { analyzeDiff } from "../src/engine.js";

const added = (path, lines) => `diff --git a/${path} b/${path}
new file mode 100644
--- /dev/null
+++ b/${path}
@@ -0,0 +1,${lines.length} @@
${lines.map((line) => `+${line}`).join("\n")}`;
const found = (line, path = "src/app.js", options) =>
  analyzeDiff(added(path, [line]), options).findings.filter(({ rule }) => rule === "insecure-cookie");

test("res.cookie options that disable HttpOnly or Secure, or set SameSite=None without Secure, are flagged", () => {
  for (const extension of ["js", "mjs", "cjs", "ts", "mts", "cts", "tsx", "jsx"]) {
    for (const line of [
      'res.cookie("sid", token, { httpOnly: false });',
      "res.cookie('sid', token, { secure: false });",
      'res.cookie("sid", token, { sameSite: "none" });',
      "res.cookie('sid', token, { sameSite: 'None' });",
      'res.cookie("sid", token, { sameSite: "none", httpOnly: true });',
      'res.cookie("sid", token, { httpOnly: false, secure: true });',
      'res.cookie("sid", token, { sameSite: "none", secure: false });',
      'res.cookie("sid", token, { "httpOnly": false });',
      "res.cookie(`sid`, token, { httpOnly: false });",
    ]) {
      const findings = found(line, `src/app.${extension}`);
      assert.equal(findings.length, 1, `${extension}: ${line}`);
      assert.equal(findings[0].line, 1, `${extension}: ${line}`);
      assert.equal(findings[0].severity, "medium", `${extension}: ${line}`);
      assert.match(findings[0].action, /HttpOnly|Secure/);
    }
  }
});

test("Set-Cookie headers with explicit insecure flags or SameSite=None without Secure are flagged", () => {
  for (const line of [
    'res.setHeader("Set-Cookie", "sid=1; SameSite=None");',
    "res.setHeader('Set-Cookie', 'sid=1; SameSite=None; HttpOnly');",
    'res.setHeader("Set-Cookie", "sid=1; HttpOnly=false");',
    'res.setHeader("Set-Cookie", "sid=1; Secure=false");',
    'res.header("Set-Cookie", "sid=1; SameSite=None");',
    'res.append("Set-Cookie", "sid=1; SameSite=none");',
  ]) {
    const findings = found(line);
    assert.equal(findings.length, 1, line);
    assert.equal(findings[0].severity, "medium", line);
  }
});

test("secure cookie configurations, comments, strings and unrelated calls are not flagged", () => {
  for (const line of [
    'res.cookie("sid", token, { httpOnly: true, secure: true, sameSite: "strict" });',
    'res.cookie("sid", token, { sameSite: "none", secure: true });',
    'res.cookie("sid", token, { "sameSite": "none", "secure": true });',
    'res.cookie("sid", token, { httpOnly: true, secure: true });',
    'res.cookie("sid", token);',
    'res.setHeader("Set-Cookie", "sid=1; SameSite=None; Secure; HttpOnly");',
    'res.setHeader("Set-Cookie", "sid=1; SameSite=Lax; Secure; HttpOnly");',
    '// res.cookie("sid", token, { httpOnly: false });',
    '/* res.cookie("sid", token, { sameSite: "none" }); */',
    'const doc = "res.cookie(\'sid\', token, { httpOnly: false })";',
    'const header = "Set-Cookie: sid=1; SameSite=None";',
    "const options = { httpOnly: false };",
    'res.clearCookie("sid");',
  ]) {
    assert.equal(found(line).length, 0, line);
  }
});

test("tests, docs, fixtures and non-JavaScript files are ignored", () => {
  const line = 'res.cookie("sid", token, { httpOnly: false });';
  for (const path of ["tests/app.js", "src/app.test.ts", "src/__tests__/app.js", "docs/guide.md", "docs/example.js", "fixtures/app.js", "src/app.py", "src/app.rb"]) {
    assert.equal(found(line, path).length, 0, path);
  }
});

test("removed and unchanged lines are not flagged, and the rule can be turned off or reweighted", () => {
  const diff = `diff --git a/src/app.js b/src/app.js
--- a/src/app.js
+++ b/src/app.js
@@ -1,3 +1,3 @@
 res.cookie("a", b, { httpOnly: false });
-res.cookie("a", b, { httpOnly: false });
+res.cookie("a", b, { httpOnly: true });
 res.cookie("c", d, { secure: false });`;
  assert.equal(analyzeDiff(diff).findings.filter(({ rule }) => rule === "insecure-cookie").length, 0);
  const line = 'res.cookie("sid", token, { httpOnly: false });';
  assert.equal(found(line, "src/app.js", { rules: { "insecure-cookie": "off" } }).length, 0);
  assert.equal(found(line, "src/app.js", { rules: { "insecure-cookie": "high" } })[0].severity, "high");
});

test("one finding per file reports the first insecure cookie line", () => {
  const findings = analyzeDiff(added("src/app.js", [
    'res.cookie("sid", token, { httpOnly: false });',
    'res.cookie("sid", token, { secure: false });',
  ])).findings.filter(({ rule }) => rule === "insecure-cookie");
  assert.equal(findings.length, 1);
  assert.equal(findings[0].line, 1);
});

test("Python set_cookie calls and Set-Cookie headers are flagged when hardening is disabled", () => {
  for (const line of [
    'response.set_cookie("sid", token, httponly=False)',
    "response.set_cookie('sid', token, secure=False)",
    'response.set_cookie("sid", token, samesite="None")',
    "response.set_cookie('sid', token, samesite='none', httponly=True)",
    'response.headers["Set-Cookie"] = "sid=1; SameSite=None"',
    'response.headers.append("Set-Cookie", "sid=1; Secure=false")',
    '"{0}".format() if False else headers.update({"Set-Cookie": "sid=1; HttpOnly=false"})',
  ]) {
    const findings = found(line, "app/views.py");
    assert.equal(findings.length, 1, line);
    assert.equal(findings[0].line, 1, line);
    assert.equal(findings[0].severity, "medium", line);
    assert.match(findings[0].action, /HttpOnly|Secure/);
  }
});

test("hardened Python cookie calls, comments, strings and other Python files are not flagged", () => {
  for (const line of [
    'response.set_cookie("sid", token, httponly=True, secure=True, samesite="Strict")',
    'response.set_cookie("sid", token, samesite="None", secure=True)',
    'response.set_cookie("sid", token, secure=settings.PRODUCTION)',
    "# response.set_cookie('sid', token, httponly=False)",
    `doc = "response.set_cookie('sid', token, httponly=False)"`,
    'response.headers["Set-Cookie"] = "sid=1; SameSite=None; Secure; HttpOnly"',
    'logger.info("Set-Cookie", "sid=1; SameSite=None")',
  ]) assert.equal(found(line, "app/views.py").length, 0, line);
  for (const path of ["tests/views.py", "docs/views.py", "fixtures/views.py", "app/views.go", "app/views.rb"]) {
    assert.equal(found('response.set_cookie("sid", token, httponly=False)', path).length, 0, path);
  }
});

test("only literal attributes and options belonging to the cookie call count", () => {
  for (const line of [
    `const example = 'res.setHeader("Set-Cookie", "sid=1; SameSite=None")';`,
    'res.cookie("sid", token); log({ secure: false });',
    'res.cookie("sid", token, { sameSite: "none", secure: production });',
    'res.setHeader("Set-Cookie", "sid=1"); log("SameSite=None");',
    'res.cookie("sid", signToken(user), { httpOnly: true, secure: true, sameSite: "strict" });',
    'res.cookie("sid", token, { ...defaults, sameSite: "none" });',
    'res.cookie("sid", token, { httpOnly: false, ...overrides });',
  ]) assert.equal(found(line).length, 0, line);
  for (const value of ["Secure", "1; Path=/Secure", "1; Domain=secure.example"]) {
    assert.equal(found(`res.setHeader("Set-Cookie", "sid=${value}; SameSite=None");`).length, 1);
  }
  for (const line of [
    'response.set_cookie("sid", create_token(), httponly=True, secure=True)',
    'response.set_cookie("sid", token, samesite="None", **cookie_opts)',
    'response.set_cookie("sid", token, httponly=False, **overrides)',
  ]) assert.equal(found(line, "app/views.py").length, 0, line);
});

test("cookie calls with nested function calls and option expressions are flagged", () => {
  for (const line of [
    'res.cookie("sid", signToken(user), { httpOnly: false });',
    'res.cookie("sid", String(id), { secure: false });',
    'res.cookie("sid", token, { expires: new Date(Date.UTC(2027, 0, 1)), httpOnly: false });',
    'res.cookie("sid", token, { expires: new Date(Date.UTC(2027, 0, 1)), sameSite: "none" });',
    'res.cookie("sid", token, { ...defaults, httpOnly: false });',
  ]) assert.equal(found(line).length, 1, line);
  for (const line of [
    'response.set_cookie("sid", create_token(), httponly=False)',
    'response.set_cookie("sid", str(token), secure=False)',
    'response.set_cookie("sid", token, expires=datetime(2027, 1, 1), samesite="None")',
    'response.set_cookie("sid", token, **cookie_opts, httponly=False)',
  ]) assert.equal(found(line, "app/views.py").length, 1, line);
});

test("long cookie lines are read in linear time", () => {
  const start = performance.now();
  for (const [path, text] of [
    ["src/app.js", `res.cookie("sid", ${"fn(".repeat(1000)}token${")".repeat(1000)}, { httpOnly: true });`],
    ["app/views.py", `response.set_cookie("sid", ${"fn(".repeat(1000)}token${")".repeat(1000)}, httponly=True)`],
  ]) found(text, path);
  assert.ok(performance.now() - start < 3000);
});
