// These entities keep user-provided text out of Markdown syntax and GFM table
// delimiters. Render supplied paths and justifications as code so GitHub's
// post-processing also leaves mentions and URLs inert.
export function markdownText(value) {
  return String(value)
    .replace(/[\x00-\x1f\x7f-\x9f\u061c\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g, " ")
    .replace(/[!&()*:<>@[\\\]_`{|}~#]/g, (character) => `&#${character.charCodeAt(0)};`);
}

export function markdownLiteral(value) {
  return `<code>${markdownText(value)}</code>`;
}

export function groupFindingsByRule(findings) {
  const groups = new Map();
  for (const finding of findings) {
    if (!groups.has(finding.rule)) groups.set(finding.rule, []);
    groups.get(finding.rule).push(finding);
  }
  return [...groups].map(([rule, items]) => ({ rule, findings: items }));
}

export function findingMarkdown(finding, line = finding.line) {
  return [
    `### ${markdownText(finding.title)}`,
    "",
    `File: ${markdownLiteral(finding.path)}${line == null ? "" : ` · new line ${line}`}`,
    "",
    markdownText(finding.reason),
    "",
    `- [ ] ${markdownText(finding.action)}`,
    "",
  ];
}

export function toChecklistMarkdown(findings, label) {
  if (!findings.length) return "";
  const heading = label ?? findings[0].rule;
  const lines = [`## ${markdownLiteral(heading)} (${findings.length})`, ""];
  for (const finding of findings) lines.push(...findingMarkdown(finding));
  return lines.join("\n").trimEnd() + "\n";
}

export function toReviewCommentMarkdown(finding) {
  if (!finding) return "";
  const severity = String(finding.severity ?? "").toUpperCase();
  const location = `${markdownLiteral(finding.path)}${finding.line == null ? "" : `:${finding.line}`}`;
  return [
    `**[${markdownText(severity)}]** ${markdownLiteral(finding.rule)} — ${markdownText(finding.title)}`,
    "",
    `Location: ${location}`,
    "",
    markdownText(finding.reason),
    "",
    `**Suggested check:** ${markdownText(finding.action)}`,
    "",
  ].join("\n");
}
