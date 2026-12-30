import { test } from "node:test";
import assert from "node:assert/strict";
import { analyzeDiff } from "../src/engine.js";

const added = (path, lines) => `diff --git a/${path} b/${path}
new file mode 100644
--- /dev/null
+++ b/${path}
@@ -0,0 +1,${lines.length} @@
${lines.map((line) => `+${line}`).join("\n")}`;
const findings = (diff, options) =>
  analyzeDiff(diff, options).findings.filter(({ rule }) => rule === "open-redirect");
const found = (line, path = "src/routes/login.ts", options) => findings(added(path, ["", line]), options).length;

test("redirects and Location headers to request data are flagged", () => {
  for (const line of [
    "res.redirect(req.query.next);",
    "return res.redirect(302, req.body.returnTo);",
    "res.redirect(req.query.next || '/');",
    "res.redirect('/' + req.params.lang + '/home');",
    "res.redirect(`/${req.query.path}`);",
    "res.redirect('https://example.com' + req.query.path);",
    "res.redirect(`https://${req.query.host}/welcome`);",
    "ctx.redirect(ctx.query.returnUrl);",
    "ctx.response.redirect(ctx.request.body.next);",
    "reply.redirect(req.query.to);",
    "res.location(req.query.next).sendStatus(302);",
    "res.setHeader('Location', req.query.next);",
    "res.set(\"location\", req.query.next);",
    "ctx.set('Location', ctx.query.next);",
    "res.writeHead(302, { Location: req.query.next });",
    "res.writeHead(301, { 'Location': req.params.target }).end();",
    "res.redirect(safeRedirect(req.query.next));",
  ]) assert.equal(found(line), 1, line);
  for (const line of [
    "return redirect(request.args.get('next'))",
    "return redirect(request.args.get('next') or url_for('index'))",
    "return flask.redirect(request.form['next'], code=303)",
    "return redirect(f\"/{request.args['lang']}/home\")",
    "return HttpResponseRedirect(request.GET.get('next', '/'))",
    "return HttpResponsePermanentRedirect(request.POST['next'])",
    "return shortcuts.redirect(to=request.GET['next'])",
    "return RedirectResponse(request.query_params['next'])",
    "return RedirectResponse(url=request.query_params['next'], status_code=303)",
  ]) assert.equal(found(line, "app/views.py"), 1, line);
  const [finding] = findings(added("src/login.js", ["", "res.redirect(req.query.next);"]));
  assert.deepEqual([finding.severity, finding.line], ["medium", 2]);
  assert.match(finding.action, /allowlist/);
});

test("fixed destinations and request data outside the target are not flagged", () => {
  for (const line of [
    "res.redirect('/dashboard');",
    "res.redirect(301, '/login');",
    "res.redirect(`/users/${req.params.id}`);",
    "res.redirect('/search?q=' + req.query.q);",
    "res.redirect('https://example.com/callback?state=' + req.query.state);",
    "res.redirect(`${BASE_URL}/users/${req.params.id}`);",
    "res.redirect(config.appUrl + '/orders/' + req.params.id);",
    "res.redirect(encodeURIComponent(req.query.page));",
    "res.redirect(next);",
    "res.setHeader('Content-Location', req.query.next);",
    "res.setHeader('X-Request-Id', req.query.id);",
    "res.set('Cache-Control', req.query.cache);",
    "res.writeHead(200, { 'Content-Type': 'text/plain' });",
    "res.location('/home');",
    "res.json({ redirect: req.query.next });",
    "router.redirect(req.query.next);",
    "// res.redirect(req.query.next);",
    "log('res.redirect(req.query.next)');",
    "const next = req.query.next;",
  ]) assert.equal(found(line), 0, line);
  for (const line of [
    "return redirect(url_for('login', next=request.args.get('next')))",
    "return redirect(reverse('order-detail', args=[request.GET['id']]))",
    "return redirect('order-detail', pk=request.GET['id'])",
    "return redirect(f\"/orders/{request.args['id']}\")",
    "return redirect('/search?q=' + quote_plus(request.args['q']))",
    "return redirect(next_url)",
    "# return redirect(request.args['next'])",
  ]) assert.equal(found(line, "app/views.py"), 0, line);
});

test("a bare slash or backslash prefix does not fix the host", () => {
  for (const line of [
    "res.redirect('/' + req.query.next);",
    "res.redirect(`/${req.query.next}`);",
    "res.redirect('/\\\\' + req.query.host);",
    "res.redirect('//' + req.query.host);",
  ]) assert.equal(found(line), 1, line);
  assert.equal(found("return redirect('/' + request.args['next'])", "app/views.py"), 1);
});

test("only added source lines count, once per file", () => {
  const line = "res.redirect(req.query.next);";
  for (const path of ["tests/login.test.js", "docs/example.js", "fixtures/login.js", "README.md", "src/Login.java"])
    assert.equal(found(line, path), 0, path);
  assert.equal(findings(added("src/login.js", [line, line])).length, 1);
  assert.equal(findings(`diff --git a/src/login.js b/src/login.js
--- a/src/login.js
+++ b/src/login.js
@@ -1,2 +1,2 @@
 ${line}
-${line}
+next();`).length, 0);
});

test("the rule can be configured and suppressed inline", () => {
  const line = "res.redirect(req.query.next);";
  assert.equal(found(line, "src/login.js", { rules: { "open-redirect": "off" } }), 0);
  assert.equal(findings(added("src/login.js", [line]), { rules: { "open-redirect": "high" } })[0].severity, "high");
  assert.equal(found(`${line} // patchscope-ignore open-redirect -- Checked against the allowlist above`, "src/login.js",
    { inlineSuppressions: ["open-redirect"] }), 0);
});

test("long lines are read in linear time", () => {
  const start = performance.now();
  for (const text of ["res.redirect(".repeat(2500), "`${".repeat(5000), "'location'".repeat(3000),
    "res.writeHead(1, { location ".repeat(1000)])
    found(`${text} req.query`);
  for (const text of ["redirect(".repeat(3000), "redirect(url_for(".repeat(1500)])
    found(`${text} request.args`, "app/views.py");
  assert.ok(performance.now() - start < 3000);
});
