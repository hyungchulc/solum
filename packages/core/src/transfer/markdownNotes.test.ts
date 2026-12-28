import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { OneDb } from "../db/oneDb.js";
import { MemoryForestAdapter } from "../memory/memoryForest.js";
import { exportMarkdown, parseCsv, previewImport, runImport, splitFrontmatter, writeFolder, zipFiles } from "./markdownNotes.js";
import { readZip, safeRelativePath, writeZip } from "./zip.js";

let dir: string;
let db: OneDb;
let memory: MemoryForestAdapter;

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), "solum-markdown-"));
  db = new OneDb({ workspaceDir: path.join(dir, "workspace") });
  memory = new MemoryForestAdapter(path.join(dir, "memory"));
  await memory.init();
});

afterEach(async () => {
  db.close();
  await rm(dir, { recursive: true, force: true });
});

async function put(root: string, files: Record<string, string | Uint8Array>) {
  for (const [rel, content] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(root, rel)), { recursive: true });
    await writeFile(path.join(root, rel), content);
  }
  return root;
}

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);

async function obsidianVault() {
  return put(path.join(dir, "vault"), {
    ".obsidian/app.json": "{}",
    "Projects/Solum plan.md": "---\ntitle: Solum plan\ntags:\n  - work\n  - plan\nstatus: In progress\ndue: 2026-12-31\nowner: Hyungchul\n---\n# Solum plan\n\nSee [[Meeting notes|the meeting]] and ![[diagram.png]]. #urgent\n",
    "Meeting notes.md": "# Meeting notes\n\nDiscussed [[Projects/Solum plan]].\n",
    "Projects/diagram.png": PNG,
  });
}

async function notionExport() {
  return put(path.join(dir, "notion"), {
    "Reading list 0a1b2c3d4e5f60718293a4b5c6d7e8f9.md": "# Reading list\n\nBooks to read.\n",
    "Reading list 0a1b2c3d4e5f60718293a4b5c6d7e8f9/Chapter one 1a1b2c3d4e5f60718293a4b5c6d7e8f9.md": "# Chapter one\n\nNotes on [Reading list](Reading%20list%200a1b2c3d4e5f60718293a4b5c6d7e8f9.md).\n",
    "Tasks a1b2c3d4e5f60718293a4b5c6d7e8f90.csv": 'Name,Status,Tags,Due,Owner\n"Buy milk, today",Done,"home, errand",2026-12-30,Me\nWrite report,In progress,work,,Me\n',
  });
}

const ctx = () => ({ db, memory, workspaceDir: path.join(dir, "workspace") });

describe("zip", () => {
  it("round trips files and refuses paths that escape the folder", () => {
    const zip = writeZip([{ path: "a/b.md", bytes: Buffer.from("hello") }, { path: "한글.md", bytes: Buffer.from("안녕") }]);
    expect(readZip(zip).map((f) => [f.path, Buffer.from(f.bytes).toString()])).toEqual([["a/b.md", "hello"], ["한글.md", "안녕"]]);
    for (const bad of ["../evil.md", "a/../../evil.md", "/etc/passwd", "C:/x.md", "..\\evil.md", "a/./b"]) {
      expect(() => safeRelativePath(bad)).toThrow();
    }
    const evil = writeZip([{ path: "a.md", bytes: Buffer.from("x") }]);
    // Rename "ok.md" to "../x" in both headers: same length keeps the offsets valid.
    const evilName = Buffer.from(evil.toString("latin1").replaceAll("a.md", "../x"), "latin1");
    expect(() => readZip(evilName)).toThrow(/leaves its folder/);
  });

  it("reads a zip inside a zip, as Notion exports it", () => {
    const inner = writeZip([{ path: "Note 0a1b2c3d4e5f60718293a4b5c6d7e8f9.md", bytes: Buffer.from("# Note") }]);
    const outer = writeZip([{ path: "Export-123.zip", bytes: inner }]);
    expect(readZip(outer).map((f) => f.path)).toEqual(["Export-123/Note 0a1b2c3d4e5f60718293a4b5c6d7e8f9.md"]);
  });
});

