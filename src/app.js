import { analyzeDiff, parseDiff, toMarkdown, limits } from "./engine.js";
import { toSarif } from "./sarif.js";
import { toHtml } from "./html-report.js";
import { decodeReview, encodeReview, isReviewLink, shareLimit } from "./share.js";
import { validateConfig, configLimit } from "./config.js";
import { filterFindings, ruleIds, severityCounts } from "./findings-filter.js";
import { groupFindingsByRule, toChecklistMarkdown, toReviewCommentMarkdown } from "./markdown.js";
import { examples, productionHotfixPolicy } from "./examples.js";
const $ = (id) => document.getElementById(id);
const esc = (value) =>
  String(value).replace(
    /[&<>"']/g,
    (char) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        char
      ],
  );
let patchRead = 0, configRead = 0;
let report = null,
  patchFiles = [],
  config,
  hotfixDemo = false,
  sharedReview = false,
  findingIndex = -1,
  visibleFindings = [],
  lastCopyAnnouncement = "";
const copyTimers = new WeakMap();
function notify(message, duration = 3500) {
  $("toast").textContent = message;
  $("toast").classList.add("show");
  clearTimeout(notify.timer);
  notify.timer = setTimeout(() => $("toast").classList.remove("show"), duration);
}
function sizeLabel() {
  $("inputSize").textContent =
    `${$("patch").value.length.toLocaleString("en")} characters · up to 2 MB`;
}
const previewLimit = 1500;

function inspectFile(index, finding, { moveFocus = true } = {}) {
  const file = patchFiles[index];
  if (!file) return;
  $("filePicker").value = String(index);
  const diff = $("diff");
  const lines = file.lines ?? [];
  // All current line-level findings use new-file coordinates.
  const targetIndex = finding?.line == null
    ? -1
    : lines.findIndex((line) => line.new === finding.line);
  const firstLine = targetIndex < previewLimit
    ? 0
    : Math.min(targetIndex - 20, lines.length - previewLimit);
  const lastLine = Math.min(firstLine + previewLimit, lines.length);
  diff.innerHTML = sharedReview
    ? '<div class="empty-state">A shared link has the findings and file names, not the diff. Paste the patch above and analyze it to see the lines.</div>'
    : file.binary
    ? '<div class="empty-state">Binary content is not available in this patch.</div>'
    : file.lines.length
      ? file.lines.slice(firstLine, lastLine).map((line, offset) => {
          const target = firstLine + offset === targetIndex;
          return `<div class="diff-line ${line.kind}${target ? " is-target" : ""}"${target ? ' tabindex="-1"' : ""}><span>${line.old ?? ""}</span><span>${line.new ?? ""}</span><b>${line.kind === "add" ? "+" : line.kind === "remove" ? "−" : " "}</b><code>${esc(line.text)}</code></div>`;
        }).join("") + (file.lines.length > previewLimit
          ? `<div class="empty-state">Showing diff rows ${firstLine + 1}–${lastLine} of ${file.lines.length}. All supported lines were analyzed.</div>`
          : "")
      : '<div class="empty-state">No readable hunks for this file.</div>';
  diff.scrollTop = 0;
  diff.scrollLeft = 0;
  if (!finding) return;
  const target = diff.querySelector?.(".is-target");
  if (moveFocus) {
    (target ?? diff).focus({ preventScroll: true });
    (target ?? diff).scrollIntoView({ block: "nearest", inline: "nearest" });
    notify(target
      ? `Showing ${file.path}, new line ${finding.line}.`
      : `Showing ${file.path}. No exact diff line is available for this prompt.`);
  } else if (target) {
    diff.scrollTop = Math.max(0, (target.offsetTop ?? 0) - (diff.clientHeight ?? 0) / 3);
  }
}
const severityPills = [
  ["all", "All"],
  ["critical", "Critical"],
  ["high", "High"],
  ["medium", "Medium"],
  ["low", "Low"],
];

