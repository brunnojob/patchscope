import { spawnSync } from "node:child_process";
import { posix, win32 } from "node:path";

const x11 = [["xclip", ["-selection", "clipboard"]], ["xsel", ["--clipboard", "--input"]]];

function clipboardCommands(platform, wayland, env) {
  if (platform === "darwin") return [["/usr/bin/pbcopy", []]];
  if (platform === "win32") {
    const root = env.SystemRoot ?? env.SYSTEMROOT;
    return root && win32.isAbsolute(root) ? [[win32.join(root, "System32", "clip.exe"), []]] : [];
  }
  return wayland ? [["wl-copy", []], ...x11] : [...x11, ["wl-copy", []]];
}

// Tries each native clipboard command once. Returns false when none of them works.
export function copyText(text, { platform = process.platform, env = process.env, wayland = Boolean(env.WAYLAND_DISPLAY), run = spawnSync } = {}) {
  if (platform !== "win32" && platform !== "darwin") {
    // A repository-relative PATH entry must not select a clipboard helper.
    const path = (env.PATH ?? "/usr/bin:/bin").split(":").filter(posix.isAbsolute).join(":");
    if (!path) return false;
    env = { ...env, PATH: path };
  }
  // clip.exe reads UTF-16 with a byte order mark; other bytes use the console code page.
  const input = platform === "win32" ? Buffer.from("\uFEFF" + text, "utf16le") : Buffer.from(text, "utf8");
  return clipboardCommands(platform, wayland, env).some(([command, args]) => {
    const result = run(command, args, { env, input, stdio: ["pipe", "ignore", "ignore"], timeout: 3000, windowsHide: true });
    return !result.error && result.status === 0;
  });
}
