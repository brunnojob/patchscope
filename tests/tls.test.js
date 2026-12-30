import { test } from "node:test";
import assert from "node:assert/strict";
import { analyzeDiff } from "../src/engine.js";

const added = (path, lines) => `diff --git a/${path} b/${path}
new file mode 100644
--- /dev/null
+++ b/${path}
@@ -0,0 +1,${lines.length} @@
${lines.map((line) => `+${line}`).join("\n")}`;
const tls = (path, lines) => analyzeDiff(added(path, lines)).findings.filter((finding) => finding.rule === "tls");

test("common certificate-verification bypasses are high-severity findings", () => {
  const cases = [
    "NODE_TLS_REJECT_UNAUTHORIZED=0 node fetch-status.js",
    "const agent = new https.Agent({ rejectUnauthorized: false });",
    "requests.get(url, verify=False)",
    "curl -k https://internal.example/health",
    "curl.exe --insecure https://internal.example/health",
    "curl -fsSLk https://internal.example/health",
    "curl --retry 3 --insecure https://internal.example/health",
    "run: /usr/bin/curl '--insecure' https://example.test",
    "echo ready && curl -4k https://example.test",
    "curl -H 'x-label: a; b' -k https://example.test",
    "curl -Hx-label:H -k https://example.test",
    "wget --no-check-certificate https://internal.example/archive.tgz",
    "sudo wget -q --no-check-certificate -O out.tgz https://internal.example/archive.tgz",
    "RUN wget.exe '--no-check-certificate' https://example.test",
  ];
  for (const line of cases) {
    const findings = tls("scripts/check-endpoint.sh", [line]);
    assert.equal(findings.length, 1, line);
    const [finding] = findings;
    assert.equal(finding.line, 1, line);
    assert.equal(finding.severity, "high");
    assert.match(finding.action, /Keep verification enabled/i);
  }
});

test("TLS flags must belong to a curl invocation and be in its option list", () => {
  const lines = [
    "echo curl --insecure",
    "echo 'first; curl -k https://example.test'",
    "curl-wrapper -k https://example.test",
    "curl https://example.test # --insecure",
    "curl -- --insecure",
    "curl --header 'example: literal --insecure' https://example.test",
    "curl --data '--insecure' https://example.test",
    "curl -o reportk https://example.test",
    "curl -oreportk https://example.test",
    "curl -sH '-k' https://example.test",
    "curl --fail https://example.test && echo --insecure",
    "echo wget --no-check-certificate",
    "wget https://example.test # --no-check-certificate",
    "wget -- --no-check-certificate",
    "wget --header 'x-label: --no-check-certificate' https://example.test",
    "wget-helper --no-check-certificate https://example.test",
    "wget -q https://example.test && echo --no-check-certificate",
  ];
  assert.deepEqual(tls("scripts/check-endpoint.sh", lines), []);
});

test("Go TLS configs that skip verification are flagged in Go files", () => {
  for (const line of ["\tTLSClientConfig: &tls.Config{InsecureSkipVerify: true},", "\tcfg.InsecureSkipVerify = true"])
    assert.equal(tls("internal/client/http.go", ["package client", line]).length, 1, line);
  for (const line of [
    "cfg.InsecureSkipVerify = insecure",
    "if cfg.InsecureSkipVerify == true {",
    "// cfg.InsecureSkipVerify = true",
    'const note = "InsecureSkipVerify: true"',
    "cfg := &tls.Config{InsecureSkipVerify: false}",
  ]) assert.equal(tls("internal/client/http.go", [line]).length, 0, line);
  assert.deepEqual(tls("config/settings.yml", ["InsecureSkipVerify: true"]), []);
});

test("a file with several bypasses gets one focused TLS finding", () => {
  const findings = tls("scripts/check-endpoint.sh", ["curl -k https://one.example", "curl --insecure https://two.example"]);
  assert.equal(findings.length, 1);
  assert.equal(findings[0].line, 1);
});

test("secure curl invocations and lookalike flags are not findings", () => {
  const lines = [
    "curl https://internal.example/health",
    "curl -fsSL https://internal.example/health",
    "curl --retry 2 --fail-with-body https://internal.example/health",
    "curl -I https://internal.example/health",
    "curl --insecure-demo https://internal.example/health",
    "cfg := &tls.Config{InsecureSkipVerify: false}",
    "if cfg.InsecureSkipVerify == true {",
    "InsecureSkipVerify: trueish",
    "curl -K curl.conf https://internal.example/health",
    "echo ok && echo -k",
    "# curl -k https://internal.example/health",
    "// curl --insecure https://internal.example/health",
  ];
  assert.equal(tls("scripts/check-endpoint.sh", lines).length, 0);
});

test("documentation, examples, and test fixtures can contain insecure examples without findings", () => {
  const paths = [
    "README.md",
    "docs/troubleshooting.sh",
    "documentation/network.txt",
    "docs/examples/fetch-demo.py",
    "src/README",
    "tests/fixtures/insecure-client.sh",
    "test/fixtures/requests_demo.py",
    "fixtures/agent.js",
    "src/__fixtures__/curl-command.js",
    "testdata/tls-bypass.txt",
    "test-data/curl-command.yml",
  ];
  for (const path of paths) {
    const findings = tls(path, ["curl -k https://example.test", "requests.get(url, verify=False)", "rejectUnauthorized: false"]);
    assert.equal(findings.length, 0, path);
  }
});

test("executable tests and examples remain inspected and only added lines are reported", () => {
  const executableTest = tls("tests/test_http.py", ['response = get(url, verify=False)']);
  assert.equal(executableTest.length, 1);
  assert.equal(executableTest[0].line, 1);
  assert.equal(tls("examples/check-endpoint.sh", ["curl -k https://example.test"]).length, 1);

  const diff = [
    "diff --git a/scripts/check.sh b/scripts/check.sh",
    "--- a/scripts/check.sh",
    "+++ b/scripts/check.sh",
    "@@ -1,2 +1,2 @@",
    "-curl -k https://example.test",
    "+curl --fail https://example.test",
    " curl --insecure https://example.test",
  ].join("\n");
  assert.equal(analyzeDiff(diff).findings.filter((finding) => finding.rule === "tls").length, 0);
});
