import { ruleIds } from "../src/config.js";

// Default severities and a one-line description for each rule. A rule with two severities picks one per finding.
const catalog = {
  "binary": [["low", "medium"], "Changed or newly added binary file"],
  "deleted-tests": [["medium"], "Removed test file"],
  "environment": [["low", "high"], "Changed environment file (low for example, sample and template files)"],
  "large-file": [["medium"], "Large change in one file, or an added file larger than 1 MB"],
  "workflow": [["low"], "Changed GitHub Actions workflow without a more specific prompt"],
  "private-key": [["critical"], "Added private-key header"],
  "credential": [["high"], "Added token, credential-bearing URL or suspicious literal"],
  "destructive-sql": [["high"], "Added DROP or TRUNCATE, or DELETE or UPDATE without WHERE"],
  "test-scope": [["medium"], "Added skip or focus marker, or removed assertions"],
  "workflow-privilege": [["medium", "high"], "Privileged workflow trigger, write-all, or untrusted pull request code"],
  "tls": [["high"], "Disabled certificate verification"],
  "dynamic-code": [["medium"], "Added dynamic code or shell execution"],
  "lockfile": [["medium"], "Dependency manifest and lockfile changes diverge"],
  "test-coverage": [["low"], "Source changed without a changed test file"],
  "critical-file": [["medium"], "Changed Dockerfile, CODEOWNERS or other critical path"],
  "branch-complexity": [["medium"], "Increased branching"],
  "breaking-signature": [["high"], "Changed public callable signature"],
  "breaking-route": [["high"], "Changed or removed HTTP route"],
  "breaking-schema": [["high"], "Changed GraphQL or OpenAPI schema"],
  "graphql-debug": [["low", "medium"], "GraphQL introspection or browser IDE enabled on an added line"],
  "workflow-secret": [["high"], "Secret interpolated into a workflow run script"],
  "ci-check-removed": [["medium"], "Removed test, lint, typecheck or security scan step in a workflow"],
  "critical-route": [["high"], "Changed declaration of a configured critical route"],
  "unpinned-action": [["medium"], "Workflow action not pinned to a full commit SHA"],
  "dockerfile-root-user": [["medium"], "Added USER root in a Dockerfile"],
  "dockerfile-latest-tag": [["medium"], "Added FROM with a :latest tag"],
  "unpinned-dependency": [["medium"], "Added npm, pip or Go dependency with a floating version"],
  "localhost-config": [["medium"], "Local endpoint in a production or deployment config"],
  "world-writable": [["medium"], "Added chmod that makes files world-writable"],
  "debug-leftover": [["low"], "Added JavaScript, Python or Ruby breakpoint or console.log"],
  "untracked-todo": [["low"], "Added TODO, FIXME or HACK without an issue reference"],
  "linter-suppression": [["low"], "Added lint or type-check suppression without a reason"],
  "permissive-cors": [["medium", "high"], "Wildcard CORS origin (high when paired with credentials)"],
  "sql-injection": [["medium"], "Added SQL statement built from interpolated or concatenated values"],
  "unsafe-html": [["medium"], "Added raw HTML sink such as innerHTML"],
  "mobile-config": [["medium", "high"], "Debuggable build or insecure transport in a mobile app"],
  "kubernetes-privileged": [["medium", "high"], "Privileged container, host namespace or root user"],
  "cloud-exposure": [["high", "critical"], "IAM wildcard, internet-facing security group rule, public ACL or unencrypted storage"],
  "prototype-pollution": [["medium"], "Added write to __proto__ or constructor.prototype, or merge of request data"],
  "insecure-cookie": [["medium"], "Cookie set with httpOnly: false, secure: false or SameSite=None without secure: true"],
  "unsafe-deserialization": [["medium"], "Added Python pickle load, yaml.load without SafeLoader, or PHP unserialize without allowed_classes"],
  "gitignore-secret": [["high"], "Removed .gitignore line that covered secret files"],
  "path-traversal": [["medium"], "Added file operation on a path built from request data"],
  "regex-backtracking": [["medium"], "Added regular expression with nested quantifiers that can match one text in many ways"],
  "weak-crypto": [["medium"], "Added MD5 or SHA-1 hash, createCipher(), or Math.random() for a token, password, session or secret"],
  "ssrf": [["medium"], "Added outbound HTTP request to a URL taken from request data"],
  "shell-injection": [["medium"], "Added Python, Go or JavaScript shell command built from interpolated or concatenated values"],
  "route-guard-removed": [["medium"], "Removed authentication or rate-limit middleware from an Express or Fastify route"],
  "install-script": [["medium"], "Added or modified npm preinstall, install, postinstall or prepare lifecycle script"],
  "sensitive-log": [["medium"], "Added logging call that prints a password, secret, token, API key, authorization or cookie value"],
  "open-redirect": [["medium"], "Added redirect or Location header whose target is taken from request data"],
  "xxe": [["medium"], "Added explicit XML parser settings that permit DTDs or external entities"],
  "pipe-to-shell": [["medium"], "Added curl or wget download piped into a shell or run through $(...) or <(...)"],
  "private-ip": [["low"], "Private IPv4 address added to a config or deployment file"],
  "local-data-file": [["medium", "high"], "Added database, dump, backup, key store or credential file"],
  "security-headers": [["medium"], "Helmet removed, or one of its security headers set to false"],
  "kubernetes-resource-limits": [["medium"], "Kubernetes container added without resources.limits, or resource limits removed"],
  "workflow-script-injection": [["high"], "Untrusted event field interpolated into a workflow run script"],
  "csrf-disabled": [["medium"], "Disabled CSRF protection or removed CSRF middleware in a web framework"],
};

export const listRules = () => ruleIds.map((id) => {
  const [severities, description] = catalog[id];
  return { id, severities, description };
});

export function renderRules(rules) {
  const rows = [["Rule ID", "Default severity", "Description"],
    ...rules.map(({ id, severities, description }) => [id, severities.join(" or "), description])];
  const widths = [0, 1].map((column) => Math.max(...rows.map((row) => row[column].length)));
  return rows.map(([id, severity, description]) =>
    `${id.padEnd(widths[0])}  ${severity.padEnd(widths[1])}  ${description}`).join("\n");
}

// Rule IDs from repeated or comma-separated --only and --skip values.
export function parseRuleList(values, flag) {
  if (!values) return undefined;
  const ids = values.flatMap((value) => value.split(",")).map((id) => id.trim());
  for (const id of ids) {
    if (!id) throw new Error(`--${flag} expects rule IDs separated by commas.`);
    if (!ruleIds.includes(id))
      throw new Error(`Unknown rule ID "${id}" for --${flag}. Run patchscope --list-rules to see every rule ID.`);
  }
  return new Set(ids);
}

// Rules left out by --only or --skip are turned off for this scan, the same way "off" does in the configuration.
// A rule named by --only runs even when the configuration turns it off.
export function selectRules(config, { only, skip }) {
  if (!only && !skip) return config;
  const rules = { ...config.rules };
  for (const id of ruleIds) {
    if (skip?.has(id) || (only && !only.has(id))) rules[id] = "off";
    else if (only && rules[id] === "off") delete rules[id];
  }
  return { ...config, rules };
}
