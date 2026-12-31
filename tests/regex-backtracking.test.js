import { test } from "node:test";
import assert from "node:assert/strict";
import { analyzeDiff } from "../src/engine.js";

const added = (path, lines) => `diff --git a/${path} b/${path}
new file mode 100644
--- /dev/null
+++ b/${path}
@@ -0,0 +1,${lines.length} @@
${lines.map((line) => `+${line}`).join("\n")}`;
const findings = (diff, options) =>
  analyzeDiff(diff, options).findings.filter(({ rule }) => rule === "regex-backtracking");
const found = (line, path = "src/parse.ts", options) => findings(added(path, ["", line]), options).length;
const literal = (pattern, flags = "") => found(`const pattern = /${pattern}/${flags};`);

test("nested quantifiers that match one text in many ways are flagged", () => {
  for (const pattern of [
    String.raw`(a+)+`,
    String.raw`(.*a){10}`,
    String.raw`(\w+)*`,
    String.raw`^(\w+\s?)*$`,
    String.raw`^([a-zA-Z0-9]+[._-]?)+@`,
    String.raw`(?:a*)*b`,
    String.raw`(?<name>[^=]+=?)+;`,
    String.raw`((ab)+)+c`,
    String.raw`(x+x+)+y`,
    String.raw`(\d{1,3})+$`,
    String.raw`(?:a{2,}){5,}`,
    String.raw`(a?b?)*c`,
    String.raw`(?:\s*\w+\s+)+;`,
    String.raw`^class(?:\s|\/\*[\s\S]*?\*\/)*\{`,
    String.raw`(\p{L}+)*!`,
    String.raw`([^\]/]+)*[/]`,
    String.raw`(?:a|(?:b|c+)+)d`,
    String.raw`(a+?)+?b`,
  ]) assert.equal(literal(pattern), 1, pattern);
  assert.equal(literal(String.raw`(?:.*\n)*x`, "s"), 1);
  const [finding] = findings(added("src/parse.js", ["", "const pattern = /^(a+)+$/;"]));
  assert.deepEqual([finding.severity, finding.line], ["medium", 2]);
  assert.match(finding.action, /limit the length/);
});

test("repeats with only one way to match a text are not flagged", () => {
  for (const pattern of [
    String.raw`^\d+(?:,\d+)*$`,
    String.raw`^(?:\d{1,3}\.){3}\d{1,3}$`,
    String.raw`(?:\d{1,3}\.)+`,
    String.raw`([0-9a-f]{2})+`,
    String.raw`(?:[a-z]{40}\n)+`,
    String.raw`^[a-z]+(?:-[a-z0-9]+)*$`,
    String.raw`"(?:[^"\\]|\\.)*"`,
    String.raw`(?:\s*,\s*\w+)*`,
    String.raw`(?:\r?\n)+`,
    String.raw`(a?)*`,
    String.raw`(?:,a{0,2})+`,
    String.raw`(?:.*\n)*x`,
    String.raw`(?:(?:\w+-){12})+`,
    String.raw`(a+)?b`,
    String.raw`(a+){2}b`,
    String.raw`(?:abc)+`,
    String.raw`[(a+)+]`,
    String.raw`\(a+\)+`,
    // Atomic and tempered groups are left to the reviewer.
    String.raw`(?:(?=(a+))\1)+b`,
    String.raw`(?:\b\w+\b\s*)*`,
  ]) assert.equal(literal(pattern), 0, pattern);
});

test("the RegExp constructor is read with its string escapes and flags", () => {
  for (const line of [
    String.raw`const pattern = new RegExp("^(\\w+\\s?)*$");`,
    String.raw`const pattern = RegExp('(a+)+', 'g');`,
    "const pattern = new RegExp(`(a+)+`);",
    "const pattern = new RegExp(String.raw`^(\\w+\\s?)*$`, 'i');",
    String.raw`const pattern = new RegExp("(?:.*\\n)*x", "s");`,
    String.raw`const pattern = new RegExp("^(\x61+)+$");`,
    String.raw`const pattern = new RegExp(/(a+)+/, "g");`,
  ]) assert.equal(found(line), 1, line);
  for (const line of [
    String.raw`const pattern = new RegExp("^\\w+(?:,\\w+)*$");`,
    String.raw`const pattern = new RegExp("(?:.*\\n)*x", "g");`,
    "const pattern = new RegExp(`(${name}+)+`);",
    "const pattern = new RegExp(source, '(a+)+');",
    "const pattern = lib.RegExp('(a+)+');",
    "const pattern = new RegExp('(a+)+",
    "const pattern = new RegExp(",
  ]) assert.equal(found(line), 0, line);
});

test("comments, strings and divisions are not read as patterns", () => {
  for (const line of [
    "// const pattern = /(a+)+/;",
    "next(); // was /(a+)+/",
    "next(/* /(a+)+/ */);",
    "log('use /(a+)+/ here');",
    "log(`use /(a+)+/ here`);",
    "log(\"new RegExp('(a+)+')\");",
    "const ratio = total /(a+b)+count/ 2;",
    "const ratio = sum(x) /(a+b)+count/ 2;",
    "const ratio = list[0] /(a+b)+(+count)/ 2;",
    "return <b>(a+)+</b>;",
    "return <code>/(a+)+/</code>;",
    "const broken = /(a+)+",
    "const broken = /(a+)+)/;",
    "const broken = /((a+)+/;",
  ]) assert.equal(found(line), 0, line);
  for (const line of [
    "if (/(a+)+$/.test(value)) return;",
    "return /(a+)+$/.test(value);",
    "const half = total / 2, pattern = /(a+)+$/;",
    "const url = 'http://example.com', pattern = /(a+)+$/;",
    "const pattern = /[/'](a+)+$/;",
    "values.filter((value) => /(a+)+$/.test(value));",
  ]) assert.equal(found(line), 1, line);
});

