import { test } from "node:test";
import assert from "node:assert/strict";
import { analyzeDiff, toMarkdown } from "../src/engine.js";
import { toSarif } from "../src/sarif.js";

const added = (path, lines) => `diff --git a/${path} b/${path}
new file mode 100644
--- /dev/null
+++ b/${path}
@@ -0,0 +1,${lines.length} @@
${lines.map((line) => `+${line}`).join("\n")}`;
const corsFindings = (path, lines) =>
  analyzeDiff(added(path, lines)).findings.filter(({ rule }) => rule === "permissive-cors");

test("wildcard CORS headers and origin options are medium-severity findings", () => {
  const cases = [
    ["nginx/default.conf", "add_header Access-Control-Allow-Origin *;"],
    ["nginx/default.conf", 'add_header Access-Control-Allow-Origin "*" always;'],
    ["infra/httpd.conf", 'Header set Access-Control-Allow-Origin "*"'],
    ["config/headers.json", '  "Access-Control-Allow-Origin": "*"'],
    ["server/api.js", "res.setHeader('Access-Control-Allow-Origin', '*');"],
    ["server/app.ts", "app.use(cors({ origin: '*' }));"],
    ["server/app.ts", 'app.use(cors({ origin: ["*"] }));'],
    ["server/main.py", 'app.add_middleware(CORSMiddleware, allow_origins=["*"])'],
    ["server/main.go", 'c := cors.New(cors.Options{AllowedOrigins: []string{"*"}})'],
    ["config/cors.yaml", "Access-Control-Allow-Origin: *"],
  ];
  for (const [path, line] of cases) {
    const findings = corsFindings(path, [line]);
    assert.equal(findings.length, 1, `${path}: ${line}`);
    assert.equal(findings[0].severity, "medium", `${path}: ${line}`);
    assert.equal(findings[0].line, 1);
    assert.match(findings[0].action, /explicit trusted origins/i);
  }
});

test("permissive CORS paired with credentials is escalated to high severity", () => {
  const inlineCases = [
    ["server/app.js", ["app.use(cors({ origin: true, credentials: true }));"]],
    ["server/app.js", ["app.use(cors({ credentials: true, origin: true }));"]],
    ["server/app.js", ["app.use(cors({ origin: '*', credentials: true }));"]],
    ["server/main.py", ['app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_credentials=True)']],
  ];
  for (const [path, lines] of inlineCases) {
    const findings = corsFindings(path, lines);
    assert.equal(findings.length, 1, lines[0]);
    assert.equal(findings[0].severity, "high", lines[0]);
    assert.equal(findings[0].line, 1);
    assert.match(findings[0].action, /explicit allowlist/i);
  }

  const multilineCases = [
    [
      "server/app.js",
      [
        "app.use(cors({",
        "  origin: true,",
        "  methods: ['GET', 'POST'],",
        "  credentials: true,",
        "}));",
      ],
      4,
    ],
    [
      "nginx/default.conf",
      [
        "add_header Access-Control-Allow-Origin *;",
        "add_header Access-Control-Allow-Credentials true;",
      ],
      2,
    ],
    [
      "server/main.py",
      [
        "app.add_middleware(",
        "    CORSMiddleware,",
        '    allow_origins=["*"],',
        "    allow_credentials=True,",
        ")",
      ],
      4,
    ],
  ];
  for (const [path, lines, expectedLine] of multilineCases) {
    const findings = corsFindings(path, lines);
    assert.equal(findings.length, 1, path);
    assert.equal(findings[0].severity, "high", path);
    assert.equal(findings[0].line, expectedLine, path);
  }
});

test("adding credentials next to an existing wildcard or reflected origin is caught", () => {
  const diff = [
    "diff --git a/server/app.js b/server/app.js",
    "--- a/server/app.js",
    "+++ b/server/app.js",
    "@@ -1,3 +1,4 @@",
    " app.use(cors({",
    "   origin: true,",
    "+  credentials: true,",
    " }));",
  ].join("\n");
  const findings = analyzeDiff(diff).findings.filter(({ rule }) => rule === "permissive-cors");
  assert.equal(findings.length, 1);
  assert.equal(findings[0].severity, "high");
  assert.equal(findings[0].line, 3);
});

test("explicit allowlists, comments, non-credential origin: true, and distant lines are not findings", () => {
  const safeLines = [
    "res.setHeader('Access-Control-Allow-Origin', 'https://app.example.com');",
    "add_header Access-Control-Allow-Origin https://app.example.com;",
    "app.use(cors({ origin: 'https://app.example.com', credentials: true }));",
    "app.use(cors({ origin: false, credentials: true }));",
    "app.use(cors({ origin: true }));",
    "const request = fetch(url, { credentials: true });",
    "// res.setHeader('Access-Control-Allow-Origin', '*');",
    "# Access-Control-Allow-Origin: *",
    "/* cors({ origin: true, credentials: true }) */",
    "const origin = 'https://app.example.com'; // not origin: '*'",
  ];
  assert.deepEqual(corsFindings("server/app.js", safeLines), []);

  const distant = [
    "const a = { origin: true };",
    ...Array.from({ length: 12 }, (_, i) => `const line${i} = ${i};`),
    "const b = { credentials: true };",
  ];
  assert.deepEqual(corsFindings("server/app.js", distant), []);
});

test("tests, markdown docs, fixtures, and removed lines are skipped", () => {
  for (const path of [
    "README.md",
    "docs/cors.md",
    "docs/nginx.conf",
    "tests/cors.test.js",
    "src/server.spec.ts",
    "tests/fixtures/cors.js",
    "testdata/headers.conf",
  ]) {
    assert.deepEqual(
      corsFindings(path, ["res.setHeader('Access-Control-Allow-Origin', '*');", "cors({ origin: true, credentials: true })"]),
      [],
      path,
    );
  }

  const removed = [
    "diff --git a/server/app.js b/server/app.js",
    "--- a/server/app.js",
    "+++ b/server/app.js",
    "@@ -1,2 +1,2 @@",
    "-res.setHeader('Access-Control-Allow-Origin', '*');",
    "+res.setHeader('Access-Control-Allow-Origin', 'https://app.example.com');",
  ].join("\n");
  assert.deepEqual(analyzeDiff(removed).findings.filter(({ rule }) => rule === "permissive-cors"), []);
});

test("a file emits one focused finding that reaches Markdown, SARIF, and policy overrides", () => {
  const diff = added("server/app.js", [
    "res.setHeader('Access-Control-Allow-Origin', '*');",
    "app.use(cors({ origin: '*', credentials: true }));",
  ]);
  const report = analyzeDiff(diff);
  const matches = report.findings.filter(({ rule }) => rule === "permissive-cors");
  assert.equal(matches.length, 1);
  assert.equal(matches[0].severity, "high");
  assert.equal(matches[0].line, 2);
  assert.ok(toMarkdown(report).includes(matches[0].action));
  assert.ok(toSarif(report).runs[0].results.some(({ ruleId }) => ruleId === "permissive-cors"));

  const overridden = analyzeDiff(diff, { rules: { "permissive-cors": "low" } });
  assert.equal(overridden.findings.find(({ rule }) => rule === "permissive-cors")?.severity, "low");
  const disabled = analyzeDiff(diff, { rules: { "permissive-cors": "off" } });
  assert.equal(disabled.findings.find(({ rule }) => rule === "permissive-cors"), undefined);
});
