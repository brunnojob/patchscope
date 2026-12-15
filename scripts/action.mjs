import { appendFile, writeFile, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { analyzeDiff, toMarkdown, limits } from "../src/engine.js";
import { severityRank } from "../src/change-risk.js";
import { toSarif } from "../src/sarif.js";
import { loadConfig } from "./config.mjs";
import { readTextFile } from "./read-text.mjs";
import { githubPullRequest } from "./github-review.mjs";
import { terminalText } from "./cli-report.mjs";

export async function reviewAction(env, request = fetch) {
  const threshold = env.INPUT_FAIL_ON;
  if (threshold && !["high", "critical"].includes(threshold))
    throw new Error("fail-on must be high or critical.");
  const comment = env.INPUT_COMMENT === "true";
  let pr, report;
  if (env.INPUT_DIFF_FILE) {
    if (comment) throw new Error("PR comments require GitHub PR mode.");
    const patch = await readTextFile(env.INPUT_DIFF_FILE, limits.bytes, "Patch");
    report = analyzeDiff(patch, await loadConfig(env.INPUT_CONFIG_FILE));
  } else {
    if (env.INPUT_CONFIG_FILE) throw new Error("PR mode reads configuration from the base commit.");
    if (!env.GITHUB_EVENT_PATH) throw new Error("Provide diff-file or run in GitHub pull request mode.");
    const event = JSON.parse(await readTextFile(env.GITHUB_EVENT_PATH, limits.bytes, "GitHub event"));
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
  console.log(`PatchScope: ${report.summary.files} files, ${report.summary.findings} findings. Reports: ${dir}`);
  return threshold && severityRank[report.summary.level] >= severityRank[threshold] ? 2 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    process.exitCode = await reviewAction(process.env);
  } catch (error) {
    console.error(`PatchScope: ${terminalText(error.message)}`);
    process.exitCode = 1;
  }
}
