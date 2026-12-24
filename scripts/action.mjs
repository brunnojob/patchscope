import { appendFile, writeFile, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { analyzeDiff, toMarkdown, limits } from "../src/engine.js";
import { severityRank } from "../src/change-risk.js";
import { toSarif } from "../src/sarif.js";
import { loadConfig } from "./config.mjs";
import { parseJson, readTextFile } from "./read-text.mjs";
import { githubPullRequest } from "./github-review.mjs";
import { terminalText } from "./cli-report.mjs";

function actionPath(env, path) {
  if (!path || !env.GITHUB_WORKSPACE) return path;
  const roots = [env.GITHUB_WORKSPACE, env.RUNNER_TEMP].filter(Boolean);
  if (!roots.some((root) => {
    const part = relative(root, resolve(path));
    return !isAbsolute(part) && part !== ".." && !part.startsWith(".." + sep);
  })) throw new Error("Expected a file in the workspace or runner temporary directory.");
  return path;
}

export async function reviewAction(env, request = fetch) {
  for (const value of [env.INPUT_SUMMARY, env.INPUT_COMMENT])
    if (value && !["true", "false"].includes(value)) throw new Error("Expected true or false.");
  if (/[\r\n]/.test(tmpdir())) throw new Error("Invalid temporary directory.");
  const threshold = env.INPUT_FAIL_ON;
  if (threshold && !["high", "critical"].includes(threshold))
    throw new Error("fail-on must be high or critical.");
  const comment = env.INPUT_COMMENT === "true";
  let pr, report;
  if (env.INPUT_DIFF_FILE) {
    if (comment) throw new Error("PR comments require GitHub PR mode.");
    const patch = await readTextFile(actionPath(env, env.INPUT_DIFF_FILE), limits.bytes, "Patch");
    report = analyzeDiff(patch, await loadConfig(actionPath(env, env.INPUT_CONFIG_FILE)));
  } else {
    if (env.INPUT_CONFIG_FILE) throw new Error("PR mode reads configuration from the base commit.");
    if (!env.GITHUB_EVENT_PATH) throw new Error("Provide diff-file or run in GitHub pull request mode.");
    const event = parseJson(await readTextFile(env.GITHUB_EVENT_PATH, limits.bytes, "GitHub event"));
    pr = githubPullRequest(env, event, request);
    const { patch, config, totals } = await pr.read();
    report = analyzeDiff(patch, config, { allowEmpty: totals.files === 0 });
    if (Object.entries(totals).some(([key, value]) => report.summary[key] !== value))
      throw new Error("GitHub diff totals do not match the parsed patch. The review may be incomplete.");
    if (report.incomplete) throw new Error("GitHub returned an incomplete or malformed diff.");
  }

  const markdown = toMarkdown(report);
  const dir = await mkdtemp(join(tmpdir(), "patchscope-"));
  const jsonPath = join(dir, "review.json");
  const markdownPath = join(dir, "review.md");
  const sarifPath = join(dir, "review.sarif");
  await Promise.all([
    writeFile(jsonPath, JSON.stringify(report, null, 2)),
    writeFile(markdownPath, markdown),
    writeFile(sarifPath, JSON.stringify(toSarif(report), null, 2)),
  ]);
  const { counts } = report.summary;
  if (env.GITHUB_OUTPUT)
    await appendFile(env.GITHUB_OUTPUT, [
      `report-json=${jsonPath}`, `report-markdown=${markdownPath}`, `report-sarif=${sarifPath}`,
      `critical-count=${counts.critical}`, `high-count=${counts.high}`,
      `suppressed-count=${report.suppressed.length}`, "",
    ].join("\n"));
  if (env.INPUT_SUMMARY !== "false" && env.GITHUB_STEP_SUMMARY)
    await appendFile(env.GITHUB_STEP_SUMMARY, toMarkdown(report, { maxLength: 50_000 }) + "\n");
  if (comment) await pr.comment(toMarkdown(report, { maxLength: 50_000 }));
  console.log(`PatchScope: ${report.summary.files} files, ${report.summary.findings} findings.`);
  return threshold && severityRank[report.summary.level] >= severityRank[threshold] ? 2 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    process.exitCode = await reviewAction(process.env);
  } catch (error) {
    console.error(`PatchScope: ${error.code || error instanceof TypeError || error instanceof RangeError ? "Invalid arguments or unreadable input/output." : terminalText(error.message)}`);
    process.exitCode = 1;
  }
}
