import { test } from "node:test";
import assert from "node:assert/strict";
import { analyzeDiff, toMarkdown } from "../src/engine.js";
import { toSarif } from "../src/sarif.js";

const added = (path, lines) => `diff --git a/${path} b/${path}
new file mode 100644
--- /dev/null
+++ b/${path}
@@ -0,0 +1,${lines.length} @@
${lines.map((line) => `+${line}`).join("\n")}`;
const findings = (path, ...lines) =>
  analyzeDiff(added(path, lines)).findings.filter(({ rule }) => rule === "kubernetes-privileged");

test("escalated pod and container settings in added manifests are findings with a remediation hint", () => {
  for (const [path, line, severity, action] of [
    ["k8s/deployment.yaml", "        privileged: true", "high", /Remove privileged mode/],
    ["k8s/deployment.yaml", "        privileged: True", "high", /Remove privileged mode/],
    ["k8s/deployment.yaml", "        privileged: true # temporary debug", "high", /Remove privileged mode/],
    ["kubernetes/api.yaml", "      - privileged: true", "high", /Remove privileged mode/],
    ["charts/api/templates/deployment.yaml", "      hostNetwork: true", "high", /Service or ingress/],
    ["charts/api/templates/deployment.yaml", "      hostPID: true", "high", /Remove hostPID/],
    ["manifests/pod.yml", "  hostPID: true", "high", /Remove hostPID/],
    ["deployment.yaml", "        privileged: true", "high", /Remove privileged mode/],
    ["ops/prod-api-deployment.yaml", "      hostNetwork: true", "high", /Service or ingress/],
    ["infra/prod/app.yaml", "  hostPID: true", "high", /Remove hostPID/],
    ["k8s/deployment.yaml", "        allowPrivilegeEscalation: true", "medium", /allowPrivilegeEscalation: false/],
    ["k8s/deployment.yaml", "        runAsUser: 0", "medium", /non-root numeric user/],
    ["helm/app/templates/pod.yaml", "    runAsUser: 0", "medium", /non-root numeric user/],
  ]) {
    const [finding, ...rest] = findings(path, line);
    assert.ok(finding, `${path}: ${line}`);
    assert.equal(rest.length, 0, `${path}: ${line}`);
    assert.equal(finding.severity, severity, `${path}: ${line}`);
    assert.equal(finding.line, 1, `${path}: ${line}`);
    assert.match(finding.action, action, `${path}: ${line}`);
  }
});

test("a workload resource header identifies a manifest outside the usual paths", () => {
  const found = findings("prod/app.yaml",
    "apiVersion: apps/v1",
    "kind: Deployment",
    "spec:",
    "  template:",
    "    spec:",
    "      hostNetwork: true");
  assert.equal(found.length, 1);
  assert.equal(found[0].severity, "high");
  assert.equal(found[0].line, 6);

  // Headers of non-workload resources do not opt a file into this rule.
  assert.deepEqual(findings("prod/config.yaml",
    "apiVersion: v1",
    "kind: ConfigMap",
    "data:",
    "  privileged: true"), []);
});

test("one finding per file keeps the most severe escalation at its line", () => {
  const report = analyzeDiff(added("k8s/deployment.yaml", [
    "apiVersion: apps/v1",
    "kind: Deployment",
    "spec:",
    "  template:",
    "    spec:",
    "      securityContext:",
    "        runAsUser: 0",
    "        allowPrivilegeEscalation: true",
    "        privileged: true",
    "        privileged: true",
  ]));
  const matches = report.findings.filter(({ rule }) => rule === "kubernetes-privileged");
  assert.equal(matches.length, 1);
  assert.equal(matches[0].severity, "high");
  assert.equal(matches[0].line, 9);
  assert.match(matches[0].title, /privileged/i);
  assert.ok(toMarkdown(report).includes(matches[0].action));
  assert.ok(toSarif(report).runs[0].results.some(({ ruleId }) => ruleId === "kubernetes-privileged"));

  const mediumOnly = analyzeDiff(added("k8s/deployment.yaml", [
    "apiVersion: apps/v1",
    "kind: Deployment",
    "spec:",
    "  template:",
    "    spec:",
    "      securityContext:",
    "        allowPrivilegeEscalation: true",
    "        runAsUser: 0",
  ])).findings.filter(({ rule }) => rule === "kubernetes-privileged");
  assert.equal(mediumOnly.length, 1);
  assert.equal(mediumOnly[0].severity, "medium");
  assert.equal(mediumOnly[0].line, 7);
});

