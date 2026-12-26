import { test } from "node:test";
import assert from "node:assert/strict";
import { analyzeDiff } from "../src/engine.js";

function todos(lines, config = {}, path = "src/app.js") {
  const diff = `diff --git a/${path} b/${path}
--- a/${path}
+++ b/${path}
@@ -1,2 +1,${lines.length + 1} @@
 // TODO: context
-// HACK: removed
${lines.map(line => "+" + line).join("\n")}`;
  return analyzeDiff(diff, config).findings.filter(f => f.rule === "untracked-todo");
}

test("only added comments without a ticket prompt a review, once per file", () => {
  for (const line of ["// TODO: revisit", "fn(); // FIXME: revisit", "# HACK: revisit",
    "/* TODO: revisit */", " * FIXME: revisit", "-- TODO: revisit", "<!-- TODO: revisit -->"]) {
    const findings = todos(["// TODO #123", line, "// TODO: another"]);
    assert.equal(findings.length, 1, line);
    assert.equal(findings[0].line, 3);
    assert.equal(findings[0].severity, "low");
    assert.doesNotMatch(JSON.stringify(findings), /revisit/);
  }
});

test("accepts references before or after markers and ignores strings and other words", () => {
  assert.deepEqual(todos([
    '/* note */ const label = "TODO";',
    "// TODO(#123) clean up", "# FIXME: PROJ-45", "/* HACK: org/repo#23 */", "// DEV-42 TODO",
    "const note = '// TODO';", 'print("# FIXME")', "const TODO = true;", "// HACKATHON",
  ]), []);
});

test("ignores ticket numbers outside the comment and supports disabling the rule", () => {
  assert.equal(todos(['/* TODO */ const ref = "#123";']).length, 1);
  assert.equal(todos(['const ref = "#123"; // TODO: remove']).length, 1);
  assert.deepEqual(todos(["// HACK"], { rules: { "untracked-todo": "off" } }), []);
  assert.deepEqual(todos(["# TODO"], {}, "README.md"), []);
});
