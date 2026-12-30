import { test } from "node:test";
import assert from "node:assert/strict";
import { analyzeDiff } from "../src/engine.js";

// Lines start with "-", "+" or " ", as in a patch.
const patch = (lines, path = "src/routes/users.js") => {
  const count = (sign) => lines.filter((line) => line[0] !== sign).length;
  return `diff --git a/${path} b/${path}
--- a/${path}
+++ b/${path}
@@ -5,${count("+")} +5,${count("-")} @@
${lines.join("\n")}`;
};
const findings = (diff, options) =>
  analyzeDiff(diff, options).findings.filter(({ rule }) => rule === "route-guard-removed");
const titles = (lines, path) => findings(patch(lines, path)).map(({ title }) => title);
const auth = "An authentication check was removed from a route";
const limit = "A rate limit was removed from a route";
const quiet = (cases) => {
  for (const lines of cases) assert.deepEqual(titles(lines), [], lines.join("\n"));
};
const flagged = (cases, title = auth) => {
  for (const lines of cases) assert.deepEqual(titles(lines), [title], lines.join("\n"));
};

test("removing an authentication check from a route is flagged on the route", () => {
  const [finding, ...rest] = findings(patch([
    ' const router = express.Router();',
    '-router.get("/users", requireAuth, listUsers);',
    '+router.get("/users", listUsers);',
  ]));
  assert.equal(rest.length, 0);
  assert.equal(finding.severity, "medium");
  assert.equal(finding.title, auth);
  assert.equal(finding.path, "src/routes/users.js");
  assert.equal(finding.line, 6);
});

test("a removed app-wide guard is reported at its place in the new file", () => {
  for (const [lines, line] of [
    [[" const app = express();", "+app.use(cors());", "-app.use(requireAuth);", "-app.use(audit);", " app.use(routes);"], 7],
    [[" const app = express();", "-app.use(requireAuth);"], 5],
    [["-app.use(requireAuth);"], null],
  ]) assert.equal(findings(patch(lines))[0].line, line);
});

test("common guard names and calls are recognized", () => {
  for (const guard of [
    "requireAuth", "isAuthenticated", "verifyToken", "verifyJWT", "requireAuth()", "requireAdminRole", "ensureLoggedIn('/login')",
    "auth", "auth('admin')", "auth.required", "authenticate", "authenticateToken", "authorize('admin')", "authMiddleware",
    "authMiddleware.verifyToken", "passport.authenticate('jwt', { session: false })", "checkRole(['admin'])", "is_admin",
    "hasPermission('users:read')", "restrictTo('admin')", "protect", "requiresAuth()", "ClerkExpressRequireAuth()",
    "requireAPIKey", "validateToken", "jwtAuth", "adminOnly", "requireUser", "loginRequired", "[requireAuth, audit]", "requireRemoteAgentAuth", "adminAuth",
    "expressjwt({ secret, algorithms: ['HS256'] })", "...[requireAuth]", "checkJwt",
  ]) flagged([[`-router.get('/users', ${guard}, list);`, "+router.get('/users', list);"]]);
  for (const guard of [
    "rateLimit({ windowMs: 60_000, max: 5 })", "rateLimiter", "loginLimiter", "limiter", "apiRateLimit", "slowDown({ delayAfter: 1 })",
    "throttle(10)", "require('express-rate-limit')({ max: 5 })", "rate_limiter",
  ]) flagged([[`-router.post('/login', ${guard}, login);`, "+router.post('/login', login);"]], limit);
});

test("each kind of guard is reported once per file", () => {
  assert.deepEqual(titles([
    '-router.get("/a", requireAuth, limiter, a);',
    '-router.get("/b", requireAuth, b);',
    '+router.get("/a", a);',
    '+router.get("/b", b);',
  ]), [auth, limit]);
  assert.deepEqual(titles([
    '-router.get("/a", requireAuth, limiter, a);',
    '+router.get("/a", requireAuth, a);',
  ]), [limit]);
});

