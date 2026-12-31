import { test } from "node:test";
import assert from "node:assert/strict";
import { analyzeDiff } from "../src/engine.js";

const added = (path, lines) => `diff --git a/${path} b/${path}\nnew file mode 100644\n--- /dev/null\n+++ b/${path}\n@@ -0,0 +1,${lines.length} @@\n${lines.map((line) => `+${line}`).join("\n")}`;
const destructive = (diff) => analyzeDiff(diff).findings.filter(({ rule }) => rule === "destructive-sql");
const lines = (path, ...text) => destructive(added(path, text)).map(({ line }) => line);

test("risky statements in a migration are high findings at their first line", () => {
  for (const [line, ...text] of [
    [1, "ALTER TABLE users DROP COLUMN email;"],
    [2, "alter table users", "  drop column email;"],
    [1, "DELETE FROM sessions;"],
    [1, "delete from sessions"],
    [2, "-- every price", "UPDATE products", "SET price = price * 1.1;"],
    [1, "UPDATE a SET total = (SELECT sum(x) FROM b WHERE b.a = a.id);"],
    [1, "UPDATE notes SET body = 'only WHERE needed';"],
    [1, "UPDATE notes SET done = true -- WHERE id = 1", ";"],
    [1, "BEGIN; DELETE FROM sessions; COMMIT;"],
    [2, "DELETE FROM a WHERE id = 1;", "DELETE FROM b;"],
    [1, 'DELETE FROM "where";'],
  ]) assert.deepEqual(lines("db/001.sql", ...text), [line], text.join("\n"));

  const [finding] = destructive(added("db/001.sql", ["DELETE FROM sessions;"]));
  assert.equal(finding.severity, "high");
  assert.match(finding.reason, /no WHERE clause/);
  assert.match(finding.action, /every row/);
});

test("statements that name their rows, and other uses of the words, stay quiet", () => {
  for (const text of [
    ["DELETE FROM sessions WHERE expires_at < now();"],
    ["DELETE FROM sessions", "WHERE expires_at < now();"],
    ["UPDATE users", "SET active = false", "WHERE id = 1;"],
    ["UPDATE a JOIN b ON a.id = b.id SET a.x = b.x;"],
    ["INSERT INTO a VALUES (1) ON CONFLICT (id) DO UPDATE SET x = 1;"],
    ["CREATE TABLE b (a_id int REFERENCES a ON DELETE CASCADE);"],
    ["CREATE TRIGGER t AFTER UPDATE ON a FOR EACH ROW EXECUTE FUNCTION f();"],
    ["SELECT * FROM a FOR UPDATE;"],
    ["GRANT SELECT, UPDATE, DELETE ON a TO app;"],
    ["-- DELETE FROM sessions;", "SELECT 1;"],
    ["-- DROP TABLE users;"],
    ["/* DROP TABLE users;", "DELETE FROM sessions;", "*/ SELECT 1;"],
    ["SELECT 1 /* TRUNCATE users */;"],
    ["INSERT INTO log VALUES ('DROP TABLE users; DELETE FROM a;');"],
  ]) assert.deepEqual(lines("db/001.sql", ...text), [], text.join("\n"));
});

test("a column dropped without the word COLUMN is reported", () => {
  for (const [line, ...text] of [
    [1, "ALTER TABLE users DROP email;"],
    [1, "alter table users drop email"],
    [2, "ALTER TABLE users", "  DROP email;"],
    [2, "ALTER TABLE users", "  DROP IF EXISTS email;"],
    [1, "ALTER TABLE IF EXISTS ONLY app.users DROP email CASCADE;"],
    [1, 'ALTER TABLE "app"."users" DROP "email";'],
    [1, "ALTER TABLE `users` DROP `email`;"],
    [1, "ALTER TABLE [dbo].[users] DROP [email];"],
    [1, "ALTER TABLE users DROP (email, phone);"],
    [3, "ALTER TABLE users", "  ADD phone varchar(20),", "  DROP email;"],
  ]) assert.deepEqual(lines("db/001.sql", ...text), [line], text.join("\n"));

  for (const text of [
    ["ALTER TABLE users DROP CONSTRAINT users_email_key;"],
    ["ALTER TABLE users", "  DROP CONSTRAINT IF EXISTS users_email_key;"],
    ["ALTER TABLE users DROP INDEX email_idx, DROP PRIMARY KEY, DROP FOREIGN KEY fk;"],
    ["ALTER TABLE users ALTER COLUMN email DROP NOT NULL;"],
    ["ALTER TABLE users ALTER email DROP DEFAULT, ALTER age DROP IDENTITY IF EXISTS;"],
    ["ALTER TABLE users ADD phone text;", "DROP VIEW active_users;"],
    ["ALTER TABLE users ADD note text DEFAULT 'a, DROP b';"],
    ["-- ALTER TABLE users DROP email;"],
    ["DROP INDEX email_idx;"],
  ]) assert.deepEqual(lines("db/001.sql", ...text), [], text.join("\n"));

  for (const text of [
    'await knex.raw("ALTER TABLE users DROP email");',
    'await knex.raw("alter table users drop email");',
    "cursor.execute('ALTER TABLE users ADD phone text, DROP email')",
  ]) assert.deepEqual(lines("migrations/003.js", text), [1], text);

  for (const text of [
    'await knex.raw("ALTER TABLE users DROP CONSTRAINT users_email_key");',
    'await knex.raw("ALTER TABLE users ALTER COLUMN email DROP NOT NULL");',
    "// You can alter table rows, drop them or sort them.",
    "// To alter table widths drop the handle.",
    'const hint = "Alter table rows, drop them or sort them";',
  ]) assert.deepEqual(lines("src/a.js", text), [], text);
});

