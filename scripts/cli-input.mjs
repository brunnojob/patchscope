import { execFile } from "node:child_process";
import { stat } from "node:fs/promises";
import { resolve } from "node:path";
import { promisify } from "node:util";
import { limits } from "../src/engine.js";
import { decodeText, parseJson, readText, readTextFile } from "./read-text.mjs";

const exec = promisify(execFile);
const repositoryName = /^[a-z\d](?:[a-z\d-]*[a-z\d])?\/[\w.-]+$/i;
const githubHosts = new Set(["github.com", "api.github.com", "patch-diff.githubusercontent.com"]);
const diffOptions = [
  "--no-ext-diff", "--no-textconv", "--no-color", "--no-relative",
  "--src-prefix=a/", "--dst-prefix=b/", "--find-renames", "-l1000", "--submodule=short", "--ignore-submodules=dirty", "--diff-algorithm=myers",
  "--indent-heuristic", "--inter-hunk-context=0", "--unified=8",
];

async function git(location, args, { overrides = [], noMatch = false, hooksPath = false } = {}) {
  const { cwd, explicit } = typeof location === "string" ? { cwd: location } : location;
  const env = { ...process.env, GIT_ALLOW_PROTOCOL: "", GIT_NO_LAZY_FETCH: "1", GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0", LC_ALL: "C" };
  // Hooks export paths for the calling repository. Keep them for implicit scans
  // (including temporary indexes), but never let them redirect an explicit path.
  if (explicit) {
    for (const key of ["GIT_DIR", "GIT_COMMON_DIR", "GIT_WORK_TREE", "GIT_IMPLICIT_WORK_TREE", "GIT_INDEX_FILE",
      "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES", "GIT_SHALLOW_FILE", "GIT_GRAFT_FILE", "GIT_PREFIX"])
      delete env[key];
  }
  try {
    const { stdout } = await exec("git", ["-c", "core.fsmonitor=false", "-c", "diff.suppressBlankEmpty=false", ...(hooksPath ? [] : ["-c", "core.hooksPath="]), "--no-pager", ...overrides, ...args], {
      cwd, encoding: "buffer", maxBuffer: limits.bytes, timeout: 10_000, windowsHide: true,
      env,
    });
    return decodeText(stdout);
  } catch (error) {
    if (error.code === "ENOENT") throw new Error("Git is required for local repository analysis.");
    if (error.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER")
      throw new Error("Patch exceeds 2 MB. Review a smaller change.");
    if (error.killed) throw new Error("Git timed out after 10 seconds.");
    if (noMatch && error.code === 1) return "";
    if (args.includes("--show-toplevel")) throw new Error("Not a Git repository or unreadable repository.");
    throw new Error("Git could not read the requested change.");
  }
}

export async function gitRoot(directory = process.cwd()) {
  return (await git(directory, ["rev-parse", "--show-toplevel"])).replace(/\r?\n$/, "");
}

// Linked worktrees share the hooks of the main repository. A core.hooksPath that
// points elsewhere makes Git ignore that directory.
export async function gitHooks(root) {
  const common = (await git(root, ["rev-parse", "--git-common-dir"])).replace(/\r?\n$/, "");
  const directory = resolve(root, common, "hooks");
  const active = (await git(root, ["rev-parse", "--path-format=absolute", "--git-path", "hooks"], { hooksPath: true }))
    .replace(/\r?\n$/, "");
  return { directory, configured: resolve(root, active) === directory ? null : resolve(root, active, "pre-commit") };
}

const commitAt = async (root, ref, noMatch = false) => (
  await git(root, ["rev-parse", "--verify", ...(noMatch ? ["--quiet"] : []), "--end-of-options", `${ref}^{commit}`], { noMatch })
).trim();

async function commitBySHA(root, sha) {
  const [object, ...otherMatches] = (await git(root, ["rev-parse", `--disambiguate=${sha.toLowerCase()}`])).trim().split("\n");
  if (!object || otherMatches.length || (await git(root, ["cat-file", "-t", object])).trim() !== "commit")
    throw new Error("--commit expects a Git commit SHA that resolves to exactly one object.");
  return object;
}

async function workingDiff(root, args) {
  // A tracked .gitattributes file can select a locally configured external
  // filter even when --no-ext-diff and --no-textconv are in effect.
  const keys = await git(root, ["config", "--name-only", "--null", "--get-regexp",
    "^filter\\..*\\.(clean|smudge|process|required)$"], { noMatch: true });
  const drivers = new Set(keys.split("\0").filter(Boolean).map((key) => key.slice(0, key.lastIndexOf("."))));
  const overrides = [...drivers].flatMap((driver) => ["clean=", "smudge=", "process=", "required=false"].flatMap((setting) =>
    ["-c", `${driver}.${setting}`]));
  return git(root, args, { overrides });
}

async function localPatch(root, { revision, staged, unstaged, base, commit, range }) {
  if (range) {
    const match = /^([^\s.-].*?)(\.\.\.?)([^\s.-].*)$/.exec(range);
    if (!match) throw new Error("--range expects a Git ref range such as main..HEAD or main...HEAD.");
    let baseCommit, headCommit;
    try {
      [baseCommit, headCommit] = await Promise.all([commitAt(root, match[1]), commitAt(root, match[3])]);
    } catch {
      throw new Error(`Invalid --range "${range}": both sides must resolve to Git commits.`);
    }
    return git(root, ["diff", ...diffOptions, baseCommit + match[2] + headCommit, "--"]);
  }
  const diff = ["diff", ...diffOptions];
  if (revision?.startsWith("-")) throw new Error("A Git revision cannot start with '-'.");
  if (revision?.includes("..")) return git(root, [...diff, revision, "--"]);
  if (commit || revision) {
    const sha = commit ? await commitBySHA(root, commit) : await commitAt(root, revision);
    return git(root, ["show", "--format=", "--root", "--diff-merges=first-parent", ...diffOptions, sha, "--"]);
  }
  if (staged) return git(root, [...diff, "--cached", "--"]);
  if (unstaged) return workingDiff(root, [...diff, "--"]);
  if (base) {
    const [baseCommit, head] = await Promise.all([commitAt(root, base), commitAt(root, "HEAD")]);
    const ancestor = (await git(root, ["merge-base", baseCommit, head])).trim();
    return workingDiff(root, [...diff, ancestor, "--"]);
  }
  const head = await commitAt(root, "HEAD", true);
  if (head) return workingDiff(root, [...diff, head, "--"]);
  // Git recognizes the empty tree for the repository's object format.
  const algorithm = (await git(root, ["rev-parse", "--show-object-format"])).trim();
  const { createHash } = await import("node:crypto");
  const emptyTree = createHash(algorithm).update("tree 0\0").digest("hex");
  return workingDiff(root, [...diff, emptyTree, "--"]);
}

function githubURL(value, repository) {
  if (/^[1-9]\d*$/.test(value) && repository) value = `https://github.com/${repository}/pull/${value}`;
  let url;
  try { url = new URL(value); } catch { /* Report the expected format below. */ }
  const match = /^\/([\w.-]+\/[\w.-]+)\/pull\/([1-9]\d*)(?:\.diff)?\/?$/.exec(url?.pathname ?? "");
  if (url?.origin !== "https://github.com" || url.username || url.password || !match || !repositoryName.test(match[1]))
    throw new Error("Use a GitHub PR URL, or --repo owner/repo --pr NUMBER.");
  if (repository && repository.toLowerCase() !== match[1].toLowerCase())
    throw new Error("--repo and the pull request URL refer to different repositories.");
  return `https://github.com/${match[1]}/pull/${match[2]}.diff`;
}

export async function fetchGitHub(url, request = fetch) {
  const signal = AbortSignal.timeout(15_000);
  try {
    for (let redirects = 0; redirects <= 4; redirects++) {
      const target = new URL(url);
      if (target.protocol !== "https:" || target.port || target.username || target.password ||
          !githubHosts.has(target.hostname))
        throw new Error("GitHub redirected to an unsupported destination.");
      const response = await request(target, { redirect: "manual", signal, headers: { "User-Agent": "patchscope" } });
      if (response.status >= 300 && response.status < 400 && response.headers.has("location")) {
        url = new URL(response.headers.get("location"), target).href;
        await response.body?.cancel();
        continue;
      }
      if (!response.ok) {
        await response.body?.cancel();
        throw new Error(`GitHub returned HTTP ${response.status}. Check public access, rate limits, and patch size.`);
      }
      if (response.headers.get("content-type")?.includes("text/html")) {
        await response.body?.cancel();
        throw new Error("GitHub returned a page instead of a patch. Check that the target is public.");
      }
      if (!response.body) throw new Error("GitHub returned no response body.");
      return await readText(response.body, limits.bytes, "Patch");
    }
  } catch (error) {
    if (signal.aborted) throw new Error("GitHub request timed out after 15 seconds.");
    if (/^Patch exceeds |^GitHub (?:returned |redirected )/.test(error.message)) throw error;
    throw new Error("Could not connect to GitHub.");
  }
  throw new Error("GitHub returned too many redirects.");
}

async function latestPatch(repository) {
  const commits = parseJson(await fetchGitHub(`https://api.github.com/repos/${repository}/commits?per_page=1`));
  const sha = commits?.[0]?.sha;
  if (!/^[0-9a-f]{40}$/.test(sha ?? "")) throw new Error("GitHub returned no default-branch commit.");
  return fetchGitHub(`https://github.com/${repository}/commit/${sha}.diff`);
}

async function pathStatus(path) {
  try {
    return await stat(path);
  } catch (error) {
    if (error.code !== "ENOENT" && error.code !== "ENOTDIR") throw error;
    return null;
  }
}

export async function selectInput({ target, repo, pr, staged, unstaged, base, commit, range, demo }) {
  if (demo) return { kind: "demo", read: async () => (await import("../src/examples.js")).examples.release };
  const localMode = staged || unstaged || base || commit || range;
  const repoPath = repo && resolve(repo);
  const repoStatus = repoPath && await pathStatus(repoPath);
  const remote = repo && !/\/\.{1,2}$/.test(repo) && repositoryName.test(repo) && !repoStatus;
  if (pr !== undefined || remote) {
    if (target || localMode || (repo && !remote))
      throw new Error("GitHub targets cannot be combined with local paths, revisions, or local diff options.");
    const url = pr === undefined ? null : githubURL(pr, repo);
    return { kind: "remote", read: () => url ? fetchGitHub(url) : latestPatch(repo) };
  }
  if (target === "-") {
    if (localMode || repo) throw new Error("Stdin cannot be combined with local diff options or --repo.");
    return { kind: "patch", read: () => readText(process.stdin, limits.bytes, "Patch") };
  }
  const targetPath = target && resolve(target);
  const targetStatus = targetPath && await pathStatus(targetPath);
  if (targetStatus?.isFile()) {
    if (localMode || repo) throw new Error("A patch file cannot be combined with local diff options or --repo.");
    return { kind: "patch", read: () => readTextFile(target, limits.bytes, "Patch") };
  }
  if (targetStatus?.isDirectory() && repo) throw new Error("Specify the repository path only once.");
  if (repoPath && !repoStatus?.isDirectory()) throw new Error("Repository directory not found. Check --repo.");
  if (targetStatus && !targetStatus.isFile() && !targetStatus.isDirectory())
    throw new Error("Use a regular patch file or a Git repository directory.");
  const revision = targetStatus?.isDirectory() ? undefined : target;
  if (revision && localMode) throw new Error("A revision cannot be combined with local diff options.");
  if (revision && /\.(?:diff|patch)$/i.test(revision))
    throw new Error("Patch file not found. Check the path.");
  const directory = repoPath ?? (targetStatus?.isDirectory() ? targetPath : undefined);
  const explicit = directory !== undefined;
  const root = await gitRoot({ cwd: directory ?? process.cwd(), explicit });
  return { kind: "local", root, read: () => localPatch({ cwd: root, explicit }, { revision, staged, unstaged, base, commit, range }) };
}
