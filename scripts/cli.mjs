#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { analyzeDiff, toMarkdown } from "../src/engine.js";
import { severityRank } from "../src/change-risk.js";
import { toSarif } from "../src/sarif.js";
import { configName, loadConfig } from "./config.mjs";
import { gitRoot, selectInput } from "./cli-input.mjs";
import { initialize } from "./init.mjs";
import { inspectFindings, renderTerminal, terminalText } from "./cli-report.mjs";
import { watchRepository } from "./cli-watch.mjs";

const usage = `Usage: patchscope [scan] [revision|range|directory|patch.diff|-] [options]
       patchscope init [--action-ref COMMIT_SHA]

Review staged and unstaged tracked changes in the current Git repository.
Pass - to read a unified diff from stdin.

  --demo                   Review a built-in sample diff, offline and outside Git
  --staged                 Review only changes staged for commit
  --commit SHA             Review the patch introduced by a single commit
  --unstaged               Review only tracked changes outside the index
  --watch                  Review unstaged changes again whenever a file changes
  --base REF               Review changes between the merge base with REF and the working tree
  --repo PATH|OWNER/REPO   Use a local repository or the latest public GitHub commit
  --pr URL|NUMBER          Review a public GitHub PR (number requires --repo)
  --json                   Emit a JSON report
  --markdown               Emit a Markdown checklist
  --format FORMAT          table, json, markdown, or sarif
  --interactive            Inspect finding details in a terminal
  --ci                     Disable color and prompts
  --fail-on LEVEL          Exit 2 for findings at or above critical, high, medium, or low
  --config PATH            Override the repository root's .patchscoperc.json
  --cache                  Cache the most recent report locally
  -h, --help               Show usage
  -v, --version            Show the package version

Exit codes: 0 completed, 1 input or analysis error, 2 risk threshold met.`;

const optionTypes = {
  help: { type: "boolean", short: "h" },
  version: { type: "boolean", short: "v" },
  staged: { type: "boolean" },
  commit: { type: "string" },
  unstaged: { type: "boolean" },
  watch: { type: "boolean" },
  base: { type: "string" },
  "action-ref": { type: "string" },
  repo: { type: "string" },
  pr: { type: "string" },
  json: { type: "boolean" },
  markdown: { type: "boolean" },
  format: { type: "string" },
  interactive: { type: "boolean" },
  ci: { type: "boolean" },
  "fail-on": { type: "string" },
  config: { type: "string" },
  cache: { type: "boolean" },
  demo: { type: "boolean" },
};