function renderSeverityBar() {
  const bar = $("severityBar");
  if (!bar) return;
  if (!report || !report.findings.length) {
    bar.hidden = true;
    bar.innerHTML = "";
    return;
  }
  const focusedSeverity = document.activeElement?.dataset?.severityFilter;
  const counts = severityCounts(report.findings);
  const active = $("filter").value || "all";
  bar.hidden = false;
  bar.innerHTML = severityPills
    .map(([key, label]) => {
      const count = counts[key];
      const pressed = active === key;
      const classes = ["severity-pill", key, pressed ? "is-active" : "", count === 0 && key !== "all" ? "is-empty" : ""]
        .filter(Boolean)
        .join(" ");
      return `<button type="button" class="${classes}" data-severity-filter="${key}" aria-pressed="${pressed}"><span>${label}</span><span class="severity-count">${count}</span></button>`;
    })
    .join("");
  if (focusedSeverity) {
    bar.querySelector(`[data-severity-filter="${CSS.escape(focusedSeverity)}"]`)?.focus({ preventScroll: true });
  }
}

function renderFindings() {
  if (!report) return;
  renderSeverityBar();
  findingIndex = -1;
  const findings = filterFindings(report.findings, {
    query: $("search").value,
    severity: $("filter").value,
    rule: $("ruleFilter").value,
  });
  visibleFindings = findings;
  let cardIndex = 0;
  $("findings").innerHTML = findings.length
    ? groupFindingsByRule(findings)
        .map(({ rule, findings: items }, groupIndex) => {
          const cards = items
            .map((f) => {
              const i = cardIndex++;
              const itemButton = items.length > 1
                ? `<button type="button" class="copy-checklist-btn" data-copy-finding="${esc(f.id)}" aria-describedby="finding-title-${i}">Copy item</button>`
                : "";
              const commentButton = `<button type="button" class="copy-checklist-btn" data-copy-comment="${esc(f.id)}" aria-describedby="finding-title-${i}">Copy comment</button>`;
              return `<article class="finding" data-finding-id="${esc(f.id)}" tabindex="-1" aria-labelledby="finding-sev-${i} finding-title-${i}"><div class="finding-top"><span id="finding-sev-${i}" class="severity ${f.severity}">${f.severity.toUpperCase()}</span><button type="button" data-finding="${esc(f.id)}" class="path-button" aria-controls="diff">${esc(f.path)}${f.line == null ? "" : `:${f.line}`} <span aria-hidden="true">›</span></button></div><h4 id="finding-title-${i}">${esc(f.title)}</h4><p>${esc(f.reason)}</p><div class="finding-actions"><label class="check-action"><input type="checkbox"><span>${esc(f.action)}</span></label><div class="finding-action-buttons">${commentButton}${itemButton}</div></div></article>`;
            })
            .join("");
          return `<section class="finding-group" data-rule-group="${esc(rule)}"><div class="finding-group-header"><div class="finding-group-meta"><code id="finding-group-${groupIndex}" class="finding-rule">${esc(rule)}</code><span class="finding-group-count">${items.length}</span></div><button type="button" class="copy-checklist-btn" data-copy-group="${esc(rule)}" aria-describedby="finding-group-${groupIndex}">Copy checklist</button></div>${cards}</section>`;
        })
        .join("")
    : `<div class="empty-state"><strong>${report.findings.length ? "No signals match these filters." : "A focused patch. No heuristic flags."}</strong><p>${report.findings.length ? "Change the search or filters to see more prompts." : "Review the change and run the relevant tests as usual."}</p></div>`;
}
function ruleOptionsHtml(rules) {
  return '<option value="all">All rules</option>' +
    rules.map((rule) => `<option value="${esc(rule)}">${esc(rule)}</option>`).join("");
}
function resetFilters() {
  $("search").value = "";
  $("filter").value = "all";
  $("ruleFilter").value = "all";
}
function showError(error) {
  report = null;
  patchFiles = [];
  visibleFindings = [];
  findingIndex = -1;
  $("results").hidden = true;
  if ($("severityBar")) {
    $("severityBar").hidden = true;
    $("severityBar").innerHTML = "";
  }
  $("error").hidden = false;
  $("error").textContent = error.message;
}
// The address keeps a shared review only while that review is on screen.
function leaveSharedReview() {
  sharedReview = false;
  if (isReviewLink(location.hash)) history.replaceState(null, "", location.pathname + location.search);
}
function analyze() {
  patchRead++;
  $("error").hidden = true;
  leaveSharedReview();
  try {
    report = analyzeDiff($("patch").value, hotfixDemo ? productionHotfixPolicy : config);
    patchFiles = parseDiff($("patch").value).files;
    showReport();
    notify(
      `${report.summary.files} files analyzed locally. ${report.summary.findings} review prompts.`,
    );
  } catch (error) {
    showError(error);
  }
}
async function openSharedReview() {
  if (!isReviewLink(location.hash)) return;
  const id = ++patchRead;
  try {
    const restored = await decodeReview(location.hash);
    if (id !== patchRead || !isReviewLink(location.hash)) return;
    report = restored;
    patchFiles = report.files;
    hotfixDemo = false;
    sharedReview = true;
    $("patch").value = "";
    sizeLabel();
    $("error").hidden = true;
    showReport();
    $("resultTitle").focus();
  } catch (error) {
    if (id === patchRead) showError(error);
  }
}
function showReport() {
  $("results").hidden = false;
  const { summary } = report;
  if (hotfixDemo) {
    const blocked = summary.counts.critical > 0;
    $("resultTitle").textContent = blocked ? "CI gate would block this PR" : "CI gate would pass";
    $("resultSubtitle").textContent = `Production hotfix demo · --fail-on critical · CLI exit code ${blocked ? 2 : 0}`;
  } else {
    $("resultTitle").textContent = summary.level === "clear" ? "No findings" : "Review findings";
    $("resultSubtitle").textContent = sharedReview ? "Opened from a shared link" : "";
  }
  $("stats").innerHTML =
    `<div><span>FILES CHANGED</span><strong>${summary.files}</strong></div><div><span>LINES IN THE PATCH</span><strong class="line-totals"><i>+${summary.additions}</i> <em>−${summary.deletions}</em></strong></div><div><span>REVIEW PROMPTS</span><strong>${summary.findings}</strong></div><div><span>HIGHEST SEVERITY</span><strong class="severity-summary ${summary.level}">${summary.level === "clear" ? "Clear" : summary.level}</strong></div>`;
  $("warnings").hidden = !report.warnings.length;
  $("warnings").textContent = report.warnings.join(" ");
  $("filePicker").innerHTML = patchFiles
    .map(
      (file, index) =>
        `<option value="${index}">${esc(file.path)} · +${file.additions} / −${file.deletions}</option>`,
    )
    .join("");
  resetFilters();
  $("ruleFilter").innerHTML = ruleOptionsHtml(ruleIds(report.findings));
  renderFindings();
  inspectFile(0);
}
function example(name) {
  patchRead++;
  hotfixDemo = name === "hotfix";
  $("patch").value = examples[name];
  sizeLabel();
  analyze();
  if (report) $("resultTitle").focus();
}
$("analyze").onclick = analyze;
$("patch").oninput = () => {
  patchRead++;
  hotfixDemo = false;
  sizeLabel();
};
$("patch").onkeydown = (event) => {
  if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
    event.preventDefault();
    analyze();
  }
};
document
  .querySelectorAll("[data-example]")
  .forEach(
    (button) => (button.onclick = () => example(button.dataset.example)),
  );
