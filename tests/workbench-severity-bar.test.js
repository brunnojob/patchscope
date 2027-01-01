import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { analyzeDiff } from "../src/index.js";
import { severityCounts } from "../src/findings-filter.js";
import { examples } from "../src/examples.js";

test("severityCounts tallies all severities without mutating input", () => {
  const { findings } = analyzeDiff(examples.hotfix);
  const snapshot = structuredClone(findings);
  const counts = severityCounts(findings);

  assert.equal(counts.all, findings.length);
  assert.equal(counts.critical + counts.high + counts.medium + counts.low, findings.length);
  assert.ok(counts.high > 0);
  assert.deepEqual(findings, snapshot);
  assert.deepEqual(severityCounts([]), { all: 0, critical: 0, high: 0, medium: 0, low: 0 });
});

test("Workbench severity summary bar renders counts, toggles live filters and syncs with dropdown and Reset", async (t) => {
  const elements = new Map();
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
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: { getItem: () => null, setItem() {} },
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
  t.mock.method(globalThis, "setTimeout", () => 1);
  t.after(() => {
    delete globalThis.document;
    delete globalThis.location;
    delete globalThis.window;
    if (storage) Object.defineProperty(globalThis, "localStorage", storage);
    else delete globalThis.localStorage;
  });

  await import(`../src/app.js?severityBar=${Date.now()}`);

  // Analyze a diff with mixed severities (hotfix example).
  getElementById("patch").value = examples.hotfix;
  getElementById("analyze").onclick();

  const bar = getElementById("severityBar");
  assert.equal(bar.hidden, false);
  assert.match(bar.innerHTML, /data-severity-filter="all" aria-pressed="true"/);
  assert.match(bar.innerHTML, /data-severity-filter="high" aria-pressed="false"/);
  assert.match(bar.innerHTML, /data-severity-filter="medium" aria-pressed="false"/);
  assert.match(bar.innerHTML, /data-severity-filter="low" aria-pressed="false"/);

  const clickPill = (severity) => {
    bar.onclick({
      target: {
        closest: (sel) => (sel === "[data-severity-filter]" ? { dataset: { severityFilter: severity } } : null),
      },
    });
  };

  // Click High pill -> filters findings to high and marks High active.
  clickPill("high");
  assert.equal(getElementById("filter").value, "high");
  assert.match(bar.innerHTML, /data-severity-filter="high" aria-pressed="true"/);
  assert.match(bar.innerHTML, /data-severity-filter="all" aria-pressed="false"/);
  assert.match(getElementById("findings").innerHTML, /class="severity high"/);
  assert.doesNotMatch(getElementById("findings").innerHTML, /class="severity medium"/);

  // Clicking High again toggles back to All.
  clickPill("high");
  assert.equal(getElementById("filter").value, "all");
  assert.match(bar.innerHTML, /data-severity-filter="all" aria-pressed="true"/);

  // Clicking Medium then Reset filters resets back to All.
  clickPill("medium");
  assert.equal(getElementById("filter").value, "medium");
  getElementById("clearFilters").onclick();
  assert.equal(getElementById("filter").value, "all");
  assert.match(bar.innerHTML, /data-severity-filter="all" aria-pressed="true"/);

  // Changing the dropdown syncs the active pill.
  getElementById("filter").value = "low";
  getElementById("filter").onchange();
  assert.match(bar.innerHTML, /data-severity-filter="low" aria-pressed="true"/);

  // Clicking All clears back to All.
  clickPill("all");
  assert.equal(getElementById("filter").value, "all");
  assert.match(bar.innerHTML, /data-severity-filter="all" aria-pressed="true"/);

  // A clean patch with no findings hides the severity bar.
  getElementById("patch").value = examples.small;
  getElementById("analyze").onclick();
  assert.equal(bar.hidden, true);
  assert.equal(bar.innerHTML, "");
});

test("Severity bar styles support offline caching, 24px+ target size, dark mode and narrow screens", async () => {
  const html = await readFile(new URL("../index.html", import.meta.url), "utf8");
  const css = await readFile(new URL("../src/style.css", import.meta.url), "utf8");
  const sw = await readFile(new URL("../sw.js", import.meta.url), "utf8");

  assert.match(html, /id="severityBar"[^>]*role="group"/);
  assert.match(sw, /"\.\/src\/findings-filter\.js"/);
  assert.match(css, /\.severity-pill\s*\{[^}]*min-inline-size:\s*28px/s);
  assert.match(css, /\.severity-pill\s*\{[^}]*min-block-size:\s*28px/s);
  assert.match(css, /html\[data-theme="dark"\]\s+\.severity-pill/);
  assert.match(css, /@media \(max-width: 720px\)[^@]*\.severity-bar/s);
});
