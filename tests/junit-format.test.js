import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { analyzeDiff, toJUnit } from "../src/index.js";

const cli = (...args) => spawnSync(process.execPath, ["scripts/cli.mjs", ...args], { encoding: "utf8", timeout: 5000 });
const names = { amp: "&", lt: "<", gt: ">", quot: '"' };
const decode = (text) => text.replace(/&(?:#(\d+)|(\w+));/g, (_, code, name) => (code ? String.fromCodePoint(code) : names[name]));

// A strict reader for the XML subset that toJUnit writes. It throws on anything that is not well-formed.
function parse(xml) {
  const declaration = '<?xml version="1.0" encoding="UTF-8"?>\n';
  assert.ok(xml.startsWith(declaration));
  assert.ok(xml.isWellFormed());
  assert.doesNotMatch(xml, /[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]/);
  assert.doesNotMatch(xml, /&(?!(?:amp|lt|gt|quot|#\d+);)/);
  const root = { children: [], text: "" };
  const stack = [root];
  const token = /<(\/?)([a-z-]+)((?:\s[a-z]+="[^"<]*")*)(\/?)>|([^<>]+)/gy;
  token.lastIndex = declaration.length;
  while (token.lastIndex < xml.length) {
    const at = token.lastIndex;
    const match = token.exec(xml);
    assert.ok(match, `not well-formed at ${at}: ${xml.slice(at, at + 60)}`);
    const [, closing, name, attributes, empty, text] = match;
    if (text !== undefined) stack.at(-1).text += decode(text);
    else if (closing) assert.equal(stack.pop().name, name);
    else {
      const node = { name, attributes: {}, children: [], text: "" };
      for (const [, key, value] of attributes.matchAll(/([a-z]+)="([^"]*)"/g)) {
        assert.ok(!(key in node.attributes), `duplicate attribute ${key}`);
        node.attributes[key] = decode(value);
      }
      stack.at(-1).children.push(node);
      if (!empty) stack.push(node);
    }
  }
  assert.equal(stack.length, 1);
  assert.equal(root.children.length, 1);
  return root.children[0];
}

const finding = (values) => ({
  rule: "tls", severity: "high", path: "src/a.js", line: 3, title: "Title", reason: "Reason.", action: "Action.", ...values,
});

test("each finding is a failed test case with its evidence and suppressed findings are skipped", () => {
  const suites = parse(toJUnit({
    findings: [finding(), finding({ rule: "critical-file", severity: "medium", path: "Dockerfile", line: null })],
    suppressed: [finding({ line: 9, justification: "Reviewed" })],
    warnings: ["Some hunks are incomplete"],
  }));
  assert.equal(suites.name, "testsuites");
  const [suite] = suites.children;
  for (const { attributes } of [suites, suite])
    assert.deepEqual(attributes, { name: "PatchScope", tests: "3", failures: "2", errors: "0", skipped: "1", time: "0" });

  const [first, second, third, output] = suite.children;
  assert.deepEqual(first.attributes, { classname: "patchscope.tls", name: "src/a.js:3 Title", file: "src/a.js", time: "0" });
  assert.equal(first.children[0].name, "failure");
  assert.deepEqual(first.children[0].attributes, { type: "high", message: "Title" });
  assert.equal(first.children[0].text, "src/a.js:3 [high] tls\nReason.\nAction.");
  assert.equal(second.attributes.name, "Dockerfile Title");
  assert.equal(third.children[0].name, "skipped");
  assert.equal(third.children[0].attributes.message, "Suppressed: Reviewed");
  assert.equal(output.name, "system-err");
  assert.equal(output.text, "Warning: Some hunks are incomplete");
});

test("markup and characters that XML does not allow cannot break the report", () => {
  const hostile = `a<b>&"'\n]]></failure>\u0000\u001b[31m\u202e\ud800\uffff\u{1f600}`;
  const suites = parse(toJUnit({
    findings: [finding({ path: hostile, title: hostile, reason: hostile, action: hostile })],
    suppressed: [finding({ justification: hostile })],
    warnings: [hostile],
  }));
  const [failed, skipped, output] = suites.children[0].children;
  const clean = `a<b>&"'\n]]></failure>  \ufffd \u{1f600}`;
  assert.equal(failed.attributes.file, clean);
  assert.equal(failed.children[0].attributes.message, clean);
  assert.ok(failed.children[0].text.endsWith(`\n${clean}\n${clean}`));
  assert.equal(skipped.children[0].attributes.message, `Suppressed: ${clean}`);
  assert.equal(output.text, `Warning: ${clean}`);
});

test("a report without findings has one passing test case", () => {
  const [suite] = parse(toJUnit(analyzeDiff("", {}, { allowEmpty: true }))).children;
  assert.equal(suite.attributes.tests, "1");
  assert.equal(suite.attributes.failures, "0");
  assert.deepEqual(suite.children[0].children, []);
});

test("CLI writes JUnit XML, omits credential values and keeps the usual exit codes", () => {
  const report = analyzeDiff(readFileSync("docs/example.diff", "utf8"));
  const plain = cli("docs/example.diff", "--format", "junit");
  assert.equal(plain.status, 0, plain.stderr);
  assert.equal(parse(plain.stdout.trimEnd()).attributes.failures, String(report.findings.length));
  assert.ok(report.findings.length > 0);

  const failed = cli("docs/example.diff", "--format", "junit", "--fail-on", "high");
  assert.equal(failed.status, 2, failed.stderr);
  assert.equal(failed.stdout, plain.stdout);

  const secret = ["ghp", "A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8"].join("_");
  const leaked = toJUnit(analyzeDiff(`--- a/app.js\n+++ b/app.js\n@@ -1 +1 @@\n-a\n+const token = "${secret}";\n`));
  assert.match(leaked, /patchscope\.credential/);
  assert.ok(!leaked.includes(secret));

  for (const args of [["--quiet"], ["--summary-only"], ["--interactive"], ["--json"]])
    assert.equal(cli("docs/example.diff", "--format", "junit", ...args).status, 1, args.join(" "));
});
