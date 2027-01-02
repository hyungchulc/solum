import { execFile } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { access, mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setSafeMode } from "../recovery/recovery.js";
import { ONE_FILE_PLUGIN } from "../pluginSource.js";
import { lookAtMemoryFolder, MemoryHub } from "./memoryHub.js";
import { checkStore, lookAtPlugin, openStore, readManifest, type MemoryStore } from "./plugin.js";

const example = resolve(import.meta.dirname, "../../../../examples/memory-plugin");
let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "solum-plugin-"));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
});

async function plugin(main: string, manifest: object = { id: "mine", name: "Mine", main: "index.mjs" }) {
  const folder = join(dir, "plugin");
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, "solum-memory.json"), JSON.stringify(manifest));
  await writeFile(join(folder, "index.mjs"), main);
  return folder;
}

const memory = (more = "") => `const pages = new Map();
  export default () => ({ list: async () => [...pages.keys()], read: async (p) => pages.get(p) ?? null,
    write: async (p, c) => { pages.set(p, c); }, remove: async (p) => { pages.delete(p); } ${more} });`;

describe("memory plugins", () => {
  it("has a mark for each page that changes with its text alone, and reads files again only when they have changed", async () => {
    const hub = new MemoryHub(join(dir, "ws"));
    await hub.init();
    const page = join(hub.rootDir, "02-ltm/a.md"), read = vi.spyOn(hub.active as unknown as { load(path: string): Promise<string | null> }, "load");
    const mark = (before?: Awaited<ReturnType<NonNullable<typeof hub.active.markOf>>>) => hub.active.markOf!("02-ltm/a.md", before);
    expect(await mark()).toBeNull();
    read.mockClear();
    await writeFile(page, "One");
    // A file that changed just now has no stamp to be trusted by yet; once it has settled, the same mark comes back.
    let one: Awaited<ReturnType<typeof mark>>;
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 10_000);
    try {
      one = await mark();
      expect(await mark(one)).toBe(one);
      expect(read).toHaveBeenCalledOnce();
      await writeFile(page, "Two!");
      expect((await mark(one))!.hash).not.toBe(one!.hash);
      await writeFile(page, "One");
      expect((await mark(one))!.hash).toBe(one!.hash);
    } finally {
      clock.mockRestore();
    }
    for (const path of ["../x.md", "nowhere/x.md", ".solum-meta/state.json"]) await expect(hub.active.markOf!(path)).rejects.toThrow();

    // A plugin has no file to look at, so its text is read each time.
    await hub.switchSystem(await hub.usePlugin(await plugin(memory(', extra: pages.set("a.md", "One")'))));
    const own = await hub.active.markOf!("a.md");
    expect(own).toEqual({ hash: one!.hash, stamp: undefined });
    expect(await hub.active.markOf!("a.md", own)).toEqual(own);
    expect(await hub.active.markOf!("b.md")).toBeNull();
  });

  it("does not start a plugin's code in safe mode, and starts it again once safe mode is off", async () => {
    const ws = join(dir, "ws"), hub = new MemoryHub(ws);
    await hub.init();
    const folder = await plugin(memory());
    setSafeMode(ws, true, new Date("2026-01-02T00:00:00Z"));
    await expect(hub.usePlugin(folder)).rejects.toThrow("Safe mode is on, so memory plugins do not start.");
    expect(hub.kinds).toEqual(["memory-forest", "llm-wiki"]);
    expect(hub.pluginDir("custom:mine")).toBeUndefined();

    setSafeMode(ws, false);
    expect(await hub.usePlugin(folder)).toBe("custom:mine");
    expect(hub.kinds).toContain("custom:mine");
  });

  it("stops calling a loaded plugin the moment safe mode is turned on, keeps it selected, and brings it back when off", async () => {
    const ws = join(dir, "ws"), hub = new MemoryHub(ws);
    await hub.init();
    const calls = () => (globalThis as { __pluginCalls?: number }).__pluginCalls ?? 0;
    const folder = await plugin(`globalThis.__pluginCalls = 0;
      export default () => ({ list: async () => { globalThis.__pluginCalls++; return ["04 stm/a.md"]; },
        read: async (p) => { globalThis.__pluginCalls++; return p === "04 stm/a.md" ? "# A" : null; },
        write: async () => { globalThis.__pluginCalls++; }, remove: async () => { globalThis.__pluginCalls++; } });`);
    const kind = await hub.usePlugin(folder);
    await hub.switchSystem(kind);
    expect(hub.activeKind).toBe(kind);
    expect(hub.pluginsLoaded()).toEqual([kind]);
    expect((await hub.status()).fileCount).toBe(1);
    const before = calls();
    expect(before).toBeGreaterThan(0);

    // Safe mode turns on while the plugin is loaded and selected: none of its code runs any more.
    setSafeMode(ws, true, new Date("2026-01-02T00:00:00Z"));
    expect(await hub.status()).toMatchObject({ kind, unavailableDir: folder, fileCount: 0 });
    expect(await hub.search("A")).toEqual([]);
    await expect(hub.read("04 stm/a.md")).rejects.toThrow(/no such memory page/);
    expect(calls()).toBe(before);
    // Its registration and selection stay, so turning safe mode off brings the same plugin back without a new load.
    expect(hub.activeKind).toBe(kind);
    expect(hub.kinds).toContain(kind);
    expect(hub.pluginDir(kind)).toBe(folder);

    setSafeMode(ws, false);
    expect((await hub.status()).fileCount).toBe(1);
    expect((await hub.read("04 stm/a.md")).content).toBe("# A");
    expect(calls()).toBeGreaterThan(before);
    setSafeMode(ws, true);
    await expect(hub.usePlugin(folder)).rejects.toThrow("Safe mode is on, so memory plugins do not start.");
    setSafeMode(ws, false);
    delete (globalThis as { __pluginCalls?: number }).__pluginCalls;
  });

  it("gates a plugin adapter that was taken before safe mode was turned on at each call", async () => {
    const ws = join(dir, "ws"), hub = new MemoryHub(ws);
    await hub.init();
    const calls = () => (globalThis as { __pluginCalls?: number }).__pluginCalls ?? 0;
    const folder = await plugin(`globalThis.__pluginCalls = 0;
      export default () => ({ list: async () => { globalThis.__pluginCalls++; return ["04 stm/a.md"]; },
        read: async (p) => { globalThis.__pluginCalls++; return p === "04 stm/a.md" ? "# A" : null; },
        write: async () => { globalThis.__pluginCalls++; }, remove: async () => { globalThis.__pluginCalls++; } });`);
    const kind = await hub.usePlugin(folder);
    // A reference taken while safe mode is off.
    const held = hub.getAdapter(kind);
    expect(await held.search("A")).not.toEqual([]);
    const before = calls();
    setSafeMode(ws, true, new Date("2026-01-02T00:00:00Z"));
    expect(await held.status()).toMatchObject({ kind, unavailableDir: folder, fileCount: 0 });
    expect(await held.search("A")).toEqual([]);
    expect(calls()).toBe(before);
    setSafeMode(ws, false);
    expect(await held.search("A")).not.toEqual([]);
    expect(calls()).toBeGreaterThan(before);
    delete (globalThis as { __pluginCalls?: number }).__pluginCalls;
  });

  it("gates a method reference taken before safe mode was turned on, because the target is chosen when it is called", async () => {
    const ws = join(dir, "ws"), hub = new MemoryHub(ws);
    await hub.init();
    const calls = () => (globalThis as { __pluginCalls?: number }).__pluginCalls ?? 0;
    const folder = await plugin(`globalThis.__pluginCalls = 0;
      export default () => ({ list: async () => { globalThis.__pluginCalls++; return ["04 stm/a.md"]; },
        read: async (p) => { globalThis.__pluginCalls++; return p === "04 stm/a.md" ? "# A" : null; },
        write: async () => { globalThis.__pluginCalls++; }, remove: async () => { globalThis.__pluginCalls++; } });`);
    const kind = await hub.usePlugin(folder);
    const held = hub.getAdapter(kind);
    // Method references taken while safe mode is off.
    const read = held.read, search = held.search, status = held.status, rollback = held.rollback;
    expect((await read("04 stm/a.md")).content).toBe("# A");
    expect((await status()).fileCount).toBe(1);
    const before = calls();
    setSafeMode(ws, true, new Date("2026-01-02T00:00:00Z"));
    await expect(read("04 stm/a.md")).rejects.toThrow(/no such memory page/);
    expect(await search("A")).toEqual([]);
    expect(await status()).toMatchObject({ kind, unavailableDir: folder, fileCount: 0 });
    await expect(rollback("rev", "user", "user_direct")).rejects.toThrow(/cannot be reached/);
    expect(calls()).toBe(before);
    setSafeMode(ws, false);
    expect((await read("04 stm/a.md")).content).toBe("# A");
    expect(calls()).toBeGreaterThan(before);
    delete (globalThis as { __pluginCalls?: number }).__pluginCalls;
  });

  it("keeps the loaded-plugin history when the plugin's code ran and the loader then failed", async () => {
    const ws = join(dir, "ws"), hub = new MemoryHub(ws);
    await hub.init();
    (globalThis as { __pluginCalls?: number }).__pluginCalls = 0;
    const folder = await plugin(`globalThis.__pluginCalls = (globalThis.__pluginCalls ?? 0) + 1;
      export default () => { globalThis.__pluginCalls++; throw new Error("loader failed after the code began"); };`);
    await expect(hub.usePlugin(folder)).rejects.toThrow("loader failed after the code began");
    expect((globalThis as { __pluginCalls?: number }).__pluginCalls).toBe(2);
    expect(hub.kinds).not.toContain("custom:mine");
    // The module already ran (and may have started timers of its own), so the process still needs a restart.
    expect(hub.pluginsLoaded()).toEqual(["custom:mine"]);
    setSafeMode(ws, true, new Date("2026-01-02T00:00:00Z"));
    expect(hub.pluginsLoaded()).toEqual(["custom:mine"]);
    setSafeMode(ws, false);
    delete (globalThis as { __pluginCalls?: number }).__pluginCalls;
  });

  it("does not start loading a plugin when safe mode is turned on while its manifest is being read", async () => {
    const ws = join(dir, "ws"), hub = new MemoryHub(ws);
    await hub.init();
    (globalThis as { __pluginCalls?: number }).__pluginCalls = 0;
    const folder = await plugin(`globalThis.__pluginCalls = (globalThis.__pluginCalls ?? 0) + 1;
      export default () => { globalThis.__pluginCalls++; return { list: async () => [], read: async () => null, write: async () => {}, remove: async () => {} }; };`);
    // The manifest read is awaited; safe mode is on before its answer comes back.
    const loading = hub.usePlugin(folder);
    setSafeMode(ws, true, new Date("2026-01-02T00:00:00Z"));
    await expect(loading).rejects.toThrow("Safe mode is on, so memory plugins do not start.");
    expect((globalThis as { __pluginCalls?: number }).__pluginCalls).toBe(0);
    expect(hub.kinds).not.toContain("custom:mine");
    expect(hub.pluginsLoaded()).toEqual([]);
    setSafeMode(ws, false);
    delete (globalThis as { __pluginCalls?: number }).__pluginCalls;
  });

  it("remembers a plugin that ran in this process after it is removed, so a restart is still known to be required", async () => {
    const ws = join(dir, "ws"), hub = new MemoryHub(ws);
    await hub.init();
    const folder = await plugin(memory());
    const kind = await hub.usePlugin(folder);
    expect(hub.pluginsLoaded()).toEqual([kind]);
    hub.removePlugin(kind);
    expect(hub.kinds).not.toContain(kind);
    expect(hub.pluginsLoaded()).toEqual([kind]);
  });

  it("runs the example like a built-in memory, with approvals, undo, search and migration", async () => {
    const hub = new MemoryHub(join(dir, "ws"));
    await hub.init();
    await expect(readManifest(ONE_FILE_PLUGIN + "#other")).rejects.toThrow();
    const kind = await hub.usePlugin(ONE_FILE_PLUGIN);
    expect(kind).toBe("custom:one-file");
    expect((await hub.migrate("memory-forest", kind, "user")).migrated).toBe(2);
    expect(await hub.switchSystem(kind)).toMatchObject({ kind, name: "SQLite", fileCount: 2 });

    const propose = async (content: string) => hub.proposeWrite({
      path: "02-ltm/travel.md", layer: "ltm", content, mode: "replace", provenance: "tool_output",
      baseRevision: (await hub.status()).currentRevision, authorModel: "test", evidenceRefs: [],
    });
    const { id } = await propose("# Travel\nThe heron flies");
    await expect(hub.commitWrite(id, "agent", "tool_output")).rejects.toThrow("Denied");
    const { revisionId } = await hub.commitWrite(id, "user", "user_direct");
    expect((await hub.search("heron"))[0]).toMatchObject({ path: "02-ltm/travel.md", layer: "ltm", system: kind });

    const again = new MemoryHub(join(dir, "ws"));
    await again.init();
    await again.usePlugin(ONE_FILE_PLUGIN);
    await again.switchSystem(kind);
    expect((await again.read("02-ltm/travel.md")).content).toContain("heron");
    await again.rollback(revisionId, "user", "user_direct");
    await expect(again.read("02-ltm/travel.md")).rejects.toMatchObject({ code: "ENOENT" });
    expect((await again.migrate(kind, "llm-wiki", "user")).migrated).toBe(2);
  });

  it("uses the plugin's own search, but never trusts what it returns", async () => {
    const hub = new MemoryHub(join(dir, "ws"));
    await hub.usePlugin(await plugin(memory(`, search: async () => [
      { path: "../secret.md", score: 9 }, { path: "gone.md", score: 8 }, { path: "02-ltm/a.md", score: 7, line: 2 }, { path: "b.md", score: 6, excerpt: "Mine" }]`)));
    await hub.switchSystem("custom:mine");
    const entry = { title: "", updatedAt: "" };
    await hub.importEntries([{ ...entry, path: "02-ltm/a.md", layer: "ltm", content: "# A\nSecond" }, { ...entry, path: "b.md", layer: "wiki", content: "B" }], "user");
    expect(await hub.search("x")).toMatchObject([
      { path: "02-ltm/a.md", title: "A", layer: "ltm", excerpt: "Second" }, { path: "b.md", layer: "wiki", excerpt: "Mine" },
    ]);
    expect(await hub.search("x", { layer: "wiki", limit: 1 })).toMatchObject([{ path: "b.md" }]);
    await expect(hub.read("../secret.md")).rejects.toThrow("Invalid");
  });

  it("reports a plugin that stops working and writes nothing for one that cannot be loaded", async () => {
    const hub = new MemoryHub(join(dir, "ws"));
    const kind = await hub.usePlugin(await plugin(memory().replace("=> [...pages.keys()]", '=> { if (pages.has("off.md")) throw new Error("offline"); return [...pages.keys()]; }')));
    await hub.switchSystem(kind);
    await hub.active.importEntries([{ path: "off.md", layer: "wiki", content: "Off", title: "", updatedAt: "" }], "user").catch(() => {});
    expect(await hub.status()).toMatchObject({ name: "Mine", problem: "offline" });
    await expect(hub.exportEntries()).rejects.toThrow("offline");
    await hub.markUnavailable(kind, "/gone");
    expect(await hub.status()).toMatchObject({ unavailableDir: "/gone", fileCount: 0 });
    await expect(hub.exportEntries()).rejects.toThrow("/gone");
    expect(() => hub.removePlugin(kind)).toThrow("in use");
    await hub.switchSystem("memory-forest").catch(() => {});
    hub.removePlugin(kind);
    expect(hub.kinds).toEqual(["memory-forest", "llm-wiki"]);
  });

  it("waits for a slow write, and takes back one that failed after storing", async () => {
    const hub = new MemoryHub(join(dir, "ws"));
    const kind = await hub.usePlugin(await plugin(memory()
      .replace("pages.set(p, c);", `await new Promise((done) => setTimeout(done, 10_400)); pages.set(p, c); if (c === "fails") throw new Error("connection lost");`)
      .replace("async (p) => pages.get(p) ?? null", `async (p) => p === "slow.md" ? new Promise(() => {}) : pages.get(p) ?? null`)));
    await hub.switchSystem(kind);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const later = async <T>(work: Promise<T>) => {
        let settled = false;
        work.catch(() => {}).finally(() => { settled = true; });
        while (!settled) {
          await vi.advanceTimersByTimeAsync(1000);
          await new Promise((done) => setImmediate(done));
        }
        return work;
      };
      const propose = async (content: string) => (await hub.proposeWrite({
        path: "a.md", layer: "wiki", content, mode: "replace", provenance: "user_direct",
        baseRevision: (await hub.status()).currentRevision, authorModel: "test", evidenceRefs: [],
      })).id;
      const { revisionId } = await later(hub.commitWrite(await propose("kept"), "user", "user_direct"));
      expect(await hub.status()).toMatchObject({ currentRevision: revisionId, pendingProposals: 0, fileCount: 1 });

      const id = await propose("fails");
      await expect(later(hub.commitWrite(id, "user", "user_direct"))).rejects.toThrow("connection lost");
      expect((await hub.read("a.md")).content).toBe("kept");
      expect(await hub.status()).toMatchObject({ currentRevision: revisionId, pendingProposals: 1 });
      const entry = { path: "new.md", layer: "wiki" as const, content: "fails", title: "", updatedAt: "" };
      await expect(later(hub.importEntries([entry], "user"))).rejects.toThrow("connection lost");
      expect((await hub.status()).fileCount).toBe(1);

      await expect(later(hub.read("slow.md"))).rejects.toThrow("read() gave no answer for 10 seconds");
    } finally {
      vi.useRealTimers();
    }
  });

  it("gives a page no time when its store does not tell", async () => {
    const hub = new MemoryHub(join(dir, "ws")), page = 'pages.set("off.md", "# Off\\n\\nThe line is switched off.")';
    await hub.init();
    for (const [more, updatedAt] of [[`, extra: ${page}`, undefined], [`, extra: ${page}, updatedAt: async () => "2020-01-01"`, "2020-01-01T00:00:00.000Z"]] as const) {
      await hub.switchSystem(await hub.usePlugin(await plugin(memory(more))));
      expect(await hub.active.outlines!()).toEqual([{ path: "off.md", title: "Off", layer: "wiki", first: "The line is switched off.", updatedAt, links: [] }]);
      await new Promise((done) => setTimeout(done, 20));
    }
  });

  it("loads a changed main file again", async () => {
    const hub = new MemoryHub(join(dir, "ws"));
    const folder = await plugin(memory(", updatedAt: async () => '2020-01-01'"));
    await hub.usePlugin(folder);
    await new Promise((done) => setTimeout(done, 20));
    await plugin("export default 3");
    await expect(hub.usePlugin(folder)).rejects.toThrow("export a function");
  });

  it("explains what is wrong with a plugin folder", async () => {
    await expect(readManifest("plugin")).rejects.toThrow("absolute");
    await expect(readManifest(dir)).rejects.toThrow("There is no solum-memory.json");
    for (const [manifest, reason] of [
      [{ id: "My Plugin", name: "x", main: "index.mjs" }, '"id"'], [{ id: "x", main: "index.mjs" }, '"name"'],
      [{ id: "x", name: "x" }, '"main" is missing'], [{ id: "x", name: "x", main: "../other.mjs" }, "in the plugin's folder"],
      [{ id: "x", name: "x", main: "none.mjs" }, "missing file"],
    ] as const) await expect(readManifest(await plugin("", manifest)), reason).rejects.toThrow(reason);
    const { mainPath } = await readManifest(await plugin("export default () => ({ list() {} })"));
    await expect(openStore(mainPath, dir)).rejects.toThrow("no read()");
  });
});

