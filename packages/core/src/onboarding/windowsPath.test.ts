import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { runnable } from "../../../../scripts/testing/stand-in.mjs";
import { savedWindowsPath, takeNewFolders } from "./windowsPath.js";

let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "solum-path-")); });
afterEach(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10 }));
/** Stands for PowerShell, which no other system has. */
const powershell = (said: string, code = 0) => runnable(join(dir, "powershell"), `#!${process.execPath}\nrequire("node:fs").writeFileSync(${JSON.stringify(join(dir, "asked"))}, process.argv.slice(2).join(" ")); process.stdout.write(${JSON.stringify(said)}); process.exitCode = ${code};\n`);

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
  expect(await savedWindowsPath(undefined, powershell(Buffer.from(path).toString("base64")))).toBe(path);
  const [, script] = /-EncodedCommand (\S+)/.exec(readFileSync(join(dir, "asked"), "utf8"))!;
  expect(Buffer.from(script!, "base64").toString("utf16le")).toContain("'Machine','User'");
  for (const [said, code] of [["not base64!\n", 0], ["QUJD\n", 1], ["", 0]] as const) expect(await savedWindowsPath(undefined, powershell(said, code))).toBe("");
  expect(await savedWindowsPath(undefined, join(dir, "nothing"))).toBe("");
  expect(await savedWindowsPath(AbortSignal.abort(), powershell("QUJD"))).toBe("");
});

it.runIf(process.platform === "win32")("reads what Windows itself says, with the folder of the system in it and nothing between two %", async () => {
  const saved = await savedWindowsPath(), env: NodeJS.ProcessEnv = { PATH: "C:\\only" };
  expect(saved.toLowerCase().split(";")).toContain(`${process.env.SystemRoot}\\System32`.toLowerCase()); expect(saved).not.toContain("%");
  await takeNewFolders({ env });
  expect(env.PATH).toMatch(/^C:\\only;/); expect(env.PATH!.toLowerCase()).toContain("\\system32;"); expect(env.PATH!.endsWith("\\.local\\bin")).toBe(true);
});
