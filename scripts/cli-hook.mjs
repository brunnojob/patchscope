import { randomUUID } from "node:crypto";
import { link, lstat, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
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
  let info;
  try {
    info = await lstat(path);
  } catch (error) {
    if (error.code === "ENOENT") return { kind: "none" };
    throw error;
  }
  if (!info.isFile() || info.size > 65_536) return { info, kind: "other" };
  const [shebang, comment] = (await readFile(path, "utf8")).split(/\r?\n/, 2);
  return { info, kind: shebang === "#!/bin/sh" && comment === marker ? "patchscope" : "other" };
}

async function verifyDirectory(directory) {
  const info = await lstat(directory).catch((error) => {
    if (error.code !== "ENOENT") throw error;
  });
  if (info && !info.isDirectory()) throw new Error("The Git hooks directory must be a regular directory.");
}

function sameHook(old, current) {
  return old.kind === current.kind &&
    old.info?.dev === current.info?.dev && old.info?.ino === current.info?.ino &&
    old.info?.size === current.info?.size && old.info?.mtimeMs === current.info?.mtimeMs;
}

export async function installHook(root, { force = false } = {}) {
  const { directory, configured } = await gitHooks(root);
  if (configured)
    throw new Error(`Git uses core.hooksPath for its pre-commit hook (${configured}). Add "patchscope ${command}" to the pre-commit hook there.`);
  await verifyDirectory(directory);
  const path = join(directory, "pre-commit");
  const current = await currentHook(path);
  if (current.kind === "other" && !force)
    throw new Error(`Kept the existing hook at ${path}. Pass --force to replace it.`);
  await mkdir(dirname(path), { recursive: true });
  // Renaming replaces a symlink itself instead of writing to its target.
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, hookScript(), { flag: "wx", mode: 0o755 });
    if (current.kind === "none") {
      try {
        await link(temporary, path);
      } catch (error) {
        if (error.code !== "EEXIST") throw error;
        throw new Error("The pre-commit hook appeared during installation. Try again.");
      }
    } else {
      if (!sameHook(current, await currentHook(path))) throw new Error("The pre-commit hook changed during installation. Try again.");
      await rename(temporary, path);
    }
  } finally {
    await rm(temporary, { force: true });
  }
  console.log(`${current.kind === "none" ? "Created" : "Replaced"} ${terminalText(path)}`);
}

export async function uninstallHook(root) {
  const { directory } = await gitHooks(root);
  await verifyDirectory(directory);
  const path = join(directory, "pre-commit");
  const current = await currentHook(path);
  if (current.kind === "other") throw new Error(`Kept ${path}. It was not installed by PatchScope.`);
  if (current.kind === "patchscope") {
    if (!sameHook(current, await currentHook(path))) throw new Error("The pre-commit hook changed during uninstall. Try again.");
    await rm(path);
  }
  console.log(current.kind === "none" ? `No hook found at ${terminalText(path)}` : `Removed ${terminalText(path)}`);
}
