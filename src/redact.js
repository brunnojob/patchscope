import { ruleIds } from "./config.js";

const severities = ["critical", "high", "medium", "low"];
const levels = [...severities, "clear"];
const level = (value) => levels.includes(value) ? value : "clear";
const count = (value) => Number.isSafeInteger(value) && value >= 0 ? value : 0;

export function redactReport(report) {
  const aliases = new Map();
  function alias(path) {
    if (!aliases.has(path)) aliases.set(path, `file-${aliases.size + 1}`);
    return aliases.get(path);
  }

  const files = report.files.map((file) => ({
    path: alias(file.path), previousPath: null, status: "redacted", binary: Boolean(file.binary),
    additions: count(file.additions), deletions: count(file.deletions), hunks: count(file.hunks),
    module: "redacted", critical: Boolean(file.critical), branchPoints: { added: 0, removed: 0 },
    level: level(file.level),
  }));
  let sequence = 0;
  function prompt(item) {
    if (!ruleIds.includes(item.rule) || !severities.includes(item.severity))
      throw new Error("Cannot redact an unknown rule or severity.");
    return {
      id: `item-${++sequence}`, rule: item.rule, severity: item.severity,
      path: alias(item.path), line: null, title: item.rule,
      reason: "Details withheld.", action: "Review the original report locally.",
    };
  }

  const { summary } = report;
  const findings = report.findings.map(prompt);
  const suppressed = report.suppressed.map((item) => ({ ...prompt(item), justification: "Withheld" }));
  return {
    version: 2,
    summary: {
      files: files.length, additions: count(summary.additions), deletions: count(summary.deletions),
      findings: findings.length, suppressed: suppressed.length, criticalFiles: count(summary.criticalFiles),
      level: level(summary.level),
      counts: Object.fromEntries(severities.map((key) => [key, count(summary.counts[key])])),
    },
    files, findings, suppressed,
    modules: files.length ? [{
      name: "redacted", files: files.length, additions: count(summary.additions),
      deletions: count(summary.deletions), criticalFiles: count(summary.criticalFiles), level: level(summary.level),
    }] : [],
    configuration: { disabledRules: [], severityOverrides: {} },
    incomplete: Boolean(report.incomplete),
    warnings: [report.incomplete ? "Incomplete analysis. Review the original locally." : "Redacted report. See the original for details and warnings."],
    scope: "Redacted review",
  };
}
