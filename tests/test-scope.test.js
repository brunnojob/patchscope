import { test } from "node:test";
import assert from "node:assert/strict";
import { analyzeDiff } from "../src/engine.js";

const added = (path, lines) => `diff --git a/${path} b/${path}
new file mode 100644
--- /dev/null
+++ b/${path}
@@ -0,0 +1,${lines.length} @@
${lines.map((line) => `+${line}`).join("\n")}`;

const modified = (path, hunk) => `diff --git a/${path} b/${path}
--- a/${path}
+++ b/${path}
@@ -1,4 +1,4 @@
${hunk.join("\n")}`;

const scopeFindings = (diff) => analyzeDiff(diff).findings.filter((f) => f.rule === "test-scope");

test("flags focus and skip modifiers across JS/TS, Python, and Go test files", () => {
  const cases = [
    ["tests/app.test.js", "  it.only('focuses', () => {});"],
    ["tests/app.test.ts", "  test.skip('skips', () => {});"],
    ["tests/app.spec.js", "  xit('skipped', () => {});"],
    ["tests/app.spec.ts", "  xdescribe('skipped suite', () => {});"],
    ["tests/app.test.js", "  fit('focused jasmine test', () => {});"],
    ["tests/app.test.js", "  fdescribe('focused jasmine suite', () => {});"],
    ["tests/test_app.py", "@pytest.mark.skip(reason='later')"],
    ["pkg/app_test.go", "  t.Skip(\"temporarily disabled\")"],
  ];
  for (const [path, line] of cases) {
    const findings = scopeFindings(added(path, [line]));
    assert.equal(findings.length, 1, `${path}: ${line}`);
    assert.equal(findings[0].severity, "medium");
  }
});

test("flags deleted assertion calls without replacement across JS/TS, Python, and Go", () => {
  const jsDiff = modified("tests/app.test.ts", [
    " test('returns ok', () => {",
    "-  expect(res.status).toBe(200);",
    "+  // expect(res.status).toBe(200);",
    " });",
  ]);
  const pyDiff = modified("tests/test_app.py", [
    " def test_ok():",
    "-    assert result == 42",
    "+    pass",
  ]);
  const goDiff = modified("pkg/app_test.go", [
    " func TestOk(t *testing.T) {",
    "-    t.Fatalf(\"got %v, want 1\", got)",
    "+    _ = got",
    " }",
  ]);

  for (const [label, diff] of [["js/ts", jsDiff], ["python", pyDiff], ["go", goDiff]]) {
    const findings = scopeFindings(diff);
    assert.equal(findings.length, 1, label);
    assert.equal(findings[0].severity, "medium");
    assert.match(findings[0].title, /assertion/i);
  }
});

test("does not flag replaced assertions or non-test files", () => {
  const replacedJs = modified("tests/app.test.js", [
    " test('returns created', () => {",
    "-  expect(res.status).toBe(200);",
    "+  expect(res.status).toBe(201);",
    " });",
  ]);
  const replacedPy = modified("tests/test_app.py", [
    " def test_ok():",
    "-    assert result == 1",
    "+    assert result == 2",
  ]);
  const nonTest = modified("src/app.js", [
    " function check(x) {",
    "-  assert(x > 0);",
    "+  return x > 0;",
    " }",
  ]);

  assert.deepEqual(scopeFindings(replacedJs), []);
  assert.deepEqual(scopeFindings(replacedPy), []);
  assert.deepEqual(scopeFindings(nonTest), []);
});

test("quoted text, inline comments and method names are not test controls", () => {
  for (const line of ["model.fit(data);", "const hint = 'fdescribe(';","run(); // fit()"])
    assert.deepEqual(scopeFindings(added("tests/app.test.js", [line])), []);
  for (const line of ["+  run(); // expect(value)", "+  log('expect(value)');"]) {
    const findings = scopeFindings(modified("tests/app.test.js", ["-  expect(value).toBe(1);", line]));
    assert.equal(findings.length, 1);
    assert.equal(findings[0].line, null);
  }
});
