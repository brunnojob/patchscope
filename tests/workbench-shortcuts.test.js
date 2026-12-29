import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { examples } from "../src/examples.js";

function hexLuminance(hex) {
  const clean = hex.replace("#", "");
  const values = [0, 2, 4].map((offset) => parseInt(clean.slice(offset, offset + 2), 16) / 255);
  const [r, g, b] = values.map((channel) =>
    channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4,
  );
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrastRatio(firstHex, secondHex) {
  const first = hexLuminance(firstHex);
  const second = hexLuminance(secondHex);
  return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
}

function parseFindingCards(html, onFocus) {
  const cards = [];
  const pattern = /<article class="finding"[^>]*data-finding-id="([^"]+)"[^>]*tabindex="-1"[^>]*>/g;
  let match;
  while ((match = pattern.exec(html)) !== null) {
    const card = {
      tagName: "ARTICLE",
      tabIndex: -1,
      dataset: { findingId: match[1] },
      scrolled: 0,
      closest(selector) {
        return selector === ".finding" ? card : null;
      },
      focus() {
        onFocus(card);
      },
      scrollIntoView() {
        card.scrolled++;
      },
    };
    cards.push(card);
  }
  return cards;
}

test("Workbench keyboard shortcuts navigate findings, focus search, reset filters and ignore typing inputs", async (t) => {
  const elements = new Map();
  let activeElement = null;
  let keydownHandler = null;
  let renderedCards = [];

  const makeElement = (id, extra = {}) => ({
    id,
    value: "",
    hidden: id === "results" || id === "error" || id === "warnings",
    disabled: false,
    scrollTop: 0,
    scrollLeft: 0,
    clientHeight: 300,
    classList: { add() {}, remove() {} },
    focus() {
      activeElement = this;
    },
    select() {
      this.selected = true;
    },
    replaceChildren() {
      this.innerHTML = "";
      this.textContent = "";
    },
    querySelector(selector) {
      if (id === "diff" && selector === ".is-target" && this.innerHTML.includes("is-target")) {
        return {
          offsetTop: 180,
          focus() {
            activeElement = this;
          },
          scrollIntoView() {},
        };
      }
      return null;
    },
    querySelectorAll(selector) {
      if (id === "findings" && selector === ".finding") return renderedCards;
      return [];
    },
    ...extra,
  });

  for (const [id, extra] of [
    ["patch", { tagName: "TEXTAREA" }],
    ["filter", { tagName: "SELECT", value: "all" }],
    ["filePicker", { tagName: "SELECT", value: "0" }],
    ["results", { tagName: "SECTION", hidden: true }],
    ["findings", { tagName: "DIV" }],
    ["diff", { tagName: "DIV" }],
  ]) {
    elements.set(id, makeElement(id, extra));
  }

  let findingsHtml = "";
  Object.defineProperty(elements.get("findings"), "innerHTML", {
    get() {
      return findingsHtml;
    },
    set(value) {
      findingsHtml = String(value);
      renderedCards = parseFindingCards(findingsHtml, (card) => {
        activeElement = card;
      });
    },
  });

  const knownAbsentIds = new Set(["search", "ruleFilter"]);
  const getElementById = (id) => {
    if (elements.has(id)) return elements.get(id);
    if (knownAbsentIds.has(id)) return null;
    const created = makeElement(id);
    elements.set(id, created);
    return created;
  };

  const attributes = new Map();
  const storage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: { getItem: () => null, setItem() {} },
  });
  globalThis.window = { matchMedia: () => ({ matches: false }) };
  globalThis.location = { hash: "", pathname: "/", search: "" };
  globalThis.document = {
    documentElement: {
      setAttribute: (key, value) => attributes.set(key, value),
      getAttribute: (key) => attributes.get(key),
    },
    get activeElement() {
      return activeElement;
    },
    getElementById,
    querySelector: (selector) => {
      if (selector.includes('input[type="search"]')) return elements.get("search") ?? null;
      return null;
    },
    querySelectorAll: () => [],
    addEventListener(type, listener) {
      if (type === "keydown") keydownHandler = listener;
    },
  };

  t.after(() => {
    delete globalThis.document;
    delete globalThis.location;
    delete globalThis.window;
    if (storage) Object.defineProperty(globalThis, "localStorage", storage);
    else delete globalThis.localStorage;
  });
  t.mock.method(globalThis, "setTimeout", () => 0);

  await import(`../src/app.js?shortcuts=${Date.now()}`);
  assert.equal(typeof keydownHandler, "function");

  const press = (key, overrides = {}) => {
    let prevented = false;
    keydownHandler({
      key,
      target: activeElement ?? { tagName: "BODY" },
      defaultPrevented: false,
      isComposing: false,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      preventDefault() {
        prevented = true;
      },
      ...overrides,
    });
    return prevented;
  };

  // Before results are open, shortcuts do nothing.
  assert.equal(press("j"), false);
  assert.equal(press("/"), false);

  // Load the hotfix example patch (4 findings across multiple files).
  const patchInput = getElementById("patch");
  patchInput.value = examples.hotfix;
  getElementById("analyze").onclick();
  assert.equal(getElementById("results").hidden, false);
  assert.ok(renderedCards.length >= 3);

  // Ignore all shortcuts while typing inside textarea or text/search inputs.
  activeElement = patchInput;
  getElementById("filter").value = "critical";
  assert.equal(press("j"), false);
  assert.equal(press("k"), false);
  assert.equal(press("/"), false);
  assert.equal(press("Escape"), false);
  assert.equal(getElementById("filter").value, "critical");

  getElementById("filter").value = "all";
  getElementById("filter").onchange();
  const totalFindings = renderedCards.length;

  // Move focus outside inputs and navigate findings with j / k.
  activeElement = { tagName: "BODY" };
  assert.equal(press("j"), true);
  assert.equal(activeElement, renderedCards[0]);
  assert.equal(renderedCards[0].scrolled, 1);

  assert.equal(press("j"), true);
  assert.equal(activeElement, renderedCards[1]);

  // Modifier combos like Ctrl+J or Meta+K are never hijacked.
  assert.equal(press("j", { ctrlKey: true }), false);
  assert.equal(press("k", { metaKey: true }), false);
  assert.equal(activeElement, renderedCards[1]);

  // Navigate to the end and verify j clamps at the last finding.
  for (let step = 0; step < totalFindings + 2; step++) press("j");
  assert.equal(activeElement, renderedCards[totalFindings - 1]);

  // k moves backward and clamps at the first finding.
  assert.equal(press("k"), true);
  assert.equal(activeElement, renderedCards[totalFindings - 2]);
  for (let step = 0; step < totalFindings + 2; step++) press("k");
  assert.equal(activeElement, renderedCards[0]);

  // Non-text checkbox inputs inside a finding card still allow j/k triage.
  activeElement = {
    tagName: "INPUT",
    type: "checkbox",
    closest: (selector) => (selector === ".finding" ? renderedCards[0] : null),
  };
  assert.equal(press("j"), true);
  assert.equal(activeElement, renderedCards[1]);

  // Mount search and ruleFilter controls to verify `/` and `Escape` integration.
  knownAbsentIds.clear();
  const search = makeElement("search", { tagName: "INPUT", type: "search", value: "" });
  const ruleFilter = makeElement("ruleFilter", { tagName: "SELECT", value: "all" });
  elements.set("search", search);
  elements.set("ruleFilter", ruleFilter);

  assert.equal(press("/"), true);
  assert.equal(activeElement, search);
  assert.equal(search.selected, true);

  // While typing inside the search input, j/k// are ignored.
  assert.equal(press("j"), false);
  assert.equal(press("/"), false);

  // Escape outside text inputs clears active filters and re-renders all findings.
  activeElement = { tagName: "BODY" };
  getElementById("filter").value = "critical";
  getElementById("filter").onchange();
  assert.ok(renderedCards.length < totalFindings);
  search.value = "token";
  ruleFilter.value = "private-key";

  assert.equal(press("Escape"), true);
  assert.equal(getElementById("filter").value, "all");
  assert.equal(search.value, "");
  assert.equal(ruleFilter.value, "all");
  assert.equal(renderedCards.length, totalFindings);

  // Escape when no filter is active is a no-op.
  assert.equal(press("Escape"), false);
});

