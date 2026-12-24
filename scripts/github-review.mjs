import { limits } from "../src/engine.js";
import { configLimit, configName, parseConfig } from "./config.mjs";
import { decodeText, parseJson, readText } from "./read-text.mjs";

const marker = "<!-- patchscope:pr-review -->\n";
const sha = /^[0-9a-f]{40}$/i;
const repository = /^[\w-]+\/[\w.-]+$/;
const maxJson = 8_000_000;

export function githubPullRequest(env, event, request = fetch) {
  const { GITHUB_REPOSITORY: repo, GITHUB_API_URL: api, INPUT_GITHUB_TOKEN: token } = env;
  const pull = event?.pull_request;
  if (env.GITHUB_EVENT_NAME !== "pull_request_target" || !repository.test(repo ?? "") ||
      !Number.isSafeInteger(event.number) || event.number < 1 ||
      !sha.test(pull?.base?.sha ?? "") || !sha.test(pull?.head?.sha ?? "") ||
      !token) throw new Error("PR mode requires a pull_request_target event and github-token.");
  if (!["https://api.github.com", "https://api.github.com/"].includes(api) || /\/\.{1,2}$/.test(repo))
    throw new Error("Invalid GitHub API URL.");
  const endpoint = `https://api.github.com/repos/${repo}`;
  const pr = `/pulls/${event.number}`;

  async function call(path, {
    accept = "application/vnd.github+json", max = maxJson, missing = false, method = "GET", body,
  } = {}) {
    const signal = AbortSignal.timeout(15_000);
    const response = await request(endpoint + path, {
      method, redirect: "error", signal,
      headers: {
        Accept: accept, Authorization: `Bearer ${token}`, "User-Agent": "PatchScope",
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    }).catch(() => {
      throw new Error(signal.aborted ? "GitHub request timed out." : "GitHub request failed.");
    });
    if (!response.ok) {
      await response.body?.cancel();
      if (missing && response.status === 404) return null;
      throw new Error(`GitHub ${method} request failed (HTTP ${response.status}).`);
    }
    const content = response.body ? await readText(response.body, max, "GitHub response").catch(() => {
      throw new Error(signal.aborted ? "GitHub request timed out." : "Invalid or oversized GitHub response.");
    }) : "";
    return accept === "application/vnd.github.diff" ? content : parseJson(content);
  }

  async function current() {
    const metadata = await call(pr);
    if (metadata?.state !== "open" || metadata.base?.sha !== pull.base.sha || metadata.head?.sha !== pull.head.sha)
      throw new Error("The pull request changed during review. Review the latest revision.");
    return metadata;
  }

  return {
    async read() {
      const { changed_files: files, additions, deletions } = await current();
      if (![files, additions, deletions].every((value) => Number.isSafeInteger(value) && value >= 0))
        throw new Error("GitHub returned invalid diff totals.");
      if (files > limits.files || additions + deletions > limits.lines)
        throw new Error("Pull request exceeds the PatchScope analysis limits.");
      const [patch, config] = await Promise.all([
        call(pr, { accept: "application/vnd.github.diff", max: limits.bytes }),
        call(`/contents/${configName}?ref=${pull.base.sha}`, { missing: true, max: 500_000 }),
      ]);
      if (config && (config.type !== "file" || config.encoding !== "base64" ||
          typeof config.content !== "string" || !Number.isSafeInteger(config.size) || config.size > configLimit))
        throw new Error("The base configuration must be a JSON file no larger than 256 KB.");
      const decoded = config && Buffer.from(config.content, "base64");
      if (decoded && decoded.length !== config.size) throw new Error("GitHub returned an incomplete base configuration.");
      await current();
      return { patch, config: decoded ? parseConfig(decodeText(decoded)) : {}, totals: { files, additions, deletions } };
    },
    async comment(markdown) {
      const comments = `/issues/${event.number}/comments`;
      let previous;
      for (let page = 1; page <= 20; page++) {
        const items = await call(`${comments}?per_page=30&page=${page}`);
        if (!Array.isArray(items)) throw new Error("Invalid GitHub comments response.");
        previous = items.find((item) => item?.user?.type === "Bot" &&
          item.user.login === "github-actions[bot]" && typeof item.body === "string" && item.body.startsWith(marker) &&
          Number.isSafeInteger(item.id) && item.id > 0);
        if (previous || items.length < 30) break;
        if (page === 20) throw new Error("Could not look up the previous PatchScope comment within the pagination limit.");
      }
      await current();
      const header = `Reviewed commit: \`${pull.head.sha}\`\n\n`;
      const options = { body: { body: marker + header + markdown } };
      if (previous) await call(`/issues/comments/${previous.id}`, { ...options, method: "PATCH" });
      else await call(comments, { ...options, method: "POST" });
    },
  };
}
