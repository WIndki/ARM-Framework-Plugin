import { spawn } from "node:child_process";
import { once } from "node:events";

export async function openBrowser(url: string): Promise<void> {
  const command =
    process.platform === "win32"
      ? (process.env.ComSpec ?? process.env.COMSPEC ?? "cmd.exe")
      : process.platform === "darwin"
        ? "open"
        : "xdg-open";
  const args = process.platform === "win32" ? ["/c", "start", "", url] : [url];
  const child = spawn(command, args, {
    detached: true,
    stdio: "ignore",
    windowsHide: true,
  });
  await once(child, "spawn");
  child.unref();
}
