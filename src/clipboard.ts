import { spawnSync } from "node:child_process";

export function copyToClipboard(text: string): boolean {
  // Without a UTF-8 locale (GUI launches, cron, some SSH sessions) pbcopy decodes its input as Mac Roman.
  if (process.platform === "darwin") return pipe("pbcopy", [], text, { ...process.env, LC_ALL: "", LC_CTYPE: "UTF-8" });
  if (process.platform === "win32") return pipe("clip", [], windowsText(text));
  return (
    (process.env.WAYLAND_DISPLAY ? pipe("wl-copy", [], text) : false) ||
    pipe("xclip", ["-selection", "clipboard"], text) ||
    pipe("xsel", ["--clipboard", "--input"], text) ||
    pipe("clip.exe", [], windowsText(text))
  );
}

/** clip.exe reads UTF-16LE with a byte-order mark; it decodes anything else with the legacy console code page. */
export function windowsText(text: string): Buffer {
  return Buffer.from(`\ufeff${text}`, "utf16le");
}

function pipe(command: string, args: string[], input: string | Buffer, env = process.env): boolean {
  const result = spawnSync(command, args, { input, env, stdio: ["pipe", "ignore", "ignore"], timeout: 5_000 });
  return !result.error && result.status === 0;
}
