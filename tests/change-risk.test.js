import { test } from "node:test";
import assert from "node:assert/strict";
import { analyzeDiff, parseDiff, toMarkdown, toSarif } from "../src/index.js";

function diff(path, oldLines, newLines) {
  return [
    "diff --git a/" + path + " b/" + path, "--- a/" + path, "+++ b/" + path,
    "@@ -1," + oldLines.length + " +1," + newLines.length + " @@",
    ...oldLines.map((line) => "-" + line), ...newLines.map((line) => "+" + line),
  ].join("\n");
}

const finding = (path, oldLines, newLines, rule) =>
  analyzeDiff(diff(path, oldLines, newLines)).findings.find((item) => item.rule === rule);

test("reports visible signature changes and preserves optional positional additions", () => {
  const rule = "breaking-signature";
  const file = "src/api.ts";
  const original = ["export function load(id: string): Item {"];
  assert.equal(finding(file, original, ["export function load(id: number): Item {"], rule)?.line, 1);
  assert.equal(finding(file, original, ["function load(id: string): Item {"], rule)?.line, null);
  assert.equal(finding(file, original, ["export function load(key: string, cache?: boolean): Item {"], rule), undefined);
  assert.ok(finding(file, original, ["export function load(id: string, cache: boolean): Item {"], rule));
  assert.ok(finding("src/api.py", ["def load(item_id):"], ["def load(key):"], rule));
  assert.equal(finding(file, ["function helper(a) {"], ["function helper(a, b) {"], rule), undefined);
});

test("detects removed literal routes and changed GraphQL or OpenAPI schemas", () => {
  assert.ok(finding("src/routes.js", ['router.get("/accounts", a);'], ['router.post("/accounts", a);'], "breaking-route"));
  assert.equal(finding("src/routes.js", ['router.get("/accounts", a);'], ['router.get("/accounts", b);'], "breaking-route"), undefined);
  assert.ok(finding("src/routes.py", ['@app.get("/accounts")'], ['@app.get("/members")'], "breaking-route"));
  assert.ok(finding("src/routes.py", ['@app.route("/accounts", methods=["GET"])'], ['@app.route("/accounts", methods=["POST"])'], "breaking-route"));
  const gql = ["type User {", "  id: ID!", "}"];
  assert.ok(finding("schema.graphql", gql, ["type User {", "  id: String", "}"], "breaking-schema"));
  assert.equal(finding("schema.graphql", gql, ["type User {", "  id: ID!", "  email: String", "}"], "breaking-schema"), undefined);
  assert.ok(finding("schema.graphql", ["enum State {", "  OPEN", "  CLOSED", "}"], ["enum State {", "  CLOSED", "}"], "breaking-schema"));
  const schema = ["components:", "  schemas:", "    User:", "      type: object", "      properties:", "        email:", "          type: string"];
  assert.ok(finding("openapi.yaml", schema, schema.slice(0, -2), "breaking-schema"));
  assert.ok(finding("openapi.yaml", schema, [...schema, "      required:", "        - email"], "breaking-schema"));
  assert.equal(finding("openapi.yaml", [...schema, "      required: [email]"], schema, "breaking-schema"), undefined);
  assert.ok(finding("openapi.yaml", ["paths:", "  /users:", "    get:"], ["paths:", "  /users:", "    post:"], "breaking-route"));
});

test("detects provider tokens, private key headers and unquoted settings without leaking values", () => {
  const token = "gh" + "p_" + "aB123z".repeat(6);
  const password = "az2848f92188b12cd";
  const patch = [
    diff("src/constants.js", [], ["// " + token, 'const header = "-----BEGIN ' + 'ENCRYPTED PRIVATE KEY-----";']),
    diff("config/.env.production", [], ["APP_PASSWORD=" + password]),
    diff("src/env.js", [], ["const token = process.env.SERVICE_ACCESS_TOKEN;"]),
  ].join("\n");
  const report = analyzeDiff(patch);
  assert.deepEqual(report.findings.filter((item) => item.rule === "credential").map((item) => item.path),
    ["config/.env.production", "src/constants.js"]);
  assert.ok(report.findings.some((item) => item.rule === "private-key"));
  for (const output of [JSON.stringify(report), toMarkdown(report), JSON.stringify(toSarif(report))]) {
    assert.ok(!output.includes(token));
    assert.ok(!output.includes(password));
  }
});

