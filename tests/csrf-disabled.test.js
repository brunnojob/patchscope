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
  analyzeDiff(diff, options).findings.filter(({ rule }) => rule === "csrf-disabled");
const found = (line, path, options) => findings(added(path, ["", line]), options).length;

test("disabled CSRF options and decorators across frameworks are medium findings", () => {
  for (const [path, line] of [
    ["src/server.ts", "app.use(session({ csrf: false }));"],
    ["src/server.js", 'const opts = { "csrf": false };'],
    ["src/server.ts", "const config = { csrfProtection: false };"],
    ["src/server.js", "export const auth = { enableCsrf: false };"],
    ["app/settings.py", "WTF_CSRF_ENABLED = False"],
    ["app/settings.py", 'app.config["WTF_CSRF_ENABLED"] = False'],
    ["app/settings.py", "WTF_CSRF_CHECK_DEFAULT = False"],
    ["app/views.py", "@csrf_exempt"],
    ["app/views.py", "@csrf.exempt"],
    ["app/urls.py", "path('hook/', csrf_exempt(webhook_view)),"],
    ["app/controllers/webhooks_controller.rb", "  skip_before_action :verify_authenticity_token"],
    ["app/controllers/webhooks_controller.rb", "  skip_before_filter :verify_authenticity_token"],
    ["src/SecurityConfig.java", "http.csrf().disable();"],
    ["src/SecurityConfig.java", "http.csrf(csrf -> csrf.disable());"],
    ["src/SecurityConfig.java", "http.csrf(AbstractHttpConfigurer::disable);"],
    ["src/SecurityConfig.kt", "http.csrf { it.disable() }"],
  ]) {
    const matches = findings(added(path, ["", line]));
    assert.equal(matches.length, 1, `${path}: ${line}`);
    assert.equal(matches[0].severity, "medium", `${path}: ${line}`);
    assert.equal(matches[0].line, 2, `${path}: ${line}`);
    assert.doesNotMatch(JSON.stringify(matches[0]), /webhook_view|AbstractHttpConfigurer/);
  }
});

test("removed protect_from_forgery and CsrfViewMiddleware are flagged unless replaced", () => {
  const removedRuby = [
    "diff --git a/app/controllers/application_controller.rb b/app/controllers/application_controller.rb",
    "--- a/app/controllers/application_controller.rb",
    "+++ b/app/controllers/application_controller.rb",
    "@@ -1,3 +1,2 @@",
    " class ApplicationController < ActionController::Base",
    "-  protect_from_forgery with: :exception",
    " end",
  ].join("\n");
  assert.equal(findings(removedRuby).length, 1);

  const replacedRuby = [
    "diff --git a/app/controllers/application_controller.rb b/app/controllers/application_controller.rb",
    "--- a/app/controllers/application_controller.rb",
    "+++ b/app/controllers/application_controller.rb",
    "@@ -1,3 +1,3 @@",
    " class ApplicationController < ActionController::Base",
    "-  protect_from_forgery",
    "+  protect_from_forgery with: :exception",
    " end",
  ].join("\n");
  assert.equal(findings(replacedRuby).length, 0);

  const removedDjango = [
    "diff --git a/app/settings.py b/app/settings.py",
    "--- a/app/settings.py",
    "+++ b/app/settings.py",
    "@@ -1,3 +1,2 @@",
    " MIDDLEWARE = [",
    "-    'django.middleware.csrf.CsrfViewMiddleware',",
    " ]",
  ].join("\n");
  assert.equal(findings(removedDjango).length, 1);
});

test("enabled CSRF settings, comments, strings, tests and docs are not flagged", () => {
  for (const [path, line] of [
    ["src/server.ts", "app.use(session({ csrf: true }));"],
    ["src/server.js", "// csrf: false"],
    ["src/server.js", 'const note = "csrf: false";'],
    ["app/settings.py", "WTF_CSRF_ENABLED = True"],
    ["app/views.py", "# @csrf_exempt"],
    ["app/views.py", 'log("WTF_CSRF_ENABLED = False")'],
    ["app/controllers/app_controller.rb", "# skip_before_action :verify_authenticity_token"],
    ["src/SecurityConfig.java", "http.csrf(Customizer.withDefaults());"],
    ["src/SecurityConfig.java", "// http.csrf().disable();"],
    ["src/SecurityConfig.java", 'String doc = "http.csrf().disable()";'],
    ["tests/server.test.js", "app.use(session({ csrf: false }));"],
    ["docs/example.py", "@csrf_exempt"],
    ["fixtures/settings.py", "WTF_CSRF_ENABLED = False"],
    ["README.md", "csrf: false"],
  ]) assert.equal(found(line, path), 0, `${path}: ${line}`);
});

test("the rule reports once per file, can be configured, and reads long lines quickly", () => {
  const line = "app.use(session({ csrf: false }));";
  assert.equal(findings(added("src/server.js", [line, line])).length, 1);
  assert.equal(found(line, "src/server.js", { rules: { "csrf-disabled": "off" } }), 0);
  assert.equal(findings(added("src/server.js", [line]), { rules: { "csrf-disabled": "high" } })[0].severity, "high");

  const start = performance.now();
  for (const [path, text] of [
    ["src/server.js", "csrf: true, ".repeat(4000)],
    ["app/views.py", "csrf_token = ".repeat(4000)],
    ["src/Security.java", ".csrf( ".repeat(4000)],
  ]) found(text, path);
  assert.ok(performance.now() - start < 3000);
});