test("routes over several lines, chains and other route forms are read", () => {
  flagged([
    [' router.post(', '   "/users",', '-  requireAuth,', '   validate(userSchema),', '   create,', ' );'],
    [' router.post(', '   "/users",', '-  requireAuth,', '   async (req, res) => {', '     await save(req.body);'],
    [' router.post(', '   "/users",', '-  requireAuth,'],
    [' router.route("/users")', '-  .get(requireAuth, list)', '+  .get(list)', '   .post(requireAuth, create);'],
    [' router.route("/users")', '   .get(list)', '-  .post(requireAuth, create);', '+  .post(create);'],
    [' router.route("/users")', '-  .all(requireAuth)', '   .get(list);'],
    ['-app.all("*", requireAuth);', ' app.use(routes);'],
    ['-app.use(requireAuth);', ' app.use(routes);'],
    ['-app.use("/admin", requireAuth);', ' app.use("/admin", adminRouter);'],
    ['-app.use("/admin", requireAuth, adminRouter);', '+app.use("/admin", adminRouter);'],
    ['-app.use("/admin", express.json(), requireAuth);', '+app.use("/admin", express.json());'],
    ['-router.all("*", requireAuth, next);', '+router.all("*", next);'],
    ['-router.get<Params>("/users", requireAuth, list);', '+router.get<Params>("/users", list);'],
    ['-app.get(/^\\/users\\/(\\d+)$/, requireAuth, show);', '+app.get(/^\\/users\\/(\\d+)$/, show);'],
    ['-router.get(paths.users, requireAuth, list);', '+router.get(paths.users, list);'],
  ]);
  flagged([
    ["-app.use('/api', rateLimit({ max: 100 }));", " app.use('/api', api);"],
    ["-app.use(rateLimit({", "-  windowMs: 60_000,", "-  max: 100,", "-}));", " app.use(routes);"],
  ], limit);
});

test("Fastify options, hooks and plugins are read", () => {
  flagged([
    ['-fastify.get("/users", { preHandler: requireAuth }, list);', '+fastify.get("/users", list);'],
    ['-fastify.get("/users", { onRequest: [fastify.authenticate], schema }, list);', '+fastify.get("/users", { schema }, list);'],
    [' fastify.get("/users", {', '   schema,', '-  preHandler: fastify.auth([fastify.verifyJWT]),', ' }, list);'],
    [' fastify.route({', '   method: "GET",', '   url: "/users",', '-  preValidation: [verifyToken],', '   handler: list,', ' });'],
    ['-fastify.addHook("onRequest", fastify.authenticate);', ' fastify.get("/users", list);'],
    ['-fastify.addHook("preHandler", requireAuth);'],
  ]);
  flagged([
    ['-await fastify.register(import("@fastify/rate-limit"), { max: 100 });', ' fastify.get("/users", list);'],
    ['-fastify.register(rateLimit, { max: 100 });'],
    [' fastify.get("/users", {', '-  config: { rateLimit: { max: 10 } },', ' }, list);'],
    [' fastify.get("/users", {', '-  config: { rateLimit: { max: 10 } },', '+  config: { rateLimit: false },', ' }, list);'],
  ], limit);
});

test("a commented-out guard is removed", () => {
  flagged([
    ['-router.get("/users", requireAuth, list);', '+router.get("/users", /* requireAuth, */ list);'],
    [' router.get(', '   "/users",', '-  requireAuth,', '+  // requireAuth,', '   list,', ' );'],
    ['-app.use(requireAuth);', '+// app.use(requireAuth);'],
  ]);
});

test("a route that also changes its path or method is still compared", () => {
  flagged([
    ['-router.get("/users", requireAuth, list);', '+router.get("/v2/users", list);'],
    ['-router.post("/users", requireAuth, save);', '+router.put("/users", save);'],
  ]);
  quiet([['-router.get("/users", requireAuth, list);', '+router.get("/v2/users", requireAuth, list);']]);
});

