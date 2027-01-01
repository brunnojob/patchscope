import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { analyzeDiff, toGitHubAnnotations } from "../src/index.js";

const cli = (args, input) =>
  spawnSync(process.execPath, ["scripts/cli.mjs", ...args], {
    input,
    encoding: "utf8",
    timeout: 5000,
  });

test("toGitHubAnnotations maps severities, omits line when null, and escapes workflow command characters", () => {
  const report = {
    findings: [
      {
        id: "1",
        rule: "private-key",
        severity: "critical",
        path: "src/dir,100%:x/key.js",
        line: 12,
        title: "Key: 100%, line\nbreak",
        reason: "Found 50% match\r\non line.",
        action: "Rotate now.",
      },
      {
        id: "2",
        rule: "destructive-sql",
        severity: "high",
        path: "db/migrate.sql",
        line: 3,
        title: "Destructive SQL",
        reason: "Drops table.",
        action: "Verify backup.",
      },
      {
        id: "3",
        rule: "critical-file",
        severity: "medium",
        path: "src/auth.js",
        line: null,
        title: "Critical path",
        reason: "Matches critical path.",
        action: "Review carefully.",
      },
      {
        id: "4",
        rule: "binary",
        severity: "low",
        path: "assets/logo.png",
        line: null,
        title: "Binary file",
        reason: "Unreadable content.",
        action: "Inspect asset.",
      },
    ],
    warnings: ["Incomplete diff: 50%\r\nremaining"],
  };

  const lines = toGitHubAnnotations(report).split("\n");
  assert.equal(lines.length, 5);
  assert.equal(
    lines[0],
    "::error file=src/dir%2C100%25%3Ax/key.js,line=12,title=Key%3A 100%25%2C line%0Abreak (private-key)::Key: 100%25, line%0Abreak. Found 50%25 match%0D%0Aon line. Rotate now.",
  );
  assert.equal(
    lines[1],
    "::error file=db/migrate.sql,line=3,title=Destructive SQL (destructive-sql)::Destructive SQL. Drops table. Verify backup.",
  );
  assert.equal(
    lines[2],
    "::warning file=src/auth.js,title=Critical path (critical-file)::Critical path. Matches critical path. Review carefully.",
  );
  assert.equal(
    lines[3],
    "::notice file=assets/logo.png,title=Binary file (binary)::Binary file. Unreadable content. Inspect asset.",
  );
  assert.equal(lines[4], "::warning::Incomplete diff: 50%25%0D%0Aremaining");

});

test("toGitHubAnnotations hardens paths, control/BiDi sequences, prototype severities, and secret literals", () => {
  for (const unsafe of ["../x.js", "C:\\x.js", "/outside.js", "a/../x.js", "src/\u202eevil.js", "src/\x9b31mred.js"]) {
    const report = analyzeDiff(`--- /dev/null\n+++ b/${unsafe}\n@@ -0,0 +1 @@\n+eval(foo)\n`);
    const out = toGitHubAnnotations(report);
    assert.match(out, /^::warning title=/);
    assert.doesNotMatch(out, /file=/);
    assert.doesNotMatch(out, /\u202e|\x9b/);
  }
  const directEscPath = toGitHubAnnotations({
    findings: [
      { id: "0", rule: "custom", severity: "high", path: "src/\x1b[31mred.js", line: 1, title: "T", reason: "R", action: "A" },
    ],
    warnings: [],
  });
  assert.equal(directEscPath, "::error title=T (custom)::T. R A");
  const adversarial = toGitHubAnnotations({
    findings: [
      {
        id: "1",
        rule: "custom",
        severity: "constructor",
        path: undefined,
        line: 1e25,
        title: "\x1b[31mAlert\x1b[0m\u202e",
        reason: "Line\r\n\x07text",
        action: "Fix\u2028it",
      },
    ],
    warnings: ["\x1b[33mWarn\x1b[0m\u202e\nnext"],
  });
  const [findingLine, warningLine] = adversarial.split("\n");
  assert.equal(findingLine, "::notice title=Alert  (custom)::Alert . Line%0D%0A text Fix it");
  assert.equal(warningLine, "::warning::Warn %0Anext");

  const secretPatch =
    "--- /dev/null\n+++ b/secrets.txt\n@@ -0,0 +1 @@\n+-----" + "BEGIN PRIVATE KEY-----\n";
  const secretOut = toGitHubAnnotations(analyzeDiff(secretPatch));
  assert.match(secretOut, /^::error file=secrets\.txt,line=1,/);
  assert.doesNotMatch(secretOut, /BEGIN PRIVATE KEY/);
});

