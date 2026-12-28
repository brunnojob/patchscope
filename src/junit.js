import { cleanText } from "./github.js";

const entities = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "\t": "&#9;", "\n": "&#10;", "\r": "&#13;" };
// cleanText already removes the control characters that XML 1.0 does not allow.
const xmlText = (value) => cleanText(value).replace(/[\ufffe\uffff]/g, " ").replace(/[&<>\r]/g, (char) => entities[char]);
const attribute = (value) => xmlText(value).replace(/["\t\n]/g, (char) => entities[char]);

function testCase(finding) {
  const location = finding.line ? `${finding.path}:${finding.line}` : finding.path;
  const open = `    <testcase classname="patchscope.${attribute(finding.rule)}" name="${attribute(`${location} ${finding.title}`)}" file="${attribute(finding.path)}" time="0">`;
  const result = finding.justification
    ? `<skipped message="${attribute(`Suppressed: ${finding.justification}`)}"/>`
    : `<failure type="${attribute(finding.severity)}" message="${attribute(finding.title)}">${xmlText(
      [`${location} [${finding.severity}] ${finding.rule}`, finding.reason, finding.action].join("\n"))}</failure>`;
  return `${open}\n      ${result}\n    </testcase>`;
}

export function toJUnit(report) {
  const suppressed = report.suppressed ?? [];
  const cases = [...report.findings, ...suppressed].map(testCase);
  // CI servers can treat a report without any test case as an error.
  if (!cases.length) cases.push('    <testcase classname="patchscope" name="No findings" time="0"/>');
  const totals = `tests="${cases.length}" failures="${report.findings.length}" errors="0" skipped="${suppressed.length}" time="0"`;
  const warnings = (report.warnings ?? []).map((warning) => `Warning: ${xmlText(warning)}`).join("\n");
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<testsuites name="PatchScope" ${totals}>`,
    `  <testsuite name="PatchScope" ${totals}>`,
    ...cases,
    ...(warnings ? [`    <system-err>${warnings}</system-err>`] : []),
    "  </testsuite>",
    "</testsuites>",
  ].join("\n");
}
