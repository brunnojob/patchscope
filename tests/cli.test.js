import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
test("CLI reads an actual patch and emits a parseable JSON report", () => {
  const result = JSON.parse(
    execFileSync(
      process.execPath,
      ["scripts/cli.mjs", "docs/example.diff", "--format", "json"],
      { encoding: "utf8" },
    ),
  );
  assert.equal(result.summary.files, 4);
  assert.equal(result.summary.counts.high, 1);
});
test("CLI excludes matching paths before computing findings and thresholds", () => {
  const input = ["vendor/db.sql", "generated/db.sql", "README.md"].map((path) =>
    "--- a/" + path + "\n+++ b/" + path + "\n@@ -0,0 +1 @@\n+" +
    (path.endsWith(".sql") ? "DROP TABLE users;" : "documentation") + "\n"
  ).join("");
  const scan = (...args) => spawnSync(process.execPath,
    ["bin/patchscope.js", "-", "--json", "--fail-on", "high", ...args], { input, encoding: "utf8" });

  const single = scan("--exclude", "vendor/**");
  assert.equal(single.status, 2, single.stderr);
  const report = JSON.parse(single.stdout);
  assert.deepEqual(report.files.map((file) => file.path), ["generated/db.sql", "README.md"]);
  assert.equal(report.summary.additions, 2);
  assert.ok(report.findings.every((finding) => finding.path !== "vendor/db.sql"));

  const multiple = scan("--exclude", "vendor/**", "--exclude", "generated/*.sql");
  assert.equal(multiple.status, 0, multiple.stderr);
  const filtered = JSON.parse(multiple.stdout);
  assert.equal(filtered.summary.files, 1);
  assert.equal(filtered.summary.level, "clear");
  assert.deepEqual(filtered.findings, []);

  const all = scan("--exclude", "**/*");
  assert.equal(all.status, 0, all.stderr);
  assert.deepEqual(JSON.parse(all.stdout).modules, []);
});

