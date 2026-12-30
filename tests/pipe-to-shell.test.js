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
  analyzeDiff(diff, options).findings.filter(({ rule }) => rule === "pipe-to-shell");
const found = (line, path = "scripts/install.sh", options) => findings(added(path, ["set -e", line]), options).length;

test("downloads piped into a shell or run through substitution are flagged", () => {
  for (const [path, line] of [
    ["scripts/install.sh", "curl -fsSL https://get.example.com | sh"],
    ["scripts/install.sh", "curl -sSf https://sh.example.rs | sh -s -- -y"],
    ["scripts/install.sh", "wget -qO- https://get.example.com/install.sh | sudo bash"],
    ["scripts/install.sh", "wget -O - https://get.example.com | sudo -E bash -"],
    ["scripts/install.sh", "curl -fsSL https://get.example.com | tee install.log | /bin/sh"],
    ["scripts/install.sh", "cd /tmp && curl -fsSL https://get.example.com | zsh"],
    ["scripts/install.sh", "/bin/bash -c \"$(curl -fsSL https://get.example.com/install.sh)\""],
    ["scripts/install.sh", "sh -c \"$(wget -qO- https://get.example.com)\""],
    ["scripts/install.bash", "bash <(curl -s https://get.example.com)"],
    ["scripts/install.sh", "if command -v curl; then curl -fsSL https://get.example.com | sh; fi"],
    ["Dockerfile", "RUN curl -fsSL https://deb.example.com/setup_22.x | bash -"],
    ["docker/Dockerfile.ci", "RUN --mount=type=secret,id=token curl -fsSL https://get.example.com | sh"],
    [".github/workflows/ci.yml", "      - run: curl -fsSL https://get.example.com | sh"],
    [".github/workflows/ci.yml", "        run: \"curl -fsSL https://get.example.com | bash\""],
  ]) {
    const [finding, ...rest] = findings(added(path, ["set -e", line]));
    assert.ok(finding, `${path}: ${line}`);
    assert.equal(rest.length, 0, line);
    assert.deepEqual([finding.severity, finding.line], ["medium", 2], line);
    assert.match(finding.action, /checksum/);
  }
});

test("verified downloads, other commands and quoted text are not flagged", () => {
  for (const line of [
    "curl -fsSL -o install.sh https://get.example.com && sha256sum -c install.sh.sha256 && sh install.sh",
    "curl -fsSL https://get.example.com -o install.sh; sh install.sh",
    "curl -fsSL https://get.example.com | sha256sum",
    "curl -fsSL https://get.example.com | tar -xz",
    "curl -fsSL https://get.example.com || sh fallback.sh",
    "curl -fsSL https://get.example.com && bash -c 'echo done'",
    "echo \"curl -fsSL https://get.example.com | sh\"",
    "# curl -fsSL https://get.example.com | sh",
    "curl https://example.com # | sh",
    "script=\"$(curl -fsSL https://get.example.com)\"",
    "cat install.sh | sh",
    "curl-config --version | sh",
    "sh -c 'curl -fsSL https://get.example.com'",
  ]) assert.equal(found(line), 0, line);
});

test("only added lines in scripts, Dockerfiles and workflows outside docs and fixtures count", () => {
  const line = "curl -fsSL https://get.example.com | sh";
  for (const path of ["README.md", "docs/install.sh", "fixtures/install.sh", "src/install.js", "Makefile.txt"])
    assert.equal(found(line, path), 0, path);
  assert.equal(findings(added("scripts/install.sh", [line, line])).length, 1);
  assert.equal(findings(`diff --git a/scripts/install.sh b/scripts/install.sh
--- a/scripts/install.sh
+++ b/scripts/install.sh
@@ -1,2 +1,2 @@
 ${line}
-${line}
+echo done`).length, 0);
});

test("the rule can be configured and suppressed inline", () => {
  const line = "curl -fsSL https://get.example.com | sh";
  assert.equal(found(line, "scripts/install.sh", { rules: { "pipe-to-shell": "off" } }), 0);
  assert.equal(findings(added("scripts/install.sh", [line]), { rules: { "pipe-to-shell": "high" } })[0].severity, "high");
  assert.equal(found(`${line} # patchscope-ignore pipe-to-shell -- Pinned installer, checked in CI`, "scripts/install.sh",
    { inlineSuppressions: ["pipe-to-shell"] }), 0);
});

test("long lines are read in linear time", () => {
  const start = performance.now();
  for (const text of ["curl | ".repeat(8000), "sh $(curl ".repeat(5000), "\"".repeat(30000), "a\\ ".repeat(15000)])
    found(text);
  assert.ok(performance.now() - start < 3000);
});
