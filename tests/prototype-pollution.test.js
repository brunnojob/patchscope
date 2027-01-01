import { test } from "node:test";
import assert from "node:assert/strict";
import { analyzeDiff } from "../src/engine.js";

const diffOf = (path, lines) => `diff --git a/${path} b/${path}
--- a/${path}
+++ b/${path}
@@ -1,1 +1,${lines.length} @@
${lines.join("\n")}`;
const found = (line, path = "src/app.js", options) =>
  analyzeDiff(diffOf(path, [`+${line}`]), options).findings.filter(({ rule }) => rule === "prototype-pollution");

test("writes to __proto__ and constructor.prototype are flagged on added JS and TS lines", () => {
  for (const extension of ["js", "mjs", "cjs", "ts", "tsx", "jsx"])
    for (const line of [
      "target.__proto__ = source;",
      "target.__proto__.isAdmin = true;",
      'target["__proto__"].polluted = 1;',
      "obj.constructor.prototype.polluted = value;",
      "this.constructor.prototype[key] = value;",
      "const next = Object.assign({}, req.body);",
      "Object.assign({}, req.query, { page: 1 });",
      "const merged = _.merge({}, req.body);",
      "deepmerge(settings, request.body)",
      "return mergeDeep(target, req.params);",
      "mergeWith(target, req.body, fn);",
      "defaultsDeep(opts, req.query);",
      "deepExtend({}, req.params);",
      "lodash.merge(a, req.body);",
      "Object.assign({}, req.body.user);",
      "Object.assign(target, req.body);",
      "Object.assign(user, req.query, { updated: true });",
      "Object.assign(this.config, request.body.settings);",
      "Object.assign(target, ctx.request.body);",
      "_.merge(target, ctx.query);",
      "_.set(target, req.body.path, req.body.value);",
      "lodash.setWith(target, req.query.key, value, Object);",
    ]) {
      const findings = found(line, `src/app.${extension}`);
      assert.equal(findings.length, 1, `${extension}: ${line}`);
      assert.equal(findings[0].severity, "medium");
      assert.equal(findings[0].line, 1);
    }
});

test("comments, strings, constants, reads, literals and other files are not flagged", () => {
  for (const line of [
    "// target.__proto__ = source;",
    " * Object.assign({}, req.body)",
    'const text = "obj.__proto__ = x";',
    "const ok = Object.assign({}, defaults);",
    "const ok = Object.assign({}, defaults, { id: 1 });",
    "const copy = { ...req.body };",
    "const ok = _.merge({}, defaults, config);",
    "const proto = obj.__proto__;",
    "if (obj.__proto__ === Base.prototype) run();",
    "const bare = { __proto__: null };",
    "Child.prototype.constructor = Child;",
    "if (a.constructor.prototype == b) run();",
    "const ok = Object.assign({}, requestDefaults);",
    "const merged = merge(a, b); // req.body",
    "x.__proto__ += 1;",
    "if (x.__proto__.y == 1) run();",
    "Object.assign({}, defaults, { id: req.params.id });",
    "_.merge({}, defaults, { name: req.body.name });",
    "Object.assign(Object.create(null), req.body);",
    "Object.assign(target, defaults);",
    '_.set(target, "profile.name", req.body.name);',
    'lodash.setWith(target, "safe.key", req.query.val, Object);',
  ])
    assert.equal(found(line).length, 0, line);
  for (const path of ["README.md", "docs/guide.js", "src/__fixtures__/a.js", "fixtures/a.js", "tests/a.test.js", "src/app.py"])
    assert.equal(found("target.__proto__ = source;", path).length, 0, path);
});

test("removed and unchanged lines are not flagged, and the rule can be turned off", () => {
  const diff = diffOf("src/app.js", ["-target.__proto__ = source;", " other.__proto__ = source;", "+ok();"]);
  assert.equal(analyzeDiff(diff).findings.filter(({ rule }) => rule === "prototype-pollution").length, 0);
  assert.equal(found("target.__proto__ = source;", "src/app.js", { rules: { "prototype-pollution": "off" } }).length, 0);
  assert.equal(found("target.__proto__ = source;", "src/app.js", { rules: { "prototype-pollution": "high" } })[0].severity, "high");
});

test("long lines are read in linear time", () => {
  const start = performance.now();
  for (const text of [
    "Object.assign(target, ".repeat(2500) + "defaults);",
    "_.merge(a, ".repeat(4000) + "b);",
  ]) found(text);
  assert.ok(performance.now() - start < 3000);
});
