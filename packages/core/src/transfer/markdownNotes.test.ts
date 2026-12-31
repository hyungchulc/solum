import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OneDb } from "../db/oneDb.js";
import { RecordTrash } from "../db/recordTrash.js";
import { setPartOf } from "../db/recordLinks.js";
import { readTaskExecutionTarget, withTaskExecutionTarget } from "../db/taskRoutingStore.js";
import { MemoryForestAdapter } from "../memory/memoryForest.js";
import { pageIndex, resolveLinks } from "../memory/pages.js";
import type { OneDbRecord } from "../types.js";
import { exportNotes, writeFolder } from "./exportNotes.js";
import { importNotes, previewImport, StaleImportError, type ImportOptions } from "./importNotes.js";
import { finder, freeFile, freeName, safeName } from "./names.js";
import { dateOf, parseCsv, type ImportSource } from "./notes.js";
import { frontText, scalar, splitFront } from "./yaml.js";
import { readZip, safeRelativePath, TRANSFER_LIMITS, writeZip } from "./zip.js";

let dir: string, db: OneDb, memory: MemoryForestAdapter;
const limits = { ...TRANSFER_LIMITS };

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), "solum-markdown-"));
  db = new OneDb({ workspaceDir: path.join(dir, "workspace") });
  memory = new MemoryForestAdapter(path.join(dir, "memory"));
  await memory.init();
});

afterEach(async () => {
  Object.assign(TRANSFER_LIMITS, limits);
  db.close();
  await rm(dir, { recursive: true, force: true });
});

async function put(folder: string, files: Record<string, string | Uint8Array>) {
  const root = path.join(dir, folder);
  for (const [name, content] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(root, name)), { recursive: true });
    await writeFile(path.join(root, name), content);
  }
  return root;
}

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
const RECORDS: ImportOptions = { destination: "records", conflicts: "skip" }, PAGES: ImportOptions = { destination: "memory", conflicts: "skip" };
const target = (to = db) => ({ db: to, memory, instance: "a" });
const preview = (source: string | ImportSource, options = RECORDS, to = db) => previewImport(target(to), typeof source === "string" ? { path: source } : source, options);
/** As the app does it: a look, then exactly that. */
async function bring(source: string | ImportSource, options = RECORDS, to = db) {
  const seen = await preview(source, options, to);
  return { seen, ...(await importNotes(target(to), typeof source === "string" ? { path: source } : source, options, seen.receipt)) };
}
const titled = (title: string, from = db) => from.listRecords().find((record) => record.title === title)!;
const text = (value: Uint8Array) => Buffer.from(value).toString();

const vault = (more: Record<string, string | Uint8Array> = {}) => put("vault", {
  ".obsidian/app.json": "{}",
  ".trash/Old.md": "gone",
  "Projects/Solum plan.md": "---\ntags:\n  - work\n  - plan\nstatus: In progress\ndue: 2026-12-31\nowner: Kim\nstage: 3\n---\n# Solum plan\n\nSee [[Meeting notes|the meeting]] and ![[diagram.png]]. #urgent\n",
  "Meeting notes.md": "Discussed [[Projects/Solum plan]], [[Nobody wrote this]] and `[[Solum plan]]`.\n",
  "Projects/diagram.png": PNG,
  ...more,
});

const notion = () => put("notion", {
  "Reading 0a1b2c3d4e5f60718293a4b5c6d7e8f9.md": "# Reading\n\n[Chapter one](Reading%200a1b2c3d4e5f60718293a4b5c6d7e8f9/Chapter%20one%201a1b2c3d4e5f60718293a4b5c6d7e8f9.md)\n",
  "Reading 0a1b2c3d4e5f60718293a4b5c6d7e8f9/Chapter one 1a1b2c3d4e5f60718293a4b5c6d7e8f9.md": "# Chapter one\n\nText\n",
  "Tasks a1b2c3d4e5f60718293a4b5c6d7e8f90.csv": "Name,Status\nBuy milk,Done\n",
  "Tasks a1b2c3d4e5f60718293a4b5c6d7e8f90_all.csv": '\uFEFFName,Status,Tags,Due,Owner\n"Buy milk, today",Done,"home, errand","December 30, 2026",Me\nWrite report,Someday,work,"May 3, 2026 → May 5, 2026",Me\nWrite report,,,,You\n',
  "Tasks/Write a letter b1b2c3d4e5f60718293a4b5c6d7e8f90.md": "# Write a letter\n\nDear\n",
});