test("flags literal JWT keys and literal fallbacks without including source or key values in reports", () => {
  const key = "dummy-jwt-key";
  for (const line of [
    `jwt.sign(payload, '${key}');`,
    `jwt.sign({ sub: user.id, roles: ["a", "b"] }, "${key}", { expiresIn: "1h" });`,
    `jwt.sign(this.#payload, /* signing key */ '${key}');`,
    "jwt.sign(makePayload(user, 'a,b'), `" + key + "`);",
    "jwt.sign(payload, `" + key + "\\${label}`);",
    `jwt.verify(token, '${key}');`,
    `jwt.verify(token, "${key}", { algorithms: ["HS256"] });`,
    `jwt.sign(payload, process.env.JWT_SECRET || '${key}');`,
    `jwt.verify(token, process.env.JWT_SECRET ?? "${key}");`,
    `jwt.sign(payload, (config.jwt || '${key}'), { expiresIn: "1h" });`,
    `jwt.sign(payload, '');`,
    `jwt.verify(token, "");`,
    `jwt.sign(payload, process.env.JWT_SECRET || '');`,
  ]) {
    const report = analyzeDiff(diff("src/session.js", [], [line]));
    const match = report.findings.find((item) => item.rule === "credential");
    assert.equal(match?.line, 1);
    assert.equal(match.severity, "high");
    for (const output of [JSON.stringify(report), toMarkdown(report), JSON.stringify(toSarif(report))]) {
      assert.ok(!output.includes(key));
      assert.ok(!output.includes("jwt.sign"));
      assert.ok(!output.includes("jwt.verify"));
    }
  }
});

test("ignores removed JWT calls, indirect keys and literals outside the key argument", () => {
  const removed = ["jwt.sign(payload, 'dummy-old-key');"];
  const added = [
    "jwt.sign(payload, process.env.JWT_KEY);",
    "jwt.sign(lookup(user, 'role'), key, 'options');",
    "jwt.sign('user,role', `${key}`);",
    "jwt.sign(payload, 'prefix-' + key);",
    "jwt.verify(token, process.env.JWT_KEY);",
    "jwt.verify(token, `${key}`, { algorithms: ['HS256'] });",
    "jwt.verify(token, keys[0]);",
    "jwt.verify(token, getKey(config.keyName || 'default'));",
    "jwt.verify(token, keyStore[config.name ?? 'default']);",
    "jwt.verify(token, 0);",
    "jwt.sign(payload, key || 'prefix-' + suffix);",
    "$jwt.sign(payload, 'dummy-key');",
    " * jwt.sign(payload, 'dummy-key');",
    "// jwt.sign(payload, 'dummy-key');",
    "/* jwt.sign(payload, 'dummy-key'); */",
    `const example = "jwt.sign(payload, 'dummy-key')";`,
  ];
  assert.equal(finding("src/session.js", removed, added, "credential"), undefined);
});

test("recognizes RSA, OpenSSH and EC private key headers", () => {
  for (const type of ["RSA", "OPENSSH", "EC"]) {
    const header = `-----BEGIN ${type} PRIVATE KEY-----`;
    assert.equal(finding("dummy.pem", [], [header], "private-key")?.severity, "critical");
  }
});

test("groups module impact, flags critical paths and estimates branch deltas", () => {
  const path = "apps/web/src/auth/session.ts";
  const report = analyzeDiff(diff(path, ["if (a) ok();"], [
    "if (a && b) ok();", "if (c || d) ok();", "while (ready) go();", "if (e) ok();",
    '// if (ignored)', 'const label = "if && while";',
  ]));
  assert.deepEqual(report.files[0].branchPoints, { added: 6, removed: 1 });
  assert.equal(report.summary.criticalFiles, 1);
  assert.deepEqual(report.modules[0], {
    name: "apps/web", files: 1, additions: 6, deletions: 1, criticalFiles: 1, level: "medium",
  });
  assert.ok(report.findings.some((item) => item.rule === "branch-complexity"));
  assert.ok(report.findings.some((item) => item.rule === "critical-file"));

  const old = "a/auth/config.yml";
  const next = "settings/config.yml";
  const move = analyzeDiff("diff --git a/" + old + " b/" + next + "\nsimilarity index 100%\nrename from " + old + "\nrename to " + next);
  assert.equal(move.files[0].critical, true);
});

