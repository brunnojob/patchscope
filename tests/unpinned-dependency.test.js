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

test("shell output redirections are not treated as package arguments", () => {
  for (const command of [
    "npm install foo@1.2.3 > log",
    "npm install foo@1.2.3 >> log",
    "npm install foo@1.2.3 2> errors.log",
    "npm install foo@1.2.3 2>&1",
    "npm install foo@1.2.3 &> combined.log",
    "npm install foo@1.2.3 < packages.txt",
  ]) assert.equal(findings(".github/workflows/ci.yml", "  - run: " + command).length, 0, command);
  assert.equal(findings(".github/workflows/ci.yml", "  - run: npm install foo > log").length, 1);
});

test("editable VCS requirements distinguish moving refs from commit pins", () => {
  for (const line of [
    "-e git+https://github.com/example/demo.git@main#egg=demo",
    "--editable git+https://github.com/example/demo.git@main#egg=demo",
    "--editable=git+https://github.com/example/demo.git#egg=demo",
  ]) assert.equal(findings("requirements.txt", line).length, 1, line);
  assert.equal(findings("requirements.txt", "-e git+https://github.com/example/demo.git@0123456789abcdef0123456789abcdef01234567#egg=demo").length, 0);
  assert.equal(findings("requirements.txt", "-e ../local-package").length, 0);
});

test("named direct archive requirements honor SHA-256 URL fragments and options", () => {
  const hash = "a".repeat(64);
  const url = "demo @ https://example.invalid/wheels/demo.whl";
  assert.equal(findings("requirements.txt", url).length, 1);
  assert.equal(findings("requirements.txt", url + "#sha256=" + hash).length, 0);
  assert.equal(findings("requirements.txt", url + "#sha256=" + hash + " --hash=sha256:" + hash).length, 0);
});

test("pip report output paths are options, not package requirements", () => {
  assert.equal(findings(".github/workflows/ci.yml", "  - run: pip install --report report.json requests==2.32.3").length, 0);
  assert.equal(findings(".github/workflows/ci.yml", "  - run: pip install --report=report.json requests==2.32.3").length, 0);
  assert.equal(findings(".github/workflows/ci.yml", "  - run: pip install --report report.json requests").length, 1);
});

test("named VCS requirements distinguish mutable refs from immutable commits", () => {
  assert.equal(findings("requirements.txt", "demo @ git+https://github.com/example/demo.git@main").length, 1);
  assert.equal(findings("requirements.txt", "demo @ git+https://github.com/example/demo.git").length, 1);
  assert.equal(findings("requirements.txt", "demo @ git+https://github.com/example/demo.git@0123456789abcdef0123456789abcdef01234567").length, 0);
  assert.equal(findings("requirements.txt", "demo @ git+https://github.com/example/demo.git@0123456").length, 0);
});

test("inline package.json dependency objects are checked without flagging exact pins", () => {
  assert.equal(findings("package.json", '{"dependencies":{"foo":"^1.2.3"}}').length, 1);
  assert.equal(findings("package.json", '{"dependencies":{"alias":"npm:real@^1.2.3"}}').length, 1);
  assert.equal(findings("package.json", '{"dependencies":{"alias":"npm:real@1.2.3"}}').length, 0);
  assert.equal(findings("package.json", '{"devDependencies":{"@scope/tool":"latest","stable":"1.2.3"}}').length, 1);
  assert.equal(findings("package.json", '{"dependencies":{"foo":"1.2.3","bar":"v2.0.0"}}').length, 0);
});