test("added lines in a changed manifest are reported and unchanged context is not", () => {
  const diff = [
    "diff --git a/k8s/deployment.yaml b/k8s/deployment.yaml",
    "--- a/k8s/deployment.yaml",
    "+++ b/k8s/deployment.yaml",
    "@@ -10,4 +10,5 @@",
    "           securityContext:",
    "             allowPrivilegeEscalation: false",
    "+            privileged: true",
    "             runAsUser: 1000",
    "             readOnlyRootFilesystem: true",
  ].join("\n");
  const matches = analyzeDiff(diff).findings.filter(({ rule }) => rule === "kubernetes-privileged");
  assert.equal(matches.length, 1);
  assert.equal(matches[0].line, 12);
  assert.equal(matches[0].severity, "high");

  const commentOnly = [
    "diff --git a/k8s/deployment.yaml b/k8s/deployment.yaml",
    "--- a/k8s/deployment.yaml",
    "+++ b/k8s/deployment.yaml",
    "@@ -10,3 +10,4 @@",
    "       securityContext:",
    "+        # kept for the legacy agent",
    "         privileged: true",
    "         runAsUser: 0",
  ].join("\n");
  assert.deepEqual(analyzeDiff(commentOnly).findings.filter(({ rule }) => rule === "kubernetes-privileged"), []);
});

test("safe security contexts, comments, removed lines and other YAML files are not findings", () => {
  const safeManifest = [
    "apiVersion: apps/v1",
    "kind: Deployment",
    "spec:",
    "  template:",
    "    spec:",
    "      hostNetwork: false",
    "      hostPID: false",
    "      containers:",
    "        - name: api",
    "          securityContext:",
    "            privileged: false",
    "            allowPrivilegeEscalation: false",
    "            runAsNonRoot: true",
    "            runAsUser: 1000",
    "            readOnlyRootFilesystem: true",
    "            capabilities:",
    "              drop: [ALL]",
    "            # privileged: true was removed",
  ];
  assert.deepEqual(findings("k8s/deployment.yaml", ...safeManifest), []);

  for (const [path, lines] of [
    ["docker-compose.yml", ["services:", "  app:", "    privileged: true"]],
    ["deploy/docker-compose.prod.yml", ["services:", "  app:", "    privileged: true"]],
    ["helm/api/values.yaml", ["securityContext:", "  privileged: true"]],
    ["charts/api/values-prod.yaml", ["securityContext:", "  runAsUser: 0"]],
    ["config/settings.yaml", ["privileged: true", "runAsUser: 0"]],
    ["docs/k8s/deployment.yaml", ["privileged: true"]],
    ["tests/fixtures/k8s/deployment.yaml", ["privileged: true"]],
    ["src/deployment.test.yaml", ["privileged: true"]],
  ]) {
    assert.deepEqual(findings(path, ...lines), [], path);
  }

  const removed = [
    "diff --git a/k8s/deployment.yaml b/k8s/deployment.yaml",
    "--- a/k8s/deployment.yaml",
    "+++ b/k8s/deployment.yaml",
    "@@ -3,2 +3,2 @@",
    "-        privileged: true",
    "+        privileged: false",
  ].join("\n");
  assert.deepEqual(analyzeDiff(removed).findings.filter(({ rule }) => rule === "kubernetes-privileged"), []);
});

test("the severity can be changed or turned off", () => {
  const diff = added("k8s/deployment.yaml", ["apiVersion: apps/v1", "kind: Pod", "spec:", "  hostNetwork: true"]);
  const severity = (value) =>
    analyzeDiff(diff, { rules: { "kubernetes-privileged": value } }).findings.find(({ rule }) => rule === "kubernetes-privileged")?.severity;
  assert.equal(severity("critical"), "critical");
  assert.equal(severity("low"), "low");
  assert.equal(severity("off"), undefined);
});
