import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { analyzeDiff, parseDiff, toMarkdown } from "../src/engine.js";

const header = (path, ...mode) => [`diff --git a/${path} b/${path}`, ...mode, "index 0000000..1111111"];
const added = (path, ...rest) => [...header(path, "new file mode 100644"), ...rest].join("\n");
const differ = (path) => `Binary files /dev/null and b/${path} differ`;
const literal = (size) => ["GIT binary patch", `literal ${size}`, "zcmV-0", "", "literal 0", "HcmV?d00001", ""];
const textFile = (path, lines) => added(path, "--- /dev/null", `+++ b/${path}`, `@@ -0,0 +1,${lines.length} @@`, ...lines.map((line) => `+${line}`));
const find = (diff, rule, options) => analyzeDiff(diff, options).findings.filter((finding) => finding.rule === rule);

test("a newly added binary file suggests .gitignore or Git LFS", () => {
  for (const diff of [added("dist/app.zip", differ("dist/app.zip")), added("dist/app.zip", ...literal(1_000_000))]) {
    const [finding, ...rest] = find(diff, "binary");
    assert.deepEqual(rest, []);
    assert.equal(finding.title, "A binary file was added");
    assert.equal(finding.severity, "low");
    assert.equal(finding.path, "dist/app.zip");
    assert.match(finding.action, /\.gitignore.*Git LFS/);
  }
});

test("the size in a binary patch raises an added file above 1 MB to medium", () => {
  const diff = added("media/intro.mp4", ...literal(1_000_001));
  const [finding] = find(diff, "binary");
  assert.equal(finding.title, "A binary file larger than 1 MB was added");
  assert.equal(finding.severity, "medium");
  assert.deepEqual(find(diff, "large-file"), []);
  assert.ok(toMarkdown(analyzeDiff(diff)).includes("Git LFS"));
  assert.equal(find(diff, "binary", { rules: { binary: "high" } })[0].severity, "high");
  assert.deepEqual(find(diff, "binary", { rules: { binary: "off" } }), []);
});

test("changed, renamed and deleted binary files keep the general review prompt", () => {
  for (const diff of [
    [...header("logo.png"), "Binary files a/logo.png and b/logo.png differ"],
    [...header("logo.png"), ...literal(2_000_000)],
    [...header("logo.png", "deleted file mode 100644"), "Binary files a/logo.png and /dev/null differ"],
    ["diff --git a/old.png b/new.png", "similarity index 90%", "rename from old.png", "rename to new.png", "Binary files a/old.png and b/new.png differ"],
  ]) {
    const [finding, ...rest] = find(diff.join("\n"), "binary");
    assert.deepEqual(rest, []);
    assert.equal(finding.title, "Binary content needs a separate review");
    assert.equal(finding.severity, "low");
  }
});

test("an added text file above 1 MB is a large file, measured in bytes", () => {
  const oversized = textFile("data/dump.json", Array(20).fill("é".repeat(25_000)));
  const [finding, ...rest] = find(oversized, "large-file");
  assert.deepEqual(rest, []);
  assert.equal(finding.title, "A file larger than 1 MB was added");
  assert.equal(finding.severity, "medium");
  assert.match(finding.action, /\.gitignore.*Git LFS/);
  assert.deepEqual(find(oversized, "binary"), []);

  assert.deepEqual(find(textFile("data/small.json", Array(20).fill("e".repeat(25_000))), "large-file"), []);
  const atLimit = textFile("data/limit.txt", [...Array(19).fill("x".repeat(49_999)), "x".repeat(50_000)]);
  assert.deepEqual(find(atLimit + "\n\\ No newline at end of file", "large-file"), []);
  assert.equal(find(atLimit, "large-file").length, 1);
  assert.equal(find(textFile("src/long.js", Array(400).fill("a();")), "large-file")[0].title, "Large change in one file");
  const changed = oversized.replace("new file mode 100644\n", "").replace("--- /dev/null", "--- a/data/dump.json");
  assert.deepEqual(find(changed, "large-file"), []);
});

test("binary size tracking stays internal to the public diff parser", () => {
  const parsed = parseDiff(added("big.bin", ...literal(1_200_000)));
  assert.deepEqual(Object.keys(parsed).sort(), ["files", "incomplete", "warnings"]);
  assert.equal(parsed.files[0].binary, true);
});

test("the sizes come from a real git diff --binary", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "patchscope-assets-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", args, { cwd: directory, encoding: "utf8" });
  git("init", "-q");
  await writeFile(join(directory, "big.bin"), Buffer.alloc(1_200_000));
  await writeFile(join(directory, "small.bin"), Buffer.alloc(1_000));
  git("add", ".");
  const severities = (diff) => Object.fromEntries(find(diff, "binary").map(({ path, severity }) => [path, severity]));
  assert.deepEqual(severities(git("diff", "--cached", "--binary")), { "big.bin": "medium", "small.bin": "low" });
  assert.deepEqual(severities(git("diff", "--cached")), { "big.bin": "low", "small.bin": "low" });
});
