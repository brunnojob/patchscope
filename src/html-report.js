// A single-file HTML copy of a report for tickets and offline sharing. Styles are
// inline, and the page has no script, no external asset and a policy that blocks both.
const entities = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

export function escapeHtml(value) {
  return String(value ?? "")
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, " ")
    .replace(/[&<>"']/g, (character) => entities[character]);
}

const style = `
:root { color-scheme: light dark; --bg: #ffffff; --fg: #1f2328; --muted: #59636e; --line: #d1d9e0;
  --card: #f6f8fa; --critical: #a40e26; --high: #bc4c00; --medium: #9a6700; --low: #0969da; }
@media (prefers-color-scheme: dark) {
  :root { --bg: #0d1117; --fg: #e6edf3; --muted: #9198a1; --line: #3d444d; --card: #151b23;
    --critical: #ff7b72; --high: #ffa657; --medium: #d29922; --low: #58a6ff; }
}
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--fg); font: 15px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif; }
main { max-width: 860px; margin: 0 auto; padding: 24px 16px 48px; }
h1 { font-size: 1.5rem; margin: 0 0 4px; }
h2 { font-size: 1.1rem; margin: 28px 0 8px; }
h3 { font-size: 1rem; margin: 0 0 6px; }
p, li { overflow-wrap: anywhere; }
.summary, .note, footer { color: var(--muted); }
code { font: 0.9em ui-monospace, SFMono-Regular, Consolas, monospace; overflow-wrap: anywhere; }
.table-wrap { overflow-x: auto; }
table { border-collapse: collapse; width: 100%; font-size: 0.9rem; }
th, td { border: 1px solid var(--line); padding: 4px 8px; text-align: left; }
td.number { text-align: right; }
.finding { border: 1px solid var(--line); border-left-width: 4px; border-radius: 6px; background: var(--card); padding: 12px 14px; margin: 10px 0; }
.finding p { margin: 6px 0; }
.severity { font-weight: 600; text-transform: uppercase; font-size: 0.8rem; }
.critical { border-left-color: var(--critical); } .critical .severity { color: var(--critical); }
.high { border-left-color: var(--high); } .high .severity { color: var(--high); }
.medium { border-left-color: var(--medium); } .medium .severity { color: var(--medium); }
.low { border-left-color: var(--low); } .low .severity { color: var(--low); }
footer { margin-top: 32px; border-top: 1px solid var(--line); padding-top: 12px; font-size: 0.85rem; }
`;

const severityClass = (severity) => (["critical", "high", "medium", "low"].includes(severity) ? severity : "low");

function findingHtml(finding) {
  const location = `${escapeHtml(finding.path)}${Number.isInteger(finding.line) ? `:${finding.line}` : ""}`;
  return `<article class="finding ${severityClass(finding.severity)}">
<p><span class="severity">${escapeHtml(finding.severity)}</span> · <code>${escapeHtml(finding.rule)}</code></p>
<h3>${escapeHtml(finding.title)}</h3>
<p>File: <code>${location}</code></p>
<p>${escapeHtml(finding.reason)}</p>
<p><input type="checkbox" disabled aria-label="Review step"> ${escapeHtml(finding.action)}</p>
</article>`;
}

export function toHtml(report) {
  const { summary } = report;
  const parts = [
    "<h1>PatchScope review checklist</h1>",
    `<p class="summary">${Number(summary.files)} files · +${Number(summary.additions)} / -${Number(summary.deletions)} · ${Number(summary.findings)} review prompts</p>`,
  ];
  if (report.modules?.length) {
    parts.push("<h2>Changed modules</h2>",
      "<div class=\"table-wrap\"><table><thead><tr><th>Module</th><th>Files</th><th>Added</th><th>Removed</th><th>Critical</th><th>Risk</th></tr></thead><tbody>",
      ...report.modules.map((m) => `<tr><td><code>${escapeHtml(m.name)}</code></td><td class="number">${Number(m.files)}</td><td class="number">${Number(m.additions)}</td><td class="number">${Number(m.deletions)}</td><td class="number">${Number(m.criticalFiles)}</td><td>${escapeHtml(String(m.level).toUpperCase())}</td></tr>`),
      "</tbody></table></div>");
  }
  parts.push(`<p class="note">${escapeHtml(report.scope)}</p>`);
  if (report.configuration?.disabledRules?.length)
    parts.push(`<p class="note">Disabled rules: ${report.configuration.disabledRules.map(escapeHtml).join(", ")}.</p>`);
  for (const warning of report.warnings ?? []) parts.push(`<p class="note">${escapeHtml(warning)}</p>`);

  const groups = new Map();
  for (const finding of report.findings) {
    if (!groups.has(finding.severity)) groups.set(finding.severity, []);
    groups.get(finding.severity).push(finding);
  }
  for (const [severity, group] of groups)
    parts.push(`<h2>${escapeHtml(String(severity).toUpperCase())} (${group.length})</h2>`, ...group.map(findingHtml));
  if (!report.findings.length) parts.push("<p>No active heuristic flags. Review and test the patch normally.</p>");
  if (report.suppressed?.length) {
    parts.push("<h2>Suppressed prompts</h2><ul>",
      ...report.suppressed.map((f) => `<li><code>${escapeHtml(f.rule)}</code> · <code>${escapeHtml(f.path)}${Number.isInteger(f.line) ? `:${f.line}` : ""}</code>: ${escapeHtml(f.justification)}</li>`),
      "</ul>");
  }

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<meta name="color-scheme" content="light dark">
<title>PatchScope review</title>
<style>${style}</style>
</head>
<body>
<main>
${parts.join("\n")}
<footer>Generated with PatchScope.</footer>
</main>
</body>
</html>
`;
}
