import { test } from "node:test";
import assert from "node:assert/strict";
import { analyzeDiff, toMarkdown } from "../src/engine.js";
import { toSarif } from "../src/sarif.js";
import { ruleIds } from "../src/config.js";

const added = (path, text) =>
  `diff --git a/${path} b/${path}\nnew file mode 100644\n--- /dev/null\n+++ b/${path}\n@@ -0,0 +1,${text.split("\n").length} @@\n${text.split("\n").map((line) => `+${line}`).join("\n")}`;
const changed = (path, before, after) =>
  [
    `diff --git a/${path} b/${path}`,
    `--- a/${path}`,
    `+++ b/${path}`,
    `@@ -1,${before.length} +1,${after.length} @@`,
    ...before.map((line) => `-${line}`),
    ...after.map((line) => `+${line}`),
  ].join("\n");
const findings = (patch, options) => analyzeDiff(patch, options).findings.filter(({ rule }) => rule === "graphql-debug");

test("Dockerfile ENV instructions detect enabled GraphQL flags", () => {
  for (const text of [
    "ENV GRAPHIQL=true",
    'ENV GRAPHQL_ENABLE_INTROSPECTION "true"',
    "ENV OTHER_SETTING=value GRAPHIQL=true",
  ]) {
    const report = findings(added("Dockerfile", text));
    assert.equal(report.length, 1, text);
    assert.equal(report[0].severity, "medium", text);
  }
  for (const text of [
    "ENV GRAPHIQL=false",
    'ENV GRAPHIQL="trueish"',
    "ENV OTHER_SETTING=true",
    "# ENV GRAPHIQL=true",
  ]) assert.equal(findings(added("Dockerfile", text)).length, 0, text);
});

test("Python inline comments and strings containing GraphQL examples stay quiet", () => {
  for (const text of [
    "opts = None  # old config { graphiql: true }",
    "example = 'old config { enable_introspection: true }'",
    "# old config { playground: true }",
  ]) assert.equal(findings(added("settings.py", text)).length, 0, text);
});

test("production paths flag added introspection, Playground and GraphiQL settings", () => {
  const cases = [
    ["config/production.yml", "graphql:\n  introspection: true", 2],
    ["config/prod.json", '{\n  "playground": true\n}', 2],
    [".env.production", "GRAPHIQL=true", 1],
  ];
  for (const [path, text, line] of cases) {
    const report = findings(added(path, text));
    assert.equal(report.length, 1, path);
    assert.equal(report[0].line, line, path);
    assert.equal(report[0].severity, "medium", path);
    assert.match(report[0].action, /authentication|network restrictions/i);
  }
});

test("dotenv assignments enable the rule only for supported GraphQL flags", () => {
  for (const text of [
    "GRAPHIQL=true",
    "ENABLE_INTROSPECTION=true",
    'export GRAPHQL_PLAYGROUND = "true" # intentionally enabled',
  ]) {
    const report = findings(added(".env.production", text));
    assert.equal(report.length, 1, text);
    assert.equal(report[0].severity, "medium", text);
  }
  for (const text of [
    "GRAPHIQL=false",
    "GRAPHIQL= trueish",
    "# GRAPHIQL=true",
    "OTHER_SETTING=true",
  ]) assert.equal(findings(added(".env.production", text)).length, 0, text);
});

test("Compose environment entries detect enabled GraphQL flags", () => {
  for (const text of ["      - GRAPHIQL=true", '      - GRAPHQL_ENABLE_INTROSPECTION="true"']) {
    const report = findings(added("compose.production.yml", `environment:\n${text}`));
    assert.equal(report.length, 1, text);
    assert.equal(report[0].severity, "medium", text);
  }
  assert.equal(findings(added("compose.production.yml", "environment:\n      - GRAPHIQL=false")).length, 0);
});

test("Compose environment maps detect quoted GraphQL flags", () => {
  for (const text of ['  GRAPHIQL: "true"', "  GRAPHQL_ENABLE_INTROSPECTION: 'true'"]) {
    const report = findings(added("compose.production.yml", `environment:\n${text}`));
    assert.equal(report.length, 1, text);
    assert.equal(report[0].severity, "medium", text);
  }
  assert.equal(findings(added("compose.production.yml", 'environment:\n  GRAPHIQL: "false"')).length, 0);
});

