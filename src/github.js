const level = { __proto__: null, critical: "error", high: "error", medium: "warning", low: "notice" };
const vtSequence =
  /(?:\x1b\[|\x9b)[0-?]*[ -/]*[@-~]|(?:\x1b\]|\x9d)[^\x07\r\n\x1b\x9c\x9d]*(?:\x07|\x1b\\|\x9c)|\x1b[@-Z\\-_]/g;
const unsafeControl = /[\x00-\x09\x0b\x0c\x0e-\x1f\x7f-\x9f\u061c\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g;
const unsafePathControl = /[\x00-\x1f\x7f-\x9f\u061c\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/;

export const cleanText = (value) =>
  String(value).toWellFormed().replace(vtSequence, "").replace(unsafeControl, " ");

function escapeData(value) {
  return cleanText(value)
    .replaceAll("%", "%25")
    .replaceAll("\r", "%0D")
    .replaceAll("\n", "%0A");
}

function escapeProperty(value) {
  return escapeData(value).replaceAll(":", "%3A").replaceAll(",", "%2C");
}

function safePath(path) {
  if (typeof path !== "string" || !path.isWellFormed()) return null;
  const clean = path;
  if (unsafePathControl.test(clean) || /\\|^[a-z]:/i.test(clean)) return null;
  const parts = clean.split("/");
  if (parts.some((part) => !part || part === "." || part === "..")) return null;
  return parts.join("/");
}

export function toGitHubAnnotations(report) {
  const lines = [];
  for (const finding of report.findings ?? []) {
    const command = level[finding.severity] ?? "notice";
    const properties = [];
    const file = safePath(finding.path);
    if (file) {
      properties.push(`file=${escapeProperty(file)}`);
      if (Number.isSafeInteger(finding.line) && finding.line > 0) properties.push(`line=${finding.line}`);
    }
    properties.push(`title=${escapeProperty(`${finding.title} (${finding.rule})`)}`);
    const message = escapeData(`${finding.title}. ${finding.reason} ${finding.action}`);
    lines.push(`::${command} ${properties.join(",")}::${message}`);
  }
  for (const warning of report.warnings ?? [])
    lines.push(`::warning::${escapeData(warning)}`);
  return lines.join("\n");
}
