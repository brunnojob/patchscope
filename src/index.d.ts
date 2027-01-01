export type Severity = "critical" | "high" | "medium" | "low";
export type RiskLevel = Severity | "clear";
export type FileStatus = "added" | "modified" | "deleted" | "renamed" | "copied";

export const ruleIds: readonly [
  "binary", "deleted-tests", "environment", "large-file", "workflow",
  "private-key", "credential", "destructive-sql", "test-scope",
  "workflow-privilege", "tls", "dynamic-code", "lockfile", "test-coverage",
  "critical-file", "branch-complexity", "breaking-signature", "breaking-route", "breaking-schema", "graphql-debug",
  "workflow-secret", "ci-check-removed", "critical-route", "unpinned-action",
  "dockerfile-root-user", "dockerfile-latest-tag", "unpinned-dependency", "localhost-config", "world-writable", "debug-leftover", "untracked-todo",
  "linter-suppression", "permissive-cors", "sql-injection", "unsafe-html", "mobile-config", "kubernetes-privileged",
  "cloud-exposure", "prototype-pollution", "insecure-cookie", "unsafe-deserialization",
  "gitignore-secret", "path-traversal", "regex-backtracking", "weak-crypto", "ssrf", "shell-injection",
  "route-guard-removed", "install-script", "sensitive-log", "open-redirect", "xxe", "pipe-to-shell", "private-ip",
  "local-data-file",
  "security-headers",
  "kubernetes-resource-limits",
  "workflow-script-injection",
  "csrf-disabled",
];
export type RuleId = typeof ruleIds[number];

export interface Config {
  $schema?: string;
  rules?: Partial<Record<RuleId, Severity | "info" | "off">>;
  criticalPaths?: string[];
  criticalRoutes?: string[];
  inlineSuppressions?: RuleId[];
  suppressions?: { rule: RuleId; path: string; line?: number; reason: string }[];
}

export interface DiffLine {
  kind: "hunk" | "add" | "remove" | "context";
  text: string;
  old: number | null;
  new: number | null;
}
export interface FileChange {
  path: string;
  previousPath: string | null;
  status: FileStatus;
  binary: boolean;
  additions: number;
  deletions: number;
  hunks: number;
}
export interface ParsedDiff {
  files: (FileChange & { lines: DiffLine[] })[];
  incomplete: boolean;
  warnings: string[];
}
export interface Finding {
  id: string;
  rule: RuleId;
  severity: Severity;
  path: string;
  line: number | null;
  title: string;
  reason: string;
  action: string;
}
export interface ModuleImpact {
  name: string;
  files: number;
  additions: number;
  deletions: number;
  criticalFiles: number;
  level: RiskLevel;
}
export interface Report {
  version: 2;
  summary: Omit<ModuleImpact, "name"> & {
    findings: number;
    suppressed: number;
    counts: Record<Severity, number>;
  };
  findings: Finding[];
  suppressed: (Finding & { justification: string })[];
  configuration: {
    disabledRules: RuleId[];
    severityOverrides: Partial<Record<RuleId, Severity>>;
  };
  files: (FileChange & {
    module: string;
    critical: boolean;
    level: RiskLevel;
    branchPoints: { added: number; removed: number };
  })[];
  modules: ModuleImpact[];
  incomplete: boolean;
  warnings: string[];
  scope: string;
}
export interface SarifLog {
  $schema: string;
  version: "2.1.0";
  runs: {
    tool: { driver: { name: string; informationUri: string; rules: { id: RuleId; shortDescription: { text: string } }[] } };
    invocations: { executionSuccessful: boolean; toolExecutionNotifications: { level: "warning"; message: { text: string } }[] }[];
    results: {
      ruleId: RuleId;
      ruleIndex: number;
      level: "error" | "warning" | "note";
      message: { text: string };
      properties: { severity: Severity };
      locations: { physicalLocation: {
        artifactLocation: { uri: string; uriBaseId: string };
        region?: { startLine: number };
      } }[];
      suppressions?: { kind: "external"; status: "accepted"; justification: string }[];
    }[];
    properties: { scope: string; disabledRules: RuleId[] };
  }[];
}

export const limits: Readonly<{ bytes: number; files: number; lines: number }>;
export function validateConfig(config?: Config): Omit<Required<Config>, "rules"> & {
  rules: Partial<Record<RuleId, Severity | "off">>;
};
export function parseDiff(input: string): ParsedDiff;
export function analyzeDiff(input: string, config?: Config, settings?: { allowEmpty?: boolean }): Report;
export function toMarkdown(report: Report, options?: { maxLength?: number }): string;
export function toSarif(report: Report): SarifLog;
export function toGitHubAnnotations(report: Report): string;
export function toJUnit(report: Report): string;
export function toCsv(report: Report): string;
