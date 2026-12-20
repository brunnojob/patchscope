// Diff-only heuristics. Missing context never establishes safety or equivalence.
export const isTest = (path) =>
  /(^|\/)(__tests__|tests?|specs?)(\/|$)|(^|\/)(test_[^/]+|(?:test|spec)\.[^/]+|[^/]+(?:\.test|\.spec|_test)\.[^/]+)$/i.test(path);

export function movedTestFiles(files) {
  // Require the complete deleted file to reappear, not just a shared assertion.
  // Exact text preserves literals, indentation, setup and execution-scope markers.
  const signature = (file, kind) => {
    const lines = file.lines.filter((line) => line.kind === kind);
    const hunks = file.lines.filter((line) => line.kind === "hunk");
    const header = hunks.length === 1 && /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(hunks[0].text);
    if (!header) return null;
    const count = Number(header[kind === "remove" ? 2 : 4] ?? 1);
    const opposite = Number(header[kind === "remove" ? 4 : 2] ?? 1);
    if (count !== lines.length || opposite !== 0) return null;
    const position = kind === "remove" ? "old" : "new";
    if (!lines.length || lines.some((line, i) => line[position] !== i + 1)) return null;
    const text = lines.map((line) => line.text).join("\n");
    return text.trim() ? text : null;
  };
  const replacements = new Map();
  for (const file of files) {
    if (file.binary || file.status !== "added" || !isTest(file.path)) continue;
    const key = signature(file, "add");
    if (key !== null) replacements.set(key, [...(replacements.get(key) ?? []), file.path]);
  }
  const moved = new Map();
  for (const file of files) {
    if (file.binary || file.status !== "deleted" || !isTest(file.path)) continue;
    const candidates = replacements.get(signature(file, "remove"));
    const destination = candidates?.shift();
    if (destination) moved.set(file.path, destination);
  }
  return moved;
}

const unquote = (value) => value.replace(/^(['"])(.*)\1$/, "$2");
const prInput = /\$\{\{[^}]*github\.(?:event\.pull_request\.(?:head|title|body)|head_ref)\b[^}]*\}\}/;
const prRef = /\$\{\{[^}]*github\.(?:event\.pull_request\.head\.(?:sha|ref)|head_ref)\b[^}]*\}\}|refs\/pull\//;
const headRepository = /\$\{\{[^}]*github\.event\.pull_request\.head\.repo\.full_name\b[^}]*\}\}/;
const secretExpression = /\$\{\{[^\r\n}]*\bsecrets\s*(?:\.|\[)[^\r\n}]+\}\}/i;

// Deliberately recognize project/dependency execution, not every shell command.
// For example, `echo ok` after a checkout does not execute the checked-out code.
const runsProjectCode = (value) => /(?:^|[\n;&|])\s*(?:npm\s+(?:ci|install|test|run|exec)\b|(?:pnpm|yarn)\s+(?:install|test|run|exec|build)\b|npx\s+|(?:node|python[23]?|bash|sh)\s+(?:[.\w/-]+\.(?:[cm]?js|py|sh)\b|-m\s+)|(?:make|mvn|gradle|cargo|dotnet)\b|go\s+(?:test|run|build)\b|\.\/[^\s]+)/m.test(value);

