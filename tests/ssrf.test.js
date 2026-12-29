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
  analyzeDiff(diff, options).findings.filter(({ rule }) => rule === "ssrf");
const found = (line, path = "src/proxy.ts", options) => findings(added(path, ["", line]), options).length;

test("outbound requests to URLs from request data are flagged", () => {
  for (const line of [
    "fetch(req.query.url)",
    "const data = await axios.get(req.body.endpoint);",
    "await axios({ method: 'get', url: req.query.target });",
    "const res = await got(ctx.request.body.url);",
    "https.get(new URL(req.query.url), done);",
    "await fetch(`${req.query.base}/status`);",
    "await fetch('http://' + req.params.host + '/health');",
    "await fetch(`https://${req.query.host}/health`);",
    "await fetch('https://api.example.com' + req.query.path);",
    "fetch(allowed ? req.query.url : fallback);",
  ]) assert.equal(found(line), 1, line);
  for (const line of [
    "requests.get(request.args['url'])",
    "requests.post(url=request.json['callback'], json=payload)",
    "httpx.request('GET', request.query_params['url'])",
    "data = urlopen(request.GET.get('url')).read()",
    "requests.get(f\"http://{request.args['host']}/health\")",
  ]) assert.equal(found(line, "app/views.py"), 1, line);
  const [finding] = findings(added("src/proxy.js", ["", "fetch(req.query.url)"]));
  assert.deepEqual([finding.severity, finding.line], ["medium", 2]);
  assert.match(finding.action, /allowlist/);
});

test("fixed hosts, checked values and request data outside the URL are not flagged", () => {
  for (const line of [
    "fetch(`https://api.example.com/users/${req.params.id}`)",
    "fetch('https://api.example.com/search?q=' + req.query.q)",
    "fetch(`${API_URL}/users/${req.params.id}`)",
    "axios.get(config.baseUrl + '/users/' + req.params.id)",
    "fetch(`/api/users/${req.params.id}`)",
    "fetch(encodeURIComponent(req.query.name))",
    "axios.post(webhookUrl, req.body)",
    "fetch(url, { body: JSON.stringify(req.body) })",
    "axios({ url: endpoint, data: req.body })",
    "cache.get(req.params.id)",
    "app.get('/users', (req, res) => res.json(req.query.q))",
    "// fetch(req.query.url)",
    "log('fetch(req.query.url)')",
    "const url = req.query.url;",
  ]) assert.equal(found(line), 0, line);
  for (const line of [
    "requests.get('https://api.example.com/search', params=request.args)",
    "requests.get(f\"https://api.example.com/users/{request.args['id']}\")",
    "# requests.get(request.args['url'])",
  ]) assert.equal(found(line, "app/views.py"), 0, line);
});

test("custom names and lookups do not establish trust", () => {
  assert.equal(found("fetch(validateUrl(req.query.url))"), 1);
  assert.equal(found("fetch(SERVICES[req.query.name])"), 1);
  assert.equal(found("requests.get(safe_url(request.args['url']))", "app/views.py"), 1);
});

test("only added source lines count, once per file", () => {
  const line = "fetch(req.query.url);";
  for (const path of ["tests/proxy.test.js", "docs/example.js", "fixtures/proxy.js", "README.md", "src/Proxy.java"])
    assert.equal(found(line, path), 0, path);
  assert.equal(findings(added("src/proxy.js", [line, line])).length, 1);
  assert.equal(findings(`diff --git a/src/proxy.js b/src/proxy.js
--- a/src/proxy.js
+++ b/src/proxy.js
@@ -1,2 +1,2 @@
 ${line}
-${line}
+next();`).length, 0);
});

test("the rule can be configured and suppressed inline", () => {
  const line = "fetch(req.query.url);";
  assert.equal(found(line, "src/proxy.js", { rules: { ssrf: "off" } }), 0);
  assert.equal(findings(added("src/proxy.js", [line]), { rules: { ssrf: "high" } })[0].severity, "high");
  assert.equal(found(`${line} // patchscope-ignore ssrf -- Checked by the gateway`, "src/proxy.js",
    { inlineSuppressions: ["ssrf"] }), 0);
});

test("long lines are read in linear time", () => {
  const start = performance.now();
  for (const text of ["fetch(".repeat(5000), "`${".repeat(5000), "req.params, ".repeat(5000), "a[".repeat(5000),
    "safe".repeat(5000), "fetch({ url ".repeat(3000)])
    found(`${text} req.query`);
  assert.ok(performance.now() - start < 3000);
});
