import { randomBytes } from "node:crypto";
import { appendFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { readdir, statfs } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { OneDb } from "../db/oneDb.js";
import { DEFAULT_EXCLUSION_RULES as rules } from "../security/ingestFilter.js";
import { ROOM } from "./repriseFiles.js";
import { migrateRepriseExport } from "./repriseMigration.js";
import { measureRepriseLibrary } from "./repriseSize.js";
import { withRepriseLibrary } from "./repriseVault.js";
import { MOMENTS, recoveryKeyOf, sealFile, writeEncryptedLibrary } from "./testVault.js";

vi.mock("node:fs/promises", async (original) => {
  const real = await original<typeof import("node:fs/promises")>();
  return { ...real, statfs: vi.fn(real.statfs), readdir: vi.fn(real.readdir) };
});

const master = randomBytes(32);
let dir: string, root: string, library: string, db: OneDb;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "solum-size-"));
  root = join(dir, "Reprise");
  library = join(root, "library.sqlite");
  for (const name of ["captures/2026", "meetings", "imports", "archive/2026-12-01"]) mkdirSync(join(root, name), { recursive: true });
  db = new OneDb({ workspaceDir: join(dir, "workspace") });
});
afterEach(() => { vi.mocked(statfs).mockReset(); vi.mocked(readdir).mockReset(); db.close(); rmSync(dir, { recursive: true, force: true }); });

const put = (path: string, length: number) => writeFileSync(join(root, path), Buffer.concat([Buffer.from("\0\0\0\x18ftypheic", "latin1"), Buffer.alloc(length - 12)]));
const measure = (source = root) => measureRepriseLibrary({ source, db });
const row = (id: string, kind: string, image: string, small = "", video: string | null = null) =>
  `INSERT INTO moments VALUES ('${id}', 1900000000, 'Notes', 'com.example.notes', 'Page ${id}', 'Secret text', '${image}', '${small}', ${video ? `'${video}'` : "NULL"}, NULL, 0, '${kind}', 0, NULL, 1);`;
const rows = [
  row("a", "screen", "captures/2026/a.heic", "captures/2026/a-thumb.heic"), row("b", "screen", "", "captures/old-thumb.heic", "archive/2026-12-01/m.mp4"),
  row("c", "screen", ""), row("gone", "screen", "captures/gone.heic"), row("out", "screen", "../secret.heic"), row("link", "screen", "captures/link.heic"),
  row("m", "meeting", "", "", "meetings/m.m4a"),
].join("\n");
const files = () => {
  put("captures/2026/a.heic", 5000); put("captures/2026/a-thumb.heic", 300); put("captures/old-thumb.heic", 200);
  put("meetings/m.m4a", 9000); put("archive/2026-12-01/m.mp4", 70_000);
  writeFileSync(join(dir, "secret.heic"), Buffer.alloc(1e6));
  symlinkSync(join(dir, "secret.heic"), join(root, "captures/link.heic"));
};
const plain = () => { const source = new DatabaseSync(library); source.exec(MOMENTS + rows); source.close(); };

it("counts what an encrypted library would bring without its key, and says what it cannot know", async () => {
  files();
  put("captures/.hidden.heic", 400); put("imports/x.png", 600); put("imports/talk.mp3", 700); put("captures/notes.txt", 800);
  writeEncryptedLibrary(library, master, MOMENTS + rows);
  const before = readFileSync(library), { size } = statSync(library);
  const found = await measure();
  expect(found).toMatchObject({
    encrypted: true, libraryBytes: size, here: 0, unread: false,
    // The small picture beside a large one does not come. That of a screen in a movie does.
    pictures: { count: 3, bytes: 5800 }, recordings: { count: 2, bytes: 9700 }, movies: { count: 1, bytes: 70_000 },
  });
  expect([found.screens, found.transcripts]).toEqual([undefined, undefined]);
  expect(found.needs).toEqual({ text: Math.ceil(size * 2.1), files: Math.ceil(size * 2.1) + 15_500 + ROOM });
  expect(found.freeBytes).toBeGreaterThan(0);
  // It leaves nothing behind, on either side.
  expect([readFileSync(library).equals(before), readdirSync(root).sort()]).toEqual([true, ["archive", "captures", "imports", "library.sqlite", "meetings"]]);
  expect(db.listRecords({}).length).toBe(0);
});