test("package.json detects dependencies on an inline object opener before its closing brace", () => {
  const report = findings("package.json", [
    "{",
    '  "dependencies": {"fixed": "1.2.3", "floating": "^2.0.0",',
    '    "later": "3.0.0"',
    "  }",
    "}",
  ].join("\n"));
  assert.equal(report.length, 1);
  assert.equal(report[0].line, 2);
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

test("Go major and minor version queries are floating but full versions are fixed", () => {
  for (const query of ["v1", "v1.2", "upgrade", "develop", "release-branch"]) {
    assert.equal(findings(".github/workflows/ci.yml", `  - run: go install example.com/tool@${query}`).length, 1, query);
  }
  assert.equal(findings(".github/workflows/ci.yml", "  - run: go install example.com/tool@v1.2.3").length, 0);
  assert.equal(findings(".github/workflows/ci.yml", "  - run: go install example.com/tool@abcdef1234567890").length, 0);
});

test("install option values are not mistaken for package names", () => {
  assert.equal(findings(".github/workflows/ci.yml", "  - run: npm install --workspace app").length, 0);
  assert.equal(findings(".github/workflows/ci.yml", "  - run: npm install --workspaces foo").length, 1);
  for (const command of [
    "npm install foo@1.2.3 --install-strategy nested",
    "npm install --install-strategy nested foo@1.2.3",
    "npm install foo@1.2.3 --tag latest",
    "npm install foo@1.2.3 --registry https://registry.npmjs.org",
  ]) {
    assert.equal(findings(".github/workflows/ci.yml", `  - run: ${command}`).length, 0, command);
  }
  assert.equal(findings(".github/workflows/ci.yml", "  - run: pip install --target vendor pkg==1.2.3").length, 0);
  assert.equal(findings(".github/workflows/ci.yml", "  - run: pip install --target vendor requests").length, 1);
  assert.equal(findings(".github/workflows/ci.yml", "  - run: pip install --platform manylinux2014_x86_64 requests==2.32.3").length, 0);
  assert.equal(findings(".github/workflows/ci.yml", "  - run: pip install --platform manylinux2014_x86_64 requests").length, 1);
  assert.equal(findings(".github/workflows/ci.yml", "  - run: pip install --group dev").length, 0);
  assert.equal(findings(".github/workflows/ci.yml", "  - run: pip install --group dev requests==2.32.3").length, 0);
  assert.equal(findings(".github/workflows/ci.yml", "  - run: pip install --group dev requests").length, 1);
  assert.equal(findings(".github/workflows/ci.yml", "  - run: pip install --group=dev").length, 0);
  for (const option of ["--cpu x64", "--os linux", "--libc glibc"]) {
    assert.equal(findings(".github/workflows/ci.yml", "  - run: npm install foo@1.2.3 " + option).length, 0, option);
    assert.equal(findings(".github/workflows/ci.yml", "  - run: npm install foo " + option).length, 1, option);
  }
});

test("values of other pip and npm options are not package names", () => {
  for (const option of [
    "-i https://pypi.example.com/simple", "--timeout 100", "--retries 5", "--python-version 3.12",
    "--only-binary numpy", "--no-binary numpy", "--upgrade-strategy eager", "--progress-bar off",
    "--cache-dir cache", "--cert ca.pem", "--root-user-action ignore",
  ]) {
    assert.equal(findings(".github/workflows/ci.yml", `  - run: pip install ${option} requests==2.32.3`).length, 0, option);
    assert.equal(findings(".github/workflows/ci.yml", `  - run: pip install ${option} requests`).length, 1, option);
  }
  for (const option of ["--loglevel error", "--fetch-timeout 100", "--fetch-retries 5", "--before 2026-01-01"]) {
    assert.equal(findings(".github/workflows/ci.yml", `  - run: npm install ${option} foo@1.2.3`).length, 0, option);
    assert.equal(findings(".github/workflows/ci.yml", `  - run: npm install ${option} foo`).length, 1, option);
  }
});

test("local paths and archives are not floating packages", () => {
  for (const command of [
    "pip install dist/*.whl",
    "pip install 'dist/app-1.0.0-py3-none-any.whl[test]'",
    "pip install app-1.0.0-py3-none-any.whl",
    "pip install app-1.0.0.tar.gz",
    "pip install -e packages/api",
    "npm install app-1.0.0.tgz",
    "npm install -g app-1.0.0.tar.gz",
  ]) assert.equal(findings(".github/workflows/ci.yml", "  - run: " + command).length, 0, command);
  assert.equal(findings("requirements.txt", "wheels/app-1.0.0-py3-none-any.whl\napp.whl ; python_version > '3.9'").length, 0);
  for (const command of [
    "pip install dist/app.whl requests",
    "pip install https://example.invalid/app.whl",
    "npm install app.tgz left-pad",
    // npm reads this as the GitHub repository dist/app.tgz, not as a file.
    "npm install dist/app.tgz",
  ]) assert.equal(findings(".github/workflows/ci.yml", "  - run: " + command).length, 1, command);
});

test("folded workflow run blocks join context and added YAML lines", () => {
  const patch = [
    "diff --git a/.github/workflows/ci.yml b/.github/workflows/ci.yml",
    "--- a/.github/workflows/ci.yml",
    "+++ b/.github/workflows/ci.yml",
    "@@ -1,5 +1,6 @@",
    " jobs:",
    "   build:",
    "     steps:",
    "      - run: >-",
    "          pip install",
    "+          requests>=2.0",
  ].join("\n");
  const report = analyzeDiff(patch).findings.filter((item) => item.rule === "unpinned-dependency");
  assert.equal(report.length, 1);
  assert.equal(report[0].line, 6);
  assert.equal(report[0].title.includes("pip"), true);

  const pinned = findings(".github/workflows/ci.yml", [
    "jobs:",
    "  build:",
    "    steps:",
    "      - run: >-",
    "          pip install",
    "          requests==2.32.3",
  ].join("\n"));
  assert.equal(pinned.length, 0);
});

test("workflow install commands can continue across shell lines and diff hunks", () => {
  const patch = [
    "diff --git a/.github/workflows/ci.yml b/.github/workflows/ci.yml",
    "--- a/.github/workflows/ci.yml",
    "+++ b/.github/workflows/ci.yml",
    "@@ -1,4 +1,4 @@",
    " jobs:",
    "   build:",
    "     steps:",
    "       - run: |",
    "@@ -10,0 +11,2 @@",
    "+          npm install " + String.fromCharCode(92),
    "+            left-pad@latest",
  ].join("\n");
  const report = analyzeDiff(patch).findings.filter((item) => item.rule === "unpinned-dependency");
  assert.equal(report.length, 1);
  assert.equal(report[0].line, 12);
  assert.match(report[0].title, /npm/i);
});

test("unchanged workflow commands do not trigger on an unrelated added line", () => {
  const patch = [
    "diff --git a/.github/workflows/ci.yml b/.github/workflows/ci.yml",
    "--- a/.github/workflows/ci.yml",
    "+++ b/.github/workflows/ci.yml",
    "@@ -1,3 +1,4 @@",
    "       - run: |",
    "         npm install left-pad@latest",
    "+        echo done",
  ].join("\n");
  assert.equal(analyzeDiff(patch).findings.filter((item) => item.rule === "unpinned-dependency").length, 0);
});

test("package dependency scope survives a diff hunk boundary", () => {
  const patch = [
    "diff --git a/package.json b/package.json",
    "--- a/package.json",
    "+++ b/package.json",
    "@@ -1,3 +1,3 @@",
    " {",
    '   "dependencies": {',
    '     "stable": "1.2.3"',
    "@@ -20,0 +21,1 @@",
    '+    "floating": "latest"',
  ].join("\n");
  const report = analyzeDiff(patch).findings.filter((item) => item.rule === "unpinned-dependency");
  assert.equal(report.length, 1);
  assert.equal(report[0].line, 21);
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

test("package.json dependency keys, colons, and braces may span lines", () => {
  const splitKeyAndColon = [
    "{",
    '  "dependencies"',
    "  :",
    "  {",
    '    "floating": "latest"',
    "  },",
    '  "scripts": { "channel": "latest" }',
    "}",
  ].join("\n");
  const splitColonAndBrace = [
    "{",
    '  "dependencies":',
    "  {",
    '    "floating": "^1.2.3"',
    "  },",
    '  "scripts": { "channel": "latest" }',
    "}",
  ].join("\n");

  for (const [manifest, expectedLine] of [[splitKeyAndColon, 5], [splitColonAndBrace, 4]]) {
    const report = findings("package.json", manifest);
    assert.equal(report.length, 1);
    assert.equal(report[0].line, expectedLine);
  }
});

test("package scripts after a closed dependency object are not scanned as dependencies", () => {
  const sameLine = [
    "{",
    '  "dependencies":{"foo":"1.2.3"},"scripts":{"channel":"latest"}',
    "}",
  ].join("\n");
  assert.equal(findings("package.json", sameLine).length, 0);

  const multiline = [
    "{",
    '  "dependencies": {',
    '    "foo": "1.2.3"},"scripts":{"channel":"latest"}',
    "}",
  ].join("\n");
  assert.equal(findings("package.json", multiline).length, 0);

  const floatingDependency = [
    "{",
    '  "dependencies": {"foo":"^1.2.3"},"scripts":{"channel":"latest"}',
    "}",
  ].join("\n");
  assert.equal(findings("package.json", floatingDependency).length, 1);
});

test("requirements continuation lines are evaluated as one requirement", () => {
  const exact = ["requests \\", "  ==2.32.3"].join("\n");
  const floating = ["requests \\", "  >=2.0"].join("\n");
  assert.equal(findings("requirements.txt", exact).length, 0);
  const report = findings("requirements.txt", floating);
  assert.equal(report.length, 1);
  assert.equal(report[0].line, 1);
});

test("package dependency key and value may be split across lines", () => {
  const manifest = [
    "{",
    '  "dependencies": {',
    '    "foo":',
    '      "^1.2.3"',
    "  },",
    "}",
  ].join("\n");
  const report = findings("package.json", manifest);
  assert.equal(report.length, 1);
  assert.equal(report[0].line, 3);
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

test("hash-pinned direct archive URLs are fixed requirements", () => {
  const hash = "a".repeat(64);
  const url = "https://example.invalid/wheels/pkg-1.2.3-py3-none-any.whl";
  assert.equal(findings("requirements.txt", url).length, 1);
  assert.equal(findings("requirements.txt", url + " --hash=sha256:" + hash).length, 0);
  assert.equal(findings("requirements.txt", url + "#sha256=" + hash).length, 0);

  const continued = [url + " " + String.fromCharCode(92), "  --hash=sha256:" + hash].join("\n");
  assert.equal(findings("requirements.txt", continued).length, 0);
});

test("npm distinguishes registry ranges from exact versions and local references", () => {
  for (const spec of ["^1.2.3", "~1.2.3", "1", "1.2", "1.2.3 || 2.0.0", "beta", "npm:real@^1.2.3", "npm:@scope/real@~2.0.0"]) {
    assert.equal(findings(".github/workflows/ci.yml", "  - run: npm install 'widget@" + spec + "'").length, 1, spec);
  }
  for (const spec of ["1.2.3", "v1.2.3", "1.2.3-rc.1+build", "workspace:*", "file:../widget", "npm:real@1.2.3", "npm:@scope/real@v2.0.0"]) {
    assert.equal(findings(".github/workflows/ci.yml", "  - run: npm install widget@" + spec).length, 0, spec);
  }
});

test("npm Git dependencies and bare pip VCS URLs distinguish moving refs from commits", () => {
  const commit = "a".repeat(40);
  for (const [ref, count] of [["main", 1], [commit, 0]]) {
    const spec = "github:example/tool#" + ref;
    assert.equal(findings("package.json", JSON.stringify({dependencies: {tool: spec}})).length, count);
    for (const arg of [spec, "tool@" + spec])
      assert.equal(findings(".github/workflows/ci.yml", "- run: npm install " + arg).length, count);
    assert.equal(findings("requirements.txt", "git+https://example.invalid/tool.git@" + ref + "#egg=tool").length, count);
  }
});
