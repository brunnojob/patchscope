import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { analyzeDiff } from "../src/index.js";
import { groupFindingsByRule, toChecklistMarkdown } from "../src/markdown.js";

const multiRuleDiff = [
  "diff --git a/src/db.js b/src/db.js",
  "new file mode 100644",
  "--- /dev/null",
  "+++ b/src/db.js",
  "@@ -0,0 +1,2 @@",
  "+const q1 = `SELECT * FROM users WHERE id = ${userId}`;",
  "+const q2 = 'DELETE FROM sessions WHERE token = ' + token;",
  "diff --git a/src/orders.js b/src/orders.js",
  "new file mode 100644",
  "--- /dev/null",
  "+++ b/src/orders.js",
  "@@ -0,0 +1,2 @@",
  "+const q3 = `SELECT * FROM orders WHERE owner = ${owner}`;",
  "+eval(rawInput);",
].join("\n");

test("groupFindingsByRule groups matching rules in severity order without mutating input", () => {
  const { findings } = analyzeDiff(multiRuleDiff);
  const snapshot = structuredClone(findings);
  const groups = groupFindingsByRule(findings);
  const sqlGroup = groups.find((group) => group.rule === "sql-injection");
  const evalGroup = groups.find((group) => group.rule === "dynamic-code");

  assert.ok(sqlGroup && sqlGroup.findings.length === 2);
  assert.ok(evalGroup && evalGroup.findings.length === 1);
  assert.deepEqual(findings, snapshot);
  assert.deepEqual(groupFindingsByRule([]), []);
});