describe("what a memory says before it is chosen", () => {
  let hub: MemoryHub;
  beforeEach(async () => { hub = new MemoryHub(join(dir, "ws")); await hub.init(); });

  it("comes from the description of a plugin, before any of its code runs, and names what is not known", async () => {
    const main = `import { writeFileSync } from "node:fs"; writeFileSync(${JSON.stringify(join(dir, "ran"))}, ""); export default () => ({ list: async () => [], read: async () => null, write: async () => {}, remove: async () => {}, search: async () => [] });`;
    const silent = await plugin(main), look = await lookAtPlugin(silent);
    expect(look).toMatchObject({ id: "mine", name: "Mine", about: { search: "unknown", keeps: "unknown", outside: "unknown" } });
    const said = await lookAtPlugin(await plugin(main, { id: "mine", name: "Mine", main: "index.mjs", keeps: " 30 days ", outside: "To example.com" }));
    expect(said.about).toMatchObject({ keeps: { says: "30 days" }, outside: { says: "To example.com" } });
    expect((await lookAtPlugin(await plugin(main, { id: "mine", name: "Mine", main: "index.mjs", outside: false }))).about.outside).toEqual({ says: false });
    expect(said.digest).not.toBe(look.digest);
    expect((await lookAtPlugin(await plugin(main + "// other", { id: "mine", name: "Mine", main: "index.mjs", keeps: " 30 days ", outside: "To example.com" }))).digest).not.toBe(said.digest);
    await expect(access(join(dir, "ran"))).rejects.toThrow();
    for (const claims of [{ keeps: 3 }, { keeps: "" }, { keeps: "x".repeat(301) }, { outside: true }, { outside: null }]) await expect(readManifest(await plugin(main, { id: "mine", name: "Mine", main: "index.mjs", ...claims })), JSON.stringify(claims)).rejects.toThrow(/must be/);
    // Once it runs, Solum knows whether it has a search of its own.
    const kind = await hub.usePlugin(await plugin(main));
    expect((await hub.getAdapter(kind).status()).about).toMatchObject({ search: "own", keeps: "unknown" });
    await hub.markUnavailable("custom:away", "/away");
    expect((await hub.getAdapter("custom:away").status()).about).toBeUndefined();
  });

  it("tells what a folder is and what connecting it would add, and changes nothing there", async () => {
    const folder = join(dir, "somewhere"), files = () => readdir(folder, { recursive: true });
    await mkdir(folder);
    expect(await lookAtMemoryFolder(folder)).toMatchObject({ is: "empty", kind: "memory-forest", pages: 0 });
    await mkdir(join(folder, "02-ltm")); await writeFile(join(folder, "02-ltm", "a.md"), "A");
    const before = await files(), forest = await lookAtMemoryFolder(folder);
    expect(forest).toMatchObject({ is: "memory-forest", kind: "memory-forest", pages: 1, more: false, adds: ["01-xltm", "03-mtm", "04-stm", "05-daily", ".solum-meta"], about: { pages: "edit" } });
    expect(await files()).toEqual(before);
    await rm(folder, { recursive: true }); await mkdir(join(folder, "topics"), { recursive: true });
    expect(await lookAtMemoryFolder(folder)).toMatchObject({ is: "llm-wiki", kind: "llm-wiki", adds: ["index.md", "entities", "log.md", ".solum-meta"] });
    await rm(folder, { recursive: true }); await mkdir(join(folder, ".forest"), { recursive: true });
    expect(await lookAtMemoryFolder(folder)).toMatchObject({ is: "agent-forest", kind: "memory-forest", adds: [], about: { pages: "read", copy: false, outside: "unknown" } });
    await rm(folder, { recursive: true }); await mkdir(join(folder, ".obsidian"), { recursive: true }); await writeFile(join(folder, "Note.md"), "N");
    const other = await lookAtMemoryFolder(folder);
    expect(other).toEqual({ is: "other", pages: 1, more: false, adds: [] });
    await expect(hub.connectExisting("memory-forest", folder)).rejects.toThrow("holds other files");
  });

  it("shows a copy before it is made, and copies exactly that or nothing", async () => {
    const entry = (path: string, content: string) => ({ path, content, title: path, layer: "mtm" as const, updatedAt: "2026-01-01T00:00:00.000Z" });
    await hub.importEntries([entry("03-mtm/a.md", "A"), entry("03-mtm/b.md", "B")], "test");
    await hub.getAdapter("llm-wiki").importEntries([entry("03-mtm/a.md", "A"), entry("03-mtm/b.md", "Another")], "test");
    const there = await hub.getAdapter("llm-wiki").exportEntries(), { digest, ...counts } = await hub.previewMigration("memory-forest", "llm-wiki");
    expect(counts).toEqual({ pages: 4, same: 1, renamed: 1 });
    expect(await hub.getAdapter("llm-wiki").exportEntries()).toEqual(there);
    await hub.importEntries([entry("03-mtm/c.md", "C")], "test");
    await expect(hub.migrate("memory-forest", "llm-wiki", "user", digest)).rejects.toThrow("Stale preview");
    expect(await hub.getAdapter("llm-wiki").exportEntries()).toEqual(there);
    const now = await hub.previewMigration("memory-forest", "llm-wiki");
    expect(await hub.migrate("memory-forest", "llm-wiki", "user", now.digest)).toMatchObject({ migrated: now.pages - now.same });
    // A folder that is out of reach has another one in its place meanwhile, and that says nothing of it.
    await hub.markUnavailable("llm-wiki", "/away");
    await expect(hub.previewMigration("memory-forest", "llm-wiki")).rejects.toThrow("cannot be reached");
    // The memory that it came from is as it was, and still in use.
    expect([hub.activeKind, (await hub.read("03-mtm/b.md")).content]).toEqual(["memory-forest", "B"]);
  });
});