test("only whole statements with an added line count", () => {
  const patch = (...body) => destructive(`diff --git a/db/a.sql b/db/a.sql\n--- a/db/a.sql\n+++ b/db/a.sql\n@@ -1,${body.filter((l) => l[0] !== "+").length} +1,${body.filter((l) => l[0] !== "-").length} @@\n${body.join("\n")}`).map(({ line }) => line);
  assert.deepEqual(patch(" DELETE FROM a;", "+SELECT 1;"), []);
  assert.deepEqual(patch(" SELECT 1;", "+DELETE FROM a"), [], "the WHERE clause may follow the hunk");
  assert.deepEqual(patch(" UPDATE a", "-SET x = 1 WHERE id = 1;", "+SET x = 1;"), [2]);
  assert.deepEqual(patch("-DELETE FROM a;", " SELECT 1;"), []);
});

test("a whole statement in a string is reported in source files", () => {
  for (const [path, text] of [
    ["migrations/001.js", 'await knex.raw("DELETE FROM sessions");'],
    ["migrations/001.ts", "await sql.query(`UPDATE users SET active = false;`);"],
    ["src/clean.py", 'cursor.execute("delete from sessions")'],
    ["src/clean.go", 'const clean = "DELETE FROM sessions";'],
    ["migrations/002.js", 'await knex.raw("ALTER TABLE users DROP COLUMN email");'],
    ["migrations/002.js", 'await knex.raw("alter table users drop column email");'],
  ]) assert.deepEqual(lines(path, text), [1], text);

  for (const [path, text] of [
    ["src/clean.js", 'db.query("DELETE FROM sessions WHERE id = $1", [id]);'],
    ["src/clean.js", 'db.query("DELETE FROM sessions " + where);'],
    ["src/clean.js", 'const sql = "DELETE FROM sessions" +'],
    ["src/clean.py", '"DELETE FROM sessions"'],
    ["src/clean.js", "db.query(`DELETE FROM sessions"],
    ["src/clean.js", '// db.query("DELETE FROM sessions")'],
    ["src/menu.js", 'const label = "Delete from favorites";'],
    ["src/menu.js", 'const label = "Update profile set by you";'],
    ["src/board.jsx", '<p>Drop column here</p>'],
    ["src/board.js", 'const hint = "Drop column to remove it";'],
    ["tests/clean.test.js", 'await db.query("DELETE FROM sessions");'],
    ["fixtures/reset.sql", "DELETE FROM sessions;"],
    ["docs/guide.md", "Run `DELETE FROM sessions` once."],
  ]) assert.deepEqual(lines(path, text), [], text);
});

test("long lines are read in linear time", () => {
  const started = performance.now();
  lines("db/001.sql", "UPDATE a SET " + "x = '".repeat(12_000));
  lines("src/a.js", 'q("UPDATE a SET ' + "x ".repeat(30_000) + 'WHER")');
  lines("src/a.js", "alter table ".repeat(5_000));
  lines("src/a.js", "alter table a ,".repeat(4_000));
  lines("db/001.sql", "ALTER TABLE a " + "DROP CONSTRAINT b, ".repeat(3_000));
  assert.ok(performance.now() - started < 2_000);
});

test("SQL comments can start directly after a token", () => {
  assert.deepEqual(lines("db/001.sql", "SELECT 1/* DROP TABLE sample; */;"), []);
  assert.deepEqual(lines("db/001.sql", "SELECT 1-- DROP TABLE sample;", ";"), []);
});

test("qualified table names keep dots inside quoted identifiers", () => {
  assert.deepEqual(lines("db/a.sql", 'ALTER TABLE catalog.schema."table.with.dots" DROP old_name;'), [1]);
  assert.deepEqual(lines("db/a.sql", 'ALTER TABLE catalog..items DROP old_name;'), [1]);
});
