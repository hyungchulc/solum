import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, truncateSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OneDb } from "../db/oneDb.js";
import { MemoryHub } from "../memory/memoryHub.js";
import { exportAll, planExport, type ExportOptions, type ExportSummary } from "./exportAll.js";

/** What a disk or somebody else does at the moment when a path is used. Modes do not stop a test that runs as root. */
const at = vi.hoisted(() => ({ open: undefined as ((path: string) => void) | undefined, list: undefined as ((path: string) => void) | undefined, read: undefined as ((path: string) => void) | undefined }));
vi.mock("node:fs/promises", async (original) => {
  const real = await original<typeof import("node:fs/promises")>();
  return {
    ...real,
    readdir: async (path: string, ...rest: []) => { at.list?.(path); return real.readdir(path, ...rest); },
    open: async (path: string, ...rest: []) => {
      at.open?.(path);
      const file = await real.open(path, ...rest), read = file.read.bind(file) as (...all: unknown[]) => unknown;
      file.read = (async (...all: unknown[]) => { at.read?.(path); return read(...all); }) as typeof file.read;
      return file;
    },
  };
});

let base: string, workspace: string, folder: string, wiki: string, db: OneDb;
beforeEach(async () => {
  base = realpathSync(mkdtempSync(join(tmpdir(), "solum 내보내기 ")));
  [workspace, folder, wiki] = [join(base, "작업"), join(base, "out"), join(base, "wiki")];
  mkdirSync(folder);
  db = new OneDb({ workspaceDir: workspace });
  await new MemoryHub(workspace).init();
});
afterEach(() => {
  at.open = at.list = at.read = undefined;
  db.close();
  rmSync(base, { recursive: true, force: true });
});

const put = (path: string, content: string) => { mkdirSync(join(path, ".."), { recursive: true }); writeFileSync(path, content); };
const connect = (dirs: Record<string, string>) => db.setSetting("memory.connectedDirs", dirs);
const run = (options: Partial<ExportOptions> = {}) => exportAll(db, { folder, ...options });
const copyWiki = async () => run({ copy: (await planExport(db)).elsewhere.filter(({ system }) => system === "llm-wiki") });
const files = (root: string, prefix = ""): string[] => readdirSync(join(root, prefix), { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? files(root, `${prefix}${entry.name}/`) : [prefix + entry.name])).sort();
const everything = (out: ExportSummary) => files(out.folder).map((path) => readFileSync(join(out.folder, path), "latin1")).join("\n");
const fail = (code: string) => { throw Object.assign(new Error(code), { code }); };
const attach = (name: string, bytes = name) => db.addAttachment({ name, bytes: Buffer.from(bytes) });

