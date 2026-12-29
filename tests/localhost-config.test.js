import { test } from "node:test";
import assert from "node:assert/strict";
import { analyzeDiff } from "../src/engine.js";

const added = (path, text) =>
  `diff --git a/${path} b/${path}\nnew file mode 100644\n--- /dev/null\n+++ b/${path}\n@@ -0,0 +1,${text.split("\n").length} @@\n${text.split("\n").map((line) => `+${line}`).join("\n")}`;
const deleted = (path, text) =>
  `diff --git a/${path} b/${path}\ndeleted file mode 100644\n--- a/${path}\n+++ /dev/null\n@@ -1,${text.split("\n").length} +0,0 @@\n${text.split("\n").map((line) => `-${line}`).join("\n")}`;
const changed = (path, before, after) =>
  [
    `diff --git a/${path} b/${path}`,
    `--- a/${path}`,
    `+++ b/${path}`,
    `@@ -1,${before.length} +1,${after.length} @@`,
    ...before.map((line) => `-${line}`),
    ...after.map((line) => `+${line}`),
  ].join("\n");
const rule = (report, id) => report.findings.filter((finding) => finding.rule === id);

test("added local endpoints in production and deployment configs are flagged", () => {
  const cases = [
    ["Dockerfile.prod", "FROM node:22-alpine\nENV API_URL=http://localhost:8080\n", 2],
    [
      "deploy/docker-compose.prod.yml",
      "services:\n  api:\n    environment:\n      DATABASE_URL: postgres://127.0.0.1:5432/app\n",
      4,
    ],
    [
      ".github/workflows/deploy.yml",
      "name: Deploy\non: push\njobs:\n  deploy:\n    runs-on: ubuntu-latest\n    steps:\n      - run: curl http://0.0.0.0:8080/health\n",
      7,
    ],
    ["Dockerfile.prod", "ENV API_HOST=127.0.0.1\\n", 1],
    ["netlify.toml", "[build.environment]\n  proxy = \"http://localhost:3000\"\n", 2],
    ["vercel.json", "{\n  \"destination\": \"http://127.0.0.1:3000\"\n}\n", 2],
    [".env.prod", "API_URL=http://localhost:8080\n", 1],
    ["deploy/.env.production", "DATABASE_HOST=127.0.0.1\n", 1],
    [".env.prod.example", "REDIS_URL=redis://0.0.0.0:6379\n", 1],
    [
      "nginx.conf",
      "server {\n  location / {\n    proxy_pass http://127.0.0.1:3000;\n  }\n}\n",
      3,
    ],
    [
      "deploy/nginx.prod.conf",
      "upstream api {\n  server localhost:3000;\n}\n",
      2,
    ],
    [".gitlab-ci.yml", "deploy:\n  script: curl http://localhost:8080/health\n", 2],
    [".circleci/config.yml", "jobs:\n  deploy:\n    steps:\n      - run: curl http://127.0.0.1:8080\n", 4],
    ["azure-pipelines.yml", "steps:\n  - script: curl http://0.0.0.0:8080/health\n", 2],
  ];
  for (const [path, text, line] of cases) {
    const findings = rule(analyzeDiff(added(path, text)), "localhost-config");
    assert.equal(findings.length, 1, path);
    assert.equal(findings[0].severity, "medium", path);
    assert.equal(findings[0].line, line, path);
    assert.match(findings[0].action, /production service hostname|environment variable/i);
  }
});

test("only added lines trigger; removals and safe replacements do not", () => {
  const removed = analyzeDiff(deleted("Dockerfile", "FROM node:22\nENV API_URL=http://localhost:3000"));
  assert.equal(rule(removed, "localhost-config").length, 0);

  const replaced = analyzeDiff(
    changed(
      "netlify.toml",
      ["[build]", "  environment = { API_URL = \"http://localhost:3000\" }"],
      ["[build]", "  environment = { API_URL = \"https://api.example.com\" }"],
    ),
  );
  assert.equal(rule(replaced, "localhost-config").length, 0);

  const contextOnly = analyzeDiff(
    changed(
      "docker-compose.yml",
      ["services:", "  api:", "    env_file: .env"],
      ["services:", "  api:", "    env_file: .env", "    restart: unless-stopped"],
    ),
  );
  assert.equal(rule(contextOnly, "localhost-config").length, 0);
});

test("tests, docs, examples, comments and non-config paths are ignored", () => {
  const ignored = [
    ["tests/deploy.test.js", "await fetch(\"http://localhost:3000\");"],
    ["test/docker-compose.yml", "services:\n  api:\n    url: http://127.0.0.1:3000"],
    ["README.md", "Open http://localhost:3000 in your browser."],
    ["deploy/README", "Point the proxy at http://127.0.0.1:8080."],
    ["docs/setup.md", "Use http://0.0.0.0:8080 for local checks."],
    ["docs/docker-compose.yml", "services:\n  api:\n    url: http://localhost:3000"],
    ["examples/docker-compose.yml", "services:\n  api:\n    url: http://localhost:3000"],
    ["src/server.js", "const url = \"http://localhost:3000\";"],
    ["Dockerfile", "CMD [\"server\", \"--bind\", \"0.0.0.0\"]"],
    ["Dockerfile", "HEALTHCHECK CMD curl http://127.0.0.1:8080/health"],
    ["Dockerfile.dev", "ENV API_URL=http://localhost:3000"],
    ["netlify.toml", "[dev]\n  proxy = \"http://localhost:3000\""],
    ["docker-compose.yml", "    test: [\"CMD\", \"curl\", \"http://localhost/health\"]"],
    ["Dockerfile", "# ENV API_URL=http://localhost:3000"],
    ["Dockerfile", "FROM node:22\nENV API_URL=https://localhost.example.com\nENV HOST=10.0.0.0\nENV HOST=127.0.0.10"],
    [".env", "API_URL=http://localhost:8080"],
    [".env.dev", "API_URL=http://localhost:8080"],
    [".env.prod.local", "API_URL=http://localhost:8080"],
    ["docker-compose.dev.yml", "services:\n  api:\n    url: http://localhost:3000"],
    ["docker-compose.override.yml", "services:\n  api:\n    url: http://127.0.0.1:3000"],
    ["nginx.dev.conf", "location / {\n  proxy_pass http://localhost:3000;\n}"],
    ["nginx.conf", "server {\n  listen 127.0.0.1:8080;\n  server_name example.com;\n}"],
    ["nginx.conf", "# proxy_pass http://localhost:3000;"],
    ["tests/nginx.conf", "location / {\n  proxy_pass http://localhost:3000;\n}"],
    ["README", "Point the proxy at http://localhost:8080."],
  ];
  for (const [path, text] of ignored) {
    const findings = rule(analyzeDiff(added(path, text)), "localhost-config");
    assert.equal(findings.length, 0, path);
  }
});

test("localhost-config supports severity overrides and off", () => {
  const patch = added("Dockerfile", "FROM node:22\nENV API_URL=http://localhost:3000");
  const raised = analyzeDiff(patch, { rules: { "localhost-config": "high" } });
  assert.equal(rule(raised, "localhost-config")[0].severity, "high");
  const disabled = analyzeDiff(patch, { rules: { "localhost-config": "off" } });
  assert.equal(rule(disabled, "localhost-config").length, 0);
});