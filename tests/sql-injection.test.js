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

test("values that only look fixed are flagged", () => {
  for (const [line, path] of [
    // An uppercase field of a variable is not a constant.
    ["db.query(`SELECT * FROM orders WHERE owner = ${req.query.ID}`);"],
    ['rows, err := db.Query("SELECT * FROM users WHERE id = \'" + user.ID + "\'")', "src/db.go"],
    ['var cmd = new SqlCommand("SELECT * FROM Users WHERE Id = " + model.ID, conn);', "src/Db.cs"],
    // String.raw joins its values like an untagged template.
    ["db.query(String.raw`SELECT * FROM users WHERE name = '${name}'`);"],
    // Only the number after $ belongs to the placeholder.
    ['db.query("SELECT * FROM users WHERE id = $" + index + filter, values);'],
    ["db.query(`SELECT * FROM users WHERE id = $${index} ORDER BY ${sort}`, values);"],
    // A field such as req.query.id is not a placeholder number.
    ['db.query("SELECT * FROM users WHERE id = $" + req.query.id);'],
    ["db.query(`SELECT * FROM users WHERE id = $${req.query.id}`);"],
    ["db.query(`SELECT * FROM users WHERE id = $${this.filter.id}`);"],
    ['db.query("SELECT * FROM users WHERE id = $" + req.params["id"]);'],
    ['db.query("SELECT * FROM users LIMIT " + Number(limit) + filter);'],
    ["db.query(`SELECT * FROM users WHERE id IN (${ids.map((id) => id).join(\",\")})`);"],
    ['cur.execute("SELECT * FROM users WHERE id IN (" + ",".join(ids) + ")")', "src/db.py"],
    ['db.query("SELECT * FROM " + USERS_TABLE + " WHERE id = " + id).then(done);'],
  ])
    assert.equal(flagged(line, path).length, 1, line);
});

test("more statement forms are recognized", () => {
  for (const [line, path] of [
    ["db.prepare(`INSERT OR REPLACE INTO cache (k, v) VALUES ('${key}', 1)`).run();"],
    ["db.query(`INSERT IGNORE INTO tags (name) VALUES ('${tag}')`);"],
    ["const q = `WITH t AS (SELECT 1) SELECT * FROM t WHERE id = ${id}`;"],
    ['cur.execute("SELECT id\\nFROM users WHERE id = " + user_id)', "src/db.py"],
  ])
    assert.equal(flagged(line, path).length, 1, line);
});

test("bound values and fixed parts stay quiet in common client libraries", () => {
  for (const [line, path] of [
    ['db.prepare("SELECT * FROM users WHERE id = @id").get({ id });'],
    ['pool.query({ text: "SELECT * FROM users WHERE id = $1", values: [prefix + id] });'],
    ["await prisma.$queryRaw(Prisma.sql`SELECT * FROM users WHERE id = ${id}`);", "src/db.ts"],
    ['db.Query("SELECT * FROM users WHERE id = $1 " + "AND org = $2", user.ID, org)', "src/db.go"],
    ['db.query("SELECT * FROM " + Contract.Users.TABLE_NAME + " WHERE id = ?", args);', "src/Db.java"],
    ['cur.execute("SELECT * FROM users WHERE id IN (" + ",".join("?" * len(ids)) + ")", ids)', "src/db.py"],
    ['cur.execute("SELECT * FROM users WHERE id IN (" + ",".join(placeholders) + ")", ids)', "src/db.py"],
    ['db.query("SELECT * FROM " + USERS_TABLE).then((rows) => rows.length);'],
    ["db.query(`SELECT * FROM ${_USERS} WHERE id = ?`, [id]);"],
    ['db.query(`SELECT * FROM users WHERE id IN (${ids.map(() => "?").join(", ")})`, ids);'],
    ['db.query("SELECT * FROM users WHERE id IN (" + ids.map(() => "?").join(",") + ")", ids);'],
    ['db.query("SELECT * FROM users WHERE id = $" + (index + 1) + " AND org = $" + (index + 2), values);'],
    ["db.query(`SELECT * FROM users WHERE id = $${values.length} AND org = $${values.push(org)}`, values);"],
    ['db.query("SELECT * FROM users WHERE id = $" + this.index + " AND org = $" + state.paramIndex, values);'],
    ['db.query("SELECT * FROM users WHERE id = " + parseInt(req.query.id, 10));'],
    ["db.query(`SELECT * FROM users LIMIT ${Number(req.query.limit)}`);"],
    ['cur.execute("SELECT * FROM users LIMIT " + str(int(limit)))', "src/db.py"],
    ['db.Query("SELECT * FROM users LIMIT " + strconv.Itoa(limit))', "src/db.go"],
  ])
    assert.equal(flagged(line, path).length, 0, line);
});

