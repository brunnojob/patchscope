export type Severity = "high" | "medium" | "info";
export type RiskLevel = Severity | "clear";
export type FileStatus = "added" | "modified" | "deleted" | "renamed" | "copied";

export const ruleIds: readonly [
  "binary", "deleted-tests", "environment", "large-file", "workflow",
  "private-key", "credential", "destructive-sql", "test-scope",
  "workflow-privilege", "tls", "dynamic-code", "lockfile", "test-coverage",
  "critical-file", "branch-complexity", "breaking-signature", "breaking-route", "breaking-schema",
];
export type RuleId = typeof ruleIds[number];

export interface Config {
  rules?: Partial<Record<RuleId, Severity | "off">>;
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
  version: 1;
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
export function validateConfig(config?: Config): Required<Config>;
export function parseDiff(input: string): ParsedDiff;
export function analyzeDiff(input: string, config?: Config, settings?: { allowEmpty?: boolean }): Report;
export function toMarkdown(report: Report): string;
export function toSarif(report: Report): SarifLog;
