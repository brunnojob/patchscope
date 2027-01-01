#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { join, posix } from "node:path";
import { parseArgs } from "node:util";
import { analyzeDiff, toMarkdown } from "../src/engine.js";
import { severityRank } from "../src/change-risk.js";
import { toSarif } from "../src/sarif.js";
import { toGitHubAnnotations } from "../src/github.js";
import { toJUnit } from "../src/junit.js";
import { toCsv } from "../src/csv.js";
import { configName, loadConfig } from "./config.mjs";
import { gitRoot, selectInput } from "./cli-input.mjs";
import { initialize } from "./init.mjs";
import { copyText } from "./cli-clipboard.mjs";
import { installHook, uninstallHook } from "./cli-hook.mjs";
import { inspectFindings, renderSummary, renderTerminal, terminalText } from "./cli-report.mjs";
import { listRules, parseRuleList, renderRules, selectRules } from "./cli-rules.mjs";
import { watchRepository } from "./cli-watch.mjs";

const usage = `Usage: patchscope [scan] [revision|range|directory|patch.diff|-] [options]
       patchscope init [--action-ref COMMIT_SHA]
       patchscope hook install [--force]
       patchscope hook uninstall
       patchscope --list-rules [--format table|json]

Review staged and unstaged tracked changes in the current Git repository.
Pass - to read a unified diff from stdin.

  --demo                   Review a built-in sample diff, offline and outside Git
  --staged                 Review only changes staged for commit
  --diff-staged            Alias for --staged
  --commit SHA             Review the patch introduced by a single commit
  --range BASE..HEAD       Review the diff between two Git refs (also BASE...HEAD)
  --unstaged               Review only tracked changes outside the index
  --watch                  Review unstaged changes again whenever a file changes
  --base REF               Review changes between the merge base with REF and the working tree
  --repo PATH|OWNER/REPO   Use a local repository or the latest public GitHub commit
  --pr URL|NUMBER          Review a public GitHub PR (number requires --repo)
  --json                   Emit a JSON report
  --markdown               Emit a Markdown checklist
  --format FORMAT          table, json, markdown, sarif, github (also annotations), junit, csv, or ndjson
  --copy                   Also copy the Markdown report to the clipboard
  --interactive            Inspect finding details in a terminal
  --ci                     Disable color and prompts
  --no-color               Disable ANSI color codes in terminal output
  -q, --quiet              Print findings without terminal summary output
  --summary-only           Print a compact terminal summary table
  --max-findings N         Show at most N terminal findings, highest severity first
  --fail-on LEVEL          Exit 2 for findings at or above critical, high, medium, or low
  --exclude GLOB           Skip matching repository paths before analysis (repeatable)
  --config PATH            Override the repository root's .patchscoperc.json
  --only RULES             Run only these rule IDs (comma-separated, repeatable)
  --only-rule RULE         Alias for --only (comma-separated, repeatable)
  --skip RULES             Turn off these rule IDs (comma-separated, repeatable)
  --ignore-rule RULE       Alias for --skip (comma-separated, repeatable)
  --list-rules             List every rule ID with its default severity and description
  --cache                  Cache the most recent report locally
  --force                  Let hook install replace another pre-commit hook
  -h, --help               Show usage
  -v, --version            Show the package version

Exit codes: 0 completed, 1 input or analysis error, 2 risk threshold met.`;

const optionTypes = {
  help: { type: "boolean", short: "h" },
  version: { type: "boolean", short: "v" },
  staged: { type: "boolean" },
  "diff-staged": { type: "boolean" },
  commit: { type: "string" },
  range: { type: "string" },
  unstaged: { type: "boolean" },
  watch: { type: "boolean" },
  base: { type: "string" },
  "action-ref": { type: "string" },
  repo: { type: "string" },
  pr: { type: "string" },
  json: { type: "boolean" },
  markdown: { type: "boolean" },
  format: { type: "string" },
  copy: { type: "boolean" },
  interactive: { type: "boolean" },
  ci: { type: "boolean" },
  "no-color": { type: "boolean" },
  quiet: { type: "boolean", short: "q" },
  "summary-only": { type: "boolean" },
  "max-findings": { type: "string" },
  "fail-on": { type: "string" },
  exclude: { type: "string", multiple: true },
  config: { type: "string" },
  only: { type: "string", multiple: true },
  "only-rule": { type: "string", multiple: true },
  skip: { type: "string", multiple: true },
  "ignore-rule": { type: "string", multiple: true },
  cache: { type: "boolean" },
  demo: { type: "boolean" },
  "list-rules": { type: "boolean" },
  force: { type: "boolean" },
};

