import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { analyzeDiff, toMarkdown } from "../src/engine.js";
import { findingMarkdown, findingsMarkdown } from "../src/markdown.js";
import { examples } from "../src/examples.js";

const finding = (overrides = {}) => ({
  id: "finding-1",
  rule: "sql-injection",
  severity: "high",
  path: "src/db.js",
  line: 42,
  title: "SQL query built from user input",
  reason: "The query joins request values.",
  action: "Use bound parameters.",
  ...overrides,
});

test("findingMarkdown renders the same block as the full Markdown report", async () => {
  const example = await readFile("docs/example.diff", "utf8");
  const report = analyzeDiff(example);
  const markdown = toMarkdown(report);
  for (const f of report.findings) {
    assert.ok(
      markdown.includes(findingMarkdown(f).join("\n")),
      `report is missing the block for ${f.id}`,
    );
  }
});

test("findingsMarkdown renders a heading and one checklist block per finding", () => {
  const markdown = findingsMarkdown(
    [finding(), finding({ id: "finding-2", path: "src/other.js", line: null })],
    { heading: "sql-injection (2)" },
  );
  assert.equal(
    markdown,
    [
      "## sql-injection (2)",
      "",
      "### SQL query built from user input",
      "",
      "File: <code>src/db.js</code> · new line 42",
      "",
      "The query joins request values.",
      "",
      "- [ ] Use bound parameters.",
      "",
      "### SQL query built from user input",
      "",
      "File: <code>src/other.js</code>",
      "",
      "The query joins request values.",
      "",
      "- [ ] Use bound parameters.",
      "",
    ].join("\n"),
  );
});

test("findingsMarkdown escapes finding text with the report conventions", () => {
  const markdown = findingsMarkdown(
    [
      finding({
        title: "A *secret* <leak>",
        path: "config/`prod`.json",
        reason: "Token [abc] #1",
        action: "Remove `TOKEN` & rotate",
      }),
    ],
    { heading: "credential (1)" },
  );
  assert.ok(markdown.includes("### A &#42;secret&#42; &#60;leak&#62;"));
  assert.ok(markdown.includes("File: <code>config/&#96;prod&#96;.json</code> · new line 42"));
  assert.ok(markdown.includes("Token &#91;abc&#93; &#35;1"));
  assert.ok(markdown.includes("- [ ] Remove &#96;TOKEN&#96; &#38; rotate"));
});

test("findingsMarkdown omits the heading when none is given", () => {
  const markdown = findingsMarkdown([finding()]);
  assert.ok(markdown.startsWith("### "));
  assert.ok(!markdown.includes("\n## "));
});

test("Workbench finding cards copy their rule category as Markdown", async (t) => {
  const elements = new Map();
  const makeElement = (id, extra = {}) => ({
    id,
    value: "",
    hidden: id === "results" || id === "error" || id === "warnings",
    disabled: false,
    scrollTop: 0,
    scrollLeft: 0,
    clientHeight: 300,
    classList: { add() {}, remove() {} },
    focus() {},
    scrollIntoView() {},
    select() {},
    replaceChildren() {
      this.innerHTML = "";
      this.textContent = "";
    },
    querySelector() {
      return null;
    },
    querySelectorAll() {
      return [];
    },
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
  ]) {
    elements.set(id, makeElement(id, extra));
  }

  const getElementById = (id) => {
    if (elements.has(id)) return elements.get(id);
    const created = makeElement(id);
    elements.set(id, created);
    return created;
  };

  const copied = [];
  const storage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const navigation = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: { getItem: () => null, setItem() {} },
  });
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: { clipboard: { writeText: async (text) => void copied.push(text) } },
  });
  globalThis.window = { matchMedia: () => ({ matches: false }) };
  globalThis.location = { hash: "", pathname: "/", search: "" };
  globalThis.document = {
    documentElement: { setAttribute() {}, getAttribute: () => null },
    getElementById,
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener() {},
  };

  t.after(() => {
    delete globalThis.document;
    delete globalThis.location;
    delete globalThis.window;
    if (storage) Object.defineProperty(globalThis, "localStorage", storage);
    else delete globalThis.localStorage;
    if (navigation) Object.defineProperty(globalThis, "navigator", navigation);
  });
  t.mock.method(globalThis, "setTimeout", () => 0);

  await import(`../src/app.js?copy-checklist=${Date.now()}`);

  const patchInput = getElementById("patch");
  patchInput.value = examples.hotfix;
  getElementById("analyze").onclick();
  assert.equal(getElementById("results").hidden, false);

  // One copy button per finding card, tagged with the card's rule.
  const html = getElementById("findings").innerHTML;
  const rules = [...html.matchAll(/data-copy-rule="([^"]+)"/g)].map((match) => match[1]);
  const report = analyzeDiff(examples.hotfix);
  assert.equal(rules.length, report.findings.length);
  assert.deepEqual(rules, report.findings.map((f) => f.rule));

  const clickCopy = (rule) =>
    getElementById("findings").onclick({
      target: {
        closest: (selector) =>
          selector === "[data-copy-rule]" ? { dataset: { copyRule: rule } } : null,
      },
    });

  // Clicking a card's button copies every finding of that rule as Markdown.
  const rule = rules[0];
  const group = report.findings.filter((f) => f.rule === rule);
  await clickCopy(rule);
  assert.deepEqual(copied, [
    findingsMarkdown(group, { heading: `${rule} (${group.length})` }),
  ]);
  assert.equal(
    getElementById("toast").textContent,
    `Copied ${group.length} ${rule} finding${group.length === 1 ? "" : "s"} as Markdown.`,
  );

  // A failed clipboard write falls back to the standard notice.
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: {
      clipboard: {
        writeText: async () => {
          throw new Error("denied");
        },
      },
    },
  });
  await clickCopy(rule);
  assert.equal(copied.length, 1);
  assert.equal(
    getElementById("toast").textContent,
    "Clipboard unavailable. Use Markdown download instead.",
  );

  // Clicking the path button navigates instead of copying.
  const first = report.findings[0];
  await getElementById("findings").onclick({
    target: {
      closest: (selector) =>
        selector === "[data-finding]" ? { dataset: { finding: first.id } } : null,
    },
  });
  assert.equal(copied.length, 1);
});
