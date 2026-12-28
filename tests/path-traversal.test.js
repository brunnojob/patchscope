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
  analyzeDiff(diff, options).findings.filter(({ rule }) => rule === "path-traversal");
const found = (line, path = "src/files.ts", options) => findings(added(path, ["", line]), options).length;

test("file operations on paths from request data are flagged", () => {
  for (const line of [
    "fs.readFile(req.params.name, done);",
    "const text = await fs.promises.readFile(path.join(dir, req.query.file), 'utf8');",
    "const text = readFileSync(`uploads/${req.params.name}.txt`, 'utf8');",
    "await writeFile('./data/' + req.body.name, req.body.text);",
    "res.sendFile(path.join(__dirname, 'public', req.params[0]));",
    "return res.download(req.query.path, 'report.pdf');",
    "fs.createReadStream(req.query.path as string).pipe(res);",
    "const file = await fsp.open(request.query.path);",
    "fs.unlink(path.resolve(root, ctx.request.body.file), done);",
    "fs.rm(join(dir, ctx.params.id), { recursive: true });",
  ]) assert.equal(found(line), 1, line);
  for (const line of [
    "with open(request.args['file']) as f:",
    "with open(os.path.join(BASE, request.args.get('file'))) as f:",
    'data = open(f"uploads/{request.GET[\'name\']}").read()',
    "return send_file(request.form['path'])",
    "os.remove(UPLOADS + request.json['name'])",
    "return FileResponse(self.request.query_params['path'])",
  ]) assert.equal(found(line, "app/views.py"), 1, line);
  const [finding] = findings(added("src/files.js", ["", "fs.readFile(req.params.name, done);"]));
  assert.deepEqual([finding.severity, finding.line], ["medium", 2]);
  assert.match(finding.action, /path\.resolve\(\).*base directory/);
});

test("reduced names, a root option and request data in other arguments are not flagged", () => {
  for (const line of [
    "fs.readFile(path.join(dir, path.basename(req.params.name)), done);",
    "res.sendFile(req.params.name, { root: publicDir });",
    "res.sendFile(req.params.name, { root });",
    "res.download(req.params.name, downloadName, { root: publicDir });",
    "await writeFile('out.json', JSON.stringify(req.body));",
    "fs.writeFile(file, req.body.text, done);",
    "fs.readFile('config.json', () => next(req.query.id));",
    "window.open(req.query.url);",
    "db.open(req.params.name);",
    "store.readFile(req.params.name);",
    "// fs.readFile(req.params.name)",
    "log('fs.readFile(req.params.name)');",
    "log(`fs.readFile(req.params.name)`);",
    "fs.readFile(`${dir}/req.params.name`, done);",
    "const name = req.params.name;",
    "fs.readFile(parseq.params.name, done);",
  ]) assert.equal(found(line), 0, line);
  for (const line of [
    "with open(os.path.join(BASE, secure_filename(request.args['file']))) as f:",
    "return send_from_directory(UPLOADS, request.args['file'])",
    "webbrowser.open(request.args['url'])",
    "# open(request.args['file'])",
    "log(\"open(request.args['file'])\")",
    "f.write(request.form['text'])",
  ]) assert.equal(found(line, "app/views.py"), 0, line);
});

test("only added source lines count, once per file", () => {
  const line = "fs.readFile(req.params.name, done);";
  for (const path of ["tests/files.test.js", "docs/example.js", "fixtures/files.js", "README.md", "src/Files.java"])
    assert.equal(found(line, path), 0, path);
  assert.equal(findings(added("src/files.js", [line, line])).length, 1);
  assert.equal(findings(`diff --git a/src/files.js b/src/files.js
--- a/src/files.js
+++ b/src/files.js
@@ -1,2 +1,2 @@
 ${line}
-${line}
+next();`).length, 0);
});

test("the rule can be configured and suppressed inline", () => {
  const line = "fs.readFile(req.params.name, done);";
  assert.equal(found(line, "src/files.js", { rules: { "path-traversal": "off" } }), 0);
  assert.equal(findings(added("src/files.js", [line]), { rules: { "path-traversal": "high" } })[0].severity, "high");
  assert.equal(found(`${line} // patchscope-ignore path-traversal -- Checked by the router`, "src/files.js",
    { inlineSuppressions: ["path-traversal"] }), 0);
});

test("long lines are read in linear time", () => {
  const start = performance.now();
  for (const text of ["readFile(".repeat(5000), "`${".repeat(5000), "req.params, ".repeat(5000), "fs . ".repeat(5000)])
    found(`${text} req.query`);
  assert.ok(performance.now() - start < 3000);
});