test("toChecklistMarkdown renders GitHub PR task items and keeps unsafe paths inert", () => {
  const { findings } = analyzeDiff(multiRuleDiff);
  const sqlFindings = findings.filter((finding) => finding.rule === "sql-injection");
  const markdown = toChecklistMarkdown(sqlFindings, "sql-injection");

  assert.match(markdown, /^## <code>sql-injection<\/code> \(2\)\n/);
  assert.match(markdown, /File: <code>src\/db\.js<\/code> · new line 1/);
  assert.match(markdown, /File: <code>src\/orders\.js<\/code> · new line 1/);
  assert.equal((markdown.match(/^- \[ \] /gm) ?? []).length, 2);
  assert.equal(toChecklistMarkdown([]), "");

  const maliciousPath = "<script>|[x](javascript:alert(1))@everyone" + "`".repeat(3) + ".js";
  const maliciousDiff = `--- /dev/null\n+++ b/${maliciousPath}\n@@ -0,0 +1 @@\n+eval(untrusted);\n`;
  const inert = toChecklistMarkdown(analyzeDiff(maliciousDiff).findings);
  assert.doesNotMatch(inert, /<script>|javascript:|```|\[x\]|@everyone/);
});

test("Workbench Copy checklist copies a rule group or single item and handles clipboard state cleanly", async (t) => {
  const elements = new Map();
  let copiedText = null;
  let shouldFailClipboard = false;

  const makeElement = (id, extra = {}) => ({
    id,
    value: "",
    hidden: id === "results" || id === "error" || id === "warnings",
    disabled: false,
    textContent: "",
    innerHTML: "",
    classList: { add() {}, remove() {} },
    focus() {},
    replaceChildren() {
      this.innerHTML = "";
      this.textContent = "";
    },
    querySelector: () => null,
    querySelectorAll: () => [],
    ...extra,
  });

  for (const [id, extra] of [
    ["patch", { tagName: "TEXTAREA" }],
    ["filter", { tagName: "SELECT", value: "all" }],
    ["search", { tagName: "INPUT", type: "search" }],
    ["ruleFilter", { tagName: "SELECT", value: "all" }],
    ["filePicker", { tagName: "SELECT", value: "0" }],
    ["results", { tagName: "SECTION", hidden: true }],
    ["findings", { tagName: "DIV" }],
    ["diff", { tagName: "DIV" }],
    ["toast", { tagName: "DIV" }],
  ]) {
    elements.set(id, makeElement(id, extra));
  }

  const getElementById = (id) => {
    if (!elements.has(id)) elements.set(id, makeElement(id));
    return elements.get(id);
  };

  const storage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const nav = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: { getItem: () => null, setItem() {} },
  });
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: {
      clipboard: {
        async writeText(value) {
          if (shouldFailClipboard) throw new Error("Denied");
          copiedText = value;
        },
      },
    },
  });
  globalThis.window = { matchMedia: () => ({ matches: false }) };
  globalThis.location = { hash: "", pathname: "/", search: "" };
  globalThis.document = {
    documentElement: { setAttribute() {}, getAttribute: () => "light" },
    activeElement: null,
    getElementById,
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener() {},
  };

  const timers = [];
  t.mock.method(globalThis, "setTimeout", (fn, ms) => {
    timers.push({ fn, ms });
    return timers.length;
  });
  t.after(() => {
    delete globalThis.document;
    delete globalThis.location;
    delete globalThis.window;
    if (storage) Object.defineProperty(globalThis, "localStorage", storage);
    else delete globalThis.localStorage;
    if (nav) Object.defineProperty(globalThis, "navigator", nav);
    else delete globalThis.navigator;
  });

  await import(`../src/app.js?copyChecklist=${Date.now()}`);

  getElementById("patch").value = multiRuleDiff;
  getElementById("analyze").onclick();

  const html = getElementById("findings").innerHTML;
  assert.match(html, /data-copy-group="sql-injection"/);
  assert.match(html, /data-copy-group="dynamic-code"/);
  const firstFindingId = html.match(/data-copy-finding="([^"]+)"/)?.[1];
  assert.ok(firstFindingId, "Multi-finding rule group renders per-item copy buttons");

  const makeMockButton = (attrs, text) => {
    const state = new Map();
    return {
      dataset: attrs,
      disabled: false,
      textContent: text,
      setAttribute: (k, v) => state.set(k, v),
      removeAttribute: (k) => state.delete(k),
      hasAttribute: (k) => state.has(k),
    };
  };

  // Copy the entire sql-injection rule group (2 findings).
  const groupButton = makeMockButton({ copyGroup: "sql-injection" }, "Copy checklist");
  getElementById("findings").onclick({
    target: { closest: (sel) => (sel === "[data-copy-group]" ? groupButton : null) },
  });
  await Promise.resolve();

  assert.match(copiedText, /^## <code>sql-injection<\/code> \(2\)\n/);
  assert.ok(!copiedText.includes("dynamic-code"));
  assert.equal(groupButton.textContent, "Copied");
  assert.equal(groupButton.hasAttribute("data-copied"), true);
  assert.equal(groupButton.disabled, false);
  const firstToast = getElementById("toast").textContent;
  assert.match(firstToast, /Copied 2 prompts for sql-injection\./);

  // Repeat click appends NBSP so screen readers re-announce identical status text.
  getElementById("findings").onclick({
    target: { closest: (sel) => (sel === "[data-copy-group]" ? groupButton : null) },
  });
  await Promise.resolve();
  assert.equal(getElementById("toast").textContent, `${firstToast}\u00A0`);

  // Timer cleanup restores the default label and clears state attributes.
  timers.findLast((entry) => entry.ms === 2000).fn();
  assert.equal(groupButton.textContent, "Copy checklist");
  assert.equal(groupButton.hasAttribute("data-copied"), false);

  // Copy a single finding item inside the multi-finding group.
  const itemButton = makeMockButton({ copyFinding: firstFindingId }, "Copy item");
  getElementById("findings").onclick({
    target: { closest: (sel) => (sel === "[data-copy-finding]" ? itemButton : null) },
  });
  await Promise.resolve();
  assert.match(copiedText, /^## <code>sql-injection<\/code> \(1\)\n/);
  assert.equal(itemButton.textContent, "Copied");

  // Clipboard rejection shows Copy failed without disabling the button for retry.
  shouldFailClipboard = true;
  getElementById("findings").onclick({
    target: { closest: (sel) => (sel === "[data-copy-group]" ? groupButton : null) },
  });
  await Promise.resolve();
  assert.equal(groupButton.textContent, "Copy failed");
  assert.equal(groupButton.hasAttribute("data-failed"), true);
  assert.equal(groupButton.disabled, false);
});

test("Copy checklist styles support offline caching, 24px target size, dark mode and narrow screens", async () => {
  const css = await readFile(new URL("../src/style.css", import.meta.url), "utf8");
  const sw = await readFile(new URL("../sw.js", import.meta.url), "utf8");

  assert.match(sw, /"\.\/src\/markdown\.js"/);
  assert.match(css, /\.copy-checklist-btn\s*\{[^}]*min-inline-size:\s*24px/s);
  assert.match(css, /\.copy-checklist-btn\s*\{[^}]*min-block-size:\s*24px/s);
  assert.match(css, /html\[data-theme="dark"\]\s+\.copy-checklist-btn/);
  assert.match(css, /@media \(max-width: 720px\)[^@]*\.finding-actions/s);
});
