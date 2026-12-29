import { test } from "node:test";
import assert from "node:assert/strict";
import { parseDiff, analyzeDiff, toMarkdown, limits } from "../src/engine.js";
import { examples, productionHotfixPolicy } from "../src/examples.js";
const patch = (path, body) =>
  `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n${body}`;
test("release example reports workflow privileges, destructive SQL, removed tests and manifest context", () => {
  const report = analyzeDiff(examples.release);
  assert.equal(report.summary.files, 4);
  assert.equal(report.summary.counts.high, 1);
  for (const rule of [
    "workflow-privilege",
    "destructive-sql",
    "deleted-tests",
    "lockfile",
  ])
    assert.ok(report.findings.some((f) => f.rule === rule));
});
test("the production hotfix demo yields the documented gate findings", () => {
  const report = analyzeDiff(examples.hotfix, productionHotfixPolicy);
  assert.equal(report.incomplete, false);
  assert.equal(report.summary.level, "critical");
  assert.deepEqual(report.findings.map(({ rule, severity, path, line }) => [rule, severity, path, line]), [
    ["credential", "critical", "config/production.json", 3],
    ["workflow-privilege", "high", ".github/workflows/deploy.yml", 3],
    ["unpinned-action", "high", ".github/workflows/deploy.yml", 8],
    ["deleted-tests", "high", "tests/auth.test.js", null],
  ]);
});
test("hunk line numbers stay accurate through removals, additions and context", () => {
  const file = parseDiff(
    patch("app.js", "@@ -10,3 +20,4 @@\n same\n-old\n+new\n+extra\n end"),
  ).files[0];
  assert.deepEqual(
    file.lines.filter((l) => l.kind === "add").map((l) => l.new),
    [21, 22],
  );
  assert.equal(file.additions, 2);
  assert.equal(file.deletions, 1);
});
test("a line beginning with +++ inside a hunk is content, not a file header", () => {
  const file = parseDiff(patch("app.txt", "@@ -1 +1 @@\n-old\n+++value"))
    .files[0];
  assert.equal(file.lines.at(-1).text, "++value");
  assert.equal(file.additions, 1);
});
test("plain unified diffs with consecutive files remain separate", () => {
  const parsed = parseDiff(
    "--- a/one.txt\n+++ b/one.txt\n@@ -1 +1 @@\n-a\n+b\n--- a/two.txt\n+++ b/two.txt\n@@ -1 +1 @@\n-c\n+d",
  );
  assert.deepEqual(
    parsed.files.map((f) => f.path),
    ["one.txt", "two.txt"],
  );
});
test("renames preserve a real a/ directory in rename metadata", () => {
  const file = parseDiff(
    "diff --git a/a/old.js b/a/new.js\nsimilarity index 100%\nrename from a/old.js\nrename to a/new.js",
  ).files[0];
  assert.equal(file.status, "renamed");
  assert.equal(file.path, "a/new.js");
  assert.equal(file.previousPath, "a/old.js");
});
test("diff.mnemonicPrefix headers give repository paths", () => {
  const { files } = parseDiff([
    "diff --git c/src/my app.js i/src/my app.js\n--- c/src/my app.js\t\n+++ i/src/my app.js\t\n@@ -1 +1 @@\n-a\n+b",
    "diff --git i/src/new.js w/src/new.js\nnew file mode 100644\n--- /dev/null\n+++ w/src/new.js\n@@ -0,0 +1 @@\n+a",
    'diff --git "c/caf\\303\\251.js" "w/caf\\303\\251.js"\n--- "c/caf\\303\\251.js"\n+++ "w/caf\\303\\251.js"\n@@ -1 +1 @@\n-a\n+b',
    "diff --git c/i/old.js i/i/new.js\nsimilarity index 90%\nrename from i/old.js\nrename to i/new.js\n--- c/i/old.js\n+++ i/i/new.js\n@@ -1 +1 @@\n-a\n+b",
    "diff --git i/my run.sh w/my run.sh\nold mode 100644\nnew mode 100755",
  ].join("\n"));
  assert.deepEqual(files.map(({ path, previousPath, status }) => [path, previousPath, status]), [
    ["src/my app.js", "src/my app.js", "modified"],
    ["src/new.js", null, "added"],
    ["café.js", "café.js", "modified"],
    ["i/new.js", "i/old.js", "renamed"],
    ["my run.sh", null, "modified"],
  ]);
});
test("a blank context line may lack its leading space", () => {
  const body = "@@ -1,4 +1,4 @@\n one\n \n-old\n+new\n \n";
  const expected = parseDiff(patch("app.js", body));
  assert.equal(expected.incomplete, false);
  assert.deepEqual(parseDiff(patch("app.js", body.replace(/^ $/gm, ""))), expected);
  assert.equal(parseDiff(patch("app.js", "@@ -1,2 +1,2 @@\n-old\n+new\n")).incomplete, true);
});
test("renames and copies keep complete paths with any prefix setting", () => {
  // Headers as git diff -M -C writes them with each prefix setting.
  const moves = [
    ["rename", "a/one.js", "lib/one.js"],
    ["rename", "b/two.js", "a/two.js"],
    ["rename", "lib/three.js", "b/three.js"],
    ["rename", "a/five.js", "b/five.js"],
    ["rename", "my dir/four.js", "a/four new.js"],
    ["copy", "a/six.js", "b/six.js"],
  ];
  const tab = (path) => path.includes(" ") ? "\t" : "";
  for (const [source, destination] of [["", ""], ["a/", "b/"], ["i/", "w/"], ["old/", "new/"]]) {
    const { files, incomplete } = parseDiff(moves.map(([operation, from, to]) => [
      `diff --git ${source}${from} ${destination}${to}`,
      "similarity index 98%",
      `${operation} from ${from}`,
      `${operation} to ${to}`,
      "index 024a7ae..41ffe70 100644",
      `--- ${source}${from}${tab(from)}`,
      `+++ ${destination}${to}${tab(to)}`,
      "@@ -30 +30,2 @@",
      " last",
      "+extra",
    ].join("\n")).join("\n"));
    assert.equal(incomplete, false);
    assert.deepEqual(
      files.map(({ status, previousPath, path, additions }) => [status, previousPath, path, additions]),
      moves.map(([operation, from, to]) => [operation === "copy" ? "copied" : "renamed", from, to, 1]),
    );
  }
});
test("a one-letter directory in a patch without prefixes is kept", () => {
  const file = parseDiff("diff --git i/app.js i/app.js\n--- i/app.js\n+++ i/app.js\n@@ -1 +1 @@\n-a\n+b").files[0];
  assert.equal(file.path, "i/app.js");
  assert.equal(file.status, "modified");
});
test("diff.noprefix headers give complete repository paths", () => {
  const { files } = parseDiff([
    "diff --git docs/my logo.png docs/my logo.png\nnew file mode 100644\nBinary files /dev/null and docs/my logo.png differ",
    "diff --git my run.sh my run.sh\nold mode 100644\nnew mode 100755",
    'diff --git "caf\\303\\251 1.sh" "caf\\303\\251 1.sh"\nold mode 100644\nnew mode 100755',
    "diff --git a/app.js a/app.js\n--- a/app.js\n+++ a/app.js\n@@ -1 +1 @@\n-a\n+b",
    "diff --git b/new.js b/new.js\nnew file mode 100644\n--- /dev/null\n+++ b/new.js\n@@ -0,0 +1 @@\n+a",
    "diff --git a/app.js b/app.js\n--- a/app.js\n+++ b/app.js\n@@ -1 +1 @@\n-a\n+b",
  ].join("\n"));
  assert.deepEqual(files.map(({ path, previousPath, status }) => [path, previousPath, status]), [
    ["docs/my logo.png", null, "added"],
    ["my run.sh", null, "modified"],
    ["café 1.sh", null, "modified"],
    ["a/app.js", "a/app.js", "modified"],
    ["b/new.js", null, "added"],
    ["app.js", "app.js", "modified"],
  ]);
});
test("quoted filenames with spaces and UTF-8 octal escapes are decoded", () => {
  const file = parseDiff(
    'diff --git "a/caf\\303\\251 file.txt" "b/caf\\303\\251 file.txt"\n--- "a/caf\\303\\251 file.txt"\n+++ "b/caf\\303\\251 file.txt"\n@@ -1 +1 @@\n-a\n+b',
  ).files[0];
  assert.equal(file.path, "café file.txt");
});
test("only added lines trigger credential or SQL rules", () => {
  const report = analyzeDiff(
    patch("query.sql", "@@ -1,2 +1 @@\n-DROP TABLE users;\n SELECT 1;"),
  );
  assert.equal(report.findings.filter((f) => f.severity === "high").length, 0);
});
test("credentials are flagged without exposing their literal in either report format", () => {
  const secret = "Synthetic" + "Value".repeat(4);
  const report = analyzeDiff(
    patch("config.json", `@@ -0,0 +1 @@\n+{"api_key": "${secret}"}`),
  );
  assert.ok(report.findings.some((f) => f.rule === "credential"));
  assert.ok(!JSON.stringify(report).includes(secret));
  assert.ok(!toMarkdown(report).includes(secret));
});
test("obvious placeholders are excluded from the credential heuristic", () => {
  const report = analyzeDiff(
    patch("config.py", '@@ -0,0 +1 @@\n+token = "YOUR_TOKEN_GOES_HERE"'),
  );
  assert.ok(!report.findings.some((f) => f.rule === "credential"));
});
test("test skip and TLS bypass are actionable and classified", () => {
  const report = analyzeDiff(
    patch(
      "tests/test_http.py",
      "@@ -0,0 +1,2 @@\n+@pytest.mark.skip\n+response = get(url, verify=False)",
    ),
  );
  assert.ok(
    report.findings.some(
      (f) => f.rule === "test-scope" && f.severity === "medium",
    ),
  );
  assert.ok(
    report.findings.some((f) => f.rule === "tls" && f.severity === "high"),
  );
});
test("binary changes produce an explicit uninspected-content signal", () => {
  const report = analyzeDiff(
    "diff --git a/photo.png b/photo.png\nBinary files a/photo.png and b/photo.png differ",
  );
  assert.equal(report.files[0].binary, true);
  assert.ok(report.findings.some((f) => f.rule === "binary"));
});
test("small documentation patch has no flags", () => {
  const report = analyzeDiff(examples.small);
  assert.equal(report.summary.level, "clear");
  assert.equal(report.summary.additions, 2);
  assert.equal(report.summary.deletions, 1);
});
test("lockfile in patch suppresses dependency reproducibility prompt", () => {
  const report = analyzeDiff(
    patch("package.json", '@@ -1 +1 @@\n-{"x":"1"}\n+{"x":"2"}') +
      "\n" +
      patch("package-lock.json", "@@ -1 +1 @@\n-1\n+2"),
  );
  assert.ok(!report.findings.some((f) => f.rule === "lockfile"));
});
test("deleted lockfiles do not suppress dependency reproducibility prompts", () => {
  const manifest = patch(
    "package.json",
    '@@ -1 +1 @@\n-{"x":"1"}\n+{"x":"2"}',
  );
  for (const lockfile of [
    "diff --git a/package-lock.json b/package-lock.json\ndeleted file mode 100644\n--- a/package-lock.json\n+++ /dev/null\n@@ -1 +0,0 @@\n-old-lock",
    "--- a/package-lock.json\n+++ /dev/null\n@@ -1 +0,0 @@\n-old-lock",
    "diff --git a/package-lock.json b/old-lock.txt\nsimilarity index 100%\nrename from package-lock.json\nrename to old-lock.txt",
  ]) {
    const report = analyzeDiff(`${manifest}\n${lockfile}`);
    const finding = report.findings.find((f) => f.rule === "lockfile");
    assert.ok(finding);
    assert.equal(finding.path, "package.json");
    assert.equal(finding.severity, "medium");
  }
});
test("a replacement lockfile still suppresses the dependency prompt", () => {
  const report = analyzeDiff(
    patch("package.json", '@@ -1 +1 @@\n-{"x":"1"}\n+{"x":"2"}') +
      "\ndiff --git a/package-lock.json b/package-lock.json\ndeleted file mode 100644\n--- a/package-lock.json\n+++ /dev/null\n@@ -1 +0,0 @@\n-old-lock\n" +
      "diff --git a/pnpm-lock.yaml b/pnpm-lock.yaml\nnew file mode 100644\n--- /dev/null\n+++ b/pnpm-lock.yaml\n@@ -0,0 +1 @@\n+lockfileVersion: '9.0'",
  );
  assert.ok(!report.findings.some((f) => f.rule === "lockfile"));
});
test("dependency prompts stay scoped to each package and ecosystem", () => {
  const manifest = (path) => patch(path, '@@ -1 +1 @@\n-{"version":"1"}\n+{"version":"2"}');
  const report = analyzeDiff(
    [manifest("apps/api/package.json"), manifest("apps/web/package.json"),
      manifest("apps/api/package-lock.json"), manifest("apps/web/go.sum")].join("\n"),
  );
  assert.deepEqual(report.findings.filter((f) => f.rule === "lockfile").map((f) => f.path), ["apps/web/go.sum", "apps/web/package.json"]);
});
test("workspace lockfiles are not silently assumed to cover nested packages", () => {
  const report = analyzeDiff(
    patch("apps/web/package.json", '@@ -1 +1 @@\n-{}\n+{"x":1}') + "\n" +
    patch("pnpm-lock.yaml", "@@ -1 +1 @@\n-old\n+new"),
  );
  const finding = report.findings.find((f) => f.rule === "lockfile");
  assert.ok(finding);
  assert.match(finding.reason, /Workspace lockfiles/);
});
test("same-directory Bun and npm shrinkwrap lockfiles are recognized", () => {
  for (const lock of ["bun.lock", "bun.lockb", "npm-shrinkwrap.json"]) {
    const report = analyzeDiff(patch("package.json", '@@ -1 +1 @@\n-{}\n+{"x":1}') + "\n" + patch(lock, "@@ -1 +1 @@\n-old\n+new"));
    assert.ok(!report.findings.some((f) => f.rule === "lockfile"));
  }
});
test("unsupported or empty input fails clearly and size limits are enforced", () => {
  for (const input of ["", "hello", "x".repeat(limits.bytes + 1)])
    assert.throws(() => analyzeDiff(input));
  assert.throws(
    () => parseDiff("diff --git a/a b/a\n".repeat(501)),
    /500-file/,
  );
});
test("Markdown escapes untrusted path markup and does not include raw patch text", () => {
  const report = analyzeDiff(
    patch("src/<img>.js", "@@ -0,0 +1 @@\n+eval(userInput)"),
  );
  const result = toMarkdown(report);
  assert.ok(result.includes("&#60;img&#62;"));
  assert.ok(!result.includes("eval(userInput)"));
});
test("CRLF input and no-newline markers retain line counts", () => {
  const file = parseDiff(
    patch(
      "a.txt",
      "@@ -1 +1 @@\n-old\n+new\n\\ No newline at end of file",
    ).replace(/\n/g, "\r\n"),
  ).files[0];
  assert.equal(file.additions, 1);
  assert.equal(file.deletions, 1);
});

