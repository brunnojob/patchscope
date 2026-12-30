import { cleanText } from "./github.js";

// A cell that starts like a formula would run in a spreadsheet, and paths and titles come from the diff.
const cell = (value) => {
  const text = cleanText(value ?? "").replace(/^[=+\-@]/, "'$&");
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
};

export function toCsv(report) {
  const rows = report.findings.map((finding) =>
    [finding.severity, finding.rule, finding.path, finding.line, finding.title].map(cell).join(","));
  return ["severity,rule_id,file,line,message", ...rows].join("\r\n");
}