function parseOptions() {
  const { tokens, values, positionals } = parseArgs({
    options: optionTypes, allowPositionals: true, tokens: true,
  });
  const seen = new Set();
  for (const token of tokens) {
    if (token.kind !== "option") continue;
    if (!optionTypes[token.name]?.multiple && seen.has(token.name)) throw new Error(`Duplicate option --${token.name}.`);
    if (token.value === "") throw new Error(`Missing value for --${token.name}.`);
    seen.add(token.name);
  }
  // --diff-staged is an alias of --staged.
  if (values["diff-staged"]) {
    if (values.staged) throw new Error("Duplicate option --staged (also given as --diff-staged).");
    values.staged = true;
    delete values["diff-staged"];
  }
  const command = ["scan", "init", "hook"].includes(positionals[0]) ? positionals.shift() : "scan";
  if (command === "init") {
    if (positionals.length || [...seen].some((option) => !["help", "action-ref"].includes(option)))
      throw new Error("Use patchscope init [--action-ref COMMIT_SHA].");
    if (values["action-ref"] && !/^[a-f0-9]{40}$/i.test(values["action-ref"]))
      throw new Error("--action-ref must be a full GitHub commit SHA.");
    return { ...values, command };
  }
  if (command === "hook") {
    const [action, ...extra] = positionals;
    const allowed = action === "install" ? ["help", "force"] : ["help"];
    if ((!values.help && !["install", "uninstall"].includes(action)) || extra.length || [...seen].some((option) => !allowed.includes(option)))
      throw new Error("Use patchscope hook install [--force] or patchscope hook uninstall.");
    return { ...values, command, action };
  }
  if (values.force) throw new Error("--force is only available with hook install.");
  if (values["action-ref"]) throw new Error("--action-ref is only available with init.");
  if (values["list-rules"] && (positionals.length || [...seen].some((option) => !["help", "list-rules", "format", "json"].includes(option)) ||
      (values.format && !["table", "json"].includes(values.format))))
    throw new Error("--list-rules can only be combined with --json or --format table or json.");
  if (values.demo && (positionals.length || [values.repo, values.pr, values.base, values.commit, values.range, values.staged, values.unstaged, values.watch].some(Boolean)))
    throw new Error("--demo cannot be combined with a target, --repo, --pr, or local diff options (including --watch).");
  if (positionals.length > 1) throw new Error("Specify one revision, range, path, or stdin target.");
  if ([values.base, values.commit, values.range, values.staged, values.unstaged].filter(Boolean).length > 1)
    throw new Error("Choose one of --base, --commit, --range, --staged, or --unstaged.");
  if (values.commit && !/^[a-f\d]{4,64}$/i.test(values.commit))
    throw new Error("--commit expects a full or abbreviated Git commit SHA.");
  if ([values.json, values.markdown, values.format].filter(Boolean).length > 1)
    throw new Error("Choose one output format.");
  values.format ??= values.json ? "json" : values.markdown ? "markdown" : undefined;
  if (values["max-findings"] !== undefined) {
    const limit = values["max-findings"];
    if (!/^\d+$/.test(limit) || !Number.isSafeInteger(Number(limit)))
      throw new Error("--max-findings must be a non-negative integer.");
    values["max-findings"] = Number(limit);
    values.format ??= "table";
  }
  if (values.format === "terminal") values.format = "table";
  // --format annotations is an alias of the GitHub workflow command output.
  if (values.format === "annotations") values.format = "github";
  if (values.format && !["table", "markdown", "json", "sarif", "github", "junit", "csv", "ndjson"].includes(values.format))
    throw new Error("Format must be table, markdown, json, sarif, github (also annotations), junit, csv or ndjson.");
  if (values.quiet && values.format && !["table", "github"].includes(values.format))
    throw new Error("--quiet is only supported with table or github output.");
  if (values["summary-only"] && (values.quiet || values.interactive || (values.format && values.format !== "table")))
    throw new Error("--summary-only requires table output without --quiet or --interactive.");
  if (values["fail-on"] && !["critical", "high", "medium", "low", "info"].includes(values["fail-on"]))
    throw new Error("Severity must be critical, high, medium or low.");
  if (values.interactive && (values.ci || values.quiet || (values.format && values.format !== "table")))
    throw new Error("--interactive requires terminal output without --ci or --quiet.");
  if (values.interactive && (!process.stdin.isTTY || !process.stdout.isTTY || positionals[0] === "-"))
    throw new Error("--interactive requires a terminal with stdin available.");
  if (values.watch) {
    if (values.base || values.commit || values.range || values.staged || values.pr || positionals[0] === "-")
      throw new Error("--watch reviews unstaged local changes only.");
    if (values.interactive || values.copy || values["fail-on"] || (values.format && values.format !== "table"))
      throw new Error("--watch requires terminal output without --interactive, --copy or --fail-on.");
    values.unstaged = true;
  }
  const mergeRuleSets = (first, second) => (first || second ? new Set([...(first ?? []), ...(second ?? [])]) : undefined);
  values.only = mergeRuleSets(parseRuleList(values.only, "only"), parseRuleList(values["only-rule"], "only-rule"));
  values.skip = mergeRuleSets(parseRuleList(values.skip, "skip"), parseRuleList(values["ignore-rule"], "ignore-rule"));
  delete values["only-rule"];
  delete values["ignore-rule"];
  if (values.only && [...values.only].every((rule) => values.skip?.has(rule)))
    throw new Error("--only and --skip leave no rule to run.");
  return { ...values, command, target: positionals[0] };
}

