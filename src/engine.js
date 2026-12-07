import { isTest, movedTestFiles, workflowReview } from "./review-context.js";
import { validateConfig, configureFindings } from "./config.js";
import { branchPoints, breakingChanges, criticalPath, moduleFor, secretRule, severityRank } from "./change-risk.js";
export const limits = Object.freeze({
  bytes: 2_000_000,
  files: 500,
  lines: 60000,
});
function pathName(raw, stripPrefix = true) {
  let value = raw;
  if (value.startsWith('"')) {
    const end = value.lastIndexOf('"');
    value = value
      .slice(1, end > 0 ? end : undefined)
      .replace(/((?:\\[0-7]{3})+)|\\(.)/g, (_, sequence, char) => sequence
        ? new TextDecoder().decode(
          Uint8Array.from(sequence.match(/[0-7]{3}/g), (oct) =>
            parseInt(oct, 8),
          ),
        ) : ({ a: "\x07", b: "\b", f: "\f", n: "\n", r: "\r", t: "\t", v: "\v" })[char] || char);
  } else value = value.split("\t")[0];
  if (value === "/dev/null") return null;
  return (stripPrefix ? value.replace(/^[ab]\//, "") : value).replace(
    /[\r\n\x00-\x1f]/g,
    " ",
  );
}
function gitPath(header) {
  // Git leaves spaces unquoted in some headers. Mode-only and binary changes
  // may have no ---/+++ lines, so recover the repeated path from the header.
  if (header.startsWith("a/")) {
    const half = (header.length - 1) / 2;
    if (header.slice(half, half + 3) === " b/" && header.slice(2, half) === header.slice(half + 3))
      return pathName(header.slice(half + 1));
  }
  const names = header.match(/"(?:\\.|[^"\\])*"|\S+/g) || [];
  return pathName(names[1] || names[0] || "untitled");
}
export function parseDiff(input) {
  if (typeof input !== "string" || !input.trim())
    throw new Error("Paste a unified Git diff or open a .diff / .patch file.");
  if (new TextEncoder().encode(input).length > limits.bytes)
    throw new Error(
      "This patch exceeds the 2 MB limit. Split it into smaller patches.",
    );
  const lines = input.replace(/\r\n/g, "\n").split("\n");
  if (lines.length > limits.lines)
    throw new Error("This patch exceeds the 60,000-line limit.");
  const files = [];
  let current = null,
    hunk = false,
    oldLine = 0,
    newLine = 0,
    oldRemaining = 0,
    newRemaining = 0;
  const start = (path = "untitled") => {
    if (files.length >= limits.files)
      throw new Error("This patch exceeds the 500-file limit.");
    current = {
      path,
      previousPath: null,
      status: "modified",
      binary: false,
      additions: 0,
      deletions: 0,
      lines: [],
      hunks: 0,
    };
    files.push(current);
    hunk = false;
  };
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    if (line.startsWith("diff --git ")) {
      start(gitPath(line.slice(11)));
      continue;
    }
    if (
      !hunk &&
      line.startsWith("--- ") &&
      lines[index + 1]?.startsWith("+++ ")
    ) {
      if (!current || current.hunks || current.binary) start();
      const oldPath = pathName(line.slice(4)),
        newPath = pathName(lines[++index].slice(4));
      current.path = newPath || oldPath || current.path;
      current.previousPath = oldPath;
      if (!oldPath) current.status = "added";
      else if (!newPath) current.status = "deleted";
      else if (oldPath !== newPath) current.status = "renamed";
      continue;
    }
    if (!current) continue;
    const header = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (header) {
      oldLine = Number(header[1]);
      newLine = Number(header[3]);
      oldRemaining = Number(header[2] ?? 1);
      newRemaining = Number(header[4] ?? 1);
      current.hunks++;
      hunk = true;
      current.lines.push({ kind: "hunk", text: line, old: null, new: null });
      continue;
    }
    if (hunk) {
      if (line.startsWith("+")) {
        current.additions++;
        newRemaining--;
        current.lines.push({
          kind: "add",
          text: line.slice(1),
          old: null,
          new: newLine++,
        });
      } else if (line.startsWith("-")) {
        current.deletions++;
        oldRemaining--;
        current.lines.push({
          kind: "remove",
          text: line.slice(1),
          old: oldLine++,
          new: null,
        });
      } else if (line.startsWith(" ")) {
        oldRemaining--;
        newRemaining--;
        current.lines.push({
          kind: "context",
          text: line.slice(1),
          old: oldLine++,
          new: newLine++,
        });
      } else if (line.startsWith("\\ No newline")) continue;
      else hunk = false;
      if (oldRemaining <= 0 && newRemaining <= 0) hunk = false;
      continue;
    }
    if (line.startsWith("new file mode")) current.status = "added";
    if (line.startsWith("deleted file mode")) current.status = "deleted";
    if (line.startsWith("rename from ")) {
      current.previousPath = pathName(line.slice(12), false);
      current.status = "renamed";
    }
    if (line.startsWith("rename to "))
      current.path = pathName(line.slice(10), false);
    if (line.startsWith("copy from ")) {
      current.previousPath = pathName(line.slice(10), false);
      current.status = "copied";
    }
    if (line.startsWith("copy to ")) current.path = pathName(line.slice(8), false);
    if (/^(Binary files |GIT binary patch)/.test(line)) current.binary = true;
  }
  if (!files.length)
    throw new Error(
      "No unified diff found. Try: git diff --no-ext-diff --no-color HEAD",
    );
  const unsupported = files.filter(
    (file) => !file.hunks && !file.binary && file.status === "modified",
  );
  return {
    files,
    warnings: unsupported.length
      ? [
          "Some file sections contain no supported hunks. Their content could not be inspected.",
        ]
      : [],
  };
}
const isManifest = (path) =>
  /(^|\/)(package\.json|pyproject\.toml|requirements[^/]*\.txt|go\.mod|Cargo\.toml|pom\.xml|Gemfile)$/i.test(
    path,
  );