describe("zip files", () => {
  it("come back as they were, and refuse paths that lead out of the folder", () => {
    const zip = writeZip([{ path: "a/b.md", bytes: Buffer.from("hello") }, { path: "한글.md", bytes: Buffer.from("안녕") }]);
    expect(readZip(zip).map((file) => [file.path, text(file.bytes)])).toEqual([["a/b.md", "hello"], ["한글.md", "안녕"]]);
    for (const bad of ["../evil.md", "a/../../evil.md", "/etc/passwd", "C:/x.md", "..\\evil.md", "a/./b", ""]) expect(() => safeRelativePath(bad)).toThrow(/leads out of its folder/);
    // The same length keeps everything else in place.
    const evil = Buffer.from(writeZip([{ path: "a.md", bytes: Buffer.from("x") }]).toString("latin1").replaceAll("a.md", "../x"), "latin1");
    expect(() => readZip(evil)).toThrow(/leads out of its folder/);
    expect(() => readZip(Buffer.from("not a zip"))).toThrow("This zip file is damaged.");
    const odd: string[] = [], mac = Buffer.from(writeZip([{ path: "a.md", bytes: Buffer.from("x") }, { path: "IconR", bytes: Buffer.from("y") }]).toString("latin1").replaceAll("IconR", "Icon\r"), "latin1");
    expect([readZip(mac, odd).map((file) => file.path), odd]).toEqual([["a.md"], ["Icon\r"]]);
  });

  it("have the names that Korean and Japanese Windows gave them, though these are not in UTF-8", async () => {
    /** The zip as Explorer writes it there: the letters of that system, and nothing that says so. */
    const fromWindows = (names: Record<string, number[]>) => {
      const zip = writeZip(Object.keys(names).map((path) => ({ path, bytes: Buffer.from("See [[회의]]") })));
      for (const [path, bytes] of Object.entries(names)) for (let at = zip.indexOf(path); at >= 0; at = zip.indexOf(path, at + 1)) Buffer.from(bytes).copy(zip, at);
      for (let at = 0; at < zip.length - 4; at++) {
        if (zip.readUInt32LE(at) === 0x04034b50) zip.writeUInt16LE(0, at + 6);
        if (zip.readUInt32LE(at) === 0x02014b50) zip.writeUInt16LE(0, at + 8);
      }
      return zip;
    };
    // The bytes of 치 are also a letter in UTF-8.
    const korean = fromWindows({ "AAAA.md": [0xc8, 0xb8, 0xc0, 0xc7], "BB.md": [0xc4, 0xa1], "note CCCC.md": [0x6e, 0x6f, 0x74, 0x65, 0x20, 0xb8, 0xde, 0xb8, 0xf0] });
    expect(readZip(korean).map(({ path }) => path)).toEqual(["회의.md", "치.md", "note 메모.md"]);
    expect(readZip(fromWindows({ "AAAA.md": [0x89, 0xef, 0x8b, 0x63], "BBBB.md": [0x83, 0x81, 0x83, 0x82] })).map(({ path }) => path)).toEqual(["会議.md", "メモ.md"]);
    // "é" of a Windows in another language could be a part of a Japanese letter, but nothing says that it is.
    expect(readZip(fromWindows({ "rAsumA.md": [0x72, 0x82, 0x73, 0x75, 0x6d, 0x82] }))[0]!.path).toBe("r\ufffdsum\ufffd.md");
    await bring({ files: [{ path: "Notes.zip", contentBase64: korean.toString("base64") }] });
    expect(titled("note 메모").body).toBe(`See [회의](solum://record/${titled("회의").id})`);
  });

  it("can hold one another, as Notion makes them", () => {
    const inner = writeZip([{ path: "Note.md", bytes: Buffer.from("# Note") }]);
    const other = writeZip([{ path: "Sub/Other.md", bytes: Buffer.from("[a](../Note.md)") }]), paths = (...zips: Buffer[]) => readZip(writeZip(zips.map((bytes, i) => ({ path: `Part-${i + 1}.zip`, bytes })))).map((file) => file.path);
    expect([paths(inner), paths(inner, other), paths(inner, inner)]).toEqual([["Note.md"], ["Note.md", "Sub/Other.md"], ["Part-1/Note.md", "Part-2/Note.md"]]);
    // One that lies among notes is a file of theirs.
    expect(readZip(writeZip([{ path: "a.md", bytes: Buffer.from("a") }, { path: "inner.zip", bytes: inner }])).map((file) => file.path)).toEqual(["a.md", "inner.zip"]);
  });

  it("never take two files of the same name, nor more than the limit", () => {
    const file = (path: string) => ({ path, bytes: Buffer.from("1234567890") });
    expect(() => writeZip([file("A.txt"), file("a.txt")])).toThrow("Two files of the same name");
    const zip = writeZip([file("a"), file("b")]);
    TRANSFER_LIMITS.bytes = 15;
    expect(() => readZip(zip)).toThrow("more than Solum takes at once");
    Object.assign(TRANSFER_LIMITS, limits, { files: 1 });
    expect(() => readZip(zip)).toThrow("more than Solum takes at once");
  });
});

describe("the lines at the top of a note", () => {
  const front = (...lines: string[]) => Object.fromEntries(splitFront(["---", ...lines, "---", "Body"].join("\n")).front);

  it("are read as what they are", () => {
    expect(front(
      'tags: [a, "b, c", \'d\'\'e\'] # mine', "aliases:", "- one", '- "two: three"', "count: 3", "version: 1.10", "code: 007", "id: 12345678901234567890", "done: true", "empty:",
      'title: "Say \\"hi\\""', "text: |", "  one", "    two", "", "  three", "folded: >-", "  a", "  b", "", "  c", "long: starts", "  goes on", "up: [[Other note]]", 'json: {"a": [1]}', "제목 하나: 값",
    )).toEqual({
      tags: ["a", "b, c", "d'e"], aliases: ["one", "two: three"], count: 3, version: "1.10", code: "007", id: "12345678901234567890", done: true, empty: null,
      title: 'Say "hi"', text: "one\n  two\n\nthree", folded: "a b\nc", long: "starts goes on", up: "[[Other note]]", json: { a: [1] }, "제목 하나": "값",
    });
    expect(front("people:", "  - name: Kim", "    role: lead", "  - name: Lee")).toEqual({ people: "- name: Kim\n  role: lead\n- name: Lee" });
  });

  it("stay in the text when they are something else", () => {
    for (const note of ["---\nJust a line\n---\nBody", "---\na: 1\n<% script %>\n---\nBody", "No lines"]) expect(splitFront(note)).toEqual({ front: new Map(), body: note });
  });

  it("come back from what Solum writes", () => {
    const values = {
      plain: "Plan for May", date: "2026-05-03", yes: "yes", number: "42", real: 42, half: -0.5, big: 1e21, truth: "true", not: false, none: null, blank: "", lines: "a\nb: c\n", quote: 'a "b" \\c', hash: "a #b",
      list: ["a", "b, c", "1", ""], mixed: [1, "a", null], empty: [], nested: { a: { b: [1, 2] } }, "odd: key": "x", "2026": 1, "#k": "- x", korean: "한글 값", link: "[[a]]", brace: "{a}", star: "*a", __proto__x: 1,
      slide: "one\u2028two\u2029three: 3", slides: ["a\u2028b", "c"], "key\u2028": "d",
    };
    const { front, body } = splitFront(frontText(Object.entries(values)) + "\n Body");
    expect(Object.fromEntries(front)).toEqual(values);
    expect(body).toBe("\n Body");
    expect(scalar("1.10")).toBe("1.10");
  });
});

