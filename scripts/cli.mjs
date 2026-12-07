#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { analyzeDiff, toMarkdown } from "../src/engine.js";
import { severityRank } from "../src/change-risk.js";
import { toSarif } from "../src/sarif.js";
import { loadConfig } from "./config.mjs";
import { selectInput } from "./cli-input.mjs";
import { inspectFindings, renderTerminal, terminalText } from "./cli-report.mjs";

const usage = `Usage: patchscope [revision|range|directory|patch.diff|-] [options]

Review staged and unstaged tracked changes in the current Git repository.
Pass - to read a unified diff from stdin.

  --staged                 Review only changes staged for commit
  --repo PATH|OWNER/REPO   Use a local repository or the latest public GitHub commit
  --pr URL|NUMBER          Review a public GitHub PR (number requires --repo)
  --json                   Emit a JSON report
  --markdown               Emit a Markdown checklist
  --format FORMAT          terminal, markdown, json, or sarif
  --interactive            Inspect finding details in a terminal
  --ci                     Disable color and prompts
  --fail-on LEVEL          Exit 2 for findings at high, medium, or info and above
  --config PATH            Read rule overrides and suppressions from JSON
  --cache                  Cache the most recent report locally
  -h, --help               Show usage
  -v, --version            Show the package version

Exit codes: 0 completed, 1 input or analysis error, 2 risk threshold met.`;

const optionTypes = {
  help: { type: "boolean", short: "h" },
  version: { type: "boolean", short: "v" },
  staged: { type: "boolean" },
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
  if (positionals.length > 1) throw new Error("Specify one revision, range, path, or stdin target.");
  if ([values.json, values.markdown, values.format].filter(Boolean).length > 1)
    throw new Error("Choose one output format.");
  values.format ??= values.json ? "json" : values.markdown ? "markdown" : undefined;
  if (values.format && !["terminal", "markdown", "json", "sarif"].includes(values.format))
    throw new Error("Format must be terminal, markdown, json or sarif.");
  if (values["fail-on"] && !["high", "medium", "info"].includes(values["fail-on"]))
    throw new Error("Priority must be high, medium or info.");
  if (values.interactive && (values.ci || (values.format && values.format !== "terminal")))
    throw new Error("--interactive requires terminal output without --ci.");
  if (values.interactive && (!process.stdin.isTTY || !process.stdout.isTTY || positionals[0] === "-"))
    throw new Error("--interactive requires a terminal with stdin available.");
  return { ...values, target: positionals[0] };
}

const packageVersion = () => JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;

process.stdout.on("error", (error) => {
  if (error.code === "EPIPE") process.exit(process.exitCode || 0);
  throw error;
});

try {
  const options = parseOptions();
  if (options.help) console.log(usage);
  else if (options.version) console.log(packageVersion());
  else {
    const input = await selectInput(options);
    const config = await loadConfig(options.config);
    const patch = await input.read();
    const settings = { allowEmpty: input.kind !== "patch" };
    const format = options.format ?? (input.kind === "patch" && !options.interactive ? "markdown" : "terminal");
    const report = options.cache
      ? await (await import("./cli-cache.mjs")).analyzeCached(patch, config, settings, packageVersion())
      : analyzeDiff(patch, config, settings);
    const color = !options.ci && !process.env.NO_COLOR && process.stdout.isTTY && process.env.TERM !== "dumb";
    const output = format === "terminal"
      ? renderTerminal(report, { color, full: options.ci || options.interactive })
      : format === "markdown"
        ? toMarkdown(report) : JSON.stringify(format === "sarif" ? toSarif(report) : report, null, 2);
    console.log(output);
    const threshold = options["fail-on"];
    if (threshold && severityRank[report.summary.level] >= severityRank[threshold]) process.exitCode = 2;
    if (options.interactive) await inspectFindings(report.findings);
  }
} catch (error) {
  console.error(`PatchScope: ${terminalText(error.message)}`);
  process.exitCode = 1;
}