test("inline Compose flow maps detect only explicitly enabled GraphQL flags", () => {
  for (const text of [
    'environment: { GRAPHIQL: "true" }',
    'environment: { OTHER_SETTING: "true", GRAPHQL_ENABLE_INTROSPECTION: true }',
    'env: { "GRAPHQL_PLAYGROUND": \'true\' }',
  ]) {
    const report = findings(added("compose.production.yml", text));
    assert.equal(report.length, 1, text);
    assert.equal(report[0].severity, "medium", text);
  }
  for (const text of [
    'environment: { GRAPHIQL: "false" }',
    'environment: { GRAPHIQL: "trueish" }',
    'environment: { OTHER_SETTING: "true" }',
  ]) assert.equal(findings(added("compose.production.yml", text)).length, 0, text);
});

test("Compose inline flow sequences and quoted block scalars detect enabled flags", () => {
  for (const text of [
    "environment: [GRAPHIQL=true]",
    'environment: ["GRAPHIQL=true"]',
    'environment:\n  - "GRAPHIQL=true"',
  ]) {
    const report = findings(added("compose.production.yml", text));
    assert.equal(report.length, 1, text);
    assert.equal(report[0].severity, "medium", text);
  }
  for (const text of [
    "environment: [GRAPHIQL=false]",
    'environment: ["OTHER_SETTING=true"]',
  ]) assert.equal(findings(added("compose.production.yml", text)).length, 0, text);
});

test("YAML hunk headings preserve omitted environment context for quoted flag mappings", () => {
  const report = findings([
    "diff --git a/deployment.yaml b/deployment.yaml",
    "--- a/deployment.yaml",
    "+++ b/deployment.yaml",
    "@@ -12,1 +12,2 @@ env:",
    "   OTHER_SETTING: false",
    '+  GRAPHIQL: "true"',
  ].join("\n"));
  assert.equal(report.length, 1);
  assert.equal(report[0].line, 13);

  for (const value of ["false", '"false"', '"trueish"']) {
    const patch = [
      "diff --git a/deployment.yaml b/deployment.yaml",
      "--- a/deployment.yaml",
      "+++ b/deployment.yaml",
      "@@ -12,1 +12,2 @@ env:",
      "   OTHER_SETTING: false",
      "+" + "  GRAPHIQL: " + value,
    ].join("\n");
    assert.equal(findings(patch).length, 0, value);
  }
});

test("Kubernetes env name/value pairs are found when the env opener is outside the hunk", () => {
  for (const lines of [
    ["       - name: GRAPHIQL", '+        value: "true"'],
    ['       - value: "true"', "+        name: GRAPHIQL"],
  ]) {
    const patch = [
      "diff --git a/deployment.yaml b/deployment.yaml",
      "--- a/deployment.yaml",
      "+++ b/deployment.yaml",
      "@@ -20,2 +20,3 @@ env:",
      lines[0],
      lines[1],
    ].join("\n");
    const report = findings(patch);
    assert.equal(report.length, 1, lines.join(" / "));
    assert.equal(report[0].severity, "medium");
  }
});

test("Kubernetes ConfigMap data detects quoted GraphQL environment flags", () => {
  const report = findings(added("k8s/graphql-config.yaml", [
    "apiVersion: v1",
    "kind: ConfigMap",
    "metadata:",
    "  name: graphql-config",
    "data:",
    '  GRAPHIQL: "true"',
  ].join("\n")));
  assert.equal(report.length, 1);
  assert.equal(report[0].line, 6);
  assert.equal(report[0].severity, "medium");

  for (const text of [
    [
      "apiVersion: v1", "kind: ConfigMap", "metadata:", "  name: graphql-config",
      "data:", '  GRAPHIQL: "false"',
    ].join("\n"),
    [
      "apiVersion: v1", "kind: Deployment", "metadata:", "  name: app",
      "data:", '  GRAPHIQL: "true"',
    ].join("\n"),
    [
      "apiVersion: v1", "kind: ConfigMap", "metadata:", "  name: graphql-config",
      "data:", '  OTHER_SETTING: "true"',
    ].join("\n"),
  ]) assert.equal(findings(added("k8s/graphql-config.yaml", text)).length, 0, text);
});

