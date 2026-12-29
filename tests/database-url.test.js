import { test } from "node:test";
import assert from "node:assert/strict";
import { analyzeDiff, toMarkdown } from "../src/engine.js";
import { toJUnit } from "../src/junit.js";
import { toSarif } from "../src/sarif.js";

const change = (path, sign, text) =>
  `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -1 +1,2 @@\n line\n${sign}${text}`;
const credentials = (path, text, sign = "+") =>
  analyzeDiff(change(path, sign, text)).findings.filter(({ rule }) => rule === "credential");

test("added database URLs with a literal password are flagged", () => {
  const cases = [
    ["src/db.js", 'const url = "postgres://app:dummy-pw-1@db.internal/shop";'],
    ["src/db.js", 'connect("mongodb+srv://app:dummy-pw-1@cluster0.mongodb.invalid/shop");'],
    [".env.production", "CACHE_URL=redis://:dummy-pw-1@cache.internal:6379/0"],
    ["deploy/app.yml", "  CACHE_URL: rediss://default:dummy-pw-1@cache.internal:6380"],
    ["app/settings.py", 'ENGINE = "postgresql+psycopg2://app:dummy-pw-1@db.internal/shop"'],
    ["app/settings.py", 'ENGINE = "mysql+pymysql://app:dummy-pw-1@db.internal/shop"'],
    ["src/db.js", 'const url = "mariadb://app:dummy-pw-1@db.internal/shop";'],
    ["src/db.js", 'const url = "sqlserver://app:dummy-pw-1@db.internal";'],
    ["src/db.js", 'const url = `postgres://${user}:dummy-pw-1@db.internal/shop`;'],
    ["src/db.js", 'const urls = [`mysql://app:${pass}@a.internal`, "mysql://app:dummy-pw-1@b.internal"];'],
    ["src/db.js", 'connect("postgres://app:test-lab-only-42@db.invalid/app");'],
    ["src/db.js", 'connect("mysql://user:sample-mix-42@db.invalid/app");'],
  ];
  for (const [path, text] of cases) {
    const findings = credentials(path, text);
    assert.equal(findings.length, 1, text);
    assert.equal(findings[0].severity, "high", text);
    assert.equal(findings[0].line, 2, text);
  }
});

test("references, placeholders and URLs without a password are not findings", () => {
  const cases = [
    ["src/db.js", "const url = `postgres://${user}:${password}@db.internal/shop`;"],
    ["src/db.js", "const url = `redis://:${process.env.REDIS_PASSWORD}@cache.internal`;"],
    ["src/db.js", "const url = 'mysql://app:'+password+'@db.internal/shop';"],
    ["app/settings.py", 'url = f"postgresql://{user}:{password}@db.internal/shop"'],
    ["app/settings.py", 'url = "postgresql://%s:%s@db.internal/shop" % (user, password)'],
    ["app/settings.py", 'url = "postgresql://%(user)s:%(password)s@db.internal/shop"'],
    ["config/database.rb", 'url = "postgres://app:#{password}@db.internal/shop"'],
    ["deploy/app.sh", "export DATABASE_URL=postgres://app:$DB_PASSWORD@db.internal/shop"],
    ["deploy/chart.yaml", "url: postgres://app:{{ .Values.password }}@db.internal/shop"],
    ["deploy/chart.yaml", "url: postgres://app:{{.Values.password}}@db.internal/shop"],
    [".env.example", "DATABASE_URL=postgres://user:password@localhost:5432/shop"],
    [".env.example", "DATABASE_URL=postgres://user:<password>@localhost:5432/shop"],
    [".env.example", "DATABASE_URL=mongodb+srv://user:changeme@cluster0.mongodb.invalid"],
    [".env.example", "REDIS_URL=redis://:****@localhost:6379"],
    ["src/db.js", 'const url = "postgres://app@db.internal:5432/shop";'],
    ["src/db.js", 'const url = "redis://cache.internal:6379/0";'],
  ];
  for (const [path, text] of cases) assert.equal(credentials(path, text).length, 0, text);

  assert.equal(credentials("src/db.js", 'const url = "postgres://app:dummy-pw-1@db.internal";', "-").length, 0);
});

test("no report contains the password", () => {
  const report = analyzeDiff(change(".env", "+", "CACHE_URL=redis://:dummy-pw-1@cache.internal:6379/0"));
  assert.ok(report.findings.some(({ rule }) => rule === "credential"));
  for (const output of [report, toMarkdown(report), toSarif(report), toJUnit(report)])
    assert.doesNotMatch(typeof output === "string" ? output : JSON.stringify(output), /dummy-pw-1/);
});