$("filter").onchange = $("ruleFilter").onchange = $("search").oninput = renderFindings;
if ($("severityBar")) {
  $("severityBar").onclick = (event) => {
    const button = event.target.closest?.("[data-severity-filter]");
    if (!button || !report) return;
    const chosen = button.dataset.severityFilter;
    const current = $("filter").value || "all";
    $("filter").value = chosen === current && chosen !== "all" ? "all" : chosen;
    renderFindings();
  };
}
$("clearFilters").onclick = () => {
  resetFilters();
  renderFindings();
  $("search").focus();
};
$("filePicker").onchange = () => inspectFile(Number($("filePicker").value));
function markCopyState(button, ok, idleLabel) {
  clearTimeout(copyTimers.get(button));
  button.removeAttribute?.("data-copied");
  button.removeAttribute?.("data-failed");
  button.setAttribute?.(ok ? "data-copied" : "data-failed", "");
  button.textContent = ok ? "Copied" : "Copy failed";
  copyTimers.set(
    button,
    setTimeout(() => {
      button.removeAttribute?.("data-copied");
      button.removeAttribute?.("data-failed");
      button.textContent = idleLabel;
    }, 2000),
  );
}
function announceCopy(message) {
  if (message === lastCopyAnnouncement) message += "\u00A0";
  lastCopyAnnouncement = message;
  notify(message);
}
async function copyFindingChecklist(button, items, label, idleLabel) {
  if (!items.length) return;
  try {
    await navigator.clipboard.writeText(toChecklistMarkdown(items, label));
    markCopyState(button, true, idleLabel);
    announceCopy(`Copied ${items.length} ${items.length === 1 ? "prompt" : "prompts"} for ${label}.`);
  } catch {
    markCopyState(button, false, idleLabel);
    announceCopy("Clipboard unavailable. Use Markdown download instead.");
  }
}
async function copyReviewComment(button, finding) {
  if (!finding) return;
  try {
    await navigator.clipboard.writeText(toReviewCommentMarkdown(finding));
    markCopyState(button, true, "Copy comment");
    announceCopy(`Copied review comment for ${finding.rule}.`);
  } catch {
    markCopyState(button, false, "Copy comment");
    announceCopy("Clipboard unavailable. Use Markdown download instead.");
  }
}
$("findings").onclick = (event) => {
  const groupButton = event.target.closest?.("[data-copy-group]");
  if (groupButton) {
    const rule = groupButton.dataset.copyGroup;
    const items = visibleFindings.filter((item) => item.rule === rule);
    copyFindingChecklist(groupButton, items, rule, "Copy checklist");
    return;
  }
  const commentButton = event.target.closest?.("[data-copy-comment]");
  if (commentButton) {
    const item = visibleFindings.find((entry) => entry.id === commentButton.dataset.copyComment);
    if (item) copyReviewComment(commentButton, item);
    return;
  }
  const itemButton = event.target.closest?.("[data-copy-finding]");
  if (itemButton) {
    const item = visibleFindings.find((entry) => entry.id === itemButton.dataset.copyFinding);
    if (item) copyFindingChecklist(itemButton, [item], item.rule, "Copy item");
    return;
  }
  const id = event.target.closest("[data-finding]")?.dataset.finding;
  const finding = report?.findings.find((item) => item.id === id);
  if (finding) {
    const card = event.target.closest(".finding");
    const cards = [...($("findings").querySelectorAll?.(".finding") ?? [])];
    if (card) findingIndex = cards.indexOf(card);
    const index = patchFiles.findIndex((file) => file.path === finding.path);
    inspectFile(index, finding);
  }
};
function isTypingTarget(target) {
  if (!target || typeof target !== "object") return false;
  if (target.isContentEditable || target.closest?.('[contenteditable]:not([contenteditable="false"])')) return true;
  const tag = target.tagName?.toUpperCase?.();
  if (tag === "TEXTAREA") return true;
  if (tag === "INPUT") {
    const type = target.type?.toLowerCase?.();
    return !type || !["checkbox", "radio", "button", "submit", "reset", "file"].includes(type);
  }
  return false;
}
function searchBox() {
  return $("search") ?? document.querySelector?.('#results input[type="search"]');
}
function clearActiveFilters() {
  let changed = false;
  for (const id of ["filter", "ruleFilter"]) {
    const select = $(id);
    if (select?.value && select.value !== "all") {
      select.value = "all";
      changed = true;
    }
  }
  const search = searchBox();
  if (search?.value) {
    search.value = "";
    changed = true;
  }
  if (changed) renderFindings();
  return changed;
}
function jumpFinding(step) {
  const cards = [...($("findings")?.querySelectorAll?.(".finding") ?? [])];
  if (!cards.length) return false;
  const activeCard = document.activeElement?.closest?.(".finding");
  const activeIdx = activeCard ? cards.indexOf(activeCard) : -1;
  const base = activeIdx !== -1 ? activeIdx : findingIndex;
  const next = base < 0 ? 0 : Math.min(cards.length - 1, Math.max(0, base + step));
  findingIndex = next;
  const card = cards[next];
  card.focus?.({ preventScroll: true });
  card.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  const id = card.dataset?.findingId ?? card.querySelector?.("[data-finding]")?.dataset?.finding;
  const finding = report?.findings.find((item) => item.id === id);
  if (finding) {
    const fileIndex = patchFiles.findIndex((file) => file.path === finding.path);
    inspectFile(fileIndex, finding, { moveFocus: false });
  }
  return true;
}
document.addEventListener("keydown", (event) => {
  if (
    event.defaultPrevented ||
    event.isComposing ||
    event.ctrlKey ||
    event.metaKey ||
    event.altKey ||
    isTypingTarget(event.target) ||
    isTypingTarget(document.activeElement) ||
    !report ||
    $("results")?.hidden
  ) {
    return;
  }
  if (event.key === "j" || event.key === "k") {
    if (jumpFinding(event.key === "j" ? 1 : -1)) event.preventDefault();
  } else if (event.key === "/") {
    const input = searchBox();
    if (input && !input.hidden && !input.disabled) {
      event.preventDefault();
      input.focus();
      input.select?.();
    }
  } else if (event.key === "Escape") {
    if (clearActiveFilters()) event.preventDefault();
  }
});
$("clear").onclick = () => {
  patchRead++;
  configRead++;
  $("patch").value = "";
  $("fileInput").value = $("configInput").value = "";
  resetFilters();
  $("ruleFilter").innerHTML = ruleOptionsHtml([]);
  for (const id of ["error", "warnings", "stats", "resultTitle", "resultSubtitle"]) $(id).replaceChildren();
  report = null;
  patchFiles = [];
  visibleFindings = [];
  findingIndex = -1;
  config = undefined;
  hotfixDemo = false;
  leaveSharedReview();
  $("results").hidden = true;
  $("error").hidden = true;
  $("diff").replaceChildren();
  $("findings").replaceChildren();
  $("filePicker").replaceChildren();
  sizeLabel();
  $("patch").focus();
  notify("Patch and results cleared from memory.");
};
async function readFileText(file) {
  return new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer());
}
async function open(file) {
  const id = ++patchRead;
  if (!file) return;
  if (file.size > limits.bytes) {
    notify("File exceeds the 2 MB limit.");
    return;
  }
  try {
    const text = await readFileText(file);
    if (id !== patchRead) return;
    hotfixDemo = false;
    $("patch").value = text;
    sizeLabel();
    analyze();
    if (report) $("resultTitle").focus();
  } catch {
    if (id === patchRead) notify("Could not read this file. Try pasting the diff.");
  }
}
$("openFile").onclick = () => $("fileInput").click();
$("openConfig").onclick = () => $("configInput").click();
$("configInput").onchange = async (event) => {
  const id = ++configRead;
  const file = event.target.files[0];
  event.target.value = "";
  if (!file) return;
  if (file.size > configLimit) {
    notify("Configuration exceeds 256 KB.");
    return;
  }
  try {
    const text = await readFileText(file);
    if (id !== configRead) return;
    config = validateConfig(JSON.parse(text));
    hotfixDemo = false;
    if ($("patch").value.trim()) analyze();
    else notify("Configuration loaded for this session.");
  } catch {
    if (id === configRead) notify("Could not load this PatchScope JSON configuration.");
  }
};
$("fileInput").onchange = async (event) => {
  await open(event.target.files[0]);
  event.target.value = "";
};
document.addEventListener("dragover", (event) => {
  if (!event.dataTransfer.types.includes("Files")) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = "copy";
});
document.addEventListener("drop", (event) => {
  if (!event.dataTransfer.files.length) return;
  event.preventDefault();
  if (event.dataTransfer.files.length === 1) open(event.dataTransfer.files[0]);
  else notify("Open one patch at a time.");
});
function download(content, type, name) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
$("downloadMd").onclick = () => {
  if (report)
    download(
      toMarkdown(report),
      "text/markdown;charset=utf-8",
      "patchscope-review.md",
    );
};
$("downloadJson").onclick = () => {
  if (report)
    download(
      JSON.stringify(report, null, 2),
      "application/json",
      "patchscope-review.json",
    );
};
$("downloadSarif").onclick = () => {
  if (report)
    download(
      JSON.stringify(toSarif(report), null, 2),
      "application/sarif+json",
      "patchscope-review.sarif",
    );
};
$("downloadHtml").onclick = () => {
  if (report)
    download(
      toHtml(report),
      "text/html;charset=utf-8",
      "patchscope-review.html",
    );
};
$("copyReport").onclick = async () => {
  if (!report) return;
  try {
    await navigator.clipboard.writeText(toMarkdown(report));
    notify("Checklist copied.");
  } catch {
    notify("Clipboard unavailable. Use Markdown download instead.");
  }
};

