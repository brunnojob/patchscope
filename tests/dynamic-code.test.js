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
@@ -1,3 +1,3 @@
${hunk.join("\n")}`;
const dynamic = (diff) => analyzeDiff(diff).findings.filter((finding) => finding.rule === "dynamic-code");
const flagged = (line, path = "src/app.js") => dynamic(added(path, ["const a = 1;", line]));

test("new Function, shell: true and interpolated exec are flagged on added JS and TS lines", () => {
  for (const extension of ["js", "mjs", "cjs", "ts", "mts", "cts", "tsx", "jsx"]) {
    for (const line of [
      'const f = new Function("a", body);',
      "const f = new  Function ('a', body)",
      "spawn(cmd, { shell: true });",
      "execFile(cmd, args, {shell:true})",
      "exec(`ls ${dir}`);",
      "execSync(`printf ${label}`);",
      "cp.exec( `printf ${label}`, cb)",
      "/* review options */ spawn(tool, { 'shell': true });",
      "const out = eval(x);",
    ]) {
      const findings = flagged(line, `src/app.${extension}`);
      assert.equal(findings.length, 1, `${extension}: ${line}`);
      assert.equal(findings[0].line, 2);
      assert.equal(findings[0].severity, "medium");
    }
  }
  assert.equal(dynamic(modified("src/a.js", [" a", "-b", "+spawn(c, { shell: true })"])).length, 1);
});

test("comments, shell: false, plain Function names and non-interpolated templates are not newly flagged", () => {
  for (const line of [
    '// new Function("a", body)',
    "  /* spawn(cmd, { shell: true }) */",
    " * exec(`ls ${dir}`)",
    "spawn(cmd, { shell: false });",
    "const f = functionName(1);",
    "const g = makeFunction(1);",
    "const h = Function.prototype.call;",
    "execSync(`ls -la`);",
    "const a = { shell: trueish };",
    "const ready = true; // shell: true",
    "const ready = true; /* eval(value) */",
    'const description = "Uses new Function(code)";',
    'const description = "The shell: true setting";',
    'const description = "Use exec(value)";',
    "execSync(`printf \\${label}`);",
  ])
    assert.equal(flagged(line).length, 0, line);
});

test("base behavior is kept: literal exec( and RegExp exec( are still flagged, execSync with a literal is not", () => {
  assert.equal(flagged('exec("ls");').length, 1);
  assert.equal(flagged("const m = /a/.exec(text);").length, 1);
  assert.equal(flagged("const m = RegExp.prototype.exec.call(r, s);").length, 0);
  assert.equal(flagged('execSync("ls");').length, 0);
});

test("test files and test paths are ignored", () => {
  for (const path of ["tests/run.js", "src/app.test.js", "src/__tests__/a.ts"])
    for (const line of ["new Function(body)", "spawn(c, { shell: true })", "exec(`ls ${d}`)", "eval(x)"])
      assert.equal(flagged(line, path).length, 0, `${path}: ${line}`);
});

test("new patterns are limited to JavaScript and TypeScript files", () => {
  assert.equal(flagged("spawn(cmd, { shell: true })", "src/app.py").length, 0);
  assert.equal(flagged("exec(`ls ${dir}`)", "src/app.rb").length, 1, "eval/exec base rule still applies to any file");
});

test("dynamic execution examples are ignored in docs and fixtures", () => {
  for (const path of ["fixtures/a.js", "docs/x.js", "GUIDE.md"])
    for (const line of ["new Function(x)", "spawn(c, { shell: true })", "eval(value)", "exec(command)"])
      assert.equal(flagged(line, path).length, 0, `${path}: ${line}`);
});

test("setTimeout and setInterval with a string or template argument are flagged (#232)", () => {
  for (const extension of ["js", "ts", "tsx"])
    for (const line of [
      'setTimeout("refresh()", 1000);',
      "setInterval('tick()', 50);",
      "window.setTimeout(`render(${id})`, 0);",
      'globalThis.setInterval("poll(" + id + ")", 10);',
      "const t = setTimeout( 'save()' );",
    ]) {
      const findings = flagged(line, `src/app.${extension}`);
      assert.equal(findings.length, 1, `${extension}: ${line}`);
      assert.equal(findings[0].line, 2);
      assert.equal(findings[0].severity, "medium");
    }
});

test("timers with a function argument, comments, quoted examples and other methods are not flagged (#232)", () => {
  for (const line of [
    "setTimeout(() => refresh(), 1000);",
    "setInterval(tick, 50);",
    "setTimeout(function () { save(); }, 0);",
    "const id = setTimeout(handler, delay, 'arg');",
    '// setTimeout("refresh()", 1000)',
    'const note = "never call setTimeout(\'code\')";',
    "clock.setTimeout('label', 10);",
    "resetTimeout('x');",
  ])
    assert.equal(flagged(line).length, 0, line);
  for (const path of ["tests/timer.js", "docs/timer.js", "fixtures/timer.js"])
    assert.equal(flagged('setTimeout("refresh()", 1000);', path).length, 0, path);
});
