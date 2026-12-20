import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdir, realpath, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, relative, resolve } from "node:path";
import { readTextFile } from "./read-text.mjs";
import { analyzeDiff } from "../src/engine.js";

export async function analyzeCached(patch, config, options, version) {
  const folder = join(process.env.XDG_CACHE_HOME || process.env.LOCALAPPDATA || join(homedir(), ".cache"), "patchscope");
  let safe = false;
  try {
    await mkdir(folder, { recursive: true, mode: 0o700 });
    const dir = await lstat(folder);
    safe = dir.isDirectory() && !relative(resolve(folder), await realpath(folder)) &&
      (process.platform === "win32" || (dir.uid === process.getuid() && !(dir.mode & 0o077)));
  } catch { /* Fall back to uncached analysis. */ }
  if (!safe) return analyzeDiff(patch, config, options);
  const path = join(folder, "report.json");
  const key = createHash("sha256").update(JSON.stringify({ version, config, options })).update("\0").update(patch).digest("hex");
  try {
    const entry = JSON.parse(await readTextFile(path, 8_000_000, "Cache"));
    if (entry.key === key && entry.report?.version === 2 && Array.isArray(entry.report.modules))
      return entry.report;
  } catch { /* A cache miss or read error has no effect on analysis. */ }
  const report = analyzeDiff(patch, config, options);
  const temporary = join(folder, `${randomUUID()}.tmp`);
  try {
    await writeFile(temporary, JSON.stringify({ key, report }), { mode: 0o600, flag: "wx" });
    await rename(temporary, path);
  } catch {
    await rm(temporary, { force: true }).catch(() => {});
  }
  return report;
}
