import { test } from "node:test";
import assert from "node:assert/strict";
import { analyzeDiff } from "../src/engine.js";
import { ruleIds } from "../src/config.js";

const added = (path, text) => `diff --git a/${path} b/${path}\nnew file mode 100644\n--- /dev/null\n+++ b/${path}\n@@ -0,0 +1,${text.split("\n").length} @@\n${text.split("\n").map((line) => `+${line}`).join("\n")}`;
const findings = (path, text, options) => analyzeDiff(added(path, text), options).findings.filter((item) => item.rule === "unpinned-dependency");

test("package.json floating tags are flagged but exact versions and workspace references are not", () => {
  const report = findings("apps/web/package.json", [
    "{",
    '  "dependencies": {',
    '    "left-pad": "*",',
    '    "react": "18.2.0",',
    '    "@scope/tool": "latest",',
    '    "legacy-widget": "2.x",',
    '    "local-package": "workspace:*"',
    "  }",
    "}",
  ].join("\n"));
  assert.equal(report.length, 1);
  assert.equal(report[0].line, 3);
  assert.equal(report[0].severity, "medium");
  assert.match(report[0].action, /exact version|lockfile/i);
});

test("requirements files flag bare and ranged packages but accept exact pins and options", () => {
  const report = findings("requirements-prod.txt", [
    "# generated requirements",
    "requests",
    "flask>=3.0",
    "idna==3.7",
    "-r base.txt",
    "--index-url https://packages.example.test/simple",
  ].join("\n"));
  assert.equal(report.length, 1);
  assert.equal(report[0].line, 2);
  assert.equal(findings("requirements.txt", "requests==2.32.3\nidna===3.7").length, 0);
});

test("workflow install commands flag floating npm, pip and Go versions", () => {
  const cases = [
    ["pip", "      - run: pip install requests"],
    ["npm", "      - run: npm install left-pad@latest"],
    ["go", "      - run: go install example.com/tool@main"],
  ];
  for (const [ecosystem, line] of cases) {
    const report = findings(".github/workflows/ci.yml", line);
    assert.equal(report.length, 1, ecosystem);
    assert.match(report[0].title, new RegExp(ecosystem, "i"));
  }
});

test("workflow lockfile installs and exact Go versions are not flagged", () => {
  const report = findings(".github/workflows/ci.yml", [
    "      - run: pip install -r requirements.txt",
    "      - run: npm ci",
    "      - run: go install example.com/tool@v1.2.3",
  ].join("\n"));
  assert.equal(report.length, 0);
});

test("only added lines in supported files are inspected", () => {
  const patch = `diff --git a/requirements.txt b/requirements.txt\n--- a/requirements.txt\n+++ b/requirements.txt\n@@ -1 +1 @@\n-requests\n+requests==2.32.3`;
  assert.equal(analyzeDiff(patch).findings.filter((item) => item.rule === "unpinned-dependency").length, 0);
  assert.equal(findings("src/example.txt", "pip install requests").length, 0);
  assert.ok(ruleIds.includes("unpinned-dependency"));
});

test("the new rule supports severity overrides and can be disabled", () => {
  const patch = added("requirements.txt", "requests");
  assert.equal(analyzeDiff(patch, { rules: { "unpinned-dependency": "high" } }).findings[0].severity, "high");
  assert.ok(!analyzeDiff(patch, { rules: { "unpinned-dependency": "off" } }).findings.some((item) => item.rule === "unpinned-dependency"));
});

test("package metadata and scripts are not dependency declarations", () => {
  const text = '{\n  "scripts": {\n    "channel": "latest"\n  }\n}';
  assert.equal(findings("package.json", text).length, 0);
  assert.equal(findings("package.json", text.replace('"scripts"', '"dependencies"').replace('"channel"', '"npm"')).length, 1);
});

test("workflow descriptions, comments and quoted messages do not install packages", () => {
  const path = ".github/workflows/ci.yml";
  const text = [
    "  - name: npm install example",
    "    run: |",
    "      # pip install example",
    "      echo 'npm install example'",
    "      npm install example@1.2.3 && npm test",
  ].join("\n");
  assert.equal(findings(path, text).length, 0);
  assert.equal(findings(path, text + "\n      pip install example")[0].line, 6);
});

test("pip wildcard pins can float while exact pins with hashes stay fixed", () => {
  assert.equal(findings("requirements.txt", "flask==3.*").length, 1);
  assert.equal(findings("requirements.txt", "flask==3.0 --hash=sha256:" + "a".repeat(64)).length, 0);
});

test("npm distinguishes registry ranges from exact versions and local references", () => {
  for (const spec of ["^1.2.3", "~1.2.3", "1", "1.2", "1.2.3 || 2.0.0", "beta"]) {
    assert.equal(findings(".github/workflows/ci.yml", "  - run: npm install 'widget@" + spec + "'").length, 1, spec);
  }
  for (const spec of ["1.2.3", "v1.2.3", "1.2.3-rc.1+build", "workspace:*", "file:../widget"]) {
    assert.equal(findings(".github/workflows/ci.yml", "  - run: npm install widget@" + spec).length, 0, spec);
  }
});
