import { test } from "node:test";
import assert from "node:assert/strict";
import { analyzeDiff } from "../src/engine.js";
import { ruleIds } from "../src/config.js";

const diffFor = (path, line) => `diff --git a/${path} b/${path}
--- a/${path}
+++ b/${path}
@@ -1,1 +1,2 @@
 context
+${line}`;
const logged = (path, line) => analyzeDiff(diffFor(path, line)).findings.filter((finding) => finding.rule === "sensitive-log");

const reported = {
  "src/auth.js": [
    "console.log(password);",
    "console.error('login failed', user.password);",
    "console.debug(`token: ${accessToken}`);",
    "logger.info('auth ' + req.headers.authorization);",
    "logger.info(req.headers['authorization']);",
    "logger.debug(`auth ${req.headers['x-api-key']}`);",
    "this.logger.warn(req.get('Cookie'));",
    "logger.info({ user, token });",
    "logger.info({ value: session?.clientSecret });",
    "console.log(process.env.API_KEY || 'unset');",
    "if (debug) console.log(users[0].apiKey);",
  ],
  "src/auth.ts": ["console.log(token!);"],
  "src/auth.py": [
    "logging.info(password)",
    "logger.debug(f\"token={token}\")",
    "logger.debug(f'token={token!r}')",
    "logger.info('token %s', self.access_token)",
    "logging.warning('auth: %s' % request.headers['Authorization'])",
    "logger.info(request.headers.get('Cookie', ''))",
    "logger.info('login', extra={'secret': client_secret})",
  ],
};

const ignored = {
  "src/auth.js": [
    "console.log('password');",
    "console.log('reset your password, token expired');",
    "console.log(`password updated for ${user.id}`);",
    "console.log(password.length);",
    "console.log(Boolean(token), !!token, typeof token);",
    "console.log(token ? 'set' : 'missing');",
    "console.log(redact(token));",
    "logger.info(hash('sha256', password));",
    "logger.info({ password: '[redacted]' });",
    "logger.info({ hasPassword, isToken, tokens, tokenCount });",
    "logger.info(cache.get(token));",
    "logger.info(getToken());",
    "logger.info('ready'); // password",
    "// console.log(password);",
    "logger.info('ready'); save(password);",
    "blogger.info(token);",
    "logger.child(token);",
  ],
  "src/auth.py": [
    "logger.info('token %s', mask(token))",
    "logger.info(f'token {token[:4]}')",
    "logging.getLogger(token)",
    "logger.info('password')",
    "logger.info('ready')  # token",
  ],
  "src/auth.go": ["logger.Info(token)"],
  "tests/auth.test.js": ["console.log(password);"],
  "tests/test_auth.py": ["logging.info(password)"],
  "docs/auth.js": ["console.log(password);"],
  "README.md": ["console.log(password);"],
};

test("logging calls that print a sensitive variable or header are medium findings", () => {
  assert(ruleIds.includes("sensitive-log"));
  for (const [path, lines] of Object.entries(reported)) for (const line of lines) {
    const findings = logged(path, line);
    assert.equal(findings.length, 1, `${path}: ${line}`);
    assert.equal(findings[0].severity, "medium");
    assert.equal(findings[0].line, 2);
  }
});

test("messages, derived values, other calls, tests and docs are not reported", () => {
  for (const [path, lines] of Object.entries(ignored)) for (const line of lines)
    assert.equal(logged(path, line).length, 0, `${path}: ${line}`);
});

test("removed logging calls are not reported", () => {
  const diff = diffFor("src/auth.js", "console.log(password);").replace("-1,1 +1,2", "-1,2 +1,1").replace("+console", "-console");
  assert.deepEqual(analyzeDiff(diff).findings.filter((finding) => finding.rule === "sensitive-log"), []);
});

test("very long lines stay fast", () => {
  const started = performance.now();
  logged("src/auth.js", "console.log(".repeat(5000));
  logged("src/auth.py", `logger.info(f'{a${" ".repeat(60000)}b}')`);
  assert(performance.now() - started < 1000);
});