describe("names and dates", () => {
  it("find the file that is meant, and none when it could be several", () => {
    const find = finder(["a/same.txt", "b/same.txt", "b/one.png", "c/Two.png", "note.md", "sub/note.md"]);
    expect(find("a/x.md", "same.txt", false)).toEqual({ path: "a/same.txt" });
    expect(find("a/x.md", "../b/same.txt", false)).toEqual({ path: "b/same.txt" });
    expect(find("c/x.md", "same.txt", true)).toEqual({ several: true });
    expect(find("c/x.md", "one.png", true)).toEqual({ path: "b/one.png" });
    expect(find("x.md", "c/two.PNG", true)).toEqual({ path: "c/Two.png" });
    expect(find("sub/x.md", "note.md", true)).toEqual({ path: "note.md" });
    expect(find("sub/x.md", "note.md", false)).toEqual({ path: "sub/note.md" });
    expect(find("x.md", "z/one.png", true)).toEqual({});
  });

  it("are such that every system takes them", () => {
    expect([safeName('a/b:c*"?'), safeName("  ..  "), safeName("CON"), safeName("nul.txt"), safeName("e\u0301. "), safeName("x".repeat(300)).length]).toEqual(["a-b-c---", "Untitled", "_CON", "_nul.txt", "é", 120]);
    const taken = new Set<string>();
    expect(["Same", "same", "SAME"].map((name) => freeName(name, ".txt", taken))).toEqual(["Same.txt", "same (2).txt", "SAME (3).txt"]);
  });

  it("keep the ending of a file, also when a long name loses its end", () => {
    const taken = new Set<string>(), long = "분기 실적 보고서 ".repeat(20);
    const [first, second] = [freeFile(`${long}.pdf`, taken), freeFile(`${long}초안.pdf`, taken)];
    expect(first).toMatch(/^분기 실적 .*[^ ]\.pdf$/);
    expect(second).toBe(first!.replace(/\.pdf$/, " (2).pdf"));
    expect(Buffer.byteLength(first!)).toBeLessThanOrEqual(120);
    expect(["photo.JPG", "archive.tar.gz", ".env", "no ending", "con.txt", "a:b.md ", "Vol. 1 of a very long story", "분기.한글문서"].map((name) => freeFile(name, new Set())))
      .toEqual(["photo.JPG", "archive.tar.gz", "env", "no ending", "_con.txt", "a-b.md", "Vol. 1 of a very long story", "분기.한글문서"]);
    // The same letters, written as one character or as a letter with its accent.
    expect(["é.md", "e\u0301.md"].map((name) => freeName(name.slice(0, -3), ".md", taken))).toEqual(["é.md", "e\u0301 (2).md"]);
  });

  it("are days of the user, and only real ones", () => {
    const zone = process.env.TZ;
    try {
      for (const TZ of ["Asia/Seoul", "America/Los_Angeles"]) {
        process.env.TZ = TZ;
        expect(["May 3, 2026", "3 May 2026", "2026/5/3", "2026. 5. 3.", "2026년 5월 3일", "2026年5月3日", "2026-05-03"].map(dateOf)).toEqual(Array(7).fill("2026-05-03"));
      }
      process.env.TZ = "Asia/Seoul";
      expect(dateOf("May 3, 2026 9:00 AM")).toBe("2026-05-03T00:00:00.000Z");
      expect(dateOf("2026-05-03T09:00")).toBe("2026-05-03T00:00:00.000Z");
      // As Notion writes it for somebody who uses it in Korean or Japanese.
      expect(["2026년 5월 3일 오후 2:00", "2026년 5월 3일 오전 1:00 (GMT-4)", "2026年5月3日 14:00", "2026/05/03 14:00", "2026/05/03 2:00 PM", "2026. 5. 3. 오후 2:00"].map(dateOf)).toEqual(Array(6).fill("2026-05-03T05:00:00.000Z"));
      expect(["2026년 5월 3일 오전 12:30", "2026년 5월 3일 오후 12:30", "2026년 5월 3일 오후 12:30 (GMT-3:30)"].map(dateOf)).toEqual(["2026-05-02T15:30:00.000Z", "2026-05-03T03:30:00.000Z", "2026-05-03T16:00:00.000Z"]);
    } finally {
      if (zone === undefined) delete process.env.TZ;
      else process.env.TZ = zone;
    }
    expect(dateOf("2026-05-03T00:00:00Z")).toBe("2026-05-03T00:00:00Z");
    expect(["2026-02-30", "soon", "3", "2026", "Version 3, 2026", "", "2026년 2월 30일 오후 2:00", "2026년 5월 3일 오후 14:00", "2026/05/03 24:10", "2026년 계획 회의 9:00"].map(dateOf)).toEqual(Array(10).fill(undefined));
  });

  it("of a table can be quoted", () => {
    expect(parseCsv('a,"b,c","d""e"\r\n1,"2\n3",\n\n')).toEqual([["a", "b,c", 'd"e'], ["1", "2\n3", ""]]);
    // An inch or a word in quotation marks within a cell takes none of the rows after it.
    expect(parseCsv('Name,Size\nScreen,27" wide\nThe "old" desk, "80, 60"\nLamp,3"\n')).toEqual([["Name", "Size"], ["Screen", '27" wide'], ['The "old" desk', " 80, 60"], ["Lamp", '3"']]);
  });
});