// Read the visible indentation structure, not a full YAML document. Reset at
// gaps so separate jobs or missing steps cannot be joined into a high signal.
function workflowEntries(file, side = "new") {
  const entries = [];
  let parents = [], block = null, previous = null, segment = 0, sequence = 0;
  for (const line of file.lines) {
    if (line[side] === null) continue;
    if (previous !== null && line[side] !== previous + 1) {
      parents = []; block = null; segment++;
    }
    previous = line[side];
    const indent = line.text.search(/\S/);
    if (indent < 0) continue;
    if (block && indent > block.indent) {
      block.value += `\n${line.text}`;
      if (line.kind !== "context") {
        block.changed = true;
        block.changedScript.push(line.text);
      }
      continue;
    }
    block = null;
    const text = line.text.trim();
    if (text.startsWith("#")) continue;
    const sequenceItem = /^-\s/.test(text);
    // YAML permits sequence dashes at the same indentation as `steps:`.
    while (parents.length && (parents.at(-1).indent > indent ||
      (parents.at(-1).indent === indent && !(sequenceItem && ["steps", "on"].includes(parents.at(-1).key))))) parents.pop();
    if (sequenceItem && parents.length < 64) parents.push({ key: `@${++sequence}`, indent });
    const match = /^(?:-\s+)?([\w-]+|"[^"\n]+"|'[^'\n]+')\s*:\s*(.*)$/.exec(text);
    if (!match) {
      if (sequenceItem && parents.at(-2)?.key === "on" && /^-\s+['"]?pull_request_target['"]?(?:\s+#.*)?$/.test(text))
        entries.push({ path: ["on", "pull_request_target"], segment, changed: line.kind !== "context", line: line[side] });
      continue;
    }
    const key = unquote(match[1]);
    const value = match[2].replace(/(?<!\s)\s+#.*$/, "").trim();
    const changed = line.kind !== "context";
    const entry = { key, value, path: [...parents.map((p) => p.key), key],
      indent: indent + (sequenceItem ? 2 : 0), line: line[side], changed, segment, changedScript: changed ? [value] : [] };
    entries.push(entry);
    if (/^[|>](?:[+-][1-9]?|[1-9][+-]?)?$/.test(entry.value)) block = entry;
    else if (!entry.value && parents.length < 64) parents.push({ key, indent: entry.indent });
  }
  return entries;
}

export const isWorkflow = (path) => /^\.github\/workflows\/[^/]+\.ya?ml$/i.test(path);

function workflowPrivilege(entries) {
  const triggers = entries.filter((e) =>
    (e.path.join(".") === "on" && /(?:^|[\s\[,{'"])pull_request_target(?:$|[\s\]},:'"])/.test(e.value)) ||
    e.path.join(".") === "on.pull_request_target");
  const broad = entries.filter((e) => e.key === "permissions" &&
    (e.path.length === 1 || (e.path.length === 3 && e.path[0] === "jobs")) && unquote(e.value) === "write-all");
  const firstTrigger = new Map();
  for (const entry of triggers) if (!firstTrigger.has(entry.segment)) firstTrigger.set(entry.segment, entry);
  const writes = new Map();
  for (const entry of broad) {
    const key = entry.path.length === 1 ? entry.segment : `${entry.segment}:${entry.path[1]}`;
    writes.set(key, writes.get(key) || entry.changed);
  }
  const steps = new Map();
  for (const e of entries) {
    if (e.path[0] !== "jobs" || e.path[2] !== "steps" || !e.path[3]?.startsWith("@")) continue;
    const id = `${e.segment}:${e.path.slice(0, 4).join(".")}`;
    if (!steps.has(id)) steps.set(id, { job: `${e.segment}:${e.path[1]}`, entries: [] });
    steps.get(id).entries.push(e);
  }
  const checkoutByJob = new Map();
  let privilegedCheckout;
  for (const step of steps.values()) {
    const uses = step.entries.find((e) => e.path.length === 5 && e.key === "uses");
    const run = step.entries.find((e) => e.path.length === 5 && e.key === "run");
    const segment = step.entries[0].segment;
    const trigger = firstTrigger.get(segment);
    const checkout = checkoutByJob.get(step.job);
    const localExecution = (run && runsProjectCode(run.value) ? run : null) || (uses && /^['"]?\.\//.test(uses.value) ? uses : null);
    const evidence = run && prInput.test(run.value) ? run : checkout && localExecution;
    if (trigger && evidence && (trigger.changed || checkout?.changed || step.entries.some((e) => e.changed) ||
        writes.get(segment) || writes.get(step.job))) {
      return { rule: "workflow-privilege", severity: "high", line: evidence.line,
        title: "Untrusted input may execute in a privileged workflow",
        reason: checkout && localExecution
          ? "Visible steps check out a pull request head and then run commands or a local action in the same pull_request_target job. This is a heuristic execution path, not proof of exploitation."
          : "A visible pull_request_target step interpolates pull request input directly into a run command.",
        action: "Keep untrusted PR code and expressions out of privileged execution; separate unprivileged testing from trusted automation and minimize token permissions." };
    }
    if (uses && /^['"]?actions\/checkout@/.test(uses.value)) {
      const ref = step.entries.find((e) => e.path.at(-2) === "with" && e.key === "ref");
      const repo = step.entries.find((e) => e.path.at(-2) === "with" && e.key === "repository");
      // A subsequent checkout changes the visible workspace provenance.
      checkoutByJob.delete(step.job);
      const head = ref && prRef.test(ref.value) ? ref : repo && headRepository.test(repo.value) ? repo : null;
      if (head) {
        checkoutByJob.set(step.job, { ...head, changed: head.changed || uses.changed });
        if ((trigger || writes.has(segment) || writes.has(step.job)) &&
            (head.changed || uses.changed || trigger?.changed)) privilegedCheckout ??= head;
      }
    }
  }
  const boundary = privilegedCheckout ?? [...triggers, ...broad].find((e) => e.changed);
  if (boundary) return { rule: "workflow-privilege", severity: "medium", line: boundary.line,
    title: "Review this workflow privilege boundary",
    reason: privilegedCheckout
      ? "A workflow with elevated privileges explicitly checks out a pull request head."
      : "The patch adds pull_request_target or grants write-all permissions.",
    action: "Inspect the complete workflow, checkout refs, executed code and token permissions before approving." };
  return null;
}

const unpinnedAction = (entry) => {
  if (entry.key !== "uses" || !entry.changed || !entry.path.at(-2)?.startsWith("@")) return false;
  // A hunk can begin at a step or at its steps sequence without showing jobs.
  const scope = entry.path.slice(0, -2);
  if (scope.length && (scope.at(-1) !== "steps" ||
      (scope.length >= 3 && (scope.length !== 3 || scope[0] !== "jobs")))) return false;
  const value = unquote(entry.value);
  if (value.startsWith("./") || value.startsWith("docker://")) return false;
  const at = value.lastIndexOf("@");
  const ref = at >= 0 ? value.slice(at + 1) : "";
  return !/^[0-9a-f]{40}$/i.test(ref);
};

const runStep = (entry) => entry.key === "run" && entry.path.at(-2)?.startsWith("@") &&
  (entry.path.length === 2 || entry.path.at(-3) === "steps");
const checks = {
  lint: /^(?:(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?lint(?:[\s:]|$)|(?:npx\s+|pnpm\s+exec\s+)?(?:eslint|stylelint|shellcheck|golangci-lint|actionlint)(?:\s|$)|ruff\s+check\b)/i,
  typecheck: /^(?:(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:type[-:]?check|check:types)(?:[\s:]|$)|(?:npx\s+|pnpm\s+exec\s+)?(?:tsc|pyright|mypy)(?:\s|$))/i,
};

function commandChecks(script, pattern) {
  return script.split(/\n|&&|\|\||;/).some((command) => pattern.test(unquote(command.trim())));
}

export function workflowReview(file, { checkActionPins = true } = {}) {
  if (!isWorkflow(file.path)) return [];
  const entries = workflowEntries(file);
  const findings = [];
  const privilege = workflowPrivilege(entries);
  if (privilege) findings.push(privilege);
  if (checkActionPins) {
    for (const entry of entries.filter(unpinnedAction)) findings.push({ rule: "unpinned-action", severity: "medium", line: entry.line,
      title: "A workflow action is not pinned to a commit SHA",
      reason: "A changed step uses an action reference that is not a full 40-character commit SHA. Tags and branches are mutable and can change the code that runs.",
      action: "Pin the action to a reviewed full commit SHA and update it deliberately." });
  }
  const runs = entries.filter(runStep);
  const exposure = runs.find((entry) => entry.changedScript.some((line) =>
    !line.trimStart().startsWith("#") && secretExpression.test(line)));
  if (exposure) findings.push({ rule: "workflow-secret", severity: "high", line: exposure.line,
    title: "A secret is interpolated into a workflow script",
    reason: "An added run command references GitHub Actions secrets directly. The command and secret names are omitted.",
    action: "Pass secrets through a step environment variable and keep values out of arguments, traces, and logs." });
  if (file.deletions) {
    const before = workflowEntries(file, "old").filter(runStep);
    for (const [check, pattern] of Object.entries(checks)) {
      const removed = before.filter((entry) => commandChecks(entry.changedScript.join("\n"), pattern));
      const added = runs.filter((entry) => entry.changed && commandChecks(entry.value, pattern) &&
        commandChecks(entry.changedScript.join("\n"), pattern));
      if (removed.length > added.length) findings.push({ rule: "ci-check-removed", severity: "medium", line: null,
        title: `A CI ${check} command was removed`,
        reason: `The workflow diff removes more recognized ${check} commands than it adds.`,
        action: "Confirm that equivalent checks still run on every relevant pull request." });
    }
  }
  if (!findings.length) findings.push({ rule: "workflow", severity: "low", line: null,
    title: "GitHub Actions behavior changed",
    reason: "The patch changes a GitHub Actions workflow.",
    action: "Review triggers, permissions, action pinning and handling of untrusted pull requests." });
  return findings;
}
