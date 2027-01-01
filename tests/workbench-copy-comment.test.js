import { test } from "node:test";
import assert from "node:assert/strict";
import { analyzeDiff } from "../src/index.js";
import { toReviewCommentMarkdown } from "../src/markdown.js";

const sampleDiff = [
  "diff --git a/src/db.js b/src/db.js",
  "new file mode 100644",
  "--- /dev/null",
  "+++ b/src/db.js",
  "@@ -0,0 +1,2 @@",
  "+const q1 = `SELECT * FROM users WHERE id = ${userId}`;",
  "+eval(rawInput);",
].join("\n");

test("toReviewCommentMarkdown formats a single PR review comment and keeps unsafe paths inert", () => {
  const { findings } = analyzeDiff(sampleDiff);
  const evalFinding = findings.find((finding) => finding.rule === "dynamic-code");
  assert.ok(evalFinding);

  const comment = toReviewCommentMarkdown(evalFinding);
  assert.match(comment, /^\*\*\[MEDIUM\]\*\* <code>dynamic-code<\/code> — /);
  assert.match(comment, /Location: <code>src\/db\.js<\/code>:2/);
  assert.match(comment, /\*\*Suggested check:\*\* /);
  assert.ok(!comment.includes("rawInput"));
  assert.equal(toReviewCommentMarkdown(null), "");

  // File-level findings without a line number omit :line.
  const noLine = toReviewCommentMarkdown({ ...evalFinding, line: null });
  assert.match(noLine, /Location: <code>src\/db\.js<\/code>\n/);

  // Malicious paths stay inert against HTML, links, fences and mentions.
  const maliciousPath = "<script>|[x](javascript:alert(1))@everyone" + "`".repeat(3) + ".js";
  const maliciousDiff = `--- /dev/null\n+++ b/${maliciousPath}\n@@ -0,0 +1 @@\n+eval(untrusted);\n`;
  const inert = toReviewCommentMarkdown(analyzeDiff(maliciousDiff).findings[0]);
  assert.doesNotMatch(inert, /<script>|javascript:|```|\[x\]|@everyone/);
});

test("Workbench Copy comment button renders on every finding card and copies formatted review comment", async (t) => {
  const elements = new Map();
  let copiedText = null;
  let shouldFailClipboard = false;

  const makeElement = (id, extra = {}) => ({
    id,
    value: "",
    hidden: id === "results" || id === "error" || id === "warnings" || id === "severityBar",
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
    ["severityBar", { tagName: "DIV", hidden: true }],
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

  await import(`../src/app.js?copyComment=${Date.now()}`);

  getElementById("patch").value = sampleDiff;
  getElementById("analyze").onclick();

  const html = getElementById("findings").innerHTML;
  const commentIds = [...html.matchAll(/data-copy-comment="([^"]+)"/g)].map((match) => match[1]);
  assert.ok(commentIds.length >= 2, "Every finding card renders a Copy comment button");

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

  const commentButton = makeMockButton({ copyComment: commentIds[0] }, "Copy comment");
  getElementById("findings").onclick({
    target: { closest: (sel) => (sel === "[data-copy-comment]" ? commentButton : null) },
  });
  await Promise.resolve();

  assert.match(copiedText, /^\*\*\[[A-Z]+\]\*\* <code>[\w-]+<\/code> — /);
  assert.match(copiedText, /\*\*Suggested check:\*\* /);
  assert.equal(commentButton.textContent, "Copied");
  assert.equal(commentButton.hasAttribute("data-copied"), true);
  assert.match(getElementById("toast").textContent, /Copied review comment for /);

  // Timer resets button label and state.
  timers.findLast((entry) => entry.ms === 2000).fn();
  assert.equal(commentButton.textContent, "Copy comment");
  assert.equal(commentButton.hasAttribute("data-copied"), false);

  // Clipboard failure marks Copy failed without disabling retry.
  shouldFailClipboard = true;
  getElementById("findings").onclick({
    target: { closest: (sel) => (sel === "[data-copy-comment]" ? commentButton : null) },
  });
  await Promise.resolve();
  assert.equal(commentButton.textContent, "Copy failed");
  assert.equal(commentButton.hasAttribute("data-failed"), true);
  assert.equal(commentButton.disabled, false);
});