test("Python f-strings, % and .format() that put a value into SQL are flagged", () => {
  for (const line of [
    'cur.execute(f"SELECT * FROM users WHERE id = {user_id}")',
    `q = F"UPDATE users SET name = '{name}' WHERE id = 1"`,
    'q = rf"SELECT * FROM users WHERE id = {user.ID}"',
    'q = f"""SELECT * FROM users WHERE id = {user_id}"""',
    "q = f'''SELECT * FROM users WHERE id = {user_id}",
    'cur.execute(f"select name from {table}")',
    `cur.execute(f"SELECT * FROM users WHERE id = {data['id']}")`,
    `q = f"SELECT * FROM users WHERE name = '{name!r:>10}'"`,
    `q = f"SELECT * FROM users WHERE id IN ({','.join(ids)})"`,
    'q = "SELECT * FROM users " f"WHERE id = {user_id}"',
    'q = "SELECT * FROM users " + f"WHERE id = {user_id}"',
    'cur.execute("SELECT * FROM users WHERE id = %s" % user_id)',
    `cur.execute("SELECT * FROM users WHERE id = '%s'" % (user_id,))`,
    'q = "SELECT * FROM users WHERE a = %d AND b = %s" % (1, name)',
    'q = "SELECT * FROM users WHERE id = %(id)s" % {"id": user_id}',
    'q = "SELECT * FROM users WHERE id IN (%s)" % ",".join(ids)',
    'q = "SELECT * FROM users WHERE id = {}".format(user_id)',
    'q = "SELECT * FROM {table} WHERE id = 1".format(table=table)',
    'q = "SELECT * FROM {0}".format(*names)',
  ])
    assert.equal(flagged(line, "src/db.py").length, 1, line);
});

test("Python statements with bound parameters or fixed parts are not flagged", () => {
  for (const line of [
    'cur.execute("SELECT * FROM users WHERE id = %s", (user_id,))',
    'cur.execute("SELECT * FROM users WHERE id = %(id)s", {"id": user_id})',
    'cur.execute(f"SELECT * FROM {TABLE} WHERE id = %s", (user_id,))',
    'cur.execute(f"SELECT * FROM {self.TABLE} WHERE id = ?", (user_id,))',
    'cur.execute(f"SELECT * FROM {User.__tablename__}")',
    'cur.execute(f"SELECT * FROM users WHERE id IN ({id_placeholders})", ids)',
    `cur.execute(f"SELECT * FROM users WHERE id IN ({','.join('?' * len(ids))})", ids)`,
    `cur.execute(f"SELECT * FROM users WHERE id IN ({', '.join(['%s'] * len(ids))})", ids)`,
    `cur.execute(f"SELECT * FROM users WHERE id IN ({','.join('?' for _ in ids)})", ids)`,
    'cur.execute("SELECT * FROM users WHERE id IN (%s)" % ",".join(["%s"] * len(ids)), ids)',
    'cur.execute("SELECT * FROM users WHERE id IN (%s)" % ",".join(("?",) * len(ids)), ids)',
    'cur.execute("SELECT * FROM users WHERE id IN ({})".format(",".join("?" * len(ids))), ids)',
    'q = f"SELECT * FROM users LIMIT {limit:d}"',
    'q = f"SELECT * FROM users LIMIT {int(limit)}"',
    'q = "SELECT * FROM %s LIMIT %d" % (TABLE, limit)',
    'q = "SELECT * FROM users LIMIT {:d}".format(limit)',
    `q = f"SELECT * FROM users ORDER BY id {'DESC' if newest else 'ASC'}"`,
    `q = f"SELECT * FROM users WHERE data = '{{}}'"`,
    `q = "SELECT * FROM users WHERE name LIKE 'a%'"`,
    'q = sql.SQL("SELECT * FROM {}").format(sql.Identifier(table))',
    // A template string keeps its values apart, so a driver can bind them.
    'q = t"SELECT * FROM users WHERE id = {user_id}"',
    'run()  # f"SELECT * FROM users WHERE id = {user_id}"',
    'label = f"Select a file from {folder}"',
    'print("SELECT * FROM users"); print(f"{total} rows")',
  ])
    assert.equal(flagged(line, "src/db.py").length, 0, line);
});

test("long Python lines are checked quickly", () => {
  const start = performance.now();
  for (const line of [
    `q = f"SELECT ${"{".repeat(12000)}"`,
    `select ${'",".join('.repeat(2500)}`,
    `select ${'"{}".format('.repeat(2000)}`,
    `select ${'"%s" % '.repeat(3000)}`,
  ])
    flagged(line, "src/db.py");
  assert.ok(performance.now() - start < 3000);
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