test("a guard that is kept, reformatted, moved or replaced is not flagged", () => {
  quiet([
    ['-router.get("/users", requireAuth, list);', '+router.get("/users", requireAuth, listAll);'],
    ['-router.get("/users", requireAuth, list);', '+router.get(', '+  "/users",', '+  requireAuth,', '+  list,', '+);'],
    ['-router.get("/users", requireAuth, list);', '+router.get("/users", requireAdmin, list);'],
    ['-router.get("/users", requireAuth, list);', '+router.get("/users", asyncHandler(requireAuth), list);'],
    ['-router.get("/users", requireAuth, list);', '+router.get("/users", [limiter, requireAuth], list);'],
    ['-router.get("/users", requireAuth, list);', '+router.get("/users", (req, res) => { verifyToken(req); list(req, res); });'],
    ['-router.get("/a", requireAuth, a);', ' router.get("/b", b);', '+router.get("/a", requireAuth, a);'],
    ['+router.use(requireAuth);', '-router.get("/a", requireAuth, a);', '+router.get("/a", a);'],
    [' router.use(requireAuth);', '-router.get("/a", requireAuth, a);', '+router.get("/a", a);'],
    [' router.use("/admin", requireAuth);', '-router.get("/admin/a", requireAuth, a);', '+router.get("/admin/a", a);'],
    ['-router.use(requireAuth);', '-router.get("/a", a);', '+router.get("/a", requireAuth, a);'],
    ['-app.use(requireAuth);', '+app.use(requireAuth.unless({ path: ["/health"] }));'],
    ['-app.use(requireAuth);', ' app.use(cors());', '+app.use(requireAuth);'],
    ["-app.use(rateLimit({ max: 5 }));", "+app.use(rateLimit({ max: 10 }));"],
    ["-app.use(rateLimit({ max: 5 }));", "+app.use(apiLimiter);"],
    ["-chat.use(messageLimiter);", "+chat.use(unless(isTrusted, messageLimiter));"],
    ['-router.get("/a", requireAuth, requireAdmin, a);', '+router.get("/a", requireAdminAuth, a);'],
    ['-router.get("/a", requireAuth, a);', '+router.get("/a", wrap(requireAuth, a));'],
    ['-router.use(requireAuth);', '+router.use(requireAuth, rejectWrites);', ' router.get("/a", a);'],
    ['-router.use(requireAuth);', '+router.use((req, res, next) => requireAuth(req, res, next, { defer: true }));'],
    ["-app.use('/api', requireAuth);", "+app.use(`${base}/api`, requireAuth);"],
    ['-app.use("/api", requireAuth);', '+app.use("/v2", requireAuth);'],
    ['-app.route("/a")', '-  .all(requireAuth)', '-  .get(a);', '+app.get("/a", requireAuth, a);', ' app.get("/b", b);'],
    ['-router.get("/a", requireAuth, a);', '+router.get("/a", isProd ? requireAuth : pass, a);'],
    ['-adminRouter.get("/a", requireAuth, a);', '+adminRouter.get("/a", a);', '+app.use("/admin", requireAuth, adminRouter);'],
    ["-router.get('/a', requireAuth, a);", "-router.get('/b', requireAuth, b);", '+router.get("/a", requireAuth, a);', '+router.get("/b", requireAuth, b);'],
    ['-router.get("/a", requireAuth, a);', '+router.get("/a", requireProxyAuth, a);'],
    ['-app.get("/a", requireAuth, a);', '+app.route("/a")', '+  .all(requireAuth)', '+  .get(a);'],
    [' app.all("/admin/*", requireAuth);', '-app.get("/admin/a", requireAuth, a);', '+app.get("/admin/a", a);'],
    ['-app.use(apiTokenMiddleware(config));', '+app.use(apiAccessMiddleware(config));'],
    ['-this.app.get(path, checkPermission(permission), handler);', '+this.route({ method: "get", path, permission, handler });'],
    ['-fastify.get("/a", { preHandler: requireAuth }, a);', '+fastify.get("/a", { onRequest: [requireAuth] }, a);'],
    ['-fastify.get("/a", { preHandler: requireAuth }, a);', '+fastify.addHook("onRequest", requireAuth);', '+fastify.get("/a", a);'],
  ]);
});

test("dropping one of two guards is flagged", () => {
  flagged([
    ['-router.delete("/a", requireAuth, requireAdmin, a);', '+router.delete("/a", requireAuth, a);'],
    ['-app.use(requireAuth, requireAdmin);', '+app.use(requireAuth);'],
    [' router.use(requireAuth);', '-router.delete("/a", requireAdmin, a);', '+router.delete("/a", a);'],
  ]);
});

