import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { analyzeDiff, toCsv } from "../src/index.js";

const cli = (...args) => spawnSync(process.execPath, ["scripts/cli.mjs", ...args], { encoding: "utf8", timeout: 5000 });
const header = "severity,rule_id,file,line,message";

// A strict RFC 4180 reader: fields are bare or fully quoted, with "" for a quote inside.
function parse(csv) {
  const rows = [[]];
  const field = /(?:"((?:[^"]|"")*)"|([^",\r\n]*))(,|\r\n|$)/gy;
  while (field.lastIndex < csv.length) {
    const match = field.exec(csv);
    assert.ok(match && match[0], `not valid CSV at ${field.lastIndex}`);
    rows.at(-1).push(match[1] === undefined ? match[2] : match[1].replaceAll('""', '"'));
    if (match[3] === "\r\n" && field.lastIndex < csv.length) rows.push([]);
  }
  return rows;
}

const finding = (overrides) => ({
  id: "x", rule: "credential", severity: "high", path: "src/app.js", line: 3, title: "Possible secret", reason: "", action: "", ...overrides,
});

test("toCsv writes a header and one escaped row per finding", () => {
  const csv = toCsv({ findings: [
    finding({ path: 'dir/a,b "c".js', title: "Two\nlines" }),
    finding({ rule: "lockfile", severity: "low", path: "package-lock.json", line: null, title: "Lockfile changed" }),
  ] });
  assert.deepEqual(parse(csv), [
    header.split(","),
    ["high", "credential", 'dir/a,b "c".js', "3", "Two\nlines"],
    ["low", "lockfile", "package-lock.json", "", "Lockfile changed"],
  ]);
  assert.equal(csv.split("\r\n")[0], header);
});

test("toCsv keeps formulas and terminal escapes from diff paths out of spreadsheets", () => {
  const [, row] = parse(toCsv({ findings: [finding({ path: "=HYPERLINK(1)", title: "@cmd \x1b[31mred\x1b[0m" })] }));
  assert.equal(row[2], "'=HYPERLINK(1)");
  assert.equal(row[4], "'@cmd red");
});

test("toCsv treats a formula-like field as text even with leading whitespace", () => {
  const [, row] = parse(toCsv({ findings: [finding({ path: "  +1.js", title: "\t@title" })] }));
  assert.equal(row[2], "'  +1.js");
  assert.equal(row[4], "' @title");
});

test("toCsv writes only the header when there are no findings", () => {
  assert.equal(toCsv({ findings: [] }), header + "\r\n");
});

test("CLI --format csv lists every finding and keeps the usual exit codes", () => {
  const report = analyzeDiff(readFileSync("docs/example.diff", "utf8"));
  const plain = cli("docs/example.diff", "--format", "csv");
  assert.equal(plain.status, 0, plain.stderr);
  const rows = parse(plain.stdout);
  assert.ok(plain.stdout.endsWith("\r\n"));
  assert.ok(report.findings.length > 0);
  assert.equal(rows.length, report.findings.length + 1);
  assert.deepEqual(rows[1], [report.findings[0].severity, report.findings[0].rule, report.findings[0].path,
    String(report.findings[0].line ?? ""), report.findings[0].title]);

  const failed = cli("docs/example.diff", "--format", "csv", "--fail-on", "high");
  assert.equal(failed.status, 2, failed.stderr);
  assert.equal(failed.stdout, plain.stdout);

  for (const args of [["--quiet"], ["--summary-only"], ["--interactive"], ["--json"]])
    assert.equal(cli("docs/example.diff", "--format", "csv", ...args).status, 1, args.join(" "));
});

test("CLI --format csv keeps incomplete-diff warnings on stderr", () => {
  const incomplete = "--- a/readme.md\n+++ b/readme.md\n@@ -1 +1,2 @@\n-old\n+new\n";
  const result = spawnSync(process.execPath, ["scripts/cli.mjs", "-", "--format", "csv"], { input: incomplete, encoding: "utf8", timeout: 5000 });
  assert.equal(result.status, 0);
  assert.equal(result.stdout, header + "\r\n");
  assert.match(result.stderr, /Warning: Some hunks are incomplete or malformed/);
});
