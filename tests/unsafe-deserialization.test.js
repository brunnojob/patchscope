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
  analyzeDiff(diff, options).findings.filter(({ rule }) => rule === "unsafe-deserialization");
const found = (line, path = "src/jobs.py", options) => findings(added(path, ["import os", line]), options);

test("pickle and YAML loads that can build objects are flagged on added Python lines", () => {
  for (const line of [
    "obj = pickle.loads(blob)",
    "with open(path, 'rb') as f: obj = pickle.load(f)",
    "obj = cPickle.loads (blob)",
    "data = yaml.load(stream)",
    "data = yaml.load(open(path))",
    "data = yaml.load(stream, Loader=yaml.Loader)",
    "data = yaml.load(stream, Loader=yaml.FullLoader)",
    "docs = list(yaml.load_all(stream, yaml.UnsafeLoader))",
    "data = yaml.unsafe_load(stream)",
    "data = yaml.full_load(stream)",
    "data = yaml.load(stream)  # SafeLoader is not needed here",
    "data = yaml.load('SafeLoader: 1')",
    "a, b = yaml.load(x, SafeLoader), yaml.load(y)",
  ]) {
    const result = found(line);
    assert.equal(result.length, 1, line);
    assert.equal(result[0].line, 2);
    assert.equal(result[0].severity, "medium");
    assert.match(result[0].action, /yaml\.safe_load\(\).*json\.loads\(\)/);
  }
});

test("safe loaders, other modules, comments and strings are not flagged", () => {
  for (const line of [
    "data = yaml.safe_load(stream)",
    "data = yaml.load(stream, Loader=yaml.SafeLoader)",
    "data = yaml.load(open(path), Loader=SafeLoader)",
    "data = yaml.load(stream, yaml.CSafeLoader)",
    "data = yaml.load(stream, Loader=UniqueKeySafeLoader)",
    "data = yaml.load(stream, Loader=yaml.BaseLoader)",
    "data = yaml.load(",
    "data = yaml.load(stream,",
    "data = json.loads(text)",
    "blob = pickle.dumps(obj)",
    "data = self.yaml.load(stream)",
    "data = my_pickle.loads(blob)",
    "# obj = pickle.loads(blob)",
    "ready = True  # replaces pickle.loads(blob)",
    'message = "Use pickle.loads(blob)"',
    "message = 'yaml.load(stream) is unsafe'",
    '"""Replaces yaml.load(stream)."""',
  ])
    assert.equal(found(line).length, 0, line);
});

test("ruamel.yaml instances named yaml are not flagged, but pickle in the same file is", () => {
  const lines = ["from ruamel.yaml import YAML", "yaml = YAML()", "data = yaml.load(stream)"];
  assert.equal(findings(added("src/jobs.py", lines)).length, 0);
  assert.equal(findings(added("src/jobs.py", [...lines, "obj = pickle.loads(blob)"]))[0].line, 4);
});

test("only added lines in Python source files count, once per file", () => {
  const line = "obj = pickle.loads(blob)";
  for (const path of ["src/jobs.js", "docs/jobs.py", "tests/test_jobs.py", "tests/fixtures/jobs.py", "notes.txt"])
    assert.equal(found(line, path).length, 0, path);
  const removed = `diff --git a/src/jobs.py b/src/jobs.py
--- a/src/jobs.py
+++ b/src/jobs.py
@@ -1,2 +1,2 @@
 data = yaml.load(stream)
-${line}
+obj = json.loads(blob)`;
  assert.equal(findings(removed).length, 0);
  assert.equal(findings(added("src/jobs.py", [line, line])).length, 1);
});

test("the rule can be configured and suppressed inline", () => {
  const line = "obj = pickle.loads(blob)";
  assert.equal(found(line, "src/jobs.py", { rules: { "unsafe-deserialization": "off" } }).length, 0);
  assert.equal(found(line, "src/jobs.py", { rules: { "unsafe-deserialization": "high" } })[0].severity, "high");
  const inline = `${line}  # patchscope-ignore unsafe-deserialization -- Written by this process`;
  assert.equal(found(inline, "src/jobs.py", { inlineSuppressions: ["unsafe-deserialization"] }).length, 0);
});

test("only the selected YAML loader and an actual ruamel binding affect the rule", () => {
  for (const context of ["# ruamel.yaml migration notes", "other = YAML()"]) {
    assert.equal(findings(added("src/tasks.py", [context, "data = yaml.load(stream)"])).length, 1);
  }
  assert.equal(found("data = yaml.load(read(SafeLoader), Loader=yaml.Loader)").length, 1);
  assert.equal(found("data = yaml.load(Loader=yaml.SafeLoader, stream=data)").length, 0);
  assert.equal(found("data = yaml.load(read(x, y), Loader=yaml.SafeLoader)").length, 0);
});