test("guard names in the handler, and names that switch a guard off, do not replace it", () => {
  flagged([
    ['-router.get("/a", requireAuth, verifyToken);', '+router.get("/a", verifyToken);'],
    ['-router.get("/a", requireAuth, authController.validateToken);', '+router.get("/a", authController.validateToken);'],
    ['-router.get("/a", requireAuth, (req, res) => res.json(isAdmin(req)));', '+router.get("/a", (req, res) => res.json(isAdmin(req)));'],
    ['-router.get("/a", requireAuth, a);', '+router.get("/a", noAuthRequired, a);'],
    ['-router.get("/a", requireAuth, a);', '+router.get("/a", optionalAuthMiddleware, a);'],
  ]);
  quiet(["skipRateLimit", "noAuthRequired", "ensureUserExists", "requireUserAgent", "optionalAuth"]
    .map((name) => [`-router.get("/a", ${name}, a);`, '+router.get("/a", a);']));
});

test("quotes, regex paths, chains, wrappers and long handlers are read", () => {
  flagged([
    ["-router.get('/a', requireAuth, a);", "-router.get('/b', requireAuth, b);", '+router.get("/a", a);', '+router.get("/b", requireAuth, b);'],
    ['-router.get("/a", requireAuth, a);', '-router.get("/b", b);', '+router.get("/v2/a", a);', '+router.get("/v2/b", b);'],
    ['-app.get("/a", requireAuth, a);', '+router.get("/a", a);'],
    ["-app.get(/^\\/files\\//, requireAuth, show);", "+app.get(/^\\/files\\//, show);"],
    [' app.get(/\\/api\\/*/, api);', '-app.get("/a", requireAuth, a);', '+app.get("/a", a);'],
    ["-app.get(/it's/, requireAuth, show);", "+app.get(/it's/, show);"],
    ['-app.use(cors()).use(requireAuth);', '+app.use(cors());'],
    ['-router.get("/a", asyncHandler(requireAuth), a);', '+router.get("/a", a);'],
    [' fastify.route({', '   url: "/a",', `   handler() { return "${"x".repeat(5000)}"; },`, '-  preHandler: requireAuth,', ' });'],
  ]);
});

test("guards on one object, in a condition, or around the handler are read", () => {
  flagged([
    ['-r.get("/a", authMiddleware.verifyToken, authMiddleware.isAdmin, a);', '+r.get("/a", authMiddleware.verifyToken, a);'],
    ['-r.get("/a", requireOAuth, a);', '+r.get("/a", a);'],
    ['-r.get("/a", verifyOAuthToken, a);', '+r.get("/a", a);'],
    ['-r.get("/a", requireAuth(list));', '+r.get("/a", list);'],
    ['-r.get("/a", requireAuth(async (req, res) => {', '+r.get("/a", async (req, res) => {', '   res.send();'],
    ['-r.get("/a", [requireAuth, list]);', '+r.get("/a", list);'],
    ['-r.get("/a", isProd ? requireAuth : pass, a);', '+r.get("/a", a);'],
    ['-r.get("/a", ...(isProd ? [requireAuth] : []), a);', '+r.get("/a", a);'],
  ]);
  quiet([
    ['-r.get("/a", requireAuth(list));', '+r.get("/a", requireAuth(listAll));'],
    ['-r.get("/a", requireAuth(list));', '+r.get("/a", requireAuth, list);'],
    ['-r.get("/a", [requireAuth, list]);', '+r.get("/a", requireAuth, list);'],
    ['-r.get("/auth/github", passport.authenticate("github"));', '+r.get("/auth/github", login);'],
    ['-app.all("/api/auth/*", toNodeHandler(auth));', ' app.use("/api", api);'],
  ]);
});

test("routes with the same path are told apart", () => {
  const [finding] = findings(patch([' app.get("/", home);', " next();", '-app.get("/", requireAuth, account);', '+app.get("/", account);']));
  assert.equal(finding.line, 7);
  flagged([[' app.get("/", requireAuth, home);', '-app.get("/", requireAuth, account);', '+app.get("/", account);']]);
});

test("a guard on another router or path does not cover the route", () => {
  flagged([
    ['+adminRouter.use(requireAuth);', '-router.get("/a", requireAuth, a);', '+router.get("/a", a);'],
    ['-app.use("/admin", requireAuth);', '+app.use("/admin", requireAdmin);', '-router.get("/a", requireAuth, a);', '+router.get("/a", a);'],
    ['-router.use(requireAuth);', ' router.get("/a", a);', '+router.get("/c", requireAuth, c);'],
    ['-app.use(requireAuth);', '+app.use("/admin", requireAuth);'],
    [' app.use(ADMIN_PREFIX, requireAuth);', '-app.get("/users", requireAuth, a);', '+app.get("/users", a);'],
    ['-app.use("/admin", requireAuth);', '-app.use("/admin", adminRouter);', '+app.use("/v2/admin", adminRouter);'],
    [' adminRouter.use(requireAuth);', '-router.get("/a", requireAuth, a);', '+router.get("/a", a);'],
    [' router.use("/admin", requireAuth);', '-router.get("/users", requireAuth, a);', '+router.get("/users", a);'],
    [' adminRouter.use(requireAuth);', '-router.use(requireAuth);'],
    [' router.use("/admin", requireAuth);', '-router.get("/administrators", requireAuth, a);', '+router.get("/administrators", a);'],
  ]);
});