describe("parsing", () => {
  it("reads frontmatter lists and CSV quotes", () => {
    const { front, body } = splitFrontmatter("---\ntags: [a, b]\naliases:\n  - c\n---\nBody");
    expect(front).toEqual({ tags: ["a", "b"], aliases: ["c"] });
    expect(body).toBe("Body");
    expect(parseCsv('a,"b,c","d""e"\n1,2,3\n')).toEqual([["a", "b,c", 'd"e'], ["1", "2", "3"]]);
  });
});

describe("import", () => {
  it("previews and imports an Obsidian vault with titles, tags, links and attachments", async () => {
    const vault = await obsidianVault();
    const preview = await previewImport(ctx(), { path: vault });
    expect(preview.format).toBe("obsidian");
    expect(preview.counts.create).toBe(2);
    expect(db.listRecords()).toHaveLength(0);
    const plan = preview.items.find((i) => i.title === "Solum plan")!;
    expect(plan.tags.sort()).toEqual(["plan", "urgent", "work"]);
    expect(plan.links).toBe(1);
    expect(plan.attachments).toBe(1);

    const result = await runImport(ctx(), { path: vault });
    expect(result.created).toBe(2);
    const record = db.listRecords().find((r) => r.title === "Solum plan")!;
    expect(record.provenance).toBe("file");
    expect(record.status).toBe("in_progress");
    expect(record.dueAt).toBe("2026-12-31");
    expect(record.properties.owner).toBe("Hyungchul");
    expect(record.body).toContain("[[Meeting notes|the meeting]]");
    expect(record.attachments.map((a) => a.name)).toEqual(["diagram.png"]);
  });

  it("imports a Notion export, dropping page ids and reading database rows", async () => {
    const notion = await notionExport();
    const preview = await previewImport(ctx(), { path: notion });
    expect(preview.format).toBe("notion");
    expect(preview.items.map((i) => i.title).sort()).toEqual(["Buy milk, today", "Chapter one", "Reading list", "Write report"]);
    await runImport(ctx(), { path: notion });
    const milk = db.listRecords().find((r) => r.title === "Buy milk, today")!;
    expect(milk.status).toBe("done");
    expect(milk.tags).toEqual(expect.arrayContaining(["home", "errand", "Tasks"]));
    expect(milk.dueAt).toBe("2026-12-30");
    expect(milk.properties.Owner).toBe("Me");
    const chapter = db.listRecords().find((r) => r.title === "Chapter one")!;
    expect(chapter.body).toContain("[Reading list](Reading%20list%200a1b2c3d4e5f60718293a4b5c6d7e8f9.md)");
  });

  it("imports a zip chosen in the app", async () => {
    const notion = await notionExport();
    const files = (await readdir(notion)).length;
    expect(files).toBe(3);
    const zip = writeZip([{ path: "Export/Reading list 0a1b2c3d4e5f60718293a4b5c6d7e8f9.md", bytes: Buffer.from("# Reading list\n") }]);
    const result = await runImport(ctx(), { files: [{ path: "notion.zip", contentBase64: zip.toString("base64") }] });
    expect(result.created).toBe(1);
    expect(db.listRecords()[0]!.title).toBe("Reading list");
  });

  it("does not create duplicates when the same folder is imported again", async () => {
    const vault = await obsidianVault();
    await runImport(ctx(), { path: vault });
    const again = await runImport(ctx(), { path: vault });
    expect(again.created).toBe(0);
    expect(again.counts.duplicate).toBe(2);
    expect(db.listRecords()).toHaveLength(2);
  });

  it("lists conflicts and skips them, or copies them under a new name, without overwriting", async () => {
    const vault = await obsidianVault();
    db.createRecord({ type: "note", title: "Meeting notes", body: "Mine", provenance: "user_direct" });
    const skip = await runImport(ctx(), { path: vault });
    expect(skip.counts.conflict).toBe(1);
    expect(db.listRecords().find((r) => r.title === "Meeting notes")!.body).toBe("Mine");

    await writeFile(path.join(vault, "Meeting notes.md"), "# Meeting notes\n\nChanged outside.\n");
    const copy = await runImport(ctx(), { path: vault }, { conflicts: "copy" });
    expect(copy.items.find((i) => i.title === "Meeting notes")).toMatchObject({ action: "copy", target: "Meeting notes (2)" });
    expect(db.listRecords().find((r) => r.title === "Meeting notes")!.body).toBe("Mine");
    // The copy is remembered, so importing once more adds nothing.
    expect((await runImport(ctx(), { path: vault }, { conflicts: "copy" })).created).toBe(0);
  });

  it("refuses zip entries and chosen files whose paths escape the folder", async () => {
    const evil = writeZip([{ path: "a.md", bytes: Buffer.from("x") }]);
    const evilName = Buffer.from(evil.toString("latin1").replaceAll("a.md", "../x"), "latin1");
    await expect(previewImport(ctx(), { files: [{ path: "bad.zip", contentBase64: evilName.toString("base64") }] })).rejects.toThrow(/leaves its folder/);
    const preview = await previewImport(ctx(), { files: [{ path: "../x.md", contentBase64: "" }, { path: "Folder/Good.md", contentBase64: Buffer.from("# Good").toString("base64") }] });
    expect(preview.refused).toEqual([{ path: "../x.md", reason: "unsafe-path" }]);
    expect(preview.items.map((i) => i.title)).toEqual(["Good"]);
    const folder = await put(path.join(dir, "links"), { "Real.md": "# Real" });
    await symlink("/etc/hostname", path.join(folder, "link.md"));
    expect((await previewImport(ctx(), { path: folder })).refused).toEqual([{ path: "link.md", reason: "symlink" }]);
  });

  it("proposes memory pages instead of writing them, and skips them when proposed again", async () => {
    const vault = await obsidianVault();
    const before = (await memory.exportEntries()).length;
    const preview = await previewImport(ctx(), { path: vault }, { destination: "memory" });
    expect(preview.where).toBe("04-stm/imported");
    const result = await runImport(ctx(), { path: vault }, { destination: "memory" });
    expect(result.proposed).toBe(2);
    expect(result.created).toBe(0);
    expect((await memory.exportEntries()).length).toBe(before);
    const proposals = (await memory.listProposals()).filter((p) => p.status === "pending");
    expect(proposals.map((p) => p.path).sort()).toEqual(["04-stm/imported/Meeting notes.md", "04-stm/imported/Projects/Solum plan.md"]);
    expect(proposals.every((p) => p.provenance === "file")).toBe(true);
    expect((await previewImport(ctx(), { path: vault }, { destination: "memory" })).counts.conflict).toBe(2);
  });
});

