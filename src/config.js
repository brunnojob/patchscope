export const ruleIds = Object.freeze([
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
]);
export const configLimit = 256_000;

const object = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const keys = (value, allowed, label) => {
  for (const key of Object.keys(value))
    if (!allowed.includes(key)) throw new Error(`Unknown ${label} field.`);
};

export function validateConfig(config = {}) {
  if (!object(config)) throw new Error("Configuration must be a JSON object.");
  keys(config, ["$schema", "rules", "suppressions", "inlineSuppressions", "criticalPaths", "criticalRoutes"], "configuration");
  if (config.$schema !== undefined && (typeof config.$schema !== "string" || !config.$schema.trim()))
    throw new Error("$schema must be a non-empty string.");
  const rules = config.rules === undefined ? {} : config.rules;
  const suppressions = config.suppressions === undefined ? [] : config.suppressions;
  if (!object(rules)) throw new Error("rules must be an object.");
  for (const [rule, severity] of Object.entries(rules)) {
    if (!ruleIds.includes(rule)) throw new Error("Unknown rule.");
    if (!["critical", "high", "medium", "low", "info", "off"].includes(severity))
      throw new Error(`Invalid severity for ${rule}; use critical, high, medium, low or off.`);
  }
  if (!Array.isArray(suppressions) || suppressions.length > 1000)
    throw new Error("suppressions must be an array with at most 1,000 entries.");
  for (const suppression of suppressions) {
    if (!object(suppression)) throw new Error("Each suppression must be an object.");
    keys(suppression, ["rule", "path", "line", "reason"], "suppression");
    if (!ruleIds.includes(suppression.rule)) throw new Error("Unknown suppression rule.");
    if (typeof suppression.path !== "string" || !suppression.path.trim())
      throw new Error("A suppression requires an exact patch path.");
    if (suppression.line !== undefined && (!Number.isSafeInteger(suppression.line) || suppression.line < 1))
      throw new Error("A suppression line must be a positive integer.");
    if (typeof suppression.reason !== "string" || !suppression.reason.trim() || suppression.reason.length > 500)
      throw new Error("A suppression requires a non-empty reason of at most 500 characters.");
  }
  const inlineSuppressions = config.inlineSuppressions === undefined ? [] : config.inlineSuppressions;
  if (!Array.isArray(inlineSuppressions) || inlineSuppressions.length > ruleIds.length ||
      inlineSuppressions.some((rule) => !ruleIds.includes(rule)))
    throw new Error("inlineSuppressions must be an array of known rule IDs.");
  return {
    inlineSuppressions: [...new Set(inlineSuppressions)],
    rules: Object.fromEntries(Object.entries(rules).map(([rule, severity]) => [rule, severity === "info" ? "low" : severity])),
    suppressions: suppressions.map((entry) => ({ ...entry, reason: entry.reason.trim() })),
    criticalPaths: pathList(config, "criticalPaths", false),
    criticalRoutes: pathList(config, "criticalRoutes", true),
  };
}

function pathList(config, key, route) {
  const paths = config[key] === undefined ? [] : config[key];
  if (!Array.isArray(paths) || paths.length > 500 || paths.some((path) =>
    typeof path !== "string" || !path || path.length > 500 || path.trim() !== path ||
    path.startsWith("/") !== route || path.includes("//") || /^[a-z]:/i.test(path) ||
    /[\\\u0000-\u001f\u007f*?]|(?:^|\/)\.{1,2}(?:\/|$)/.test(path)))
    throw new Error(`${key} must contain at most 500 ${route ? "absolute HTTP" : "repository-relative"} paths.`);
  return [...new Set(paths)];
}

export const matchesPath = (path, patterns) =>
  patterns.some((pattern) => path === pattern || (pattern.endsWith("/") && path.startsWith(pattern)));

export function configureFindings(findings, config) {
  const active = [], suppressed = [];
  for (const original of findings) {
    const setting = config.rules[original.rule];
    if (setting === "off") continue;
    const finding = { ...original, severity: setting ?? original.severity };
    const suppression = config.suppressions.find((entry) =>
      entry.rule === finding.rule && entry.path === finding.path &&
      (entry.line === undefined || entry.line === finding.line),
    );
    if (suppression) suppressed.push({ ...finding, justification: suppression.reason });
    else active.push(finding);
  }
  return { active, suppressed };
}
