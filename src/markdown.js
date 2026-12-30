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

// One finding as a Markdown checklist block, shared by the full report and
// the per-category copy button in the Workbench.
export function findingMarkdown(finding) {
  return [
    `### ${markdownText(finding.title)}`,
    "",
    `File: ${markdownLiteral(finding.path)}${finding.line ? ` · new line ${finding.line}` : ""}`,
    "",
    markdownText(finding.reason),
    "",
    `- [ ] ${markdownText(finding.action)}`,
    "",
  ];
}

// A Markdown PR checklist for one risk category, such as every finding of a
// rule. The heading is repo-generated (rule ID and count), not user text.
export function findingsMarkdown(findings, { heading } = {}) {
  const lines = heading ? [`## ${heading}`, ""] : [];
  for (const finding of findings) lines.push(...findingMarkdown(finding));
  return lines.join("\n");
}
