// Diff-only heuristics. Missing context never establishes safety or equivalence.
export const isTest = (path) =>
  /(^|\/)(__tests__|tests?|specs?)(\/|$)|(^|\/)(test_[^/]+|[^/]+(?:\.test|\.spec|_test)\.[^/]+)$/i.test(path);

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

// Deliberately recognize project/dependency execution, not every shell command.
// For example, `echo ok` after a checkout does not execute the checked-out code.
const runsProjectCode = (value) => /(?:^|[\n;&|])\s*(?:npm\s+(?:ci|install|test|run|exec)\b|(?:pnpm|yarn)\s+(?:install|test|run|exec|build)\b|npx\s+|(?:node|python[23]?|bash|sh)\s+(?:[.\w/-]+\.(?:[cm]?js|py|sh)\b|-m\s+)|(?:make|mvn|gradle|cargo|dotnet)\b|go\s+(?:test|run|build)\b|\.\/[^\s]+)/m.test(value);

// Read the visible indentation structure, not a full YAML document. Reset at
// gaps so separate jobs or missing steps cannot be joined into a high signal.
function workflowEntries(file) {
  const entries = [];
  let parents = [], block = null, previous = null, segment = 0, sequence = 0;
  for (const line of file.lines) {
    if (line.kind !== "add" && line.kind !== "context") continue;
    if (previous !== null && line.new !== previous + 1) {
      parents = []; block = null; segment++;
    }
    previous = line.new;
    const indent = line.text.search(/\S/);
    if (indent < 0) continue;
    if (block && indent > block.indent) {
      block.value += `\n${line.text}`;
      if (line.kind === "add") block.changed = true;
      continue;
    }
    block = null;
    const text = line.text.trim();
    if (text.startsWith("#")) continue;
    const sequenceItem = /^-\s/.test(text);
    // YAML permits sequence dashes at the same indentation as `steps:`.
    while (parents.length && (parents.at(-1).indent > indent ||
      (parents.at(-1).indent === indent && !(sequenceItem && parents.at(-1).key === "steps")))) parents.pop();
    if (sequenceItem) parents.push({ key: `@${++sequence}`, indent });
    const match = /^(?:-\s+)?([\w-]+|"[^"\n]+"|'[^'\n]+')\s*:\s*(.*)$/.exec(text);
    if (!match) continue;
    const key = unquote(match[1]);
    const entry = { key, value: match[2].replace(/\s+#.*$/, "").trim(), path: [...parents.map((p) => p.key), key],
      indent: indent + (sequenceItem ? 2 : 0), line: line.new, changed: line.kind === "add", segment };
    entries.push(entry);
    if (/^[|>][+-]?\d?$/.test(entry.value)) block = entry;
    else if (!entry.value) parents.push({ key, indent: entry.indent });
  }
  return entries;
}

export function workflowReview(file) {
  if (!/^\.github\/workflows\/[^/]+\.ya?ml$/i.test(file.path) || !file.additions) return null;
  const entries = workflowEntries(file);
  const triggers = entries.filter((e) =>
    (e.path.join(".") === "on" && /(?:^|[\s\[,{'"])pull_request_target(?:$|[\s\]},:'"])/.test(e.value)) ||
    e.path.join(".") === "on.pull_request_target");
  const broad = entries.filter((e) => e.key === "permissions" &&
    (e.path.length === 1 || (e.path.length === 3 && e.path[0] === "jobs")) && unquote(e.value) === "write-all");
  const steps = new Map();
  for (const e of entries) {
    if (e.path[0] !== "jobs" || e.path[2] !== "steps" || !e.path[3]?.startsWith("@")) continue;
    const id = `${e.segment}:${e.path.slice(0, 4).join(".")}`;
    if (!steps.has(id)) steps.set(id, { job: `${e.segment}:${e.path[1]}`, entries: [] });
    steps.get(id).entries.push(e);
  }
  const checkoutByJob = new Map();
  for (const step of steps.values()) {
    const uses = step.entries.find((e) => e.path.length === 5 && e.key === "uses");
    const run = step.entries.find((e) => e.path.length === 5 && e.key === "run");
    const trigger = triggers.find((e) => e.segment === step.entries[0].segment);
    const checkout = checkoutByJob.get(step.job);
    const localExecution = (run && runsProjectCode(run.value) ? run : null) || (uses && /^['"]?\.\//.test(uses.value) ? uses : null);
    const evidence = run && prInput.test(run.value) ? run : checkout && localExecution;
    if (trigger && evidence && [trigger, checkout, ...step.entries, ...broad.filter((e) => e.segment === trigger.segment && (e.path.length === 1 || e.path[1] === step.entries[0].path[1]))].some((e) => e?.changed)) {
      return { rule: "workflow-privilege", severity: "high", line: evidence.line,
        title: "Untrusted input may execute in a privileged workflow",
        reason: checkout && localExecution
          ? "Visible steps check out a pull request head and then run commands or a local action in the same pull_request_target job. This is a heuristic execution path, not proof of exploitation."
          : "A visible pull_request_target step interpolates pull request input directly into a run command.",
        action: "Keep untrusted PR code and expressions out of privileged execution; separate unprivileged testing from trusted automation and minimize token permissions." };
    }
    if (uses && /^['"]?actions\/checkout@/.test(uses.value)) {
      const ref = step.entries.find((e) => e.path.at(-2) === "with" && e.key === "ref");
      // A subsequent checkout changes the visible workspace provenance.
      checkoutByJob.delete(step.job);
      if (ref && prRef.test(ref.value)) checkoutByJob.set(step.job, { ...ref, changed: ref.changed || uses.changed });
    }
  }
  const boundary = [...triggers, ...broad].find((e) => e.changed);
  if (boundary) return { rule: "workflow-privilege", severity: "medium", line: boundary.line,
    title: "Review this workflow privilege boundary",
    reason: "The patch adds pull_request_target or write-all, but does not show a supported untrusted-code execution path. Missing context does not establish safety.",
    action: "Inspect the complete workflow, checkout refs, executed code and token permissions before approving." };
  return { rule: "workflow", severity: "info", line: null,
    title: "GitHub Actions behavior changed",
    reason: "Workflow content changed without a matched privilege-boundary signal in the visible diff.",
    action: "Review triggers, permissions, action pinning and handling of untrusted pull requests." };
}
