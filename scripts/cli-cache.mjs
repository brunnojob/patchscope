import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { analyzeDiff } from "../src/engine.js";

export async function analyzeCached(patch, config, options, version) {
  const folder = join(process.env.XDG_CACHE_HOME || process.env.LOCALAPPDATA || join(homedir(), ".cache"), "patchscope");
  const path = join(folder, "report.json");
  const key = createHash("sha256").update(JSON.stringify({ version, config, options })).update("\0").update(patch).digest("hex");
  try {
    const entry = JSON.parse(await readFile(path, "utf8"));
    if (entry.key === key && entry.report?.version === 1 && Array.isArray(entry.report.modules))
      return entry.report;
  } catch { /* A cache miss or read error has no effect on analysis. */ }
  const report = analyzeDiff(patch, config, options);
  const temporary = join(folder, `${randomUUID()}.tmp`);
  try {
    await mkdir(folder, { recursive: true, mode: 0o700 });
    await writeFile(temporary, JSON.stringify({ key, report }), { mode: 0o600, flag: "wx" });
    await rename(temporary, path);
  } catch {
    await rm(temporary, { force: true }).catch(() => {});
  }
  return report;
}