test("only added JavaScript and TypeScript source lines count, once per file", () => {
  const line = "const pattern = /(a+)+$/;";
  for (const path of ["tests/parse.test.js", "docs/example.js", "fixtures/parse.js", "README.md", "src/parse.py"])
    assert.equal(found(line, path), 0, path);
  for (const path of ["src/parse.mjs", "src/parse.cts", "src/view.tsx"]) assert.equal(found(line, path), 1, path);
  assert.equal(findings(added("src/parse.js", [line, line])).length, 1);
  assert.equal(findings(`diff --git a/src/parse.js b/src/parse.js
--- a/src/parse.js
+++ b/src/parse.js
@@ -1,2 +1,2 @@
 ${line}
-${line}
+next();`).length, 0);
});

test("the rule can be configured and suppressed inline, and reports omit the pattern", () => {
  const line = "const pattern = /(a+)+$/;";
  assert.equal(found(line, "src/parse.js", { rules: { "regex-backtracking": "off" } }), 0);
  assert.equal(findings(added("src/parse.js", [line]), { rules: { "regex-backtracking": "high" } })[0].severity, "high");
  assert.equal(found(`${line} // patchscope-ignore regex-backtracking -- Input is at most 20 characters`, "src/parse.js",
    { inlineSuppressions: ["regex-backtracking"] }), 0);
  assert.ok(!JSON.stringify(findings(added("src/parse.js", ["const pattern = /(secretname+)+$/;"]))).includes("secretname"));
});

test("Python re and regex calls with nested quantifiers are flagged", () => {
  for (const line of [
    String.raw`pattern = re.compile(r"(a+)+")`,
    String.raw`pattern = re.compile(r"^(\w+\s?)*$")`,
    String.raw`pattern = re.compile("(\\w+\\s?)*")`,
    String.raw`pattern = re.compile(r"""((ab)+)+c""")`,
    String.raw`pattern = re.compile(rb"(a+)+")`,
    String.raw`pattern = re.compile(pattern=r"(.*a){10}")`,
    String.raw`re.match(r"(\w+)+$", value)`,
    String.raw`re.search(r"(?P<name>[^=]+=?)+;", text)`,
    String.raw`re.fullmatch(r"\A(a+)+\Z", text)`,
    String.raw`re.findall(r"(x+x+)+y", text)`,
    String.raw`re.sub(r"(a+)+", "", text)`,
    String.raw`re.split(r"(\s*\w+\s+)+;", text)`,
    String.raw`re.compile(r"(?:.*\n)*x", re.DOTALL)`,
    String.raw`re.search(r"(?:.*\n)*x", text, re.I | re.S)`,
    String.raw`regex.compile(r"(a+)+")`,
  ]) assert.equal(found(line, "app/validate.py"), 1, line);

  for (const line of [
    String.raw`pattern = re.compile(r"^\d+(?:,\d+)*$")`,
    String.raw`pattern = re.compile(r"^[a-z]+(?:-[a-z0-9]+)*$")`,
    String.raw`pattern = re.compile(r"(?:.*\n)*x")`,
    String.raw`pattern = re.compile(f"({name}+)+")`,
    String.raw`pattern = re.compile(source, r"(a+)+")`,
    String.raw`pattern = other.re.compile(r"(a+)+")`,
    String.raw`# pattern = re.compile(r"(a+)+")`,
    String.raw`log('re.compile(r"(a+)+")')`,
    String.raw`pattern = re.compile(r"(a+)+`,
  ]) assert.equal(found(line, "app/validate.py"), 0, line);

  for (const path of ["tests/test_validate.py", "docs/example.py", "fixtures/validate.py"])
    assert.equal(found('re.compile(r"(a+)+")', path), 0, path);
  assert.equal(found('re.compile(r"(a+)+") # patchscope-ignore regex-backtracking -- Bounded length', "app/validate.py",
    { inlineSuppressions: ["regex-backtracking"] }), 0);
});

test("hostile lines are read quickly", () => {
  const start = performance.now();
  const wide = `/(?:${Array.from({ length: 90 }, (_, index) => `\\u{${(index + 256).toString(16)}}?`).join("")}-)+/`;
  for (const text of [
    "(".repeat(60_000) + ")+", "a/[/".repeat(15_000) + ")+", "/[/]".repeat(15_000) + ")+", "(a{9}){9}".repeat(6000),
    "= /" + "(".repeat(450) + "a+" + ")+b".repeat(180) + "/", "= /((((a{9}){9}){9}){9}b?)+/,".repeat(2000),
    `= ${wide},`.repeat(80), "RegExp('".repeat(7000) + ")+",
    "/* ".repeat(20_000) + "\u2028 )+",
  ]) found(text);
  assert.ok(performance.now() - start < 3000);
});

test("hostile Python lines are read quickly", () => {
  const start = performance.now();
  for (const text of [
    "re.compile('".repeat(4000) + ")+",
    "re.compile('a', ".repeat(2500) + ")+",
  ]) found(text, "app/validate.py");
  assert.ok(performance.now() - start < 3000);
});

test("Python string escapes and JavaScript identity escapes retain their language semantics", () => {
  const separatedDigits = String.raw`re.compile("(?:\d+d)*")`;
  assert.equal(found(separatedDigits, "app/validate.py"), 0);
  assert.equal(literal(String.raw`(\A+)+`), 1);
});