test("Kubernetes name/value environment pairs are detected in either field order", () => {
  const valueFirst = [
    "diff --git a/deployment.yaml b/deployment.yaml",
    "--- a/deployment.yaml",
    "+++ b/deployment.yaml",
    "@@ -1,3 +1,4 @@",
    " env:",
    '+  - value: "true"',
    '+    name: GRAPHIQL',
  ].join("\n");
  const nameFirst = [
    "diff --git a/deployment.yaml b/deployment.yaml",
    "--- a/deployment.yaml",
    "+++ b/deployment.yaml",
    "@@ -1,3 +1,4 @@",
    " env:",
    '+  - name: GRAPHIQL',
    '+    value: "true"',
  ].join("\n");
  assert.equal(findings(valueFirst).length, 1);
  assert.equal(findings(nameFirst).length, 1);
});

test("Kubernetes name/value environment pairs are detected when either line changes", () => {
  const fromExistingName = [
    "diff --git a/deployment.yaml b/deployment.yaml",
    "--- a/deployment.yaml",
    "+++ b/deployment.yaml",
    "@@ -1,2 +1,3 @@",
    " env:",
    "   - name: GRAPHIQL",
    '+      value: "true"',
  ].join("\n");
  const fromExistingValue = [
    "diff --git a/deployment.yaml b/deployment.yaml",
    "--- a/deployment.yaml",
    "+++ b/deployment.yaml",
    "@@ -1,2 +1,3 @@",
    " env:",
    "+   - name: GRAPHIQL",
    '       value: "true"',
  ].join("\n");
  assert.equal(findings(fromExistingName).length, 1);
  assert.equal(findings(fromExistingName)[0].line, 3);
  assert.equal(findings(fromExistingName)[0].severity, "medium");
  assert.equal(findings(fromExistingValue).length, 1);
  assert.equal(findings(fromExistingValue)[0].line, 2);
});

test("unrelated Kubernetes environment variables and unchanged pairs stay quiet", () => {
  const unrelated = [
    "diff --git a/deployment.yaml b/deployment.yaml",
    "--- a/deployment.yaml",
    "+++ b/deployment.yaml",
    "@@ -1,3 +1,4 @@",
    " env:",
    "   - name: OTHER_SETTING",
    '     value: "true"',
    "+  - name: GRAPHIQL",
  ].join("\n");
  assert.equal(findings(unrelated).length, 0);
  assert.equal(findings(added("deployment.yaml", [
    "name: GRAPHIQL",
    'value: "true"',
  ].join("\n"))).length, 0);
});

test("Graphene-Django GraphQLView.as_view enables GraphiQL through Python keyword arguments", () => {
  const report = findings(added("app/graphql/views.py", "urlpatterns = GraphQLView.as_view(graphiql=True)"));
  assert.equal(report.length, 1);
  assert.equal(report[0].severity, "low");
  assert.equal(findings(added("app/graphql/views.py", "urlpatterns = GraphQLView.as_view(graphiql=False)")).length, 0);
  assert.equal(findings(added("app/graphql/views.py", "other_view.as_view(graphiql=True)")).length, 0);
});

test("Graphene-Django GraphQLView.as_view detects multiline GraphiQL arguments", () => {
  const patch = added("app/graphql/views.py", [
    "urlpatterns = GraphQLView.as_view(",
    "    schema=schema,",
    "    graphiql=True,",
    ")",
  ].join("\n"));
  const report = findings(patch);
  assert.equal(report.length, 1);
  assert.equal(report[0].line, 3);
  assert.equal(report[0].severity, "low");

  const contextCall = [
    "diff --git a/app/graphql/views.py b/app/graphql/views.py",
    "--- a/app/graphql/views.py",
    "+++ b/app/graphql/views.py",
    "@@ -1,4 +1,4 @@",
    " urlpatterns = GraphQLView.as_view(",
    "     schema=schema,",
    "-    graphiql=False,",
    "+    graphiql=True,",
    " )",
  ].join("\n");
  const contextReport = findings(contextCall);
  assert.equal(contextReport.length, 1);
  assert.equal(contextReport[0].line, 3);

  assert.equal(findings(added("app/graphql/views.py", [
    "urlpatterns = GraphQLView.as_view(",
    "    graphiql=False,",
    ")",
  ].join("\n"))).length, 0);
  assert.equal(findings(added("app/graphql/views.py", [
    "urlpatterns = other_view.as_view(",
    "    graphiql=True,",
    ")",
  ].join("\n"))).length, 0);
});

