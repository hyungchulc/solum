import { expect, it } from "vitest";
import { isWindowsScript, programNames, withNewFolders } from "./commandFiles.js";

it("looks on Windows for a program in every folder before a script in any", () => {
  expect(programNames("codex", "win32", ".COM;.EXE;.BAT;.CMD;.JS")).toEqual([["codex.COM", "codex.EXE"], ["codex.BAT", "codex.CMD", "codex.JS"]]);
  expect(programNames("codex", "win32", "")).toEqual([["codex.EXE"], ["codex.CMD", "codex.BAT"]]);
  for (const platform of ["darwin", "linux"] as const) expect(programNames("codex", platform, ".EXE")).toEqual([["codex"]]);
});

it("knows a script only on Windows", () => {
  expect(["C:\\npm\\codex.CMD", "C:\\npm\\codex.bat", "C:\\bin\\codex.exe", "C:\\npm\\codex.cmd\\codex.exe"].map((path) => isWindowsScript(path, "win32"))).toEqual([true, true, false, false]);
  expect(isWindowsScript("/usr/bin/codex.cmd", "linux")).toBe(false);
});

it("puts only new folders on a drive behind the others, and none twice", () => {
  const path = "C:\\Windows\\system32;C:\\Tools\\";
  expect(withNewFolders(path, ["c:\\tools", "C:/Windows/System32/", '"C:\\Program Files\\AI"', "C:\\Users\\민수\\bin", "c:\\users\\민수\\BIN\\", "D:\\x"])).toBe(`${path};C:\\Program Files\\AI;C:\\Users\\민수\\bin;D:\\x`);
  expect(withNewFolders(path, ["", " ", ".", "bin", "\\bin", "\\\\server\\share", "%NEW%\\bin", "C:\\%NEW%", '"C:\\half'])).toBe(path);
  expect(withNewFolders("", ["C:\\a"])).toBe("C:\\a");
});
