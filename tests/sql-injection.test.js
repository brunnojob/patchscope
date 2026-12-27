import { test } from "node:test";
import assert from "node:assert/strict";
import { analyzeDiff } from "../src/engine.js";

const added = (path, lines) => `diff --git a/${path} b/${path}
new file mode 100644
--- /dev/null
+++ b/${path}
@@ -0,0 +1,${lines.length} @@
${lines.map((line) => `+${line}`).join("\n")}`;
const sqlFindings = (diff, config) => analyzeDiff(diff, config).findings.filter(({ rule }) => rule === "sql-injection");
const flagged = (line, path = "src/db.js") => sqlFindings(added(path, ["const a = 1;", line]));

test("interpolated templates that build SQL are flagged", () => {
  for (const line of [
    "db.query(`SELECT * FROM users WHERE id = ${id}`);",
    "const q = `DELETE FROM users WHERE id = ${req.params.id}`;",
    "return `UPDATE users SET name = '${name}' WHERE id = 1`;",
    "const q = `INSERT INTO logs (message) VALUES ('${message}')`;",
    "const q = `select * from users where id = ${id}`;",
    "const q = `select name from users where id = ${id}`;",
    "db.query(`select name from ${table}`);",
    "prisma.$queryRawUnsafe(`SELECT * FROM users WHERE id = ${id}`);",
    "const build = (id) => `SELECT * FROM users WHERE id = ${id}`;",
    "const q = `SELECT * FROM users WHERE id = ${id}",
    "const q = `SELECT * FROM users WHERE a = $1 AND b = ${b}`;",
    "const q = `SELECT * FROM users WHERE id IN (${request.placeholders})`;",
  ]) {
    const findings = flagged(line);
    assert.equal(findings.length, 1, line);
    assert.equal(findings[0].line, 2);
    assert.equal(findings[0].severity, "medium");
  }
});

test("values concatenated into SQL are flagged in each supported language", () => {
  for (const extension of ["js", "mjs", "cjs", "ts", "mts", "cts", "tsx", "py", "rb", "go", "java", "kt", "cs", "scala", "swift"])
    for (const line of [
      'q = "SELECT * FROM users WHERE id = " + id',
      'q = "DELETE FROM users WHERE name = \'" + name + "\'"',
      'q = "SELECT " + column + " FROM users"',
      'q = "SELECT * FROM " + "users WHERE id = " + id',
      'db.query("select name from users where id = " + id, done)',
    ])
      assert.equal(flagged(line, `src/db.${extension}`).length, 1, `${extension}: ${line}`);
});

test("parameterized and constant queries are not flagged", () => {
  for (const line of [
    'db.query("SELECT * FROM users WHERE id = ?", [id]);',
    'db.query("SELECT * FROM users WHERE id = $1", [id]);',
    'db.query("SELECT * FROM users WHERE id = :id", { id });',
    'db.query("SELECT * FROM users WHERE id = ?", [prefix + id]);',
    'db.query("SELECT * FROM users " + "WHERE id = ?", [id]);',
    "db.query(`SELECT * FROM users WHERE id = $1`, [id]);",
    "const rows = await sql`SELECT * FROM users WHERE id = ${id}`;",
    "const rows = await sql<User[]>`SELECT * FROM users WHERE id = ${id}`;",
    "await prisma.$queryRaw`SELECT * FROM users WHERE id = ${id}`;",
    "db.query(`SELECT * FROM users WHERE id = $${index}`, values);",
    'db.query("SELECT * FROM users WHERE id = $" + index, values);',
    'db.query(`SELECT * FROM users WHERE id IN (${ids.map(() => "?").join(",")})`, ids);',
    "db.query(`SELECT * FROM users WHERE id IN (${placeholders})`, ids);",
    "db.query(`SELECT * FROM ${USERS_TABLE} WHERE id = ?`, [id]);",
    'db.query("SELECT * FROM " + Tables.USERS + " WHERE id = ?", id);',
    'db.query("SELECT * FROM users LIMIT " + 10);',
    "const q = `SELECT * FROM users WHERE id = \\${id}`;",
  ])
    assert.equal(flagged(line).length, 0, line);
});

test("prose, comments and unrelated strings are not flagged", () => {
  for (const line of [
    "const label = `Select a file from ${folder}`;",
    "const label = `select one from ${list}`;",
    'const label = "Delete from " + name;',
    "const label = `Update ${name} set`;",
    'const selector = "select" + suffix;',
    "run(); // `SELECT * FROM users WHERE id = ${id}`",
    'run(); /* "SELECT * FROM users WHERE id = " + id */',
    'log("SELECT * FROM users"); total = a + b;',
  ])
    assert.equal(flagged(line).length, 0, line);
  assert.equal(flagged('run()  # "SELECT * FROM users WHERE id = " + id', "src/db.py").length, 0);
});

test("only added lines in source files are checked", () => {
  const line = 'const q = "SELECT * FROM users WHERE id = " + id;';
  for (const path of ["src/a.css", "docs/db.js", "README.md", "fixtures/db.js", "tests/db.js", "src/db.test.js"])
    assert.equal(flagged(line, path).length, 0, path);
  assert.equal(sqlFindings(`diff --git a/src/db.js b/src/db.js
--- a/src/db.js
+++ b/src/db.js
@@ -1,2 +1,2 @@
 ${line}
-${line}
+const q = 1;`).length, 0);
});

test("the severity can be changed or turned off", () => {
  const diff = added("src/db.js", ["db.query(`SELECT * FROM users WHERE id = ${id}`);"]);
  assert.equal(sqlFindings(diff, { rules: { "sql-injection": "high" } })[0].severity, "high");
  assert.equal(sqlFindings(diff, { rules: { "sql-injection": "off" } }).length, 0);
});
