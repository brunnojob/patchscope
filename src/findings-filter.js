// Pure helpers for the Workbench review prompt list. They never change their input.
export function filterFindings(findings, { query = "", severity = "all", rule = "all" } = {}) {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  return findings.filter((finding) => {
    if (severity !== "all" && finding.severity !== severity) return false;
    if (rule !== "all" && finding.rule !== rule) return false;
    const text = [finding.path, finding.rule, finding.title, finding.reason, finding.action].join("\n").toLowerCase();
    return terms.every((term) => text.includes(term));
  });
}

export function ruleIds(findings) {
  return [...new Set(findings.map((finding) => finding.rule))].sort();
}

export function severityCounts(findings) {
  const counts = { all: findings.length, critical: 0, high: 0, medium: 0, low: 0 };
  for (const finding of findings) {
    if (Object.hasOwn(counts, finding.severity)) counts[finding.severity]++;
  }
  return counts;
}