test("counts branches after private names and floor division but not in comments", () => {
  const added = (path, ...lines) => analyzeDiff(diff(path, ["start"], lines)).files[0].branchPoints.added;
  assert.equal(added("src/session.ts", "if (this.#ready && this.#open || force) go();"), 3);
  assert.equal(added("src/session.js", "#active = ready && open;"), 1);
  assert.equal(added("src/pages.py", "half = total // 2 if total and even else 0"), 2);
  assert.equal(added("src/session.ts", "#!/usr/bin/env node", "if (a) go(); // if && while"), 1);
  assert.equal(added("src/pages.py", "# if a and b", "if ready:  # while and or"), 1);
  assert.equal(added("src/pages.rb", "go if ready # while && if"), 1);
  assert.equal(added("src/pages.php", "if ($a) go(); # while && if", "if ($b) go(); // while && if"), 2);
  assert.equal(added("src/Pages.cs", "#if DEBUG && TRACE"), 0);

  const report = analyzeDiff(diff("src/queue.js", ["start"], [
    "if (this.#ready && this.#open) a();", "if (this.#busy || this.#full) b();", "if (this.#next ?? this.#last) c();",
  ]));
  assert.ok(report.findings.some((item) => item.rule === "branch-complexity"));
});

test("handles Git path headers with spaces and copy-only metadata", () => {
  const binary = parseDiff("diff --git a/space b/nested.bin b/space b/nested.bin\nBinary files a/space b/nested.bin and b/space b/nested.bin differ");
  assert.equal(binary.files[0].path, "space b/nested.bin");
  assert.equal(binary.files[0].binary, true);
  const spaced = parseDiff(diff(" space.txt ", ["old"], ["new"]));
  assert.equal(spaced.files[0].path, " space.txt ");
  const escaped = '"a/literal\\\\303"';
  const literal = parseDiff(`diff --git ${escaped} ${escaped.replace("a/", "b/")}\nold mode 100644\nnew mode 100755`);
  assert.equal(literal.files[0].path, "literal\\303");
  const copied = parseDiff("diff --git a/old b/new\nsimilarity index 100%\ncopy from old\ncopy to new");
  assert.equal(copied.files[0].status, "copied");
  assert.equal(copied.files[0].previousPath, "old");
});

test("lines left out of an edited copy are not removals from the original", () => {
  const edited = (operation, from, to, hunk) =>
    `diff --git a/${from} b/${to}\nsimilarity index 80%\n${operation} from ${from}\n${operation} to ${to}\n--- a/${from}\n+++ b/${to}\n${hunk}\n`;
  const rules = (operation, ...args) =>
    analyzeDiff(edited(operation, ...args)).findings.map(({ rule }) => rule);
  const { files } = parseDiff(edited("copy", "src/a.js", "src/b.js", "@@ -1 +1 @@\n-a\n+b"));
  assert.deepEqual(files.map(({ path, previousPath, status }) => [path, previousPath, status]), [["src/b.js", "src/a.js", "copied"]]);
  for (const [rule, ...args] of [
    ["breaking-signature", "src/a.js", "src/b.js", "@@ -1,2 +1 @@\n export const a = 1;\n-export function load(id) {}"],
    ["gitignore-secret", ".gitignore", "packages/b/.gitignore", "@@ -1,2 +1 @@\n dist/\n-.env"],
    ["ci-check-removed", ".github/workflows/ci.yml", ".github/workflows/docs.yml",
      "@@ -1,6 +1,5 @@\n on: push\n jobs:\n   test:\n     steps:\n-      - run: npm run lint\n       - run: npm test"],
    ["test-scope", "tests/a.test.js", "tests/b.test.js", "@@ -1,2 +1 @@\n const a = load();\n-assert.equal(a, 1);"],
  ]) {
    assert.ok(rules("rename", ...args).includes(rule), rule);
    assert.ok(!rules("copy", ...args).includes(rule), rule);
  }
  // The manifest of the original folder is still there, so it needs no lockfile change.
  const lock = "diff --git a/b/package-lock.json b/b/package-lock.json\nnew file mode 100644\n--- /dev/null\n+++ b/b/package-lock.json\n@@ -0,0 +1 @@\n+{}\n";
  const manifest = ["a/package.json", "b/package.json", '@@ -1 +1 @@\n-{"name":"a"}\n+{"name":"b"}'];
  const lockfile = (operation) => analyzeDiff(edited(operation, ...manifest) + lock).findings.some(({ rule }) => rule === "lockfile");
  assert.equal(lockfile("rename"), true);
  assert.equal(lockfile("copy"), false);
});