describe("export", () => {
  it("exports records and imports them into an empty workspace with the same titles, bodies, tags and links", async () => {
    const vault = await obsidianVault();
    await runImport(ctx(), { path: vault });
    const original = db.listRecords().map((r) => ({ title: r.title, body: r.body, tags: [...r.tags].sort(), status: r.status, files: r.attachments.length })).sort((a, b) => a.title.localeCompare(b.title));

    const exported = await exportMarkdown(ctx(), { memory: true });
    expect(exported.records).toBe(2);
    expect(exported.pages).toBeGreaterThan(0);
    const zip = zipFiles(exported.files);
    expect(readZip(zip).some((f) => f.path === "attachments/Solum plan/diagram.png")).toBe(true);

    const fresh = new OneDb({ workspaceDir: path.join(dir, "fresh") });
    try {
      const result = await runImport({ db: fresh, memory }, { files: [{ path: "solum.zip", contentBase64: zip.toString("base64") }] });
      expect(result.format).toBe("solum");
      const back = fresh.listRecords().map((r) => ({ title: r.title, body: r.body, tags: [...r.tags].sort(), status: r.status, files: r.attachments.length })).sort((a, b) => a.title.localeCompare(b.title));
      expect(back).toEqual(original);
    } finally {
      fresh.close();
    }
  });

  it("exports only the chosen records, and writes a folder that is empty or new", async () => {
    const a = db.createRecord({ type: "note", title: "A/B: test", body: "See [[Other]]", tags: ["x"], provenance: "user_direct" });
    db.createRecord({ type: "note", title: "Other", body: "", provenance: "user_direct" });
    const exported = await exportMarkdown(ctx(), { ids: [a.id] });
    expect(exported.files.map((f) => f.path)).toEqual(["records/A-B- test.md"]);
    const target = path.join(dir, "out");
    expect(await writeFolder(target, exported.files)).toBe(1);
    expect(await readFile(path.join(target, "records/A-B- test.md"), "utf8")).toContain("See [[Other]]");
    await expect(writeFolder(target, exported.files)).rejects.toThrow(/not empty/);
  });
});