function parseOptions() {
  const { tokens, values, positionals } = parseArgs({
    options: optionTypes, allowPositionals: true, tokens: true,
  });
  const seen = new Set();
  for (const token of tokens) {
    if (token.kind !== "option") continue;
    if (seen.has(token.name)) throw new Error(`Duplicate option --${token.name}.`);
    if (token.value === "") throw new Error(`Missing value for --${token.name}.`);
    seen.add(token.name);
  }
  const command = ["scan", "init"].includes(positionals[0]) ? positionals.shift() : "scan";
  if (command === "init") {
    if (positionals.length || [...seen].some((option) => !["help", "action-ref"].includes(option)))
      throw new Error("Use patchscope init [--action-ref COMMIT_SHA].");
    if (values["action-ref"] && !/^[a-f0-9]{40}$/i.test(values["action-ref"]))
      throw new Error("--action-ref must be a full GitHub commit SHA.");
    return { ...values, command };
  }
  if (values["action-ref"]) throw new Error("--action-ref is only available with init.");
  if (values.demo && (positionals.length || [values.repo, values.pr, values.base, values.commit, values.staged, values.unstaged, values.watch].some(Boolean)))
    throw new Error("--demo cannot be combined with a target, --repo, --pr, or local diff options (including --watch).");
  if (positionals.length > 1) throw new Error("Specify one revision, range, path, or stdin target.");
  if ([values.base, values.commit, values.staged, values.unstaged].filter(Boolean).length > 1)
    throw new Error("Choose one of --base, --commit, --staged, or --unstaged.");
  if (values.commit && !/^[a-f\d]{4,64}$/i.test(values.commit))
    throw new Error("--commit expects a full or abbreviated Git commit SHA.");
  if ([values.json, values.markdown, values.format].filter(Boolean).length > 1)
    throw new Error("Choose one output format.");
  values.format ??= values.json ? "json" : values.markdown ? "markdown" : undefined;
  if (values.format === "terminal") values.format = "table";
  if (values.format && !["table", "markdown", "json", "sarif"].includes(values.format))
    throw new Error("Format must be table, markdown, json or sarif.");
  if (values["fail-on"] && !["critical", "high", "medium", "low", "info"].includes(values["fail-on"]))
    throw new Error("Severity must be critical, high, medium or low.");
  if (values.interactive && (values.ci || (values.format && values.format !== "table")))
    throw new Error("--interactive requires terminal output without --ci.");
  if (values.interactive && (!process.stdin.isTTY || !process.stdout.isTTY || positionals[0] === "-"))
    throw new Error("--interactive requires a terminal with stdin available.");
  if (values.watch) {
    if (values.base || values.commit || values.staged || values.pr || positionals[0] === "-")
      throw new Error("--watch reviews unstaged local changes only.");
    if (values.interactive || values["fail-on"] || (values.format && values.format !== "table"))
      throw new Error("--watch requires terminal output without --interactive or --fail-on.");
    values.unstaged = true;
  }
  return { ...values, command, target: positionals[0] };
}

const errorMessage = (error) => `PatchScope: ${error.code || error instanceof TypeError || error instanceof RangeError ? "Invalid arguments or unreadable input/output." : terminalText(error.message)}`;

async function scan(options, input) {
  const config = await loadConfig(options.config ?? (input.root && join(input.root, configName)),
    { optional: !options.config });
  const patch = await input.read();
  const settings = { allowEmpty: input.kind !== "patch" };
  const format = options.format ?? (input.kind === "patch" && !options.interactive ? "markdown" : "table");
  const report = options.cache
    ? await (await import("./cli-cache.mjs")).analyzeCached(patch, config, settings, packageVersion())
    : analyzeDiff(patch, config, settings);
  const color = !options.ci && !process.env.NO_COLOR && process.stdout.isTTY && process.env.TERM !== "dumb";
  const output = format === "table"
    ? renderTerminal(report, { color, full: options.ci || options.interactive })
    : format === "markdown"
      ? toMarkdown(report) : JSON.stringify(format === "sarif" ? toSarif(report) : report, null, 2);
  return { report, output };
}

// Prints a report only when it differs from the last one. An error, such as a
// half-saved policy file, does not end the watch.
async function watchChanges(options, input) {
  let previous;
  await watchRepository(input.root, async () => {
    let output;
    let print = console.log;
    try {
      ({ output } = await scan(options, input));
    } catch (error) {
      output = errorMessage(error);
      print = console.error;
    }
    if (output === previous) return;
    print(previous === undefined ? output : `\n${output}`);
    previous = output;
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
  else if (options.command === "init") await initialize(await gitRoot(), options["action-ref"]);
  else {
    const input = await selectInput(options);
    if (options.watch) {
      if (input.kind !== "local") throw new Error("--watch reviews unstaged local changes only.");
      watching = true;
      await watchChanges(options, input);
    }
    const { report, output } = await scan(options, input);
    console.log(output);
    const threshold = options["fail-on"];
    if (threshold && severityRank[report.summary.level] >= severityRank[threshold]) process.exitCode = 2;
    if (options.interactive) await inspectFindings(report.findings);
  }
} catch (error) {
  console.error(errorMessage(error));
  process.exitCode = 1;
}