describe("a memory folder that was chosen", () => {
  const notCopied = (out: ExportSummary, reason: string) => {
    expect([out.elsewhere, out.leftOut]).toEqual([[{ system: "llm-wiki", dir: wiki, copied: false }], [{ what: "memory/llm-wiki, wiki", reason }]]);
    expect(JSON.parse(readFileSync(join(out.folder, "manifest.json"), "utf8"))).toMatchObject({ elsewhere: out.elsewhere, leftOut: out.leftOut });
    expect(readFileSync(join(out.folder, "README.md"), "utf8")).toContain(`- llm-wiki: ${wiki}`);
  };

  it("is not called copied when it is not there, is a file, is empty or cannot be read", async () => {
    connect({ "llm-wiki": wiki });
    notCopied(await copyWiki(), "no_folder");
    writeFileSync(wiki, "a file");
    notCopied(await copyWiki(), "no_folder");
    unlinkSync(wiki); mkdirSync(wiki);
    notCopied(await copyWiki(), "empty");
    put(join(wiki, "a.md"), "a");
    at.list = (path) => { if (path === wiki) fail("EACCES"); };
    notCopied(await copyWiki(), "unreadable");
  });

  it("is taken back when it goes away in the middle", async () => {
    connect({ "llm-wiki": wiki });
    put(join(wiki, "a.md"), "first page"); put(join(wiki, "b.md"), "second page");
    const plan = await planExport(db);
    at.open = (path) => { if (path === join(wiki, "b.md")) { at.open = undefined; renameSync(wiki, join(base, "gone")); } };
    const out = await run({ copy: plan.elsewhere });
    notCopied(out, "no_folder");
    expect(everything(out)).not.toContain("first page");
    expect(out.counts.memoryPages).toBe(files(out.folder).filter((path) => /^memory\/.*\.md$/.test(path)).length);
  });

  it("names a page and a folder in it that cannot be read, and has the rest", async () => {
    connect({ "llm-wiki": wiki });
    for (const name of ["a.md", "locked.md", "broken.md", "shut/in it.md"]) put(join(wiki, name), name);
    at.open = (path) => { if (path === join(wiki, "locked.md")) fail("EACCES"); };
    at.read = (path) => { if (path === join(wiki, "broken.md")) fail("EIO"); };
    at.list = (path) => { if (path === join(wiki, "shut")) fail("EPERM"); };
    const out = await copyWiki();
    expect(out.elsewhere).toEqual([{ system: "llm-wiki", dir: wiki, copied: true }]);
    expect(out.leftOut).toEqual(["shut", "broken.md", "locked.md"].map((name) => ({ what: `memory/llm-wiki, wiki/${name}`, reason: "unreadable" })));
    expect(files(out.folder).filter((path) => path.startsWith("memory/llm-wiki, wiki"))).toEqual(["memory/llm-wiki, wiki/a.md"]);
  });

  it("is where it led when the user saw it, and nowhere else", async () => {
    put(join(base, "one/a.md"), "one"); put(join(base, "two/a.md"), "SECRET two");
    symlinkSync(join(base, "one"), wiki);
    connect({ "llm-wiki": wiki });
    const { elsewhere } = await planExport(db);
    expect(elsewhere).toEqual([{ system: "llm-wiki", dir: wiki, leadsTo: join(base, "one") }]);
    const out = await run({ copy: elsewhere });
    expect([out.elsewhere, readFileSync(join(out.folder, "memory/llm-wiki, wiki/a.md"), "utf8")]).toEqual([[{ ...elsewhere[0], copied: true }], "one"]);
    unlinkSync(wiki); symlinkSync(join(base, "two"), wiki);
    await expect(run({ copy: elsewhere })).rejects.toThrow("leads to another place");
    // Not seen as a link at all.
    await expect(run({ copy: [{ system: "llm-wiki", dir: wiki }] })).rejects.toThrow("leads to another place");
    // Or it is another one after that was checked.
    const now = (await planExport(db)).elsewhere;
    const late = await run({ copy: now, onStep: (step) => { if (step === "memory") { unlinkSync(wiki); symlinkSync(join(base, "one"), wiki); } } });
    expect([late.elsewhere[0]!.copied, late.leftOut]).toEqual([false, [{ what: "memory/llm-wiki, wiki", reason: "link" }]]);
  });

  it("brings no passwords along when the workspace is in it, or is it", async () => {
    put(join(workspace, "credentials/channel"), "SECRET-token"); put(join(base, "mine.md"), "mine");
    connect({ "llm-wiki": base });
    const outside = realpathSync(mkdtempSync(join(tmpdir(), "solum-out-")));
    try {
      const out = await exportAll(db, { folder: outside, copy: (await planExport(db)).elsewhere });
      expect(everything(out)).not.toContain("SECRET");
      expect(out.leftOut).toEqual([{ what: expect.stringMatching(/^memory\/llm-wiki, .*\/작업$/), reason: "workspace" }]);
      for (const dir of [workspace, join(workspace, "credentials")]) {
        connect({ "llm-wiki": dir });
        const none = await exportAll(db, { folder: outside, copy: (await planExport(db)).elsewhere });
        expect(everything(none)).not.toContain("SECRET");
        expect([none.elsewhere[0]!.copied, none.leftOut[0]!.reason]).toEqual([false, "workspace"]);
      }
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });
});

describe("links in the workspace", () => {
  it("lead nowhere, for a memory, a folder in it, the files and a plugin", async () => {
    put(join(base, "private/secret.md"), "SECRET"); put(join(base, "private/.solum-meta/x.json"), "SECRET");
    const file = attach("a.txt", "SECRET");
    rmSync(join(workspace, "llm-wiki"), { recursive: true }); symlinkSync(join(base, "private"), join(workspace, "llm-wiki"));
    symlinkSync(join(base, "private"), join(workspace, "memory-forest/in"));
    renameSync(join(workspace, "uploads"), join(base, "uploads")); symlinkSync(join(base, "uploads"), join(workspace, "uploads"));
    mkdirSync(join(workspace, "memory-plugins")); symlinkSync(join(base, "private"), join(workspace, "memory-plugins/box"));
    const out = await run({ plugins: [{ id: "box", pages: async () => [] }] });
    expect(everything(out)).not.toContain("SECRET");
    expect(out.leftOut).toEqual([
      { what: `files/chats/Not sent/${file.name}`, reason: "link" }, { what: "memory/memory-forest/in", reason: "link" }, { what: "memory/llm-wiki", reason: "link" }, { what: "memory-plugins/box", reason: "link" },
    ]);
    expect(out.counts.files).toBe(0);
  });

  it("lead nowhere when a folder becomes one between the look and the read", async () => {
    put(join(workspace, "llm-wiki/sub/page.md"), "mine"); put(join(base, "private/page.md"), "SECRET"); attach("a.txt");
    const swap = (dir: string, to: string) => { renameSync(dir, `${dir}-before`); symlinkSync(to, dir); };
    at.open = (path) => { if (path === join(workspace, "llm-wiki/sub/page.md")) { at.open = undefined; swap(join(workspace, "llm-wiki/sub"), join(base, "private")); } };
    let out = await run();
    expect(everything(out)).not.toContain("SECRET");
    expect(out.leftOut).toEqual([{ what: "memory/llm-wiki/sub", reason: "link" }]);
    at.open = (path) => { if (path === join(workspace, "llm-wiki/sub-before/page.md")) { at.open = undefined; swap(join(workspace, "llm-wiki"), join(base, "private")); } };
    out = await run();
    expect(everything(out)).not.toContain("SECRET");
    expect(out.leftOut).toEqual([{ what: "memory/llm-wiki", reason: "link" }]);
  });
});

it("names files that cannot be read or are cut, and a memory of the workspace that is gone", async () => {
  const [locked, cut, broken] = [attach("locked.txt"), attach("cut.txt", "all of it"), attach("broken.txt")];
  db.setSetting("memory.activeSystem", "llm-wiki");
  truncateSync(join(workspace, cut.relativePath), 3);
  rmSync(join(workspace, "llm-wiki"), { recursive: true });
  at.open = (path) => { if (path === join(workspace, locked.relativePath)) fail("EACCES"); };
  at.read = (path) => { if (path === join(workspace, broken.relativePath)) fail("EIO"); };
  const out = await run(), place = "files/chats/Not sent";
  expect(out.leftOut).toEqual([{ what: `${place}/locked.txt`, reason: "unreadable" }, { what: `${place}/cut.txt`, reason: "short" }, { what: `${place}/broken.txt`, reason: "unreadable" }, { what: "memory/llm-wiki", reason: "no_folder" }]);
  expect([out.counts.files, files(out.folder).filter((path) => path.startsWith("files/"))]).toEqual([1, [`${place}/cut.txt`]]);
});

it("does not say that the pages of a plugin are there when it gave none", async () => {
  put(join(workspace, "memory-plugins/box/data/own.db"), "x");
  expect((await run({ plugins: [{ id: "box" }] })).leftOut).toEqual([{ what: "memory/box", reason: "unreachable" }, { what: "memory-plugins/box/data", reason: "unreachable" }]);
});
