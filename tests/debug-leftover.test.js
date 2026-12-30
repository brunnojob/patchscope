import { test } from "node:test";
import assert from "node:assert/strict";
import { analyzeDiff } from "../src/engine.js";
import { ruleIds } from "../src/config.js";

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
const leftovers = (diff) => analyzeDiff(diff).findings.filter((finding) => finding.rule === "debug-leftover");

test("debugger and console.log on added lines are low-severity findings in JavaScript and TypeScript files", () => {
  for (const extension of ["js", "mjs", "cjs", "ts", "tsx", "jsx"]) {
    for (const line of ["  debugger;", "  console.log(user);", "console.log (user)", "debugger", "debugger // remove me", "if (x) { debugger }"]) {
      const findings = leftovers(added(`src/app.${extension}`, ["const a = 1;", line]));
      assert.equal(findings.length, 1, `${extension}: ${line}`);
      assert.equal(findings[0].line, 2);
      assert.equal(findings[0].severity, "low");
      assert.match(findings[0].action, /Remove/);
    }
  }
});

test("pure comment lines are not flagged", () => {
  assert.deepEqual(leftovers(added("src/app.js", ["// console.log(x)"])), []);
});

test("removed and context lines are not flagged", () => {
  const diff = modified("src/app.js", [
    " debugger;",
    "-console.log(a);",
    "+const b = 2;",
    " console.log(c);",
  ]);
  assert.deepEqual(leftovers(diff), []);
});

test("other file types, tests, and bin output files are ignored", () => {
  const paths = [
    "tools/run.py", "README.md", "src/app.json", "src/debuggerless.sh",
    "tests/app.js", "src/app.test.js", "src/app.spec.ts", "src/__tests__/app.js", "bin/cli.js", "packages/x/bin/cli.mjs",
  ];
  for (const path of paths) assert.deepEqual(leftovers(added(path, ["debugger;", "console.log(1);"])), [], path);
});

test("similar identifiers are not flagged", () => {
  const lines = ["const debuggerEnabled = true;", "logger.console.log2(x);", "myconsole.log(x);", "console.error(x);"];
  assert.deepEqual(leftovers(added("src/app.js", lines)), []);
});

test("the rule id is registered", () => {
  assert.ok(ruleIds.includes("debug-leftover"));
});

test("added Python and Ruby breakpoints are low-severity debug leftovers", () => {
  for (const [path, lines] of [
    ["app.py", ["    pdb.set_trace()", "if debug: breakpoint()", "import pdb; pdb.set_trace( )"]],
    ["app.rb", ["  binding.pry", "binding.pry if debug", "binding.pry()"]],
  ]) {
    for (const line of lines) {
      const findings = leftovers(added(path, ["# setup", line]));
      assert.equal(findings.length, 1, line);
      assert.equal(findings[0].line, 2);
      assert.equal(findings[0].severity, "low");
    }
  }
});

test("debug calls ignore comments, strings, similar names and unrelated files", () => {
  for (const [path, lines] of [
    ["app.py", ["# breakpoint()", "pass  # pdb.set_trace()", "print('breakpoint()')", "def breakpoint():", "obj.breakpoint()", "mypdb.set_trace()", "binding.pry"]],
    ["app.rb", ["# binding.pry", "puts \"binding.pry\"", "other.binding.pry", "binding.prying", "breakpoint()"]],
    ["test_app.py", ["breakpoint()"]],
    ["app_spec.rb", ["binding.pry"]],
    ["bin/app.rb", ["binding.pry"]],
    ["app.js", ["breakpoint()", "binding.pry"]],
  ]) assert.deepEqual(leftovers(added(path, lines)), [], path);
});
