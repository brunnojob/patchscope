import { stripVTControlCharacters } from "node:util";
import { createInterface } from "node:readline";

const colors = { critical: 35, high: 31, medium: 33, low: 36, clear: 32 };
const displayLimit = 12;

export function terminalText(value) {
  return stripVTControlCharacters(String(value)).replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, " ");
}

function badge(level, color) {
  const text = `[${level.toUpperCase()}]`;
  return color ? `\x1b[${colors[level]}m${text}\x1b[0m` : text;
}

export function renderTerminal(report, { color, full, quiet = false }) {
  const { summary, modules, findings } = report;
  if (quiet) {
    return findings
      .map((finding) => {
        const location = terminalText(finding.path) + (finding.line === null ? "" : `:${finding.line}`);
        return `${badge(finding.severity, color)} ${terminalText(finding.title)} · ${location}`;
      })
      .join("\n");
  }
  const lines = [
    `PatchScope ${badge(summary.level, color)}  ${summary.files} files  +${summary.additions} / -${summary.deletions}  ${summary.findings} findings`,
  ];
  if (summary.files === 0) return lines.concat("No changes to review.").join("\n");
  for (const warning of report.warnings) lines.push(`Warning: ${terminalText(warning)}`);
  const filesByModule = new Map(modules.map(({ name }) => [name, []]));
  for (const file of report.files) filesByModule.get(file.module).push(file);
  lines.push("", "Impact                       Files   Added  Removed  Risk");
  for (const module of modules.slice(0, displayLimit)) {
    const { name, files, additions, deletions, level } = module;
    const label = terminalText(name);
    lines.push(`${label.padEnd(28)} ${String(files).padStart(5)} ${String(additions).padStart(7)} ${String(deletions).padStart(8)}  ${badge(level, color)}`);
    const items = filesByModule.get(name);
    for (const file of items.slice(0, 3)) {
      const last = file === items.at(-1);
      const path = file.previousPath && file.previousPath !== file.path
        ? `${file.previousPath} → ${file.path}` : file.path;
      lines.push(`  ${last ? "└" : "├"}─ ${terminalText(path)}  +${file.additions} / -${file.deletions}${file.critical ? "  critical" : ""}`);
    }
    if (files > 3) lines.push(`  └─ ${files - 3} more files`);
  }
  if (modules.length > displayLimit) lines.push(`… ${modules.length - displayLimit} more modules (see --json or --markdown)`);
  if (findings.length) {
    lines.push("", "Review findings");
    for (const [index, finding] of findings.slice(0, full ? findings.length : displayLimit).entries()) {
      const location = terminalText(finding.path) + (finding.line === null ? "" : `:${finding.line}`);
      lines.push(`  ${index + 1}. ${badge(finding.severity, color)} ${finding.title} · ${location}`);
    }
    if (!full && findings.length > displayLimit)
      lines.push(`  … ${findings.length - displayLimit} more findings (see --interactive, --json or --markdown)`);
  }
  if (summary.suppressed) lines.push("", `${summary.suppressed} suppressed findings (see --json or --markdown)`);
  return lines.join("\n");
}


const severityOrder = { critical: 4, high: 3, medium: 2, low: 1, clear: 0 };

export function renderSummary(report, { color }) {
  const { summary, findings, files } = report;
  const counts = { critical: 0, high: 0, medium: 0, low: 0 };
  const fileStats = new Map();
  for (const file of files) {
    fileStats.set(file.path, {
      path: file.path,
      additions: file.additions,
      deletions: file.deletions,
      findings: 0,
      maxRank: file.critical ? 2 : 0,
      maxSeverity: "clear",
    });
  }
  for (const finding of findings) {
    if (finding.severity in counts) counts[finding.severity]++;
    const stat = fileStats.get(finding.path);
    if (stat) {
      stat.findings++;
      const rank = severityOrder[finding.severity] ?? 0;
      if (rank > stat.maxRank) {
        stat.maxRank = rank;
        stat.maxSeverity = finding.severity;
      }
    }
  }
  const topFiles = [...fileStats.values()]
    .sort((a, b) =>
      b.maxRank - a.maxRank ||
      b.findings - a.findings ||
      (b.additions + b.deletions) - (a.additions + a.deletions) ||
      a.path.localeCompare(b.path)
    )
    .slice(0, 3);

  const lines = [
    `PatchScope ${badge(summary.level, color)}  ${summary.files} files  +${summary.additions} / -${summary.deletions}  ${summary.findings} findings`,
    `Severity   Critical: ${counts.critical}  |  High: ${counts.high}  |  Medium: ${counts.medium}  |  Low: ${counts.low}`,
  ];
  if (summary.files === 0) return lines.concat("No changes to review.").join("\n");
  lines.push("Top 3 riskiest files:");
  for (const [index, file] of topFiles.entries()) {
    lines.push(
      `  ${index + 1}. ${badge(file.maxSeverity, color)} ${terminalText(file.path)}  (${file.findings} findings, +${file.additions} / -${file.deletions})`
    );
  }
  return lines.join("\n");
}

export async function inspectFindings(findings) {
  if (!findings.length) return;
  const terminal = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  terminal.setPrompt("Finding number (Enter to exit)> ");
  terminal.prompt();
  try {
    for await (const answer of terminal) {
      const choice = answer.trim();
      if (!choice) break;
      const finding = /^\d+$/.test(choice) && findings[Number(choice) - 1];
      console.log(finding
        ? `${finding.title}\n${finding.reason}\n${finding.action}\n`
        : `Enter a number from 1 to ${findings.length}.\n`);
      terminal.prompt();
    }
  } finally {
    terminal.close();
  }
}