describe("importing into One DB", () => {
  it("shows an Obsidian vault first, then brings its titles, tags, fields, links and files", async () => {
    const root = await vault(), seen = await preview(root);
    expect(seen).toMatchObject({ format: "obsidian", counts: { create: 2, copy: 0, duplicate: 0, conflict: 0 }, leftOut: [], others: 0 });
    expect(seen.notes.find(({ title }) => title === "Solum plan")).toMatchObject({ source: "Projects/Solum plan.md", tags: ["work", "plan", "urgent"], links: 1, files: 1, missing: [], unclear: [] });
    expect(db.listRecords()).toEqual([]);

    expect(await importNotes(target(), { path: root }, RECORDS, seen.receipt)).toEqual({ created: 2, updated: 0, proposed: 0, failed: [] });
    const plan = titled("Solum plan"), meeting = titled("Meeting notes");
    expect(plan).toMatchObject({ type: "note", provenance: "file", status: "in_progress", dueAt: "2026-12-31", properties: { owner: "Kim", stage: 3 }, attachments: [{ name: "diagram.png", kind: "image", mimeType: "image/png" }] });
    expect(plan.body).toBe(`See [the meeting](solum://record/${meeting.id}) and ![[diagram.png]]. #urgent`);
    expect(meeting.body).toBe(`Discussed [Solum plan](solum://record/${plan.id}), [[Nobody wrote this]] and \`[[Solum plan]]\`.`);
    expect(await readFile(path.join(db.workspaceDir, plan.attachments[0]!.relativePath))).toEqual(Buffer.from(PNG));
  });

  it("brings a Notion export without its ids, with the rows of its tables", async () => {
    const { seen, created } = await bring(await notion());
    expect(seen.format).toBe("notion");
    expect(seen.notes.map(({ title }) => title).sort()).toEqual(["Buy milk, today", "Chapter one", "Reading", "Tasks", "Write a letter", "Write report", "Write report"]);
    expect(created).toBe(7);
    expect(titled("Reading").body).toBe(`[Chapter one](solum://record/${titled("Chapter one").id})`);
    expect(titled("Buy milk, today")).toMatchObject({ status: "done", dueAt: "2026-12-30", tags: ["home", "errand", "Tasks"], properties: { Owner: "Me" } });
    // What Solum has no field for is still there.
    expect(db.listRecords().find(({ properties }) => properties.Status === "Someday")).toMatchObject({ startAt: "2026-05-03", endAt: "2026-05-05", dueAt: "2026-05-05", status: "inbox" });
  });

  it("gives a page of Notion what its table says about it", async () => {
    const id = "b1b2c3d4e5f60718293a4b5c6d7e8f90";
    await bring(await put("table", { [`Tasks ${id}.csv`]: "Name,Status,Owner\nLetter,Done,Me\n", [`Tasks ${id}/Letter ${id.replace("b1", "c1")}.md`]: "# Letter\n\nDear\n" }));
    expect(titled("Letter")).toMatchObject({ body: "Dear", status: "done", properties: { Owner: "Me" }, partOf: [titled("Tasks").id] });
  });

  it("knows the same notes again, wherever they are by then, and what changed in them", async () => {
    const root = await vault();
    await bring(root);
    expect((await bring(root)).seen.counts).toEqual({ create: 0, copy: 0, update: 0, duplicate: 2, conflict: 0 });
    const files = await Promise.all(["Projects/Solum plan.md", "Meeting notes.md", "Projects/diagram.png"].map(async (name) => ({ path: "vault/" + name, contentBase64: (await readFile(path.join(root, name))).toString("base64") })));
    expect((await preview({ files })).counts.duplicate).toBe(2);
    const zip = writeZip(files.map((file) => ({ path: file.path, bytes: Buffer.from(file.contentBase64, "base64") })));
    expect((await preview({ files: [{ path: "vault.zip", contentBase64: zip.toString("base64") }] })).counts.duplicate).toBe(2);

    // Only one of its fields.
    const note = path.join(root, "Projects/Solum plan.md"), before = await readFile(note, "utf8");
    await writeFile(note, before.replace("In progress", "Done"));
    expect((await preview(root)).notes.find(({ title }) => title === "Solum plan")).toMatchObject({ action: "update", fields: ["status"] });
    // Only one of its files.
    await writeFile(note, before);
    await writeFile(path.join(root, "Projects/diagram.png"), "other");
    expect((await preview(root)).notes.find(({ title }) => title === "Solum plan")).toMatchObject({ action: "update", fields: ["files"] });
    // A note of the same path in another folder is another note.
    expect((await preview(await put("other", { "Meeting notes.md": "Something else" }))).notes[0]).toMatchObject({ action: "conflict", because: "title" });
  });

  it("never overwrites a record: it is skipped, or copied under another name", async () => {
    const root = await vault(), mine = db.createRecord({ type: "note", title: "meeting notes", body: "Mine", provenance: "user_direct" });
    expect(await bring(root)).toMatchObject({ created: 1, seen: { counts: { create: 1, conflict: 1 } } });
    // Nobody can say that the link means the user's own note.
    expect(titled("Solum plan").body).toContain("[[Meeting notes|the meeting]]");
    const { seen } = await bring(root, { ...RECORDS, conflicts: "copy" });
    expect(seen.notes.find(({ title }) => title === "Meeting notes")).toMatchObject({ action: "copy", target: "Meeting notes (2)" });
    expect(titled("Meeting notes (2)").body).toContain(`(solum://record/${titled("Solum plan").id})`);
    expect(db.getRecord(mine.id)!.body).toBe("Mine");
  });

  it("keeps several notes of one title in a folder", async () => {
    const root = await put("same", { "a/Index.md": "One", "b/Index.md": "Two", "c.md": "[[Index]] [[a/Index]]" });
    expect((await bring(root)).created).toBe(3);
    const one = db.listRecords().find(({ body }) => body === "One")!;
    expect(titled("c").body).toBe(`[[Index]] [Index](solum://record/${one.id})`);
  });

  it("writes nothing when a note, a file or the database changed since the preview", async () => {
    const root = await vault(), source = { path: root }, seen = await preview(root);
    const refused = (receipt = seen.receipt, options = RECORDS) => expect(importNotes(target(), source, options, receipt)).rejects.toThrow(StaleImportError);
    const note = path.join(root, "Meeting notes.md"), before = await readFile(note);
    await writeFile(note, "Changed");
    await refused();
    await writeFile(note, before);
    await writeFile(path.join(root, "Projects/diagram.png"), "changed");
    await refused();
    await writeFile(path.join(root, "Projects/diagram.png"), PNG);
    await refused(seen.receipt, { ...RECORDS, conflicts: "copy" });
    const record = db.createRecord({ type: "note", title: "Solum plan", provenance: "user_direct" });
    await refused();
    db.deleteRecord(record.id);
    expect(db.listRecords()).toEqual([]);
    expect((await importNotes(target(), source, RECORDS, seen.receipt)).created).toBe(2);
  });

  it("leaves nothing behind when one record cannot be written", async () => {
    const root = await vault();
    db.sqlite.exec("CREATE TRIGGER full BEFORE INSERT ON attachments BEGIN SELECT RAISE(ABORT, 'the disk is full'); END");
    await expect(bring(root)).rejects.toThrow("the disk is full");
    expect([db.listRecords(), await readdir(path.join(db.workspaceDir, "uploads"))]).toEqual([[], []]);
    db.sqlite.exec("DROP TRIGGER full");
    expect((await bring(root)).created).toBe(2);
  });

  it("leaves a link alone that only looks like one of its own", async () => {
    await bring(await put("inner", { "a.md": "[x](import:y)" }));
    expect(titled("a").body).toBe("[x](import:y)");
  });

  it("takes a table that a note links to as its file, and any other as rows", async () => {
    const root = await put("tables", { "Note.md": "[data](data.csv)", "data.csv": "Name\nOne\n", "other.csv": "Name\nTwo\n" });
    expect((await bring(root)).seen.notes.map(({ title, files }) => [title, files])).toEqual([["Note", 1], ["Two", 0]]);
  });

  it("says which files are missing, and does not guess between two of one name", async () => {
    const { seen } = await bring(await put("files", {
      "a/same.txt": "1", "b/same.txt": "2",
      "c/Note.md": "[one](same.txt) [two](../a/same.txt) ![[gone.png]] [web](https://example.com/x.pdf) [mail](mailto:a@b.c) [[v1.2]]",
    }));
    expect(seen.notes[0]).toMatchObject({ files: 1, missing: ["gone.png"], unclear: ["same.txt"] });
    expect(await readFile(path.join(db.workspaceDir, titled("Note").attachments[0]!.relativePath), "utf8")).toBe("1");
  });

  it("finds a file or a note with brackets in its name, as a second download has them", async () => {
    const { seen } = await bring(await put("brackets", {
      "Trip.md": '![](photo(1).png) ![b](img%20(2).png "Second") ![](<my scan (3).png>)\n\n[Plan](note%20(1).md#When) `![](photo(1).png)` [web](https://example.com/A_(b))',
      "photo(1).png": PNG, "img (2).png": PNG, "my scan (3).png": PNG, "note (1).md": "The plan",
    }));
    expect(seen.notes.find(({ title }) => title === "Trip")).toMatchObject({ files: 3, missing: [], links: 1 });
    expect(titled("Trip").attachments.map(({ name }) => name).sort()).toEqual(["img (2).png", "my scan (3).png", "photo(1).png"]);
    expect(titled("Trip").body.split("\n\n")[1]).toBe(`[Plan](solum://record/${titled("note (1)").id}) \`![](photo(1).png)\` [web](https://example.com/A_(b))`);
  });

  it("follows no links out of the folder, and names what it cannot read", async () => {
    const root = await put("links", { "ok.md": "ok", "korean.md": Buffer.from([0xb0, 0xa1, 0xb3, 0xaa]) });
    await writeFile(path.join(dir, "secret.md"), "secret");
    await symlink(path.join(dir, "secret.md"), path.join(root, "secret.md"));
    const { seen, created } = await bring(root);
    expect([created, seen.leftOut]).toEqual([1, [{ path: "secret.md", reason: "link" }, { path: "korean.md", reason: "encoding" }]]);
    expect((await preview({ files: [{ path: "../x.md", contentBase64: "" }, { path: "y.md", contentBase64: "" }] })).leftOut).toEqual([{ path: "../x.md", reason: "outside" }]);
  });

  it("looks at sizes before it reads, and leaves alone what no note uses", async () => {
    const root = await vault({ "film.mp4": "x".repeat(5000) });
    TRANSFER_LIMITS.bytes = 1000;
    expect((await preview(root)).counts.create).toBe(2);
    TRANSFER_LIMITS.bytes = 100;
    await expect(preview(root)).rejects.toThrow("more than Solum takes at once");
    await expect(preview({ files: [{ path: "a.md", contentBase64: "A".repeat(200) }] })).rejects.toThrow("more than Solum takes at once");
    Object.assign(TRANSFER_LIMITS, limits, { files: 2 });
    await expect(preview(root)).rejects.toThrow("more than Solum takes at once");
  });

  it("refuses a chosen file whose Base64 is malformed, and takes the forms a browser sends", async () => {
    const hello = Buffer.from("Hello").toString("base64");
    for (const contentBase64 of [hello, hello.slice(0, -1), `data:text/markdown;base64,${hello}`, ` ${hello.slice(0, 4)}\n${hello.slice(4)} `]) {
      expect((await preview({ files: [{ path: "note.md", contentBase64 }] })).notes[0], contentBase64).toMatchObject({ title: "note", action: "create" });
    }
    // Nonzero trailing bits, a stray character and extra padding would all decode to "Hello" with Buffer.from.
    for (const contentBase64 of ["SGVsbG9=", "SGVs!bG8=", "SGVsbG8==", "SGVs=bG8=", "A"]) {
      await expect(preview({ files: [{ path: "note.md", contentBase64 }] }), contentBase64).rejects.toThrow("This file is not valid base64: note.md");
    }
    await expect(bring({ files: [{ path: "note.md", contentBase64: "SGVsbG9=" }] })).rejects.toThrow("This file is not valid base64: note.md");
    expect(db.listRecords()).toEqual([]);
  });

  it("asks for a folder or a zip that is there", async () => {
    await expect(preview("vault")).rejects.toThrow("Give the whole path");
    await expect(preview(path.join(dir, "nothing"))).rejects.toThrow("There is no folder or zip file at");
  });
});