test("Focus outlines meet WCAG 3:1 contrast in both light and dark themes", async () => {
  const css = await readFile(new URL("../src/style.css", import.meta.url), "utf8");
  const lightFocus = css.match(/:root\s*\{[^}]*--focus:\s*(#[0-9a-fA-F]{6})/s)?.[1];
  const darkFocus = css.match(/html\[data-theme="dark"\]\s*\{[^}]*--focus:\s*(#[0-9a-fA-F]{6})/s)?.[1];
  assert.ok(lightFocus, "Expected --focus token in :root");
  assert.ok(darkFocus, "Expected --focus token in html[data-theme=\"dark\"]");

  // Light surfaces: page (#f6f5f1), cards (#ffffff), active finding (#f8f5ff)
  for (const surface of ["#f6f5f1", "#ffffff", "#f8f5ff"]) {
    assert.ok(
      contrastRatio(lightFocus, surface) >= 3,
      `Light focus ${lightFocus} on ${surface} must be >= 3:1`,
    );
  }
  // Dark surfaces: page (#08090a), panels (#111214), active finding (#181924)
  for (const surface of ["#08090a", "#111214", "#181924"]) {
    assert.ok(
      contrastRatio(darkFocus, surface) >= 3,
      `Dark focus ${darkFocus} on ${surface} must be >= 3:1`,
    );
  }

  for (const selector of ["input:focus-visible", ".finding:focus-visible", "#diff:focus-visible"]) {
    assert.ok(css.includes(selector), `Expected ${selector} in src/style.css`);
  }
});
