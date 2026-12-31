import { execFile } from "node:child_process";
import { win32 } from "node:path";
import { withNewFolders } from "../models/commandFiles.js";
import { findPowerShell, powerShellEnvironment } from "../security/windowsCredentialManager.js";
import { programFolder } from "./install.js";

/**
 * Says the PATH that a terminal opened now would have. It is asked of Windows' own PowerShell, which also puts in what stands between
 * two %, and answers in base64, because a folder can have the user's name in any script. Nothing in it comes from outside.
 */
const SCRIPT = "$ErrorActionPreference='Stop';$p=('Machine','User'|ForEach-Object{[Environment]::GetEnvironmentVariable('Path',$_)}) -join ';';[Console]::Out.Write([Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($p)))";
const READ_MS = 10_000;

/** Empty when Windows does not say it. */
export function savedWindowsPath(signal?: AbortSignal, powershell = findPowerShell()): Promise<string> {
  return new Promise((resolve) => {
    if (!powershell || signal?.aborted) return resolve("");
    execFile(powershell, ["-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(SCRIPT, "utf16le").toString("base64")], { env: powerShellEnvironment(powershell), timeout: READ_MS, windowsHide: true, signal },
      (error, stdout) => resolve(error || !/^[A-Za-z0-9+/]*={0,2}$/.test(stdout.trim()) ? "" : Buffer.from(stdout.trim(), "base64").toString("utf8")));
  });
}

/**
 * On Windows a program keeps the PATH that it was started with, so an AI that was installed by hand after that is not found. Setup
 * calls this whenever it looks, and what is new is put at the end, for the chat as well. The folder of Claude Code is always looked at,
 * because its installer only says that it has to be on the PATH. macOS and Linux keep theirs.
 */
export async function takeNewFolders({ platform = process.platform, env = process.env, own = programFolder(), read = savedWindowsPath, signal }: {
  platform?: NodeJS.Platform; env?: NodeJS.ProcessEnv; own?: string; read?: (signal?: AbortSignal) => Promise<string>; signal?: AbortSignal;
} = {}): Promise<void> {
  if (platform !== "win32") return;
  const saved = await read(signal), path = env.PATH ?? "", next = withNewFolders(path, [...saved.split(win32.delimiter), own]);
  if (next !== path) env.PATH = next;
}