it("counts exactly where the library can be read, by the rules of the import", async () => {
  files();
  plain();
  // Neither what is gone nor what is elsewhere or behind a link, which the import does not bring either.
  const found = await measure();
  expect(found).toMatchObject({ encrypted: false, screens: 6, transcripts: 1, pictures: { count: 2, bytes: 5200 }, recordings: { count: 1, bytes: 9000 }, movies: { count: 1, bytes: 70_000 } });
  expect(found.needs.text).toBe(statSync(library).size);
  expect(JSON.stringify(found)).not.toContain("Secret");
  // The file itself does as well as its folder.
  expect(await measure(library)).toMatchObject({ pictures: { count: 2 } });
});

it("does not count again what an import has brought", async () => {
  const seal = (path: string, head: string, length: number) => writeFileSync(join(root, path), sealFile(Buffer.concat([Buffer.from(head, "latin1"), randomBytes(length)]), master));
  seal("captures/a.heic", "\0\0\0\x18ftypheic", 3000);
  seal("meetings/m.m4a", "\0\0\0\x1cftypM4A ", 4000);
  writeEncryptedLibrary(library, master, MOMENTS + row("a", "screen", "captures/a.heic") + row("m", "meeting", "", "", "meetings/m.m4a"));
  const report = await withRepriseLibrary({ source: root, recoveryKey: recoveryKeyOf(master), db }, (sourcePath, from) => migrateRepriseExport({ sourcePath, db, rules, files: from }));
  expect(report).toMatchObject({ pictures: 1, recordings: 1, errors: [] });
  seal("captures/new.heic", "\0\0\0\x18ftypheic", 1000);
  expect(await measure()).toMatchObject({ here: 2, pictures: { count: 1 }, recordings: { count: 0, bytes: 0 } });
});

it("says when there is no room, when that is not known, and when a folder cannot be looked at", async () => {
  files();
  writeEncryptedLibrary(library, master, MOMENTS + rows);
  vi.mocked(statfs).mockResolvedValueOnce({ bavail: 5, bsize: 4096 } as never);
  const tight = await measure();
  expect(tight.freeBytes).toBe(20_480);
  expect(tight.needs.text).toBeGreaterThan(tight.freeBytes!);
  vi.mocked(statfs).mockRejectedValueOnce(new Error("no answer"));
  expect((await measure()).freeBytes).toBe(null);
  vi.mocked(readdir).mockRejectedValueOnce(Object.assign(new Error("no"), { code: "EACCES" }));
  expect(await measure()).toMatchObject({ unread: true, pictures: { count: 0 }, recordings: { count: 1 } });
  // One that is not there has nothing in it, which is known.
  rmSync(join(root, "imports"), { recursive: true });
  expect((await measure()).unread).toBe(false);
});

it("refuses what is no library, and stops when nobody waits for it", async () => {
  await expect(measure()).rejects.toThrow("No library of Reprise");
  await expect(measure(join(dir, "nowhere"))).rejects.toThrow("No library of Reprise");
  writeFileSync(library, Buffer.alloc(5000));
  await expect(measure()).rejects.toThrow("damaged");
  rmSync(library);
  plain();
  const whole = readFileSync(library);
  writeFileSync(library, Buffer.concat([whole.subarray(0, 100), Buffer.alloc(whole.length - 100, 7)]));
  await expect(measure()).rejects.toThrow("damaged");
  writeFileSync(library, whole);
  await expect(measureRepriseLibrary({ source: root, db, signal: AbortSignal.abort() })).rejects.toThrow("aborted");
});

it("knows only the size of an export, and does not look at the files beside it", async () => {
  files();
  const path = join(dir, "export.jsonl");
  writeFileSync(path, '{"ocr_text":"Hello"}\n');
  renameSync(root, join(dir, "x"));
  appendFileSync(path, '{"ocr_text":"Again"}\n');
  const found = await measure(path);
  expect(found).toMatchObject({ encrypted: false, libraryBytes: 42, pictures: { count: 0 }, recordings: { count: 0 }, movies: { count: 0 } });
  expect(found.screens).toBe(undefined);
});
