import { randomUUID } from "node:crypto";
import { lstat, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { gitHooks } from "./cli-input.mjs";
import { terminalText } from "./cli-report.mjs";

const command = "scan --staged --fail-on high";
const marker = "# Installed by `patchscope hook install`. Installing again replaces this file.";

const shellPath = (path) =>
  `'${(process.platform === "win32" ? path.replaceAll("\\", "/") : path).replaceAll("'", "'\\''")}'`;

// Recording this CLI keeps commits offline and works for npx, where patchscope
// is not on the PATH. The PATH is the fallback once Node.js or the CLI moves.
const hookScript = () => `#!/bin/sh
${marker}
node=${shellPath(process.execPath)}
cli=${shellPath(fileURLToPath(new URL("../bin/patchscope.js", import.meta.url)))}
[ -x "$node" ] || node=node
if [ -f "$cli" ]; then
  exec "$node" "$cli" ${command}
elif command -v patchscope >/dev/null 2>&1; then
  exec patchscope ${command}
fi
echo 'PatchScope: CLI not found. Run "patchscope hook install" again, or remove this hook.' >&2
exit 1
`;

async function currentHook(path) {
  try {
    if (!(await lstat(path)).isFile()) return "other";
  } catch (error) {
    if (error.code === "ENOENT") return "none";
    throw error;
  }
  return (await readFile(path, "utf8")).split(/\r?\n/, 2)[1] === marker ? "patchscope" : "other";
}

export async function installHook(root, { force = false } = {}) {
  const { directory, configured } = await gitHooks(root);
  if (configured)
    throw new Error(`Git runs hooks from core.hooksPath (${configured}). Add "patchscope ${command}" to the pre-commit hook there.`);
  const path = join(directory, "pre-commit");
  const current = await currentHook(path);
  if (current === "other" && !force)
    throw new Error(`Kept the existing hook at ${path}. Pass --force to replace it.`);
  await mkdir(dirname(path), { recursive: true });
  // Renaming replaces a symlink itself instead of writing to its target.
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, hookScript(), { flag: "wx", mode: 0o755 });
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
  console.log(`${current === "none" ? "Created" : "Replaced"} ${terminalText(path)}`);
}

export async function uninstallHook(root) {
  const path = join((await gitHooks(root)).directory, "pre-commit");
  const current = await currentHook(path);
  if (current === "other") throw new Error(`Kept ${path}. It was not installed by PatchScope.`);
  if (current === "patchscope") await rm(path);
  console.log(current === "none" ? `No hook found at ${terminalText(path)}` : `Removed ${terminalText(path)}`);
}