test("removed routes and routers are left to the breaking-route rule", () => {
  quiet([
    ['-router.get("/users", requireAuth, list);', ' router.get("/health", health);'],
    ['-router.get("/a", requireAuth, a);', '-router.get("/b", requireAuth, b);', '+router.get("/health", health);'],
    ['-app.use("/admin", requireAuth, adminRouter);', ' app.use("/api", api);'],
    ['-app.route("/a")', '-  .all(requireAuth)', '-  .get(a);', ' app.get("/health", health);'],
    ['-const admin = express.Router();', '-admin.use(requireAuth);', '-admin.get("/a", a);'],
    ['-app.use("/auth", auth);', ' app.use("/api", api);'],
    ['-router.delete("/users/:id", requireAuth, remove);', '+router.get("/health", health);'],
    ['-app.use("/admin", requireAuth);', '-app.use("/admin", adminRouter);', ' app.use("/api", api);'],
    ['-router.post("/users", requireAuth, create);', '+router.get("/users", list);'],
    ['-fastify.route({ method: "DELETE", url: "/old", preHandler: requireAuth, handler: a });', '+fastify.route({ method: "GET", url: "/health", handler: b });'],
  ]);
  const deleted = `diff --git a/src/users.js b/src/users.js
deleted file mode 100644
--- a/src/users.js
+++ /dev/null
@@ -1,2 +0,0 @@
-app.use(requireAuth);
-app.get("/users", list);`;
  assert.equal(findings(deleted).length, 0);
});

test("an app-wide guard may move to another file, but a route guard may not", () => {
  const moved = patch([" const app = express();", "+app.use(requireAuth);"], "src/server.js");
  assert.equal(findings(`${patch(["-app.use(requireAuth);", " app.use(routes);"], "src/app.js")}\n${moved}`).length, 0);
  assert.equal(findings(`${patch(["-app.use(limiter);", " app.use(routes);"], "src/app.js")}\n${moved}`).length, 1);
  for (const [line, path] of [["app.use(requireAuth);", "tests/app.test.js"], ["app.use(requireAuth);", "docs/app.js"],
    ['reports.use("/x", requireAuth);', "src/reports.js"], ["router.use(requireAuth);", "src/reports.js"]])
    assert.equal(findings(`${patch(["-app.use(requireAuth);", " app.use(routes);"], "src/app.js")}\n${patch([" start();", `+${line}`], path)}`).length, 1, path);
  assert.equal(findings(`${patch(['-app.get("/a", requireAuth, a);', '+app.get("/a", a);'], "src/app.js")}\n${moved}`).length, 1);
});

test("handlers, imports, other calls, comments and strings are not guards", () => {
  quiet([
    ['-router.post("/login", authenticate);', '+router.post("/login", login);'],
    ['-router.post("/login", authController.authenticate);', '+router.post("/login", authController.login);'],
    ['-router.get("/users", { schema }, verifyToken);', '+router.get("/users", { schema }, list);'],
    ['-import { requireAuth } from "./auth.js";', '+import { audit } from "./audit.js";'],
    ['-const token = cache.get(verifyToken, "x");', '+const token = cache.get("x");'],
    ['-  if (!isAuthenticated(req)) return res.sendStatus(401);', '+  audit(req);'],
    ['-// app.use(requireAuth);', ' app.use(routes);'],
    ['-app.use(log("requireAuth"));', ' app.use(routes);'],
    ['-router.post("/users", validateUser, create);', '+router.post("/users", create);'],
    ['-router.post("/users", bodyLimit(100), create);', '+router.post("/users", create);'],
    ['-router.get("/users", cors(), list);', '+router.get("/users", list);'],
    ['-router.get("/users", optionalAuth, list);', '+router.get("/users", list);'],
    ['-router.get("/users", startOAuth, list);', '+router.get("/users", list);'],
    [' signup: procedure', '   .input(schema)', '-  .use(rateLimit({ max: 5 }))', '   .mutation(signup),'],
    ['-fastify.get("/a", { config: { rateLimit: false } }, a);', '+fastify.get("/a", a);'],
  ]);
});