test("incomplete hunks are disclosed even when all changed lines are present", () => {
  const report = analyzeDiff(patch("file.txt", "@@ -1,2 +1,2 @@\n-old\n+new"));
  assert.equal(report.summary.additions, 1);
  assert.equal(report.summary.deletions, 1);
  assert.equal(report.incomplete, true);
  assert.match(report.warnings.join(" "), /incomplete or malformed/);
});

test("destructive SQL is told apart from the truncate CSS class and prose", () => {
  const flagged = (path, text) => analyzeDiff(
    `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -0,0 +1 @@\n+${text}\n`,
  ).findings.some(({ rule }) => rule === "destructive-sql");
  for (const [path, text] of [
    ["src/Card.tsx", '<p className="truncate font-medium">'],
    ["src/Card.vue", '<span class="block truncate text-sm">'],
    ["src/Card.tsx", '<p className="truncate table">'],
    ["src/Card.tsx", '<p className="truncate table text-sm">'],
    ["src/label.ts", 'cn("truncate text-sm", className)'],
    ["README.md", "We truncate long lines."],
  ]) assert.equal(flagged(path, text), false, text);
  for (const [path, text] of [
    ["db/reset.sql", "truncate users;"],
    ["db/reset.sql", "TRUNCATE users;"],
    ["src/reset.ts", 'db.query("TRUNCATE users")'],
    ["src/reset.ts", 'db.query("truncate table users")'],
    ["src/reset.ts", 'db.query("truncate users")'],
    ["src/reset.ts", 'db.execute("TrUnCaTe ONLY users")'],
    ["src/reset.ts", 'sql`truncate users`'],
    ["db/reset.sql", 'truncate "order";'],
    ["src/reset.ts", 'sql`truncate table "order"`'],
    ["src/reset.ts", 'db.query("drop table users")'],
  ]) assert.equal(flagged(path, text), true, text);
});
test("a bare linter or type-checker directive is reported and a justified one is not", () => {
  const bare = analyzeDiff(patch("src/app.ts", "@@ -1,1 +1,2 @@\n const a = 1;\n+// @ts-ignore"));
  assert.deepEqual(
    bare.findings.filter((f) => f.rule === "linter-suppression").map((f) => [f.severity, f.path, f.line]),
    [["low", "src/app.ts", 2]],
  );

  const justified = analyzeDiff(
    patch("src/app.ts", "@@ -1,1 +1,2 @@\n const a = 1;\n+// @ts-ignore: the upstream types are wrong here"),
  );
  assert.equal(justified.findings.some((f) => f.rule === "linter-suppression"), false);
});

