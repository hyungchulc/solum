import { spawn } from "node:child_process";
import { once } from "node:events";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ConfigError, readConfig, replaceConfig } from "./extensions/configFile.js";
import { MemoryForestAdapter } from "./memory/memoryForest.js";
import { replaceFile, replaceFileSync } from "./replaceFile.js";
import { findPowerShell, powerShellEnvironment } from "./security/windowsCredentialManager.js";
import { textOf } from "./texts.js";

/** So often in a row the system refuses to put a file there, or only the one `at`. */
const system = vi.hoisted(() => ({ refuses: 0, code: "EPERM", tries: 0, at: "" }));
vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  return { ...fs, renameSync: (from: string, to: string) => { refuse(to); fs.renameSync(from, to); } };
});
vi.mock("node:fs/promises", async (original) => {
  const fs = await original<typeof import("node:fs/promises")>();
  return { ...fs, rename: async (from: string, to: string) => { refuse(to); await fs.rename(from, to); } };
});
function refuse(to: string) {
  if (system.at && to !== system.at) return;
  system.tries++;
  if (system.refuses-- > 0) throw Object.assign(new Error(`${system.code}: operation not permitted`), { code: system.code });
}

let dir: string, from: string, to: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "solum-replace-")); from = join(dir, "new"); to = join(dir, "page.md");
  writeFileSync(from, "new"); writeFileSync(to, "old");
  Object.assign(system, { refuses: 0, code: "EPERM", tries: 0, at: "" });
});
afterEach(() => { system.refuses = 0; rmSync(dir, { recursive: true, force: true, maxRetries: 10 }); });

const OPEN = "Another program has {file} open, so Solum could not finish this. Close it there, and try again.";
const WAYS = [
  ["replaceFile", async (platform: NodeJS.Platform, patience?: number) => replaceFile(from, to, { platform, patience })],
  ["replaceFileSync", async (platform: NodeJS.Platform, patience?: number) => replaceFileSync(from, to, { platform, patience })],
] as const;

describe.each(WAYS)("%s", (_, replace) => {
  it.each(["EPERM", "EBUSY", "EACCES"])("tries again on Windows after %s", async (code) => {
    Object.assign(system, { refuses: 3, code });
    await replace("win32");
    expect([readFileSync(to, "utf8"), existsSync(from), system.tries]).toEqual(["new", false, 4]);
  });

  it("gives up after a while, says which file another program has open, and changes nothing", async () => {
    system.refuses = Infinity;
    const began = performance.now(), error = await replace("win32", 150).catch((error: unknown) => error);
    expect(performance.now() - began).toBeLessThan(5_000);
    expect(textOf(error)).toEqual({ key: OPEN, params: { file: to } });
    expect(error).toMatchObject({ code: "EPERM", cause: { code: "EPERM" } });
    expect([readFileSync(to, "utf8"), readFileSync(from, "utf8"), system.tries > 2]).toEqual(["old", "new", true]);
  });

  it("blames no other program for what is something else", async () => {
    const plain = async () => {
      Object.assign(system, { refuses: 1, tries: 0 });
      const error = await replace("win32").catch((error: unknown) => error);
      expect([textOf(error), (error as NodeJS.ErrnoException).code, system.tries]).toEqual([undefined, system.code, 1]);
    };
    system.code = "ENOSPC"; await plain();
    system.code = "EPERM"; chmodSync(to, 0o444); await plain();
    chmodSync(to, 0o644); rmSync(to); mkdirSync(to); await plain();
    rmSync(to, { recursive: true }); rmSync(from); await plain();
  });

  it.each(["darwin", "linux"] as const)("is only a rename on %s", async (platform) => {
    system.refuses = 1;
    const error = await replace(platform).catch((error: unknown) => error);
    expect([textOf(error), (error as NodeJS.ErrnoException).code, system.tries]).toEqual([undefined, "EPERM", 1]);
    await replace(platform);
    expect([readFileSync(to, "utf8"), system.tries]).toEqual(["new", 2]);
  });
});

/** A page of a memory, and a change of it. */
async function planPage() {
  const forest = new MemoryForestAdapter(join(dir, "forest")), page = join(dir, "forest/04-stm/plan.md");
  await forest.init();
  const propose = async (content: string) => forest.proposeWrite({ path: "04-stm/plan.md", layer: "stm", content, mode: "replace", provenance: "user_direct", baseRevision: (await forest.status()).currentRevision, authorModel: "test-model", evidenceRefs: [] });
  await propose("# Old\n");
  return { page, propose };
}

it("leaves a page alone that could not be saved, instead of writing the same text once more", async () => {
  const { page, propose } = await planPage();
  Object.assign(system, { refuses: Infinity, code: "ENOSPC", tries: 0, at: page });
  await expect(propose("# New\n")).rejects.toMatchObject({ code: "ENOSPC" });
  expect([readFileSync(page, "utf8"), system.tries, readdirSync(join(dir, "forest/04-stm"))]).toEqual(["# Old\n", 1, ["plan.md"]]);
});

/** Another program that has the file open and lets others read and write it, but not take it away, as most programs do. */
async function openElsewhere(path: string) {
  const tool = findPowerShell()!, script = "$f=[System.IO.File]::Open($env:SOLUM_HELD,'Open','Read','ReadWrite');[Console]::Out.WriteLine('open');[void][Console]::In.ReadLine();$f.Close()";
  const child = spawn(tool, ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", script], { env: { ...powerShellEnvironment(tool), SOLUM_HELD: path }, stdio: ["pipe", "pipe", "inherit"], windowsHide: true });
  const ended = once(child, "exit");
  await once(child.stdout, "data");
  return { close: () => { child.stdin.end("\n"); }, ended };
}

describe.runIf(process.platform === "win32")("while another program of Windows has the file open", () => {
  it("waits until that is done, without a half of anything", async () => {
    const other = await openElsewhere(to);
    try {
      expect(() => replaceFileSync(from, to, { patience: 0 })).toThrow(OPEN.replace("{file}", to));
      expect(readFileSync(to, "utf8")).toBe("old");
      const done = replaceFile(from, to, { patience: 20_000 });
      setTimeout(other.close, 300);
      await done;
    } finally { other.close(); await other.ended; }
    expect([readFileSync(to, "utf8"), readdirSync(dir)]).toEqual(["new", ["page.md"]]);
  });

  it("says so for a file with settings and for a page, and leaves both as they were with nothing beside them", async () => {
    rmSync(from);
    const { page, propose } = await planPage();
    const config = readConfig(to), others = [await openElsewhere(to), await openElsewhere(page)];
    try {
      const began = performance.now();
      expect(() => replaceConfig(config, "new")).toThrow(ConfigError);
      expect(performance.now() - began).toBeLessThan(2_000);
      expect(() => replaceConfig(config, "new")).toThrow(OPEN.replace("{file}", config.real));
      expect(textOf(await propose("# New\n").catch((error: unknown) => error))?.key).toBe(OPEN);
    } finally { for (const { close } of others) close(); await Promise.all(others.map(({ ended }) => ended)); }
    expect([readFileSync(to, "utf8"), readFileSync(page, "utf8")]).toEqual(["old", "# Old\n"]);
    expect([readdirSync(dir).sort(), readdirSync(join(dir, "forest/04-stm"))]).toEqual([["forest", "page.md"], ["plan.md"]]);
    replaceConfig(config, "new"); await propose("# New\n");
    expect([readFileSync(to, "utf8"), readFileSync(page, "utf8")]).toEqual(["new", "# New\n"]);
  });
});