describe("importing into a memory", () => {
  it("proposes pages where there are none, with links that still work", async () => {
    const { seen, proposed, failed } = await bring(await notion(), PAGES);
    expect([proposed, failed]).toEqual([7, []]);
    expect(seen.notes.map(({ target }) => target)).toContain("04-stm/imported/Reading/Chapter one.md");
    expect(new Set(seen.notes.map(({ target }) => target)).size).toBe(7);
    const reading = (await memory.listProposals()).find(({ path }) => path === "04-stm/imported/Reading.md")!;
    expect(reading).toMatchObject({ provenance: "file", status: "pending" });
    expect(reading.content).toContain("[Chapter one](Reading/Chapter%20one.md)");
    // What waits already is not proposed twice.
    expect((await bring(await notion(), PAGES)).seen.counts).toMatchObject({ duplicate: 7 });
  });

  it("keeps links that name a folder, and those to one of several notes of a name", async () => {
    const root = await put("folders", {
      "Home.md": "[[People/Kim]], [[People/Kim|the lead]], [[Projects/Plan#Goals]] and [[Kim]].\n", "People/Kim.md": "Lead\n",
      "Archive/Plan.md": "Old\n", "Projects/Plan.md": "New\n", "Projects/Week.md": "See [[Plan]].\n",
    });
    await bring(root, PAGES);
    for (const { id } of await memory.listProposals()) await memory.commitWrite(id, "me", "user_direct");
    const index = pageIndex(await memory.outlines()), leadsTo = async (path: string) => resolveLinks(path, (await memory.read(path)).content, index, () => "").map((link) => [link.label, link.path]);
    const at = (path: string) => `04-stm/imported/${path}.md`;
    expect(await leadsTo(at("Home"))).toEqual([["People/Kim", at("People/Kim")], ["the lead", at("People/Kim")], ["Projects/Plan", at("Projects/Plan")], ["Kim", at("People/Kim")]]);
    expect(await leadsTo(at("Projects/Week"))).toEqual([["Plan", at("Projects/Plan")]]);
    expect((await bring(root, PAGES)).seen.counts).toMatchObject({ duplicate: 5 });
  });

  it("leaves a table whole when a link in it gets another page", async () => {
    // Its page has another name, because there is one already.
    const { currentRevision } = await memory.status();
    await memory.proposeWrite({ path: "04-stm/imported/Kim.md", layer: "stm", content: "# Mine\n", mode: "replace", baseRevision: currentRevision, authorModel: "me", provenance: "user_direct", evidenceRefs: [] });
    const root = await put("table", { "Kim.md": "Lead\n", "Team.md": "| Who | Since |\n| --- | --- |\n| [[Kim\\|김 팀장]] | 2024 |\n| [[Kim]] | 2025 |\n" });
    await bring(root, { ...PAGES, conflicts: "copy" });
    const { content } = (await memory.listProposals()).find(({ path }) => path === "04-stm/imported/Team.md")!;
    expect(content).toContain("| [[04-stm/imported/Kim-2\\|김 팀장]] | 2024 |\n| [[04-stm/imported/Kim-2\\|Kim]] | 2025 |");
  });

  it("keeps every field, and copies beside a page that is something else", async () => {
    const root = await vault(), { currentRevision } = await memory.status();
    await memory.proposeWrite({ path: "04-stm/imported/Meeting notes.md", layer: "stm", content: "# Mine\n", mode: "replace", baseRevision: currentRevision, authorModel: "me", provenance: "user_direct", evidenceRefs: [] });
    expect((await bring(root, PAGES)).seen.counts).toMatchObject({ create: 1, conflict: 1 });
    const plan = (await memory.listProposals()).find(({ path }) => path.endsWith("Solum plan.md"))!;
    expect(Object.fromEntries(splitFront(plan.content).front)).toEqual({ title: "Solum plan", tags: ["work", "plan", "urgent"], status: "in_progress", due: "2026-12-31", owner: "Kim", stage: 3, imported_from: "Projects/Solum plan.md" });
    const copy = { ...PAGES, conflicts: "copy" as const };
    expect((await bring(root, copy)).seen.notes.find(({ title }) => title === "Meeting notes")).toMatchObject({ action: "copy", target: "04-stm/imported/Meeting notes-2.md" });
    expect((await bring(root, copy)).seen.notes.find(({ title }) => title === "Meeting notes")).toMatchObject({ action: "duplicate" });
    expect((await memory.read("04-stm/imported/Meeting notes.md")).content).toBe("# Mine\n");
  });

  it("writes what waits once for all notes, not once more for each", async () => {
    const root = await put("many", Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`Note ${i}.md`, `Text ${i}`])));
    const save = vi.spyOn(memory as unknown as { save(path: string): Promise<void> }, "save");
    expect(await bring(root, PAGES)).toMatchObject({ created: 0, proposed: 40, failed: [] });
    expect(save.mock.calls.filter(([file]) => file === ".solum-meta/state.json")).toHaveLength(1);
    expect((await memory.status()).pendingProposals).toBe(40);
  });

  it("goes only into the memory and the pages that the preview was for", async () => {
    const root = await vault(), seen = await preview(root, PAGES);
    await expect(importNotes({ ...target(), instance: "b" }, { path: root }, PAGES, seen.receipt)).rejects.toThrow(StaleImportError);
    // A page that appears right after the plan stays, and the rest goes on.
    const propose = memory.proposeAll.bind(memory), page = path.join(memory.rootDir, "04-stm/imported/Meeting notes.md");
    memory.proposeAll = async (inputs) => {
      await mkdir(path.dirname(page), { recursive: true });
      await writeFile(page, "Theirs");
      return propose(inputs);
    };
    expect(await importNotes(target(), { path: root }, PAGES, seen.receipt)).toEqual({
      created: 0, updated: 0, proposed: 1, failed: [{ source: "Meeting notes.md", reason: { key: "There is a page at {path} by now.", params: { path: "04-stm/imported/Meeting notes.md" } } }],
    });
    expect(await readFile(page, "utf8")).toBe("Theirs");
  });
});

