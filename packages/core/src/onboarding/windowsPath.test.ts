import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { savedWindowsPath, takeNewFolders } from "./windowsPath.js";

let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "solum-path-")); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));
/** Stands for PowerShell, which no other system has. */
const powershell = (script: string) => { const path = join(dir, "powershell"); writeFileSync(path, `#!/bin/sh\necho "$@" > "${dir}/asked"\n${script}\n`); chmodSync(path, 0o755); return path; };

it("takes on Windows what an installer has put on the PATH after Solum was started, and the folder of Claude Code", async () => {
  const env: NodeJS.ProcessEnv = { PATH: "C:\\Windows\\system32" }, own = "C:\\Users\\민수\\.local\\bin";
  await takeNewFolders({ platform: "win32", env, own, read: async () => "C:\\Windows\\System32;C:\\Users\\민수\\AppData\\Local\\Programs\\AI" });
  const all = "C:\\Windows\\system32;C:\\Users\\민수\\AppData\\Local\\Programs\\AI;C:\\Users\\민수\\.local\\bin";
  expect(env.PATH).toBe(all);
  // Looked at again, also when Windows says nothing, it stays as it is.
  for (const said of ["C:\\WINDOWS\\system32", ""]) { await takeNewFolders({ platform: "win32", env, own, read: async () => said }); expect(env.PATH).toBe(all); }
});

it("asks nothing and changes nothing on macOS and Linux", async () => {
  const env = { PATH: "/usr/bin" }, read = vi.fn(async () => "C:\\x");
  for (const platform of ["darwin", "linux"] as const) await takeNewFolders({ platform, env, read });
  expect(env.PATH).toBe("/usr/bin"); expect(read).not.toHaveBeenCalled();
});

it("reads an answer in any script, and takes everything else for none", async () => {
  const path = "C:\\Users\\민수\\bin;D:\\ü";
  expect(await savedWindowsPath(undefined, powershell(`printf %s ${Buffer.from(path).toString("base64")}`))).toBe(path);
  const [, script] = /-EncodedCommand (\S+)/.exec(readFileSync(join(dir, "asked"), "utf8"))!;
  expect(Buffer.from(script!, "base64").toString("utf16le")).toContain("'Machine','User'");
  for (const wrong of ["echo 'not base64!'", "echo QUJD; exit 1", "exit 0"]) expect(await savedWindowsPath(undefined, powershell(wrong))).toBe("");
  expect(await savedWindowsPath(undefined, join(dir, "nothing"))).toBe("");
  expect(await savedWindowsPath(AbortSignal.abort(), powershell("echo QUJD"))).toBe("");
});
