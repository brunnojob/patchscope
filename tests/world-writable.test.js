import { test } from "node:test";
import assert from "node:assert/strict";
import { analyzeDiff, toMarkdown } from "../src/engine.js";
import { toSarif } from "../src/sarif.js";

const added = (path, lines) => `diff --git a/${path} b/${path}\nnew file mode 100644\n--- /dev/null\n+++ b/${path}\n@@ -0,0 +1,${lines.length} @@\n${lines.map((line) => `+${line}`).join("\n")}`;
const findings = (path, ...lines) => analyzeDiff(added(path, lines)).findings.filter(({ rule }) => rule === "world-writable");

test("world-writable chmod commands are medium findings with a remediation hint", () => {
  for (const [path, line] of [
    ["scripts/setup.sh", "chmod 777 /srv/app"],
    ["scripts/setup.sh", "chmod 0777 /srv/app"],
    ["scripts/setup.bash", "sudo chmod -R 777 /srv/app"],
    ["scripts/setup.sh", "chmod a+rwx uploads"],
    ["scripts/setup.sh", "chmod ugo=rwx uploads"],
    ["scripts/setup.sh", "chmod '777' uploads"],
    ["scripts/setup.sh", "mkdir -p uploads && /bin/chmod --recursive 777 uploads"],
    ["scripts/setup.sh", "if [ -d uploads ]; then chmod 777 uploads; fi"],
    ["scripts/setup.sh", "find uploads -type d -exec chmod 777 {} +"],
    ["scripts/setup.sh", "find uploads -print0 | xargs -0 chmod 777"],
    ["Dockerfile", "RUN chmod -R 777 /app"],
    ["docker/Dockerfile.dev", "    && chmod 777 /app \\"],
    ["Dockerfile", "RUN --mount=type=cache,target=/cache chmod 777 /app"],
    [".github/workflows/ci.yml", "      - run: chmod 777 build.sh"],
    [".github/workflows/ci.yml", "        run: \"chmod 777 build.sh\""],
    [".github/workflows/ci.yaml", "          chmod a+rwx dist"],
  ]) {
    const [finding, ...rest] = findings(path, line);
    assert.ok(finding, `${path}: ${line}`);
    assert.equal(rest.length, 0, line);
    assert.equal(finding.severity, "medium");
    assert.match(finding.action, /755.*644/);
  }
});

test("a finding points at its line and reaches Markdown and SARIF", () => {
  const report = analyzeDiff(added("deploy.sh", ["#!/bin/sh", "mkdir uploads", "chmod 777 uploads", "chmod 777 cache"]));
  const matches = report.findings.filter(({ rule }) => rule === "world-writable");
  assert.equal(matches.length, 1, "one finding per file");
  assert.equal(matches[0].line, 3);
  assert.ok(toMarkdown(report).includes(matches[0].action));
  assert.ok(toSarif(report).runs[0].results.some(({ ruleId }) => ruleId === "world-writable"));
});

test("least-privilege modes, sticky folders and text are not findings", () => {
  for (const line of [
    "chmod 755 build.sh",
    "chmod 644 config.json",
    "chmod u+rwx build.sh",
    "chmod +x build.sh",
    "chmod 1777 /tmp/shared",
    "chmod 755 777",
    "chmod 755 build.sh # not 777",
    "# chmod 777 build.sh",
    "echo chmod 777 build.sh",
    "echo \"run chmod 777 build.sh\"",
    "git commit -m 'Remove chmod 777'",
    "chmod 755 build.sh; echo 777",
    "mychmod 777 build.sh",
  ])
    assert.equal(findings("setup.sh", line).length, 0, line);
  assert.equal(findings(".github/workflows/ci.yml", "      - name: chmod 777 is gone").length, 0);
});

test("other files, documentation, fixtures and removed lines are ignored", () => {
  for (const path of ["README.md", "docs/setup.sh", "tests/fixtures/setup.sh", "src/setup.js", "notes.txt"])
    assert.equal(findings(path, "chmod 777 uploads").length, 0, path);
  const removed = "diff --git a/setup.sh b/setup.sh\n--- a/setup.sh\n+++ b/setup.sh\n@@ -1,2 +1,2 @@\n mkdir uploads\n-chmod 777 uploads\n+chmod 755 uploads";
  assert.equal(analyzeDiff(removed).findings.filter(({ rule }) => rule === "world-writable").length, 0);
});

test("the severity can be changed or turned off", () => {
  const diff = added("setup.sh", ["chmod 777 uploads"]);
  const severity = (value) => analyzeDiff(diff, { rules: { "world-writable": value } }).findings.find(({ rule }) => rule === "world-writable")?.severity;
  assert.equal(severity("high"), "high");
  assert.equal(severity("off"), undefined);
});