$("copyLink").onclick = async () => {
  if (!report) return;
  const hash = await encodeReview(report);
  const link = new URL(hash, location.href).href;
  if (link.length > shareLimit) {
    notify(`This review needs a link of ${link.length.toLocaleString("en")} characters. Many apps cut links above ${shareLimit.toLocaleString("en")}, so nothing was copied. Share the Markdown or JSON report instead.`, 9000);
    return;
  }
  try {
    await navigator.clipboard.writeText(link);
    notify("Share link copied. It contains the findings and file names, not the diff.");
  } catch {
    notify("Clipboard unavailable. Use Markdown download instead.");
  }
};

if (location.hash === "#hotfix-demo") example("hotfix");
else openSharedReview();
window.onhashchange = openSharedReview;

if ("serviceWorker" in navigator && ["https:", "http:"].includes(location.protocol)) {
  navigator.serviceWorker.register(new URL("../sw.js", import.meta.url)).catch(() => {
    // The loaded Workbench can still analyze patches with networking disabled.
  });
}

// Theme toggle functionality
const themeKey = "patchscope-theme";

function readTheme() {
  try {
    const value = localStorage.getItem(themeKey);
    return value === "dark" || value === "light" ? value : null;
  } catch {
    // Storage can be blocked by browser or embedding privacy settings.
    return null;
  }
}

function saveTheme(theme) {
  try {
    localStorage.setItem(themeKey, theme);
  } catch {
    // The page keeps the chosen theme; only persistence is unavailable.
  }
}

function initTheme() {
  const prefersDark = window.matchMedia("(prefers-color-scheme: dark)").matches;
  const theme = readTheme() || (prefersDark ? "dark" : "light");
  document.documentElement.setAttribute("data-theme", theme);
}

function toggleTheme() {
  const current = document.documentElement.getAttribute("data-theme") || "light";
  const next = current === "light" ? "dark" : "light";
  document.documentElement.setAttribute("data-theme", next);
  saveTheme(next);
}

initTheme();
$("themeToggle").onclick = toggleTheme;
