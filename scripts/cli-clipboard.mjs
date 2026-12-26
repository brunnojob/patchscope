import { spawnSync } from "node:child_process";

const x11 = [["xclip", ["-selection", "clipboard"]], ["xsel", ["--clipboard", "--input"]]];

function clipboardCommands(platform, wayland) {
  if (platform === "darwin") return [["pbcopy", []]];
  if (platform === "win32") return [["clip.exe", []]];
  return wayland ? [["wl-copy", []], ...x11] : [...x11, ["wl-copy", []]];
}

// Tries each native clipboard command once. Returns false when none of them works.
export function copyText(text, { platform = process.platform, wayland = Boolean(process.env.WAYLAND_DISPLAY), run = spawnSync } = {}) {
  // clip.exe reads UTF-16 with a byte order mark; other bytes use the console code page.
  const input = platform === "win32" ? Buffer.from("\uFEFF" + text, "utf16le") : Buffer.from(text, "utf8");
  return clipboardCommands(platform, wayland).some(([command, args]) => {
    const result = run(command, args, { input, stdio: ["pipe", "ignore", "ignore"], timeout: 3000, windowsHide: true });
    return !result.error && result.status === 0;
  });
}
