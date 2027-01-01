import { test } from "node:test";
import assert from "node:assert/strict";
import { analyzeDiff } from "../src/engine.js";

const binary = (path) => `diff --git a/${path} b/${path}\nnew file mode 100644\nindex 0000000..1111111\nBinary files /dev/null and b/${path} differ`;
const text = (path, lines, from = "/dev/null") =>
  `diff --git a/${path} b/${path}\n${from === "/dev/null" ? "new file mode 100644\n" : ""}--- ${from}\n+++ b/${path}\n@@ -0,0 +1,${lines.length} @@\n${lines.map((line) => `+${line}`).join("\n")}`;
const find = (diff, options) => analyzeDiff(diff, options).findings.filter(({ rule }) => rule === "local-data-file");
const pem = (label) => [`-----BEGIN ${label}-----`, "MIIB", `-----END ${label}-----`];

test("an added database, dump or backup is a medium finding that names the ignore pattern", () => {
  for (const [path, pattern] of [
    ["data/app.sqlite", "*.sqlite"], ["app.sqlite3", "*.sqlite3"], ["local.db", "*.db"], ["users.dump", "*.dump"],
    ["backup/users.sql.gz", "*.sql.gz"], ["config.php.BAK", "*.bak"],
  ]) {
    const [finding, ...rest] = find(binary(path));
    assert.deepEqual(rest, [], path);
    assert.equal(finding.severity, "medium", path);
    assert.equal(finding.path, path);
    assert.ok(finding.action.includes(`add ${pattern} to .gitignore`), finding.action);
  }
});

test("an added key store is a high finding", () => {
  for (const path of ["certs/release.p12", "client.pfx", "app/release.jks", "release.keystore"])
    assert.equal(find(binary(path))[0]?.severity, "high", path);
  assert.equal(find(text("server.pem", pem("PRIVATE KEY"))).length, 1);
  assert.equal(find(text("server.pem", [...pem("CERTIFICATE"), ...pem("RSA PRIVATE KEY")])).length, 1);
});

test("certificates, public keys, other files, tests, docs and fixtures are not findings", () => {
  for (const label of ["CERTIFICATE", "PUBLIC KEY", "RSA PUBLIC KEY"])
    assert.deepEqual(find(text("ca.pem", pem(label))), [], label);
  for (const path of ["migrations/001_users.sql", "src/db.js", "db/index.ts", "logo.png", "app.zip",
    "tests/app.sqlite", "docs/example.db", "fixtures/users.dump", "testdata/server.p12"])
    assert.deepEqual(find(binary(path)), [], path);
});

test("an added credential file is a high finding that names what to ignore", () => {
  for (const [path, ignored] of [
    ["id_rsa", "id_rsa"], ["deploy/keys/id_ed25519", "id_ed25519"], ["id_dsa", "id_dsa"], [".ssh/id_ecdsa_sk", "id_ecdsa_sk"],
    ["credentials.json", "credentials.json"], ["config/service-account.json", "service-account.json"],
    ["home/.aws/credentials", ".aws/credentials"], [".netrc", ".netrc"], [".pypirc", ".pypirc"], ["www/.htpasswd", ".htpasswd"],
  ]) {
    const [finding, ...rest] = find(text(path, ["value"]));
    assert.deepEqual(rest, [], path);
    assert.equal(finding.severity, "high", path);
    assert.equal(finding.title, "A credential file was added");
    assert.ok(finding.action.includes(`add ${ignored} to .gitignore`), finding.action);
  }
});

test("public keys, examples, translations and similar names are not credential files", () => {
  for (const path of ["id_rsa.pub", "keys/id_ed25519.pub", "credentials.example.json", "credentials.sample.json",
    "credentials.json.example", "credentials.json.enc", "src/credentials.js", "aws-credentials.json", "src/id_rsa/index.js",
    "aws/credentials", "my.netrc", ".htaccess", ".npmrc", "locales/en/credentials.json", "src/i18n/credentials.json",
    "schemas/credentials.json", "docs/credentials.json", "tests/id_rsa", "fixtures/id_rsa", "testdata/.netrc"])
    assert.deepEqual(find(text(path, ["value"])), [], path);
});

test("only newly added files count", () => {
  assert.deepEqual(find(text("credentials.json", ["value"], "a/credentials.json")), []);
  assert.deepEqual(find("diff --git a/id_rsa b/id_rsa\ndeleted file mode 100644\n--- a/id_rsa\n+++ /dev/null\n@@ -1 +0,0 @@\n-value"), []);
  assert.deepEqual(find("diff --git a/app.db b/app.db\nindex 1111111..2222222 100644\nBinary files a/app.db and b/app.db differ"), []);
  assert.deepEqual(find("diff --git a/app.db b/app.db\ndeleted file mode 100644\nindex 1111111..0000000\nBinary files a/app.db and /dev/null differ"), []);
});

test("the general binary prompt is replaced, but not when the rule is off or the file is large", () => {
  const binaries = (diff, options) => analyzeDiff(diff, options).findings.filter(({ rule }) => rule === "binary").length;
  assert.equal(binaries(binary("app.db")), 0);
  assert.equal(binaries(binary("app.db"), { rules: { "local-data-file": "off" } }), 1);
  const large = "diff --git a/app.db b/app.db\nnew file mode 100644\nindex 0000000..1111111\nGIT binary patch\nliteral 2000000\nzcmV-0\n\nliteral 0\nHcmV?d00001\n";
  assert.equal(binaries(large), 1);
  assert.equal(find(large).length, 1);
});