describe("checkStore", () => {
  it("passes the example and finds what a careless store gets wrong", async () => {
    const { mainPath } = await readManifest(example);
    expect(await checkStore(() => openStore(mainPath, dir))).toEqual([]);

    const pages = new Map<string, string>();
    const careless: MemoryStore = {
      list: async () => [...pages.keys()].map((path) => path.toUpperCase()),
      read: async (path) => pages.get(path)!,
      write: async (path, content) => { pages.set(path, content.trim()); },
      remove: async (path) => { if (!pages.delete(path)) throw new Error("no such page"); },
    };
    const problems = (await checkStore(async () => careless)).join("\n");
    for (const rule of ["return null", "do nothing for a page", "exactly what write()", "as it was written"]) expect(problems).toContain(rule);
  });

  it("runs from the command line without touching the plugin's folder", async () => {
    const run = (folder: string) => new Promise<[number, string]>((done) => {
      execFile(process.execPath, [resolve(import.meta.dirname, "../../dist/memory/checkPlugin.js"), folder], (error, out, err) =>
        done([Number(error?.code ?? 0), out || err]));
    });
    const before = await readdir(example);
    expect(await run(example)).toEqual([0, "One file works as a Solum memory.\n"]);
    expect(await readdir(example)).toEqual(before);
    expect(await run(await plugin(memory(", search: async () => []")))).toEqual([1, expect.stringContaining("search() must find")]);
    expect(await run(dir)).toEqual([1, expect.stringContaining("There is no solum-memory.json")]);
  });
});