const errorMessage = (error) => `PatchScope: ${error.code || error instanceof TypeError || error instanceof RangeError ? "Invalid arguments or unreadable input/output." : terminalText(error.message)}`;

async function scan(options, input) {
  const config = selectRules(await loadConfig(options.config ?? (input.root && join(input.root, configName)),
    { optional: !options.config }), options);
  const patch = await input.read();
  if (options.exclude && !posix.matchesGlob)
    throw new Error("--exclude requires Node.js 22.5 or later.");
  const settings = { allowEmpty: input.kind !== "patch", exclude: options.exclude, matchesGlob: posix.matchesGlob };
  const format = options.format ?? (input.kind === "patch" && !options.interactive && !options.quiet && !options["summary-only"] ? "markdown" : "table");
  const report = options.cache
    ? await (await import("./cli-cache.mjs")).analyzeCached(patch, config, settings, packageVersion())
    : analyzeDiff(patch, config, settings);
  const color = !options["no-color"] && !options.ci && !process.env.NO_COLOR && process.stdout.isTTY && process.env.TERM !== "dumb";
  let output;
  if (format === "table") output = options["summary-only"] ? renderSummary(report, { color }) : renderTerminal(report, {
    color, full: options.ci || options.interactive, quiet: options.quiet, maxFindings: options["max-findings"],
  });
  else if (format === "github") output = toGitHubAnnotations(report);
  else if (format === "junit") output = toJUnit(report);
  else if (format === "csv") output = toCsv(report);
  else if (format === "ndjson") output = report.findings.map((finding) => JSON.stringify(finding)).join("\n") + (report.findings.length ? "\n" : "");
  else if (format === "markdown") output = toMarkdown(report);
  else output = JSON.stringify(format === "sarif" ? toSarif(report) : report, null, 2);
  // Machine-readable line formats have no place for warnings, so they go to stderr.
  const warning = (options.quiet && format === "table") || ["csv", "ndjson"].includes(format)
    ? report.warnings.map((message) => "Warning: " + terminalText(message)).join("\n") : "";
  return { report, output, warning };
}

// An unreadable or half-saved policy should be reported without ending the watch.
async function watchChanges(options, input) {
  let previous;
  await watchRepository(input.root, async () => {
    let output = "", warning;
    try {
      ({ output, warning } = await scan(options, input));
    } catch (error) {
      warning = errorMessage(error);
    }
    const current = JSON.stringify([output, warning]);
    if (current === previous) return;
    const separator = previous !== undefined && !options.quiet ? "\n" : "";
    if (output) console.log(separator + output);
    if (warning) console.error(separator + warning);
    previous = current;
  });
}

const packageVersion = () => JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;

process.stdout.on("error", (error) => {
  if (error.code === "EPIPE") process.exit(process.exitCode || 0);
  process.exit(1);
});
let watching = false;
for (const [signal, status] of [["SIGINT", 130], ["SIGTERM", 143]])
  process.once(signal, () => process.exit(watching && signal === "SIGINT" ? 0 : status));

try {
  const options = parseOptions();
  if (options.help) console.log(usage);
  else if (options.version) console.log(packageVersion());
  else if (options["list-rules"]) {
    const rules = listRules();
    console.log(options.format === "json" ? JSON.stringify({ rules }, null, 2) : renderRules(rules));
  } else if (options.command === "init") await initialize(await gitRoot(), options["action-ref"]);
  else if (options.command === "hook") {
    if (options.action === "install") await installHook(await gitRoot(), options);
    else await uninstallHook(await gitRoot());
  } else {
    const input = await selectInput(options);
    if (options.watch) {
      if (input.kind !== "local") throw new Error("--watch reviews unstaged local changes only.");
      watching = true;
      await watchChanges(options, input);
    } else {
      const { report, output, warning } = await scan(options, input);
      if (["csv", "ndjson"].includes(options.format)) process.stdout.write(output);
      else if (output) console.log(output);
      if (warning) console.error(warning);
      if (options.copy && !copyText(toMarkdown(report)))
        console.error("PatchScope: No clipboard command worked, so nothing was copied. Use --markdown to print the report instead.");
      const threshold = options["fail-on"];
      if (threshold && severityRank[report.summary.level] >= severityRank[threshold]) process.exitCode = 2;
      if (options.interactive) await inspectFindings(report.findings);
    }
  }
} catch (error) {
  console.error(errorMessage(error));
  process.exitCode = 1;
}