test("CLI --format github emits workflow annotations and preserves exit codes 0, 1, 2", () => {
  const example = cli(["docs/example.diff", "--format", "github"]);
  assert.equal(example.status, 0, example.stderr);
  assert.equal(example.stderr, "");
  assert.match(example.stdout, /^::error file=src\/db\/migrate\.sql,line=\d+,/m);
  assert.match(example.stdout, /^::warning /m);

  const fail = cli(["docs/example.diff", "--format", "github", "--fail-on", "high"]);
  assert.equal(fail.status, 2, fail.stderr);
  assert.equal(fail.stdout, example.stdout);

  const cleanPatch = "--- a/readme.md\n+++ b/readme.md\n@@ -1 +1 @@\n-old\n+new\n";
  const clean = cli(["-", "--format", "github", "--fail-on", "high"], cleanPatch);
  assert.equal(clean.status, 0, clean.stderr);
  assert.equal(clean.stdout, "");

  const bad = cli(["-", "--format", "github"], "not a diff");
  assert.equal(bad.status, 1);
  assert.equal(bad.stdout, "");
  assert.match(bad.stderr, /PatchScope:/);
});

test("CLI --format annotations is an alias of the github workflow command output", () => {
  const example = cli(["docs/example.diff", "--format", "annotations"]);
  assert.equal(example.status, 0, example.stderr);
  assert.equal(example.stderr, "");
  assert.equal(example.stdout, cli(["docs/example.diff", "--format", "github"]).stdout);
  assert.match(example.stdout, /^::error file=src\/db\/migrate\.sql,line=\d+,/m);

  const fail = cli(["docs/example.diff", "--format", "annotations", "--fail-on", "high"]);
  assert.equal(fail.status, 2, fail.stderr);
  assert.equal(fail.stdout, example.stdout);

  const quiet = cli(["docs/example.diff", "--format", "annotations", "--quiet"]);
  assert.equal(quiet.status, 0, quiet.stderr);
  assert.equal(quiet.stdout, example.stdout);
});

test("CLI --quiet suppresses banners, defaults patch/stdin scans to table, and rejects incompatible flags", () => {
  const withFindings = cli(["docs/example.diff", "--format", "table", "--quiet", "--fail-on", "high"]);
  assert.equal(withFindings.status, 2, withFindings.stderr);
  assert.doesNotMatch(withFindings.stdout, /PatchScope \[|Impact\s+Files|Review findings/);
  assert.match(withFindings.stdout, /\[HIGH\] .+ · src\/db\/migrate\.sql:/);

  const defaultFormat = cli(["docs/example.diff", "-q"]);
  assert.equal(defaultFormat.status, 0, defaultFormat.stderr);
  assert.equal(defaultFormat.stdout, withFindings.stdout);

  const cleanPatch = "--- a/readme.md\n+++ b/readme.md\n@@ -1 +1 @@\n-old\n+new\n";
  const cleanQuiet = cli(["-", "--quiet"], cleanPatch);
  assert.equal(cleanQuiet.status, 0, cleanQuiet.stderr);
  assert.equal(cleanQuiet.stdout, "");

  for (const args of [
    ["docs/example.diff", "--interactive", "--quiet"],
    ["docs/example.diff", "--json", "--quiet"],
    ["docs/example.diff", "--markdown", "--quiet"],
    ["docs/example.diff", "--format", "sarif", "--quiet"],
    ["init", "-q"],
  ]) {
    const conflict = cli(args);
    assert.equal(conflict.status, 1, args.join(" "));
    assert.equal(conflict.stdout, "");
    assert.match(conflict.stderr, /PatchScope:/);
  }
});

test("quiet output keeps incomplete-diff warnings visible", () => {
  const incomplete = "--- a/readme.md\n+++ b/readme.md\n@@ -1 +1,2 @@\n-old\n+new\n";
  const table = cli(["-", "--quiet"], incomplete);
  assert.equal(table.status, 0);
  assert.equal(table.stdout, "");
  assert.match(table.stderr, /Warning: Some hunks are incomplete or malformed/);
  const annotations = cli(["-", "--format", "github", "--quiet"], incomplete);
  assert.equal(annotations.status, 0);
  assert.match(annotations.stdout, /^::warning::Some hunks are incomplete or malformed/m);
  assert.equal(annotations.stderr, "");
});
