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
  analyzeDiff(diff, options).findings.filter(({ rule }) => rule === "kubernetes-resource-limits");

test("added containers without resources.limits are medium findings", () => {
  const manifest = added("k8s/deployment.yaml", [
    "apiVersion: apps/v1",
    "kind: Deployment",
    "spec:",
    "  template:",
    "    spec:",
    "      containers:",
    "        - name: api",
    "          image: ghcr.io/example/api:1.2.3",
    "          ports:",
    "            - containerPort: 8080",
  ]);
  const [finding, ...rest] = findings(manifest);
  assert.ok(finding);
  assert.equal(rest.length, 0);
  assert.equal(finding.severity, "medium");
  assert.equal(finding.line, 7);
  assert.match(finding.action, /resources\.limits/);

  // Requests alone do not bound resource usage.
  const requestsOnly = added("k8s/statefulset.yaml", [
    "apiVersion: apps/v1",
    "kind: StatefulSet",
    "spec:",
    "  template:",
    "    spec:",
    "      containers:",
    "        - name: worker",
    "          image: ghcr.io/example/worker:1.0.0",
    "          resources:",
    "            requests:",
    "              cpu: 100m",
    "              memory: 128Mi",
  ]);
  assert.equal(findings(requestsOnly).length, 1);

  // initContainers are checked too, and a second container missing limits is caught.
  const multi = added("k8s/daemonset.yaml", [
    "apiVersion: apps/v1",
    "kind: DaemonSet",
    "spec:",
    "  template:",
    "    spec:",
    "      containers:",
    "        - name: agent",
    "          image: agent:1.0",
    "          resources:",
    "            limits:",
    "              cpu: 200m",
    "              memory: 256Mi",
    "        - name: sidecar",
    "          image: sidecar:1.0",
  ]);
  const [sidecar] = findings(multi);
  assert.ok(sidecar);
  assert.equal(sidecar.line, 13);
});

test("empty resources/limits and removed limits blocks are flagged", () => {
  for (const line of ["          resources: {}", "            limits: {}"]) {
    const [finding] = findings(added("k8s/deployment.yaml", [
      "spec:",
      "  template:",
      "    spec:",
      "      containers:",
      "        - name: api",
      "          image: api:1.0",
      line,
    ]));
    assert.ok(finding, line);
    assert.equal(finding.line, 7);
    assert.equal(finding.severity, "medium");
  }

  const removedLimits = [
    "diff --git a/k8s/deployment.yaml b/k8s/deployment.yaml",
    "--- a/k8s/deployment.yaml",
    "+++ b/k8s/deployment.yaml",
    "@@ -10,6 +10,3 @@",
    "         - name: api",
    "           image: api:1.0",
    "           resources:",
    "-            limits:",
    "-              cpu: 500m",
    "-              memory: 256Mi",
  ].join("\n");
  assert.equal(findings(removedLimits).length, 1);

  // Replacing limits in the same patch is not flagged.
  const replacedLimits = [
    "diff --git a/k8s/deployment.yaml b/k8s/deployment.yaml",
    "--- a/k8s/deployment.yaml",
    "+++ b/k8s/deployment.yaml",
    "@@ -10,6 +10,6 @@",
    "         - name: api",
    "           image: api:1.0",
    "           resources:",
    "-            limits:",
    "-              cpu: 500m",
    "+            limits:",
    "+              cpu: 1000m",
  ].join("\n");
  assert.equal(findings(replacedLimits).length, 0);
});

test("containers with limits, Helm templates, image bumps and non-K8s files stay quiet", () => {
  const safeBlock = added("k8s/deployment.yaml", [
    "apiVersion: apps/v1",
    "kind: Deployment",
    "spec:",
    "  template:",
    "    spec:",
    "      containers:",
    "        - name: api",
    "          image: api:1.0",
    "          resources:",
    "            limits:",
    "              cpu: 500m",
    "              memory: 256Mi",
  ]);
  assert.deepEqual(findings(safeBlock), []);

  const inlineLimits = added("k8s/deployment.yaml", [
    "spec:",
    "  containers:",
    "    - name: api",
    "      image: api:1.0",
    "      resources: { limits: { cpu: 500m, memory: 256Mi } }",
  ]);
  assert.deepEqual(findings(inlineLimits), []);

  const helmTemplate = added("charts/api/templates/deployment.yaml", [
    "spec:",
    "  template:",
    "    spec:",
    "      containers:",
    "        - name: api",
    "          image: api:1.0",
    "          resources:",
    "            {{- toYaml .Values.resources | nindent 12 }}",
  ]);
  assert.deepEqual(findings(helmTemplate), []);

  // Routine image bump in an existing container does not falsely flag missing limits outside the hunk.
  const imageBump = [
    "diff --git a/k8s/deployment.yaml b/k8s/deployment.yaml",
    "--- a/k8s/deployment.yaml",
    "+++ b/k8s/deployment.yaml",
    "@@ -10,4 +10,4 @@",
    "       containers:",
    "         - name: api",
    "-          image: api:1.0",
    "+          image: api:1.1",
    "       volumes:",
  ].join("\n");
  assert.deepEqual(findings(imageBump), []);

  for (const path of ["docker-compose.yml", "helm/values.yaml", "docs/k8s/deployment.yaml", "tests/k8s/deployment.yaml"]) {
    assert.deepEqual(findings(added(path, [
      "spec:",
      "  containers:",
      "    - name: api",
      "      image: api:1.0",
    ])), [], path);
  }
});

test("the rule can be configured and suppressed, and reads long manifests quickly", () => {
  const manifest = added("k8s/deployment.yaml", [
    "spec:",
    "  containers:",
    "    - name: api",
    "      image: api:1.0",
  ]);
  assert.deepEqual(findings(manifest, { rules: { "kubernetes-resource-limits": "off" } }), []);
  assert.equal(findings(manifest, { rules: { "kubernetes-resource-limits": "low" } })[0].severity, "low");

  const start = performance.now();
  const manyContainers = ["spec:", "  containers:"];
  for (let i = 0; i < 500; i++) {
    manyContainers.push(`    - name: c-${i}`, `      image: app:${i}`, "      resources:", "        limits:", "          cpu: 100m");
  }
  assert.deepEqual(findings(added("k8s/deployment.yaml", manyContainers)), []);
  assert.ok(performance.now() - start < 3000);
});

test("debug containers and unrelated infrastructure maps do not require workload limits", () => {
  assert.deepEqual(findings(added("k8s/debug.yaml", [
    "apiVersion: v1", "kind: Pod", "spec:", "  ephemeralContainers:",
    "    - name: debug", "      image: busybox", "      resources: {}",
  ])), []);
  assert.deepEqual(findings(added("infra/settings.yaml", ["resources: {}", "limits: {}"])), []);
});

test("deleting a sidecar does not report a loss of limits on the remaining container", () => {
  const diff = [
    "diff --git a/k8s/pod.yaml b/k8s/pod.yaml", "--- a/k8s/pod.yaml", "+++ b/k8s/pod.yaml",
    "@@ -1,11 +1,3 @@", "   containers:", "   - name: keep", "     image: app:1",
    "-  - name: retired", "-    image: sidecar:1", "-    env:", "-      - name: MODE", "-        value: test",
    "-    resources:", "-      limits:", "-        cpu: 1",
  ].join("\n");
  assert.deepEqual(findings(diff), []);
});
