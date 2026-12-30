import { test } from "node:test";
import assert from "node:assert/strict";
import { analyzeDiff } from "../src/engine.js";

const findings = (path, line) =>
  analyzeDiff(`diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -1 +1,2 @@\n name: app\n+${line}`)
    .findings.filter(({ rule }) => rule === "private-ip");

test("a private IPv4 address added to a config or deployment file is a low finding on its line", () => {
  for (const [path, line] of [
    ["deploy/config.yml", "host: 10.0.3.4"],
    ["deploy/values.yaml", "  db: 192.168.10.20:5432"],
    ["config/production.json", '  "cache": "redis://172.20.1.5:6379"'],
    ["infra/main.tf", 'endpoint = "http://172.31.255.254/api"'],
    [".env.production", "API_HOST=10.1.2.3"],
    [".env", "DATABASE_URL=postgres://app@192.168.0.7/app"],
    ["docker-compose.prod.yml", "      - API_URL=http://10.0.0.12:8080"],
    [".github/workflows/deploy.yml", "      - run: ssh deploy@10.20.30.40 ./release.sh"],
    ["Dockerfile", "ENV UPSTREAM=172.16.0.9"],
    ["k8s/service.yaml", "  clusterIP: 10.96.0.10"],
    ["config/app.ini", "server = 192.168.1.50"],
  ]) {
    const [finding] = findings(path, line);
    assert.ok(finding, `${path}: ${line}`);
    assert.equal(finding.severity, "low");
    assert.equal(finding.line, 2);
  }
});

test("the report names the private range but not the address", () => {
  for (const [line, range] of [
    ["host: 10.0.3.4", "10.0.0.0/8"],
    ["host: 172.18.4.2", "172.16.0.0/12"],
    ["host: 192.168.10.20", "192.168.0.0/16"],
  ]) {
    const [finding] = findings("deploy/config.yml", line);
    assert.ok(finding.reason.includes(range), line);
    const report = JSON.stringify(finding);
    assert.ok(!report.includes(line.split(" ")[1]), line);
  }
});

test("public, loopback and malformed addresses, CIDR ranges, versions and examples are not findings", () => {
  for (const line of [
    "host: 8.8.8.8",
    "host: 127.0.0.1",
    "host: 0.0.0.0",
    "host: 172.15.0.1",
    "host: 172.32.0.1",
    "host: 192.169.1.1",
    "host: 11.0.0.1",
    "host: 10.0.0.256",
    "host: 10.0.0",
    "host: 010.0.0.1",
    "host: 10.0.0.01",
    "version: 10.0.3.4.1",
    "image: app:v10.1.2.3",
    "subnet: 10.0.0.0/16",
    'cidr_block = "192.168.0.0/24"',
    "host: 10.0.3.4 # example",
    "host: 192.168.1.10  # e.g. your router",
    "sample_host: 192.168.1.1",
    "host: db.internal # was 10.0.3.4",
    "; server = 10.0.3.4",
  ])
    assert.equal(findings("deploy/config.yml", line).length, 0, line);
});

test("tests, docs, fixtures, examples, local and development files and plain source are not read", () => {
  for (const path of [
    "tests/deploy/config.yml",
    "docs/deploy.yml",
    "fixtures/config/app.yml",
    "examples/config/app.yml",
    "README.md",
    ".env.example",
    ".env.local",
    ".env.development",
    "config/app.sample.yml",
    "deploy/docker-compose.override.yml",
    "src/server.js",
    "app/settings.py",
    "data/hosts.json",
  ])
    assert.equal(findings(path, "host: 10.0.3.4").length, 0, path);
});