test("adding a guard, tests, docs and other languages are not flagged", () => {
  const lines = ['-router.get("/users", requireAuth, list);', '+router.get("/users", list);'];
  quiet([['-router.get("/users", list);', '+router.get("/users", requireAuth, list);'], [' app.use(requireAuth);', '-app.use(cors());']]);
  for (const path of ["tests/users.test.js", "docs/server.js", "README.md", "fixtures/app.js", "src/users.py"])
    assert.deepEqual(titles(lines, path), [], path);
  for (const path of ["src/users.ts", "src/users.mjs", "src/users.cts"]) assert.deepEqual(titles(lines, path), [auth], path);
});

test("lines left out of a copied file are not removals", () => {
  assert.equal(findings(`diff --git a/src/a.js b/src/b.js
similarity index 80%
copy from src/a.js
copy to src/b.js
--- a/src/a.js
+++ b/src/b.js
@@ -1,2 +1,1 @@
-app.use(requireAuth);
 app.use(routes);`).length, 0);
});

test("the rule can be configured and suppressed inline, and reports omit names from the code", () => {
  const removed = '-router.get("/secretname", requireSecretnameAuth, requireAuth, list);';
  const lines = [removed, '+router.get("/secretname", list);'];
  assert.equal(findings(patch(lines), { rules: { "route-guard-removed": "off" } }).length, 0);
  assert.equal(findings(patch(lines), { rules: { "route-guard-removed": "high" } })[0].severity, "high");
  assert.ok(!JSON.stringify(findings(patch(lines))).toLowerCase().includes("secretname"));
  assert.equal(findings(patch([removed, `${lines[1]} // patchscope-ignore route-guard-removed -- Public list`]),
    { inlineSuppressions: ["route-guard-removed"] }).length, 0);
});

test("large and hostile patches are read quickly", () => {
  const start = performance.now();
  for (const line of [
    ".get(".repeat(12_000) + "requireAuth", "requireAuth, ".repeat(5000), "'`/*".repeat(15_000), "a.".repeat(30_000) + "get(requireAuth, x)",
    `router.get("/a", ${"[".repeat(50_000)}requireAuth`, "requireAuth" + "A".repeat(60_000), "(".repeat(60_000) + "=> requireAuth",
  ]) titles([`-${line}`, "+next();"]);
  const routes = Array.from({ length: 4000 }, (_, index) => index);
  titles([...routes.map((index) => `-router.get("/r${index}", requireAuth, h);`), ...routes.map((index) => `+router.get("/r${index}",  requireAuth, h);`)]);
  titles([...routes.map((index) => `-router.get("/r${index}", requireAuth, h);`), ...routes.map((index) => `+router.get("/s${index}", h);`)]);
  const many = (count, line) => Array.from({ length: count }, (_, index) => line(index));
  for (const lines of [
    [...many(9000, () => '-r.get("/a", requireAuth, h);'), ...many(9000, () => '+r.get("/a", h);'), '+r.get("/a", requireAuth, h);'],
    ["-const app = express();", ...many(18_000, () => "-app.use(requireAuth);")],
    [...many(20, () => `-${".get(".repeat(12_000)}`), "-requireAuth"],
    [...many(18_000, () => "-r.get("), "-requireAuth", "+next();"],
    [...many(16_000, () => "-app.use(requireAuth);"), ...many(16_000, (index) => `+app.get("/r${index}", requireAuth, h);`)],
    [...many(8000, (index) => `-r.get("/a${index}", requireAuth,`), ...many(8000, (index) => `+r.get("/a${index}", requireAuth,`)],
    [...many(6000, (index) => `-r.get("/a${index}", requireAuth, h);`), ...many(6000, (index) => `+r.get("/a${index}", h);`),
      ...many(6000, (index) => `+r.use("/a${index}", requireAuth);`)],
  ]) titles(lines);
  assert.ok(performance.now() - start < 15_000, `${performance.now() - start} ms`);
});
