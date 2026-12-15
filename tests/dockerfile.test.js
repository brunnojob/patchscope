import { test } from "node:test";
import assert from "node:assert/strict";
import { analyzeDiff, toMarkdown } from "../src/engine.js";
import { toSarif } from "../src/sarif.js";

const added = (path, text) => `diff --git a/${path} b/${path}\nnew file mode 100644\n--- /dev/null\n+++ b/${path}\n@@ -0,0 +1,${text.split("\n").length} @@\n${text.split("\n").map((l) => `+${l}`).join("\n")}`;
const dockerfile = (text, path = "Dockerfile") => analyzeDiff(added(path, text));
const rule = (report, id) => report.findings.filter((f) => f.rule === id);

test("added USER root and :latest base images are flagged with remediation hints", () => {
  const report = dockerfile("FROM node:latest AS build\nRUN npm ci\nUSER root\nCMD [\"node\"]");
  const root = rule(report, "dockerfile-root-user");
  const latest = rule(report, "dockerfile-latest-tag");
  assert.equal(root.length, 1, "root-user findings");
  assert.equal(latest.length, 1, "latest-tag findings");
  assert.equal(root[0].line, 3);
  assert.equal(latest[0].line, 1);
  for (const finding of [...root, ...latest]) assert.ok(finding.action.length > 0);

  const markdown = toMarkdown(report);
  assert.ok(markdown.includes(root[0].action), "remediation hint in Markdown");
  assert.ok(markdown.includes(latest[0].action), "remediation hint in Markdown");
  const sarif = toSarif(report).runs[0].results.map((result) => result.ruleId);
  assert.ok(sarif.includes("dockerfile-root-user"));
  assert.ok(sarif.includes("dockerfile-latest-tag"));
});

test("pinned tags, non-root users and commented instructions are not flagged", () => {
  const report = dockerfile([
    "# USER root",
    "# FROM node:latest",
    "FROM node:22-alpine",
    "FROM --platform=linux/amd64 registry.example.com:5000/app:1.4",
    "USER app",
    "USER 1000:1000",
  ].join("\n"));
  assert.equal(rule(report, "dockerfile-root-user").length, 0, "root-user findings");
  assert.equal(rule(report, "dockerfile-latest-tag").length, 0, "latest-tag findings");
});