test("other non-development source settings are reported at low severity", () => {
  for (const text of [
    "const options = { introspection: true };",
    'const options = { "graphiql": true };',
    "graphql: { enableIntrospection: true },",
    "graphql: { enable_introspection: true },",
  ]) {
    const report = findings(added("src/server.js", text));
    assert.equal(report.length, 1, text);
    assert.equal(report[0].severity, "low", text);
  }
});

test("false settings, comments, tests, docs, examples and development-only paths stay quiet", () => {
  const cases = [
    ["config/production.yml", "introspection: false"],
    ["config/production.yml", "playground: false"],
    ["config/production.yml", "graphiql: false"],
    ["config/production.yml", "# introspection: true"],
    ["src/server.js", "// playground: true"],
    ["tests/graphql.yml", "introspection: true"],
    ["test/graphql.yml", "playground: true"],
    ["docs/production.md", "graphiql: true"],
    ["examples/graphql.yml", "introspection: true"],
    ["config/development.yml", "introspection: true"],
    ["config/dev.yml", "playground: true"],
    ["config/local.json", '{"graphiql": true}'],
    ["src/dev/graphql.js", "introspection: true"],
    ["src/debug/graphql.js", "playground: true"],
  ];
  for (const [path, text] of cases) assert.equal(findings(added(path, text)).length, 0, `${path}: ${text}`);
});

test("only added lines trigger and the rule supports overrides and off", () => {
  const patch = changed("config/production.yml", ["introspection: true"], ["introspection: false"]);
  assert.equal(findings(patch).length, 0);
  const enabled = added("config/production.yml", "introspection: true");
  assert.equal(findings(enabled, { rules: { "graphql-debug": "high" } })[0].severity, "high");
  assert.equal(findings(enabled, { rules: { "graphql-debug": "off" } }).length, 0);
  assert.ok(ruleIds.includes("graphql-debug"));
});

test("findings reach Markdown and SARIF without exposing configuration values", () => {
  const report = analyzeDiff(added("config/production.yml", "introspection: true"));
  assert.match(toMarkdown(report), /GraphQL introspection or browser IDE is enabled/);
  assert.equal(toSarif(report).runs[0].results[0].ruleId, "graphql-debug");
});

test("comments, example strings and conditional values do not explicitly enable GraphQL", () => {
  for (const text of [
    'const info = "{ introspection: true }";',
    'const opts = {}; // { playground: true }',
    'const opts = { graphiql: true && isDevelopment };',
  ]) assert.equal(findings(added("src/server.js", text)).length, 0, text);
  assert.equal(findings(added("server/views.py", 'example = "GraphQLView.as_view(graphiql=True)"')).length, 0);
  assert.equal(findings(added("config/prod.yml", 'playground: true-ish')).length, 0);
  assert.equal(findings(added("src/server.js", 'const opts = { "introspection": true }; // enabled')).length, 1);
});

test("quoted deployment keys accept explicit true values", () => {
  for (const [value, count] of [["true", 1], ["false", 0]]) {
    assert.equal(findings(added("compose.yml", 'environment:\n  "GRAPHIQL": "' + value + '"')).length, count);
  }
});

test("a hunk heading can identify a GraphQLView call outside the visible body", () => {
  const patch = [
    "diff --git a/app/views.py b/app/views.py", "--- a/app/views.py", "+++ b/app/views.py",
    "@@ -15,2 +15,2 @@ view = GraphQLView.as_view(", "-    graphiql=False,", "+    graphiql=True,", " )",
  ].join("\n");
  assert.equal(findings(patch)[0].line, 15);
  assert.equal(findings(patch.replace("GraphQLView", "OtherView")).length, 0);
});
