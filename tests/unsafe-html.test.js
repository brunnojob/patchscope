import { test } from "node:test";
import assert from "node:assert/strict";
import { analyzeDiff } from "../src/engine.js";

const added = (path, lines) => `diff --git a/${path} b/${path}\nnew file mode 100644\n--- /dev/null\n+++ b/${path}\n@@ -0,0 +1,${lines.length} @@\n${lines.map((line) => `+${line}`).join("\n")}`;
const unsafe = (path, ...lines) => analyzeDiff(added(path, lines)).findings.filter(({ rule }) => rule === "unsafe-html");

test("raw HTML sinks are medium findings", () => {
  for (const [path, line] of [
    ["src/Post.jsx", "<div dangerouslySetInnerHTML={{ __html: post.body }} />"],
    ["src/Post.tsx", "<div dangerouslySetInnerHTML={createMarkup()} />"],
    ["src/post.js", 'h("div", { dangerouslySetInnerHTML: { "__html": body } })'],
    ["src/post.js", 'h("div", { dangerouslySetInnerHTML: markup })'],
    ["src/Post.vue", '<div v-html="post.body"></div>'],
    ["src/Post.vue", "<div class=\"post\" v-html='post.body' />"],
    ["src/Post.svelte", "<div>{@html post.body}</div>"],
    ["src/post.ts", "element.innerHTML = body;"],
    ["src/post.ts", "element.innerHTML += `<li>${name}</li>`;"],
    ["src/post.ts", 'element.outerHTML = "<b>" + name + "</b>";'],
    ["src/post.js", "document.write(location.hash);"],
    ["src/post.js", "document.writeln(name)"],
    ["public/index.html", "  <script>document.write(location.search)</script>"],
    ["src/post.ts", "element.innerHTML ="],
    ["src/post.ts", "element.innerHTML = DOMPurify.sanitize(body) + name;"],
    ["src/post.ts", "element.innerHTML = clean ? DOMPurify.sanitize(body) : body;"],
    ["src/post.ts", "a.innerHTML = DOMPurify.sanitize(x); b.innerHTML = y;"],
    ["src/post.ts", 'element.innerHTML = "sanitizeHtml(" + body;'],
  ]) {
    const [finding, ...rest] = unsafe(path, line);
    assert.ok(finding, `${path}: ${line}`);
    assert.equal(rest.length, 0, line);
    assert.equal(finding.severity, "medium");
    assert.match(finding.action, /sanitize/);
  }
});

test("sanitized values and fixed strings stay quiet", () => {
  for (const [path, line] of [
    ["src/Post.jsx", "<div dangerouslySetInnerHTML={{ __html: DOMPurify.sanitize(post.body) }} />"],
    ["src/Post.jsx", "<div dangerouslySetInnerHTML={{ __html: sanitizeHtml(post.body, { allowedTags: [')'] }) }} />"],
    ["src/Post.jsx", "<div dangerouslySetInnerHTML={{"],
    ["src/Post.vue", '<div v-html="DOMPurify.sanitize(post.body)"></div>'],
    ["src/Post.vue", '<div v-html="sanitizeHtml(body)"></div>'],
    ["src/Post.svelte", "{@html DOMPurify.sanitize(post.body)}"],
    ["src/post.ts", "element.innerHTML = DOMPurify.sanitize(render(body), options);"],
    ["src/post.ts", "element.innerHTML = window.DOMPurify.sanitize("],
    ["src/post.ts", "element.innerHTML = filterXSS(body);"],
    ["src/post.ts", 'element.innerHTML = "";'],
    ["src/post.ts", "element.innerHTML = '<b>Loading</b>'; // reset"],
    ["src/post.ts", "element.innerHTML = `<b>Costs $5</b>`"],
    ["src/post.ts", 'document.write("<p>Hello</p>");'],
  ]) assert.deepEqual(unsafe(path, line), [], `${path}: ${line}`);
});

test("reads, comments, strings and other files are not findings", () => {
  for (const [path, line] of [
    ["src/post.ts", "const html = element.innerHTML;"],
    ["src/post.ts", "if (element.innerHTML === body) return;"],
    ["src/post.ts", "// element.innerHTML = body"],
    ["src/post.ts", "done(); // element.innerHTML = body"],
    ["src/post.ts", "/* element.innerHTML = body */"],
    ["src/post.ts", 'throw new Error("do not use .innerHTML = value");'],
    ["src/post.ts", "documentation.write(body);"],
    ["src/Post.vue", "<!-- <div v-html=\"body\" /> -->"],
    ["src/Post.vue", '<div data-v-html="body"></div>'],
    ["src/post.py", "element.innerHTML = body"],
    ["tests/post.test.js", "document.body.innerHTML = markup;"],
    ["docs/post.js", "element.innerHTML = body;"],
    ["README.md", "element.innerHTML = body;"],
    ["test/fixtures/page.html", "<script>document.write(name)</script>"],
  ]) assert.deepEqual(unsafe(path, line), [], `${path}: ${line}`);
});

test("only added lines count, once per file, and the severity can be changed", () => {
  const [finding, ...rest] = unsafe("src/post.js", "const a = 1;", "a.innerHTML = b;", "c.innerHTML = d;");
  assert.equal(finding.line, 2);
  assert.equal(rest.length, 0);
  const diff = "diff --git a/src/a.js b/src/a.js\n--- a/src/a.js\n+++ b/src/a.js\n@@ -1,2 +1,2 @@\n a.innerHTML = b;\n-c.innerHTML = d;\n+c.textContent = d;";
  assert.ok(!analyzeDiff(diff).findings.some(({ rule }) => rule === "unsafe-html"));
  const patch = added("src/a.js", ["a.innerHTML = b;"]);
  assert.equal(analyzeDiff(patch, { rules: { "unsafe-html": "high" } }).findings.find(({ rule }) => rule === "unsafe-html").severity, "high");
  assert.ok(!analyzeDiff(patch, { rules: { "unsafe-html": "off" } }).findings.some(({ rule }) => rule === "unsafe-html"));
});

test("long lines are read in linear time", () => {
  const started = performance.now();
  for (const text of ["a.innerHTML = '" + "\\".repeat(60_000), "a.innerHTML = " + "`$".repeat(30_000), "a.innerHTML=x;".repeat(4_000), "a.innerHTML = xss" + "(".repeat(60_000), "a.innerHTML = '';".repeat(3_500), "document ".repeat(7_000) + "__html"])
    unsafe("src/a.vue", text);
  assert.ok(performance.now() - started < 2_000);
});

test("document.write checks more than the first argument", () => {
  assert.equal(unsafe("src/view.js", 'document.write("Hello ", displayName);').length, 1);
});
