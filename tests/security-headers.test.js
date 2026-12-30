import { test } from "node:test";
import assert from "node:assert/strict";
import { analyzeDiff } from "../src/engine.js";

const patch = (path, lines) => `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -1,20 +1,20 @@\n${lines.join("\n")}`;
const find = (diff, options) => analyzeDiff(diff, options).findings.filter(({ rule }) => rule === "security-headers");
const added = (line, path = "src/server.js") => find(patch(path, [" const app = express();", `+${line}`]));

test("an added option that turns off a header is a medium finding on its line", () => {
  for (const line of [
    "app.use(helmet({ contentSecurityPolicy: false }));", "  contentSecurityPolicy: false, // breaks the widget",
    "app.use(helmet({ frameguard: false, xssFilter: false }));", "  xFrameOptions : false,", "  hsts: false,",
    "  strictTransportSecurity: false,", "  noSniff: false,", "  xContentTypeOptions: false",
  ]) {
    const [finding, ...rest] = added(line);
    assert.deepEqual(rest, [], line);
    assert.equal(finding?.title, "A security header is turned off", line);
    assert.equal(finding.severity, "medium");
    assert.equal(finding.line, 2);
  }
});

test("other options, comments, strings, tests, docs and other languages are not findings", () => {
  for (const line of [
    "app.use(helmet());", "app.use(helmet({ contentSecurityPolicy: { directives } }));", "  contentSecurityPolicy: isProduction,",
    "  hidePoweredBy: false,", "  myhsts: false,", "  contentSecurityPolicy: falsey,",
    "// contentSecurityPolicy: false", "  /* frameguard: false */", "log(\"contentSecurityPolicy: false\");",
  ]) assert.deepEqual(added(line), [], line);
  for (const path of ["tests/server.js", "docs/server.js", "fixtures/server.js", "config.yaml", "README.md"])
    assert.deepEqual(added("  contentSecurityPolicy: false,", path), [], path);
});

test("removed Helmet middleware is a finding on the old line", () => {
  for (const line of ["app.use(helmet());", "app.use(helmet({", "await fastify.register(helmet, { global: true });", "app.register(fastifyHelmet);"]) {
    const [finding] = find(patch("src/server.js", [" const app = express();", `-${line}`, " app.listen(3000);"]));
    assert.equal(finding?.title, "Helmet middleware was removed", line);
    assert.equal(finding.line, 2);
  }
});

test("a changed, moved or duplicate Helmet call is not a removal", () => {
  assert.deepEqual(find(patch("src/server.js", ["-app.use(helmet());", "+app.use(helmet({ hidePoweredBy: true }));"])), []);
  assert.deepEqual(find(patch("src/server.js", [" app.use(helmet());", "-app.use(helmet());"])), []);
  assert.deepEqual(find([patch("src/server.js", ["-app.use(helmet());"]), patch("src/app.js", ["+app.use(helmet());"])].join("\n")), []);
  assert.deepEqual(find(patch("src/server.js", ["-// app.use(helmet());", "-const text = 'helmet()';", "-import helmet from 'helmet';"])), []);
  assert.deepEqual(find("diff --git a/src/server.js b/src/server.js\ndeleted file mode 100644\n--- a/src/server.js\n+++ /dev/null\n@@ -1 +0,0 @@\n-app.use(helmet());"), []);
});

test("a call added only in a test does not hide the removal, and the rule can be turned off", () => {
  const removed = patch("src/server.js", ["-app.use(helmet());"]);
  assert.equal(find([removed, patch("tests/server.test.js", ["+app.use(helmet());"])].join("\n")).length, 1);
  assert.deepEqual(find(removed, { rules: { "security-headers": "off" } }), []);
});