test("a Python noqa with a rule list is accepted and a bare one is reported", () => {
  const listed = analyzeDiff(patch("app.py", "@@ -1,1 +1,2 @@\n x = 1\n+y = 2  # noqa: E501"));
  assert.equal(listed.findings.some((f) => f.rule === "linter-suppression"), false);

  const bare = analyzeDiff(patch("app.py", "@@ -1,1 +1,2 @@\n x = 1\n+y = 2  # noqa"));
  assert.ok(bare.findings.some((f) => f.rule === "linter-suppression"));
});

test("suppression directives use the affected language and comment syntax", () => {
  for (const [path, line, expected] of [
    ["scripts/build.sh", "# noqa", false],
    ["src/app.ts", "// noqa", false],
    ["app.py", "# @ts-ignore", false],
    ["app.pyi", "x: int  # NOQA", true],
    ["src/app.js", "/* eslint-disable */", true],
    ["src/app.ts", "// eslint-disable-next-line no-console", false],
  ]) {
    const result = analyzeDiff(patch(path, "@@ -0,0 +1 @@\n+" + line));
    assert.equal(result.findings.some(f => f.rule === "linter-suppression"), expected, path + ": " + line);
  }
});

test("fixtures from real linter output keep a justified suppression quiet", () => {
  for (const [path, line, expected] of [
    ["pkg/__init__.py", "from .client import Client  # noqa: F401", false],
    ["src/types.py", "payload: Any = load()  # type: ignore[assignment]", false],
    ["src/client.py", "import requests  # type: ignore", true],
    ["web/src/api.ts", "// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the SDK types are wrong", false],
  ]) {
    const result = analyzeDiff(patch(path, "@@ -0,0 +1 @@\n+" + line));
    assert.equal(result.findings.some((f) => f.rule === "linter-suppression"), expected, path + ": " + line);
  }
});