const lockfilesFor = (path) => {
  const name = path.split("/").at(-1).toLowerCase();
  if (name === "package.json") return ["package-lock.json", "npm-shrinkwrap.json", "pnpm-lock.yaml", "yarn.lock", "bun.lock", "bun.lockb"];
  if (name === "pyproject.toml" || /^requirements.*\.txt$/.test(name)) return ["poetry.lock", "uv.lock", "Pipfile.lock"];
  if (name === "go.mod") return ["go.sum"];
  if (name === "cargo.toml") return ["Cargo.lock"];
  if (name === "gemfile") return ["Gemfile.lock"];
  return [];
};
const directory = (path) => path.includes("/") ? path.slice(0, path.lastIndexOf("/") + 1) : "";
const compareText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const breakingRules = {
  signature: ["A public callable may break callers", "A visible public declaration was removed or its signature changed.", "Check existing callers and preserve compatibility or document the migration."],
  route: ["A public route may break clients", "A visible HTTP method or path was removed or replaced.", "Check consumers and document or phase in the route change."],
  schema: ["A schema change may break clients", "A visible schema type, field, or constraint was removed or changed.", "Check compatibility with existing clients and stored data before release."],
};

export function analyzeDiff(input, options = {}, { allowEmpty = false } = {}) {
  const config = validateConfig(options);
  const parsed = allowEmpty && input === "" ? { files: [], warnings: [] } : parseDiff(input);
  const findings = [];
  const movedTests = movedTestFiles(parsed.files);
  const emit = (rule, severity, file, line, title, reason, action) =>
    findings.push({
      id: `finding-${findings.length + 1}`,
      rule,
      severity,
      path: file.path,
      line,
      title,
      reason,
      action,
    });
  for (const file of parsed.files) {
    const additions = file.lines.filter((line) => line.kind === "add");
    file.module = moduleFor(file.path);
    file.critical = criticalPath(file.path) || Boolean(file.previousPath && criticalPath(file.previousPath));
    file.branchPoints = branchPoints(file);
    const workflow = workflowReview(file);
    if (file.critical && !workflow)
      emit("critical-file", "medium", file, null,
        "A critical path changed", "The path matches an authentication, permissions, data, or deployment rule.",
        "Review with the owning team and exercise the affected behavior before merging.");
    if (!isTest(file.path) && file.branchPoints.added - file.branchPoints.removed >= 5)
      emit("branch-complexity", "medium", file, null,
        "Branching increased in the changed code", "The diff adds at least five net branch points to one source file.",
        "Review the new decision paths and cover boundary cases with tests.");
    for (const [kind, evidence] of Object.entries(breakingChanges(file))) {
      if (evidence) emit(`breaking-${kind}`, "high", file, evidence.line, ...breakingRules[kind]);
    }
    if (file.binary)
      emit(
        "binary",
        "info",
        file,
        null,
        "Binary content needs a separate review",
        "The patch does not contain readable content for this file.",
        "Open the original asset and check its source, size and intended use.",
      );
    if (file.status === "deleted" && isTest(file.path))
      emit(
        "deleted-tests",
        "medium",
        file,
        null,
        "A test file was removed",
        "Removing tests can hide a regression or reduce coverage.",
        "Check whether equivalent tests were moved or replaced.",
      );
    if (
      /(^|\/)\.env(?:\.[^/]+)?$/.test(file.path) &&
      !/example|sample|template/.test(file.path) &&
      file.additions
    )
      emit(
        "environment",
        "high",
        file,
        null,
        "An environment file has new content",
        "Environment files can contain deployment-specific or private values.",
        "Confirm that this file belongs in version control and inspect every new value.",
      );
    if (file.additions + file.deletions >= 400)
      emit(
        "large-file",
        "medium",
        file,
        null,
        "Large change in one file",
        "At least 400 added or removed lines increase the review surface.",
        "Separate mechanical changes from behavior changes, or review the file in smaller passes.",
      );
    if (workflow) emit(workflow.rule, workflow.severity, file, workflow.line,
      workflow.title, workflow.reason, workflow.action);
    const seen = new Set();
    for (const line of additions) {
      const text = line.text;
      const addOnce = (rule, severity, title, reason, action) => {
        if (seen.has(rule)) return;
        seen.add(rule);
        emit(rule, severity, file, line.new, title, reason, action);
      };
      const secret = secretRule(text, file.path);
      if (secret === "private-key")
        addOnce(
          "private-key",
          "high",
          "Private-key material may be present",
          "An added line matches a private-key header. The value is omitted from reports.",
          "Verify the source. If a real key was exposed, remove it and rotate it through your provider.",
        );
      if (secret === "credential")
        addOnce(
          "credential",
          "high",
          "A possible credential was added",
          "An added line matches a credential format or a long literal in a named credential field. The value is omitted from reports.",
          "Replace real credentials with a secret reference. Verify and rotate any exposed value.",
        );
      if (/^\s*(?:#|\/\/|\*)/.test(text)) continue;
      if (
        /\b(?:drop\s+(?:table|database|schema)|truncate\s+(?:table\s+)?[a-z_])/i.test(
          text,
        )
      )
        addOnce(
          "destructive-sql",
          "high",
          "Potentially destructive SQL",
          "An added line contains a DROP or TRUNCATE operation.",
          "Confirm target environment, backups, migration sequencing and a recovery plan.",
        );
      if (
        /\b(?:it|test|describe)\.(?:skip|only)\s*\(|@pytest\.mark\.skip/.test(
          text,
        )
      )
        addOnce(
          "test-scope",
          "medium",
          "Test execution scope changed",
          "An added skip or exclusive-test marker can change which tests run.",
          "Remove temporary focus markers and explain any intentional skips.",
        );
      if (
        /\b(?:rejectUnauthorized\s*:\s*false|verify\s*=\s*False|NODE_TLS_REJECT_UNAUTHORIZED\s*=\s*["']?0)/.test(
          text,
        )
      )
        addOnce(
          "tls",
          "high",
          "Certificate verification may be disabled",
          "An added line matches a known TLS-verification bypass pattern.",
          "Keep verification enabled and fix the trust or certificate configuration.",
        );
      if (/\b(?:eval|exec)\s*\(/.test(text) && !isTest(file.path))
        addOnce(
          "dynamic-code",
          "medium",
          "Dynamic code execution was added",
          "The added line calls eval or exec; context determines whether it is unsafe.",
          "Trace input provenance and prefer a parser or structured operation where possible.",
        );
    }
  }
  const manifests = parsed.files.filter(
    (file) => isManifest(file.path) && file.additions + file.deletions,
  );
  for (const manifest of manifests) {
    const compatible = lockfilesFor(manifest.path);
    const folder = directory(manifest.path);
    if (parsed.files.some((file) =>
      file.status !== "deleted" &&
      directory(file.path) === folder &&
      compatible.includes(file.path.split("/").at(-1)),
    )) continue;
    emit(
      "lockfile",
      "medium",
      manifest,
      null,
      "Check dependency reproducibility",
      "A dependency manifest changed, but this patch contains no compatible lockfile kept or added in the same directory. Workspace lockfiles may live at an ancestor directory, and some ecosystems do not require one.",
      "Confirm the project’s dependency or workspace policy and regenerate the appropriate lockfile if applicable.",
    );
  }
  const runtime = parsed.files.filter(
    (file) =>
      /\.(?:[cm]?[jt]sx?|py|go|rs|java|rb|cs|php)$/.test(file.path) &&
      !isTest(file.path) &&
      file.additions + file.deletions,
  );
  if (
    runtime.length &&
    !parsed.files.some(
      (file) => isTest(file.path) && file.additions + file.deletions,
    )
  )
    emit(
      "test-coverage",
      "info",
      runtime[0],
      null,
      "Confirm behavior is covered",
      "Source code changed, but this patch contains no changed test files. Existing tests may already cover it.",
      "Run the relevant suite and add a regression test when behavior changes.",
    );
  const { active: configured, suppressed } = configureFindings(findings, config);
  const active = configured.filter((finding) => {
    const destination = finding.rule === "deleted-tests" && movedTests.get(finding.path);
    if (!destination) return true;
    suppressed.push({ ...finding, justification: `Complete deleted test content reappears unchanged in added test file ${destination}. Verify test discovery and imports after the move.` });
    return false;
  });
  active.sort(
    (a, b) =>
      severityRank[b.severity] - severityRank[a.severity] ||
      Number(b.rule === "workflow-privilege") - Number(a.rule === "workflow-privilege") ||
      compareText(a.path, b.path),
  );
  const counts = { high: 0, medium: 0, info: 0 };
  for (const finding of active) counts[finding.severity]++;
  const fileLevels = new Map();
  for (const finding of active) {
    if (!fileLevels.has(finding.path)) fileLevels.set(finding.path, finding.severity);
  }
  const modules = new Map();
  const files = parsed.files.map(({ lines, ...file }) => {
    file.level = fileLevels.get(file.path) ?? "clear";
    if (!modules.has(file.module)) modules.set(file.module, {
      name: file.module, files: 0, additions: 0, deletions: 0, criticalFiles: 0, level: "clear",
    });
    const module = modules.get(file.module);
    module.files++;
    module.additions += file.additions;
    module.deletions += file.deletions;
    module.criticalFiles += Number(file.critical);
    if (severityRank[file.level] > severityRank[module.level]) module.level = file.level;
    return file;
  });
  return {
    version: 1,
    summary: {
      files: files.length,
      additions: files.reduce((s, f) => s + f.additions, 0),
      deletions: files.reduce((s, f) => s + f.deletions, 0),
      findings: active.length,
      suppressed: suppressed.length,
      criticalFiles: files.filter((file) => file.critical).length,
      level: counts.high
        ? "high"
        : counts.medium
          ? "medium"
          : counts.info
            ? "info"
            : "clear",
      counts,
    },
    findings: active,
    suppressed,
    configuration: {
      disabledRules: Object.keys(config.rules).filter((rule) => config.rules[rule] === "off"),
      severityOverrides: Object.fromEntries(Object.entries(config.rules).filter(([, value]) => value !== "off")),
    },
    files,
    modules: [...modules.values()].sort((a, b) => severityRank[b.level] - severityRank[a.level] || compareText(a.name, b.name)),
    warnings: parsed.warnings,
    scope:
      "Heuristic diff triage. Not a security audit or proof that a change is safe.",
  };
}
const markdown = (value) =>
  String(value)
    .replace(/[\r\n]/g, " ")
    .replace(/([\\`*_{}\[\]<>|])/g, "\\$1");
export function toMarkdown(report) {
  const { summary } = report;
  return [
    "# PatchScope review checklist",
    "",
    `**${summary.files} files · +${summary.additions} / -${summary.deletions} · ${summary.findings} review prompts**`,
    "",
    ...(report.modules?.length ? [
      "## Changed modules", "",
      "| Module | Files | Added | Removed | Critical | Risk |",
      "| --- | ---: | ---: | ---: | ---: | --- |",
      ...report.modules.map((m) => `| ${markdown(m.name)} | ${m.files} | ${m.additions} | ${m.deletions} | ${m.criticalFiles} | ${m.level.toUpperCase()} |`),
      "",
    ] : []),
    report.scope,
    "",
    ...(report.configuration?.disabledRules.length ? [
      `Disabled rules: ${report.configuration.disabledRules.map(markdown).join(", ")}.`, "",
    ] : []),
    ...report.warnings.map((w) => `> ${w}`),
    ...report.findings.flatMap((f) => [
      `## ${f.severity.toUpperCase()} · ${f.title}`,
      "",
      `File: ${markdown(f.path)}${f.line ? ` · new line ${f.line}` : ""}`,
      "",
      f.reason,
      "",
      `- [ ] ${f.action}`,
      "",
    ]),
    ...(report.findings.length
      ? []
      : [
          "No active heuristic flags. Review and test the patch normally.",
          "",
        ]),
    ...((report.suppressed ?? []).length ? [
      "## Suppressed prompts", "",
      ...report.suppressed.flatMap((f) => [
        `- ${markdown(f.rule)} · ${markdown(f.path)}${f.line ? `:${f.line}` : ""}: ${markdown(f.justification)}`,
      ]), "",
    ] : []),
    "---",
    "Generated locally with [PatchScope](https://brunnojob.github.io/patchscope/) by [brunnodev](https://brunnodev.store).",
    "",
  ].join("\n");
}