describe("exporting", () => {
  const same = ({ title, body, type, status, priority, dueAt, startAt, endAt, tags, properties }: OneDbRecord) => ({ title, body, type, status, priority, dueAt, startAt, endAt, tags, properties });

  it("and importing into an empty workspace gives back the same records, files and links", async () => {
    const whole = db.createRecord({
      type: "project", title: 'Plan: "A/B" #1', status: "in_progress", priority: "high", tags: ["두 단어", "a, b"], dueAt: "2026-12-31", startAt: "2026-12-01T09:00:00.000Z", endAt: "2026-12-01T10:00:00.000Z", provenance: "user_direct",
      properties: { count: 3, code: "007", yes: true, empty: "", none: null, nested: { a: [1] }, list: ["x"], status: "mine", due: "never", " odd ": 1, "Due  Date": "x", Tags: "y" }, body: "  indented  \n\n---\nnot: front\n---\n#tag stays in the text, like [[Part]]\n\n",
    });
    const part = db.createRecord({ type: "task", title: "Part", body: `[the (plan)](solum://record/${whole.id}) [gone](solum://record/none) [file](x.pdf)`, provenance: "user_direct", properties: withTaskExecutionTarget({}, { target: "delegate", assignee: "Mina: 1" }) });
    setPartOf(db, part.id, whole.id, true);
    for (const bytes of ["one", "two", "three"]) db.addAttachment({ recordId: whole.id, name: bytes === "three" ? "SAME.txt" : "same.txt", mimeType: "text/plain", bytes: Buffer.from(bytes) });
    const { files, records, leftOut } = await exportNotes(db, { records: true });
    expect([records, leftOut, files.filter(({ path }) => path.startsWith("attachments/")).map(({ path, bytes }) => [path, text(bytes)])]).toEqual([2, [], [
      ["attachments/Plan- -A-B- -1/same.txt", "one"], ["attachments/Plan- -A-B- -1/same (2).txt", "two"], ["attachments/Plan- -A-B- -1/SAME (3).txt", "three"],
    ]]);
    expect(text(files.find(({ path }) => path === "records/Part.md")!.bytes)).toContain("[the (plan)](Plan-%20-A-B-%20-1.md)");

    const other = new OneDb({ workspaceDir: path.join(dir, "other") });
    try {
      const zip = { files: [{ path: "solum.zip", contentBase64: writeZip(files).toString("base64") }] };
      expect(await bring(zip, RECORDS, other)).toMatchObject({ created: 2, seen: { format: "solum" } });
      const [newWhole, newPart] = [titled(whole.title, other), titled("Part", other)];
      expect(same(newWhole)).toEqual(same(db.getRecord(whole.id)!));
      expect(same(newPart)).toEqual({ ...same(db.getRecord(part.id)!), body: `[the (plan)](solum://record/${newWhole.id}) [gone](solum://record/none) [file](x.pdf)` });
      expect(newPart.partOf).toEqual([newWhole.id]);
      expect(readTaskExecutionTarget(newPart)).toEqual({ target: "delegate", assignee: "Mina: 1" });
      expect(await Promise.all(newWhole.attachments.map(({ relativePath }) => readFile(path.join(other.workspaceDir, relativePath), "utf8")))).toEqual(["one", "two", "three"]);
      expect((await preview(zip, RECORDS, other)).counts.duplicate).toBe(2);
    } finally {
      other.close();
    }
    // Here they still are.
    expect((await preview({ files: files.map(({ path, bytes }) => ({ path: "x/" + path, contentBase64: Buffer.from(bytes).toString("base64") })) })).notes.map(({ because }) => because)).toEqual(["record", "record"]);
  });

  it("keeps notes and tables that are attached to a record as its files, and every kind of record", async () => {
    const record = db.createRecord({ type: "note", title: "With files", provenance: "user_direct" });
    db.createRecord({ type: "dashboard", title: "Board", provenance: "user_direct" });
    db.createRecord({ type: "capture", title: "Seen", provenance: "ocr" });
    const attached: [string, Buffer][] = [
      ["attachment.md", Buffer.from("---\nsolum_id: x\n---\n# Not a note\n[[With files]]")], ["rows.csv", Buffer.from("Name,Status\nTest row,done")], ["plain.txt", Buffer.from("x")],
      ["korean.md", Buffer.from([0xb0, 0xa1, 0xff, 0])], ["inner.zip", writeZip([{ path: "a.md", bytes: Buffer.from("a") }])],
    ];
    for (const [name, bytes] of attached) db.addAttachment({ recordId: record.id, name, mimeType: "application/octet-stream", bytes });
    const { files, records, captures } = await exportNotes(db, { records: true });
    expect([records, captures]).toEqual([2, 1]);
    const zip = { files: [{ path: "solum.zip", contentBase64: writeZip(files).toString("base64") }] }, other = new OneDb({ workspaceDir: path.join(dir, "other") });
    try {
      expect(await bring(zip, RECORDS, other)).toMatchObject({ created: 2, seen: { leftOut: [], notes: [{ title: "Board", missing: [] }, { title: "With files", files: 5, missing: [], unclear: [] }] } });
      expect(titled("Board", other)).toMatchObject({ type: "dashboard", properties: {}, provenance: "file" });
      const back = titled("With files", other).attachments;
      expect(await Promise.all(back.map(async ({ name, relativePath }) => [name, await readFile(path.join(other.workspaceDir, relativePath))]))).toEqual(attached);
    } finally {
      other.close();
    }
  });

  it("brings a task that repeats up to date in the other workspace, with one open task", async () => {
    const there = new OneDb({ workspaceDir: path.join(dir, "there") }), again = async () => { const { files } = await exportNotes(db, { records: true }); return bring({ files: [{ path: "solum.zip", contentBase64: writeZip(files).toString("base64") }] }, RECORDS, there); }, openOnes = () => there.listRecords({ type: "task" }).filter(({ status }) => status === "todo");
    try {
      const { id } = db.createRecord({ type: "task", title: "Rent", status: "todo", provenance: "user_direct", dueAt: "2030-01-05", repeat: { rule: "FREQ=MONTHLY" } });
      await again();
      db.updateRecord(id, { status: "done" });
      await again();
      expect(openOnes().map(({ dueAt }) => dueAt)).toEqual(["2030-02-05"]);
      // And once more, now that the first one is closed on both sides.
      db.updateRecord(db.listRecords().find(({ status }) => status === "todo")!.id, { status: "done" });
      await again();
      expect(openOnes().map(({ dueAt }) => dueAt)).toEqual(["2030-03-05"]);
      expect(new Set(there.listRecords().map(({ repeat }) => repeat!.series)).size).toBe(1);
      // One that is opened again there takes back what came after it.
      there.updateRecord(there.listRecords().find(({ dueAt }) => dueAt === "2030-02-05")!.id, { status: "todo" });
      expect(openOnes().map(({ dueAt }) => dueAt)).toEqual(["2030-02-05"]);
    } finally { there.close(); }
  });

  it.each<[string, (there: OneDb) => void, string[]]>([
    ["it is in progress here and done there", (there) => there.updateRecord(there.listRecords()[0]!.id, { status: "in_progress" }), ["2030-01-05"]],
    ["it was done on both sides", (there) => there.updateRecord(there.listRecords()[0]!.id, { status: "done" }), ["2030-02-05"]],
    ["the next one was thrown away here", (there) => {
      there.updateRecord(there.listRecords()[0]!.id, { status: "done" });
      new RecordTrash(there).put(there.listRecords().find(({ status }) => status === "todo")!.id, "desktop_ui");
    }, []],
  ])("never makes a repeating task twice when %s", async (_name, change, open) => {
    const there = new OneDb({ workspaceDir: path.join(dir, "there") });
    const again = async () => { const { files } = await exportNotes(db, { records: true }); return bring({ files: [{ path: "solum.zip", contentBase64: writeZip(files).toString("base64") }] }, RECORDS, there); };
    const openOnes = () => there.listRecords({ type: "task" }).filter(({ status }) => status !== "done").map(({ dueAt }) => dueAt);
    try {
      const { id } = db.createRecord({ type: "task", title: "Rent", status: "todo", provenance: "user_direct", dueAt: "2030-01-05", repeat: { rule: "FREQ=MONTHLY" } });
      await again();
      change(there);
      db.updateRecord(id, { status: "done" });
      // One further than here.
      if (open[0] === "2030-02-05") db.updateRecord(db.listRecords().find(({ status }) => status === "todo")!.id, { status: "done" });
      await again();
      expect(openOnes()).toEqual(open);
      for (const { id } of there.listRecords().filter(({ status }) => status !== "done")) there.updateRecord(id, { status: "done" });
      const dues = there.listRecords({ type: "task" }).map(({ dueAt }) => dueAt);
      expect(new Set(dues).size).toBe(dues.length);
    } finally { there.close(); }
  });

  it("takes along how a task repeats, and lets a copy here be a series of its own", async () => {
    const first = db.createRecord({ type: "task", title: "Rent", provenance: "user_direct", dueAt: "2030-01-05", repeat: { rule: "FREQ=MONTHLY" }, properties: { repeat: "by hand" } });
    db.updateRecord(first.id, { title: "Rent and repair" }, "desktop_ui", "one");
    db.updateRecord(first.id, { status: "done" }, "desktop_ui");
    const { files } = await exportNotes(db, { records: true }), zip = { files: [{ path: "solum.zip", contentBase64: writeZip(files).toString("base64") }] };
    expect(files.map(({ bytes }) => text(bytes)).join()).toContain('repeat: {"rule":"FREQ=MONTHLY;BYMONTHDAY=5","at":"2030-02-05"');
    const tasks = (from: OneDb) => from.listRecords({ type: "task" }).sort((a, b) => a.dueAt!.localeCompare(b.dueAt!)), other = new OneDb({ workspaceDir: path.join(dir, "other") });
    try {
      await bring(zip, RECORDS, other);
      const [done, next] = tasks(other);
      expect([done, next]).toMatchObject([{ status: "done", properties: { repeat: "by hand" }, repeat: { keep: { title: "Rent" }, next: next!.id, closed: expect.any(String) } }, { title: "Rent", status: "todo", repeat: { rule: "FREQ=MONTHLY;BYMONTHDAY=5", at: "2030-02-05" } }]);
      other.updateRecord(next!.id, { status: "done" }, "desktop_ui");
      expect(tasks(other).map(({ dueAt, status }) => [dueAt, status])).toEqual([["2030-01-05", "done"], ["2030-02-05", "done"], ["2030-03-05", "todo"]]);
    } finally {
      other.close();
    }
    await bring(zip, { ...RECORDS, conflicts: "copy" });
    expect([tasks(db).length, new Set(tasks(db).map(({ repeat }) => repeat!.series)).size]).toEqual([4, 2]);
    // What somebody else calls so is a property.
    await bring(await put("others", { "Plan.md": "---\nrepeat: weekly\n---\nText\n" }));
    expect(titled("Plan")).toMatchObject({ properties: { repeat: "weekly" } });
    expect(titled("Plan").repeat).toBeUndefined();
  });

  it("takes only the chosen records, and says which attachments are not in it", async () => {
    const record = db.createRecord({ type: "note", title: "One", provenance: "user_direct" });
    db.createRecord({ type: "note", title: "Two", provenance: "user_direct" });
    const gone = db.addAttachment({ recordId: record.id, name: "gone.txt", mimeType: "text/plain", bytes: Buffer.from("x") });
    db.addAttachment({ recordId: record.id, name: "Folder", mimeType: "text/plain", kind: "folder", bytes: Buffer.from("x") });
    await rm(path.join(db.workspaceDir, gone.relativePath));
    const { files, leftOut } = await exportNotes(db, { records: true, ids: [record.id] });
    expect(files.map(({ path }) => path)).toEqual(["records/One.md", "solum-export.json"]);
    expect(leftOut).toEqual([{ record: "One", name: "gone.txt", reason: "missing" }, { record: "One", name: "Folder", reason: "folder" }]);
  });

  it("holds the pages of a memory, which go back to where they were", async () => {
    const { currentRevision } = await memory.status(), content = "---\nodd: [\n---\n# Page\n\n[[Other]]\n";
    const { id } = await memory.proposeWrite({ path: "03-mtm/wiki/Page.md", layer: "mtm", content, mode: "replace", baseRevision: currentRevision, authorModel: "me", provenance: "user_direct", evidenceRefs: [] });
    await memory.commitWrite(id, "me", "user_direct");
    db.createRecord({ type: "note", title: "A record", provenance: "user_direct" });
    const { files, pages } = await exportNotes(db, { records: true, memory });
    expect(pages).toBeGreaterThan(0);
    const folder = path.join(dir, "out");
    await writeFolder(folder, files);
    expect((await preview(folder)).others).toBe(pages);
    memory = new MemoryForestAdapter(path.join(dir, "empty"));
    await memory.init();
    const { seen } = await bring(folder, PAGES);
    expect(seen.others).toBe(1);
    expect((await memory.listProposals()).find(({ path }) => path === "03-mtm/wiki/Page.md")!.content).toBe(content);
  });

  it("into a folder is all or nothing, and never into one that holds something", async () => {
    const files = [{ path: "a/b.md", bytes: Buffer.from("x") }];
    await mkdir(path.join(dir, "empty folder"));
    for (const name of ["new", "empty folder"]) {
      await writeFolder(path.join(dir, name), files);
      expect(await readFile(path.join(dir, name, "a/b.md"), "utf8")).toBe("x");
      await expect(writeFolder(path.join(dir, name), files)).rejects.toThrow("already");
    }
    await mkdir(path.join(dir, "real"));
    await symlink(path.join(dir, "real"), path.join(dir, "link"));
    await expect(writeFolder(path.join(dir, "link"), files)).rejects.toThrow("already");
    await expect(writeFolder(path.join(dir, "no/where"), files)).rejects.toThrow("There is no folder at");
    await expect(writeFolder(path.join(dir, "half"), [...files, { path: "a/b.md/c", bytes: Buffer.from("x") }])).rejects.toThrow();
    expect((await readdir(dir)).filter((name) => name.startsWith(".") || name === "half")).toEqual([]);
  });
});