test("CLI accepts stdin and fails on malformed patches", () => {
  const patch = "--- a/a.txt\n+++ b/a.txt\n@@ -1 +1 @@\n-a\n+b";
  const good = spawnSync(
    process.execPath,
    ["scripts/cli.mjs", "-", "--format", "json"],
    { input: patch, encoding: "utf8" },
  );
  assert.equal(good.status, 0);
  assert.equal(JSON.parse(good.stdout).summary.files, 1);
  const bad = spawnSync(process.execPath, ["scripts/cli.mjs", "-"], {
    input: "not a patch",
    encoding: "utf8",
  });
  assert.equal(bad.status, 1);
  assert.ok(bad.stderr.includes("No unified diff"));
});
test("CLI priority thresholds are opt-in and preserve the complete report", () => {
  const cases = [
    ["query.sql", "DROP TABLE users;", "high", 2],
    ["test.js", "test.only('focused', () => {});", "high", 0],
    ["test.js", "test.only('focused', () => {});", "medium", 2],
    ["app.js", "const x = 1;", "info", 2],
    ["readme.md", "documentation", "info", 0],
  ];
  for (const [path, line, threshold, status] of cases) {
    const result = spawnSync(process.execPath, ["scripts/cli.mjs", "-", "--format", "json", "--fail-on", threshold], {
      input: `--- a/${path}\n+++ b/${path}\n@@ -0,0 +1 @@\n+${line}\n`, encoding: "utf8",
    });
    assert.equal(result.status, status, result.stderr);
    assert.equal(JSON.parse(result.stdout).summary.files, 1);
  }
});
test("CLI rejects misspelled, missing and duplicate options", () => {
  for (const options of [["--fail-on", "urgent"], ["--fail-on"], ["--format"], ["--formt", "json"], ["--format", "json", "--format", "markdown"]]) {
    const result = spawnSync(process.execPath, ["scripts/cli.mjs", "docs/example.diff", ...options], { encoding: "utf8" });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /PatchScope:/);
    assert.equal(result.stdout, "");
  }
});
test("Action writes output paths, summaries and reports without requiring a GitHub token", async () => {
  const dir = await mkdtemp(join(tmpdir(), "patchscope-test-"));
  try {
    const output = join(dir, "outputs"),
      summary = join(dir, "summary");
    await writeFile(output, "");
    await writeFile(summary, "");
    execFileSync(process.execPath, ["scripts/action.mjs"], {
      env: {
        ...process.env,
        INPUT_DIFF_FILE: "docs/example.diff",
        GITHUB_OUTPUT: output,
        GITHUB_STEP_SUMMARY: summary,
      },
      encoding: "utf8",
    });
    const variables = Object.fromEntries(
      (await readFile(output, "utf8"))
        .trim()
        .split("\n")
        .map((line) => line.split("=")),
    );
    const report = JSON.parse(await readFile(variables["report-json"], "utf8"));
    assert.equal(report.summary.files, 4);
    assert.equal(variables["high-count"], "1");
    assert.equal(variables["suppressed-count"], "0");
    assert.equal(JSON.parse(await readFile(variables["report-sarif"], "utf8")).version, "2.1.0");
    assert.ok(
      (await readFile(summary, "utf8")).includes("PatchScope review checklist"),
    );
    await rm(join(variables["report-json"], ".."), {
      recursive: true,
      force: true,
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
test("CLI and Action load explicit configuration and export SARIF", async () => {
  const dir = await mkdtemp(join(tmpdir(), "patchscope-config-"));
  let reportDir;
  try {
    const configPath = join(dir, "config.json");
    await writeFile(configPath, JSON.stringify({ rules: { "workflow-privilege": "off", "deleted-tests": "info" }, suppressions: [{ rule: "destructive-sql", path: "src/db/migrate.sql", reason: "Reviewed disposable fixture." }] }));
    const cli = spawnSync(process.execPath, ["scripts/cli.mjs", "docs/example.diff", "--config", configPath, "--format", "sarif", "--fail-on", "high"], { encoding: "utf8" });
    assert.equal(cli.status, 0, cli.stderr);
    const sarif = JSON.parse(cli.stdout);
    assert.equal(sarif.runs[0].results.filter((r) => r.suppressions).length, 1);
    assert.ok(!sarif.runs[0].results.some((r) => r.ruleId === "workflow-privilege"));
    const output = join(dir, "outputs");
    await writeFile(output, "");
    execFileSync(process.execPath, ["scripts/action.mjs"], { env: { ...process.env, INPUT_DIFF_FILE: "docs/example.diff", RUNNER_TEMP: dir, INPUT_CONFIG_FILE: configPath, INPUT_SUMMARY: "false", GITHUB_OUTPUT: output }, encoding: "utf8" });
    const variables = Object.fromEntries((await readFile(output, "utf8")).trim().split("\n").map((line) => line.split("=")));
    reportDir = join(variables["report-json"], "..");
    assert.equal(variables["high-count"], "0");
    assert.equal(variables["suppressed-count"], "1");
    assert.deepEqual(JSON.parse(await readFile(variables["report-sarif"], "utf8")), sarif);
    await writeFile(configPath, '{"rules":{"tls":"typo"}}');
    const invalid = spawnSync(process.execPath, ["scripts/cli.mjs", "docs/example.diff", "--config", configPath], { encoding: "utf8" });
    assert.equal(invalid.status, 1);
    assert.equal(invalid.stdout, "");
    const action = spawnSync(process.execPath, ["scripts/action.mjs"], { env: { ...process.env, INPUT_DIFF_FILE: "docs/example.diff", RUNNER_TEMP: dir, INPUT_CONFIG_FILE: configPath }, encoding: "utf8" });
    assert.equal(action.status, 1);
  } finally {
    if (reportDir) await rm(reportDir, { recursive: true, force: true });
    await rm(dir, { recursive: true, force: true });
  }
});

test("CLI reports a literal JWT signing key without printing it in terminal or SARIF output", () => {
  const key = "dummy-cli-key";
  const input = `--- a/session.js\n+++ b/session.js\n@@ -0,0 +1 @@\n+jwt.sign(payload, '${key}');\n`;
  for (const args of [[], ["--format", "sarif"]]) {
    const result = spawnSync(process.execPath, ["bin/patchscope.js", "scan", "-", "--fail-on", "high", ...args],
      { input, encoding: "utf8" });
    assert.equal(result.status, 2, result.stderr);
    if (args.length) assert.ok(JSON.parse(result.stdout).runs[0].results.some((item) => item.ruleId === "credential"));
    else assert.match(result.stdout, /A possible credential was added/);
    const output = result.stdout + result.stderr;
    assert.ok(!output.includes(key));
    assert.ok(!output.includes("jwt.sign"));
  }
});

test("critical threshold passes high-only findings and rejects critical findings after export", () => {
  const high = spawnSync(process.execPath, ["bin/patchscope.js", "scan", "docs/example.diff", "--fail-on", "critical", "--format", "sarif"], {
    encoding: "utf8",
  });
  assert.equal(high.status, 0, high.stderr);
  assert.equal(JSON.parse(high.stdout).version, "2.1.0");
  const patch = "--- /dev/null\n+++ b/test-fixture.txt\n@@ -0,0 +1 @@\n+-----" + "BEGIN PRIVATE KEY-----";
  for (const threshold of ["high", "critical"]) {
    const critical = spawnSync(process.execPath, ["bin/patchscope.js", "scan", "-", "--fail-on", threshold, "--format", "markdown"], {
      input: patch, encoding: "utf8",
    });
    assert.equal(critical.status, 2, critical.stderr);
    assert.match(critical.stdout, /^## CRITICAL/m);
    assert.doesNotMatch(critical.stdout, /BEGIN PRIVATE KEY/);
  }
});

test("CLI --demo reviews the bundled sample diff offline in every format", async () => {
  const run = (...options) => spawnSync(process.execPath, [join(process.cwd(), "bin/patchscope.js"), "--demo", ...options], {
    cwd: tmpdir(), encoding: "utf8", env: { ...process.env, NO_COLOR: "1" },
  });
  const { examples } = await import("../src/examples.js");
  const json = run("--format", "json");
  assert.equal(json.status, 0, json.stderr);
  const report = JSON.parse(json.stdout);
  const fromStdin = JSON.parse(execFileSync(process.execPath, ["scripts/cli.mjs", "-", "--format", "json"], { input: examples.release, encoding: "utf8" }));
  assert.deepEqual(report, fromStdin);
  assert.deepEqual(report.findings.map((finding) => finding.rule).sort(),
    ["deleted-tests", "destructive-sql", "lockfile", "workflow-privilege"]);
  assert.match(run().stdout, /^PatchScope \[HIGH\]  4 files/);
  assert.match(run("--format", "markdown").stdout, /PatchScope review checklist/);
  assert.equal(JSON.parse(run("--format", "sarif").stdout).version, "2.1.0");
  assert.equal(run("--fail-on", "high").status, 2);
  for (const options of [["docs/example.diff"], ["-"], ["--staged"], ["--repo", "."], ["--pr", "1"], ["--watch"]]) {
    const result = run(...options);
    assert.equal(result.status, 1, options.join(" "));
    assert.match(result.stderr, /--demo cannot be combined/);
  }
  assert.match(run("init").stderr, /Use patchscope init/);
});

test("CLI --list-rules prints every registered rule as a table and as JSON", async () => {
  const run = (...options) => spawnSync(process.execPath, [join(process.cwd(), "bin/patchscope.js"), "--list-rules", ...options], {
    cwd: tmpdir(), encoding: "utf8",
  });
  const { ruleIds } = await import("../src/config.js");
  const json = run("--format", "json");
  assert.equal(json.status, 0, json.stderr);
  const { rules } = JSON.parse(json.stdout);
  assert.deepEqual(rules.map(({ id }) => id), [...ruleIds]);
  assert.ok(rules.every(({ description }) => description));
  assert.equal(run("--json").stdout, json.stdout);

  const table = run();
  assert.equal(table.status, 0, table.stderr);
  const [header, ...rows] = table.stdout.trimEnd().split("\n").map((line) => line.split(/ {2,}/));
  assert.deepEqual(header, ["Rule ID", "Default severity", "Description"]);
  assert.deepEqual(rows, rules.map(({ id, severities, description }) => [id, severities.join(" or "), description]));

  for (const options of [["docs/example.diff"], ["-"], ["--demo"], ["--staged"], ["--fail-on", "high"], ["--format", "sarif"], ["--markdown"]]) {
    const result = run(...options);
    assert.equal(result.status, 1, options.join(" "));
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /--list-rules can only be combined/);
  }
});

test("--list-rules severities match the README rule table", async () => {
  const { listRules } = await import("../scripts/cli-rules.mjs");
  const readme = await readFile("README.md", "utf8");
  const documented = new Map();
  for (const [, names, severity] of readme.matchAll(/^\| (`[a-z-]+`(?:, `[a-z-]+`)*) \| ([A-Z][a-z]+(?:(?:, | or )[a-z]+)?) \|/gm)) {
    const ids = [...names.matchAll(/`([a-z-]+)`/g)].map(([, id]) => id);
    // "Medium, high" gives one severity to each rule of the row, "Medium or high" both to every rule.
    const each = severity.toLowerCase().split(", ");
    ids.forEach((id, index) => documented.set(id, (each[index] ?? each[0]).split(" or ").sort()));
  }
  assert.deepEqual(Object.fromEntries(documented),
    Object.fromEntries(listRules().map(({ id, severities }) => [id, [...severities].sort()])));
});

test("CLI --only and --skip choose the rules of one scan in every format", async () => {
  const scan = (...options) => spawnSync(process.execPath, ["bin/patchscope.js", "docs/example.diff", ...options], { encoding: "utf8" });
  const rules = (...options) => {
    const result = scan("--format", "json", ...options);
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout).findings.map(({ rule }) => rule).sort();
  };
  const all = ["deleted-tests", "destructive-sql", "lockfile", "workflow-privilege"];
  assert.deepEqual(rules(), all);

  // A single ID, several IDs separated by commas, and a repeated flag.
  assert.deepEqual(rules("--only", "destructive-sql"), ["destructive-sql"]);
  assert.deepEqual(rules("--only", "destructive-sql,lockfile"), ["destructive-sql", "lockfile"]);
  assert.deepEqual(rules("--only", "destructive-sql", "--only", "lockfile, deleted-tests"), ["deleted-tests", "destructive-sql", "lockfile"]);
  assert.deepEqual(rules("--skip", "destructive-sql"), all.filter((rule) => rule !== "destructive-sql"));
  assert.deepEqual(rules("--skip", "destructive-sql,lockfile", "--skip", "deleted-tests"), ["workflow-privilege"]);
  assert.deepEqual(rules("--only", "destructive-sql,lockfile", "--skip", "lockfile"), ["destructive-sql"]);
  assert.deepEqual(rules("--only", "tls"), []);

  // The summary, the threshold and the list of disabled rules follow the chosen rules.
  assert.equal(scan("--fail-on", "high").status, 2);
  const skipped = scan("--json", "--fail-on", "high", "--skip", "destructive-sql");
  assert.equal(skipped.status, 0, skipped.stderr);
  const report = JSON.parse(skipped.stdout);
  assert.equal(report.summary.level, "medium");
  assert.equal(report.summary.counts.high, 0);
  assert.deepEqual(report.configuration.disabledRules, ["destructive-sql"]);

  const table = scan("--format", "table", "--ci", "--only", "destructive-sql").stdout;
  assert.match(table, /  1 findings?\b/);
  assert.match(table, /Potentially destructive SQL/);
  assert.doesNotMatch(table, /dependency reproducibility|test file was removed|workflow privilege/i);
  const markdown = scan("--markdown", "--skip", "destructive-sql,lockfile").stdout;
  assert.match(markdown, /2 review prompts/);
  assert.doesNotMatch(markdown, /DROP or TRUNCATE|compatible lockfile/);
  assert.match(markdown, /Disabled rules: destructive-sql, lockfile\./);
  const sarif = JSON.parse(scan("--format", "sarif", "--only", "lockfile,deleted-tests").stdout).runs[0];
  assert.deepEqual(sarif.results.map(({ ruleId }) => ruleId).sort(), ["deleted-tests", "lockfile"]);
  assert.equal(sarif.properties.disabledRules.length, sarif.tool.driver.rules.length - 2);
  const annotations = scan("--format", "github", "--only", "destructive-sql").stdout.trim().split("\n");
  assert.equal(annotations.length, 1);
  assert.match(annotations[0], /migrate\.sql/);

  // --only runs a rule that the configuration turns off and keeps its severity overrides.
  const directory = await mkdtemp(join(tmpdir(), "patchscope-rules-"));
  try {
    const config = join(directory, "policy.json");
    await writeFile(config, JSON.stringify({ rules: { "destructive-sql": "off", lockfile: "low" } }));
    const findings = (...options) => JSON.parse(scan("--json", "--config", config, ...options).stdout).findings
      .map(({ rule, severity }) => `${rule}:${severity}`).sort();
    assert.deepEqual(findings(), ["deleted-tests:medium", "lockfile:low", "workflow-privilege:medium"]);
    assert.deepEqual(findings("--only", "destructive-sql,lockfile"), ["destructive-sql:high", "lockfile:low"]);
    assert.deepEqual(findings("--skip", "lockfile"), ["deleted-tests:medium", "workflow-privilege:medium"]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("CLI --only and --skip reject unknown, empty and conflicting rule IDs", () => {
  const scan = (...options) => spawnSync(process.execPath, ["bin/patchscope.js", "docs/example.diff", ...options], { encoding: "utf8" });
  for (const [options, message] of [
    [["--only", "no-such-rule"], /Unknown rule ID "no-such-rule" for --only\. Run patchscope --list-rules/],
    [["--skip", "tls,no-such-rule"], /Unknown rule ID "no-such-rule" for --skip/],
    [["--only", "TLS"], /Unknown rule ID "TLS" for --only/],
    [["--skip", "tls,,lockfile"], /--skip expects rule IDs separated by commas/],
    [["--only", ""], /Missing value for --only/],
    [["--skip"], /PatchScope:/],
    [["--only", "tls,lockfile", "--skip", "lockfile", "--skip", "tls"], /--only and --skip leave no rule to run/],
    [["--list-rules", "--only", "tls"], /--list-rules can only be combined/],
    [["--only-rule", "no-such-rule"], /Unknown rule ID "no-such-rule" for --only-rule/],
    [["--ignore-rule", "no-such-rule"], /Unknown rule ID "no-such-rule" for --ignore-rule/],
    [["--only-rule", "tls", "--ignore-rule", "tls"], /leave no rule to run/],
  ]) {
    const result = scan(...options);
    assert.equal(result.status, 1, options.join(" "));
    assert.equal(result.stdout, "");
    assert.match(result.stderr, message);
  }
});

test("CLI --only-rule and --ignore-rule filter rules and align --fail-on exit codes", () => {
  const scan = (...options) => spawnSync(process.execPath, ["bin/patchscope.js", "docs/example.diff", ...options], { encoding: "utf8" });
  const rules = (...options) => {
    const result = scan("--format", "json", ...options);
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout).findings.map(({ rule }) => rule).sort();
  };
  assert.deepEqual(rules("--only-rule", "lockfile"), ["lockfile"]);
  assert.deepEqual(rules("--only-rule", "lockfile", "--only-rule", "deleted-tests"), ["deleted-tests", "lockfile"]);
  assert.deepEqual(rules("--ignore-rule", "destructive-sql", "--ignore-rule", "lockfile"), ["deleted-tests", "workflow-privilege"]);
  assert.deepEqual(rules("--only-rule", "lockfile,destructive-sql", "--ignore-rule", "lockfile"), ["destructive-sql"]);
  assert.deepEqual(rules("--only", "lockfile", "--only-rule", "deleted-tests"), ["deleted-tests", "lockfile"]);
  assert.deepEqual(rules("--skip", "lockfile", "--ignore-rule", "destructive-sql"), ["deleted-tests", "workflow-privilege"]);

  // Exit code aligns with filtered findings when --fail-on is set.
  assert.equal(scan("--fail-on", "high", "--only-rule", "destructive-sql").status, 2);
  assert.equal(scan("--fail-on", "high", "--ignore-rule", "destructive-sql").status, 0);
});

test("CLI --max-findings limits terminal rows without changing the report or threshold", () => {
  const scan = (...args) => spawnSync(process.execPath,
    ["bin/patchscope.js", "docs/example.diff", ...args], { encoding: "utf8" });

  const one = scan("--max-findings", "1");
  assert.equal(one.status, 0, one.stderr);
  assert.match(one.stdout, /1\. \[HIGH\]/);
  assert.doesNotMatch(one.stdout, /2\. \[/);
  assert.match(one.stdout, /3 more findings/);

  const zero = scan("--max-findings", "0", "--fail-on", "high");
  assert.equal(zero.status, 2, zero.stderr);
  assert.doesNotMatch(zero.stdout, /1\. \[/);
  assert.match(zero.stdout, /4 more findings/);

  assert.equal(scan("--quiet", "--max-findings=1").stdout.trim().split("\n").length, 1);
  assert.equal(scan("--max-findings", "10").stdout, scan("--format", "table").stdout);
  assert.equal(scan("--max-findings", "1", "--json").stdout, scan("--json").stdout);
});

test("CLI --max-findings rejects invalid limits", () => {
  for (const value of ["-1", "1.5", "abc", "9007199254740992"]) {
    const result = spawnSync(process.execPath,
      ["bin/patchscope.js", "docs/example.diff", "--max-findings=" + value], { encoding: "utf8" });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /--max-findings must be a non-negative integer/);
  }
});

test("CLI --no-color and NO_COLOR disable color on a terminal", () => {
  const ansi = /\x1b\[[0-9;]*m/;
  const terminal = 'data:text/javascript,Object.defineProperty(process.stdout,"isTTY",{value:true})';
  const env = { ...process.env, TERM: "xterm" };
  delete env.NO_COLOR;
  const scan = (args = [], variables = env) => spawnSync(process.execPath,
    ["--import", terminal, "bin/patchscope.js", "docs/example.diff", "--format", "table", ...args],
    { encoding: "utf8", env: variables });
  const normal = scan();
  assert.equal(normal.status, 0, normal.stderr);
  assert.match(normal.stdout, ansi);
  for (const result of [scan(["--no-color"]), scan([], { ...env, NO_COLOR: "1" })]) {
    assert.equal(result.status, 0, result.stderr);
    assert.doesNotMatch(result.stdout, ansi);
  }
  const help = spawnSync(process.execPath, ["bin/patchscope.js", "--help"], { encoding: "utf8" });
  assert.equal(help.status, 0);
  assert.match(help.stdout, /--no-color/);
});
