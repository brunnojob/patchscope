import { test } from "node:test";
import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

test("watch ignores changes behind a directory link created after startup", { timeout: 10_000 }, async (t) => {
  const scratch = await mkdtemp(join(tmpdir(), "patchscope-watch-"));
  const root = join(scratch, "repo");
  const outside = join(scratch, "other");
  await mkdir(root);
  await mkdir(join(outside, "nested"), { recursive: true });
  const watcher = new URL("../scripts/cli-watch.mjs", import.meta.url).href;
  const source = `import { watchRepository } from ${JSON.stringify(watcher)};
    watchRepository(process.argv[1], () => process.send("review"));`;
  const child = fork("--eval", [source, root], { execArgv: ["--input-type=module"], silent: true });
  const closed = once(child, "close");
  t.after(async () => {
    child.kill();
    await closed;
    await rm(scratch, { recursive: true, force: true });
  });
  await once(child, "message");
  const created = once(child, "message");
  await symlink(outside, join(root, "linked"), "junction");
  await created;
  let reviewed = false;
  child.on("message", () => { reviewed = true; });
  await writeFile(join(outside, "nested", "note.txt"), "outside");
  await delay(800);
  assert.equal(reviewed, false);
});
