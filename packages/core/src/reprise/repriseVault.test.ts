import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { OneDb } from "../db/oneDb.js";
import { DEFAULT_EXCLUSION_RULES as rules } from "../security/ingestFilter.js";
import { migrateRepriseExport } from "./repriseMigration.js";
import { readRecoveryKey, removeRepriseCopies, withRepriseLibrary } from "./repriseVault.js";
import { MOMENTS, recoveryKeyOf, writeEncryptedLibrary } from "./testVault.js";

const master = randomBytes(32), recoveryKey = recoveryKeyOf(master);
let dir: string, workspaceDir: string, source: string, library: string, db: OneDb;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "solum-vault-"));
  workspaceDir = join(dir, "workspace");
  source = join(dir, "Reprise");
  library = join(source, "library.sqlite");
  mkdirSync(source);
  db = new OneDb({ workspaceDir });
});
afterEach(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });

const folder = () => join(workspaceDir, ".reprise-import");
const copies = () => (existsSync(folder()) ? [folder(), ...readdirSync(folder())] : []);
const read = (more: object = {}, use: (path: string) => Promise<unknown> = async (path) => {
  const db = new DatabaseSync(path, { readOnly: true });
  try { return db.prepare("SELECT count(*) AS n, max(length(text)) AS longest FROM moments").get(); } finally { db.close(); }
}) => withRepriseLibrary({ source, recoveryKey, workspaceDir, ...more }, use);

const many = `${MOMENTS}
  WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 3000)
  INSERT INTO moments SELECT 'm' || i, 1900000000 + i, 'Notes', 'com.example.notes', 'Page ' || i, 'Text ' || i || hex(randomblob(300)), '', '', NULL, NULL, 0, 'screen', 0, NULL, 1 FROM n;
  INSERT INTO moments VALUES ('long', 1900009999, 'Notes', 'com.example.notes', 'Long', '${"x".repeat(50_000)}', '', '', NULL, NULL, 0, 'screen', 0, NULL, 1);`;

it("reads a recovery key as Reprise does", () => {
  expect(recoveryKey.split("-")).toHaveLength(12);
  expect(readRecoveryKey(recoveryKey)).toEqual(master);
  expect(readRecoveryKey(` ${recoveryKey.toLowerCase().replaceAll("-", " ").replaceAll("1", "l").replaceAll("0", "o")}\n`)).toEqual(master);
  const changed = recoveryKey.slice(0, 10) + (recoveryKey[10] === "2" ? "3" : "2") + recoveryKey.slice(11);
  expect(() => readRecoveryKey(changed)).toThrow("typing mistake");
  for (const text of ["", "R1", "not a key", recoveryKey.slice(0, -1), `${recoveryKey}00`, recoveryKey.replace("R1", "R2"), recoveryKey.slice(0, -1) + "U"]) {
    expect(() => readRecoveryKey(text)).toThrow("not a recovery key");
  }
});

it("reads an encrypted library of many pages and leaves nothing behind, in Reprise's folder either", async () => {
  writeEncryptedLibrary(library, master, many);
  const before = readFileSync(library);
  expect(before.length).toBeGreaterThan(4096 * 300);
  expect([before.includes("Text 1"), before.includes("SQLite format")]).toEqual([false, false]);
  let copy = "";
  await read({}, async (path) => {
    copy = path;
    expect([statSync(path).mode & 0o777, statSync(dirname(path)).mode & 0o777]).toEqual([0o600, 0o700]);
    const db = new DatabaseSync(path, { readOnly: true });
    expect(db.prepare("PRAGMA integrity_check").get()).toEqual({ integrity_check: "ok" });
    db.close();
  });
  expect(existsSync(copy)).toBe(false);
  expect(await read({ source: library })).toEqual({ n: 3001, longest: 50_000 });
  await expect(read({}, async () => { throw new Error("stopped"); })).rejects.toThrow("stopped");
  expect([copies(), readdirSync(source), readFileSync(library).equals(before)]).toEqual([[], ["library.sqlite"], true]);
});

it("says what is wrong, and keeps no copy", async () => {
  await expect(read()).rejects.toThrow("No library of Reprise");
  writeEncryptedLibrary(library, master, many);
  await expect(read({ recoveryKey: recoveryKeyOf(randomBytes(32)) })).rejects.toThrow("does not open this library");
  const sound = readFileSync(library);
  // Another byte, another place for a page, and a part that is missing.
  const swapped = Buffer.from(sound);
  sound.copy(swapped, 4096 * 5, 4096 * 6, 4096 * 7);
  const flipped = Buffer.from(sound);
  flipped[4096 * 290 + 7]! ^= 1;
  const emptied = Buffer.from(sound).fill(0, 4096 * 5, 4096 * 6);
  for (const wrong of [swapped, flipped, emptied, sound.subarray(0, 10_000), sound.subarray(0, -4096), Buffer.alloc(0)]) {
    writeFileSync(library, wrong);
    await expect(read()).rejects.toThrow("damaged");
  }
  writeFileSync(library, sound);
  await expect(read({ signal: AbortSignal.abort() })).rejects.toThrow();
  // Reprise has it open.
  writeFileSync(`${library}-wal`, "x");
  await expect(read()).rejects.toThrow("Reprise is open");
  // What is there cannot be seen.
  rmSync(`${library}-wal`);
  symlinkSync(`${library}-wal`, `${library}-wal`);
  await expect(read()).rejects.toThrow("ELOOP");
  rmSync(`${library}-wal`);
  writeFileSync(`${library}-wal`, "");
  expect(await read()).toMatchObject({ n: 3001 });
  expect(copies()).toEqual([]);
});

it("reads a library from before Reprise encrypted it where it is", async () => {
  const db = new DatabaseSync(library);
  db.exec(many);
  db.close();
  expect(await read({}, async (path) => path)).toBe(library);
  expect(await read()).toMatchObject({ n: 3001 });
});

it("removes only the copies that it has marked, and keeps trying what it cannot remove yet", async () => {
  const id = (start: string) => `${start}b8f2b1e-6f0a-4d5e-9c1b-2a3d4e5f6a7b`;
  const said = vi.spyOn(console, "error").mockImplementation(() => undefined);
  expect(await removeRepriseCopies(workspaceDir)).toBe(0);
  mkdirSync(join(workspaceDir, ".reprise-import-personal"));
  writeFileSync(join(workspaceDir, ".reprise-import-personal", "note.txt"), "mine");
  mkdirSync(folder(), { mode: 0o700 });
  const put = (...names: string[]) => names.forEach((name) => writeFileSync(join(folder(), name), "x"));
  writeFileSync(join(dir, "elsewhere"), "mine");
  // One is whole, one was not begun yet, one has no mark, one has become a link, and the mark of one is a link.
  put(`${id("a")}.sqlite`, `${id("a")}.solum-copy`, `${id("b")}.solum-copy`, `${id("c")}.sqlite`, `${id("d")}.solum-copy`, `${id("e")}.sqlite`, "note.sqlite", "note.solum-copy");
  symlinkSync(join(dir, "elsewhere"), join(folder(), `${id("d")}.sqlite`));
  symlinkSync(join(dir, "elsewhere"), join(folder(), `${id("e")}.solum-copy`));
  const kept = [`${id("c")}.sqlite`, `${id("d")}.solum-copy`, `${id("d")}.sqlite`, `${id("e")}.solum-copy`, `${id("e")}.sqlite`, "note.solum-copy", "note.sqlite"];
  expect(await removeRepriseCopies(workspaceDir)).toBe(1);
  expect(readdirSync(folder()).sort()).toEqual(kept);
  expect([existsSync(join(workspaceDir, ".reprise-import-personal", "note.txt")), existsSync(join(dir, "elsewhere"))]).toEqual([true, true]);
  // It can be removed now.
  rmSync(join(folder(), `${id("d")}.sqlite`));
  put(`${id("d")}.sqlite`);
  expect(await removeRepriseCopies(workspaceDir)).toBe(0);
  expect(readdirSync(folder()).sort()).toEqual(kept.filter((name) => !name.startsWith("d")));

  // The folder itself is a link for a while.
  put(`${id("a")}.sqlite`, `${id("a")}.solum-copy`);
  renameSync(folder(), join(dir, "theirs"));
  symlinkSync(join(dir, "theirs"), folder());
  expect(await removeRepriseCopies(workspaceDir)).toBe(1);
  writeEncryptedLibrary(library, master, many);
  await expect(read()).rejects.toThrow("something else is there");
  expect(readdirSync(join(dir, "theirs"))).toContain(`${id("a")}.sqlite`);
  rmSync(folder());
  renameSync(join(dir, "theirs"), folder());
  expect(await removeRepriseCopies(workspaceDir)).toBe(0);
  expect(readdirSync(folder())).not.toContain(`${id("a")}.sqlite`);
  expect(said).toHaveBeenCalledTimes(2);
});

it("removes nothing through another folder that takes the place of its own during the import", async () => {
  writeEncryptedLibrary(library, master, many);
  const theirs = join(dir, "theirs"), aside = join(dir, "aside");
  const swap = (how: () => void) => read({}, async (path) => {
    const name = basename(path);
    rmSync(aside, { recursive: true, force: true });
    renameSync(folder(), aside);
    rmSync(theirs, { recursive: true, force: true });
    mkdirSync(theirs, { mode: 0o700 });
    for (const file of [name, name.replace(".sqlite", ".solum-copy")]) writeFileSync(join(theirs, file), "mine");
    how();
  });
  for (const how of [() => symlinkSync(theirs, folder()), () => renameSync(theirs, folder()), () => undefined]) {
    await expect(swap(how)).rejects.toThrow("could not remove the copy without encryption");
    const there = existsSync(folder()) ? folder() : theirs;
    expect(readdirSync(there).map((name) => readFileSync(join(there, name), "utf8"))).toEqual(["mine", "mine"]);
    // Its own is still marked, so it goes at the next start after it is back.
    expect(readdirSync(aside)).toHaveLength(2);
    rmSync(folder(), { recursive: true, force: true });
    renameSync(aside, folder());
    expect(await removeRepriseCopies(workspaceDir)).toBe(0);
    expect(existsSync(folder())).toBe(false);
  }
});

it("imports it as it does an unencrypted one, without excluded apps and without doubles", async () => {
  const sql = `${MOMENTS}
    INSERT INTO moments VALUES ('a', 1900000000, 'Notes', 'com.example.notes', 'Plan', 'Ship docs', 'captures/a.heic', '', NULL, NULL, 0, 'screen', 0, NULL, 1);
    INSERT INTO moments VALUES ('b', 1900000001, '1Password', 'com.1password.1password', 'Vault', 'TOP-SECRET', '', '', NULL, NULL, 0, 'screen', 0, NULL, 1);
    INSERT INTO moments VALUES ('c', 1900000002, 'Meetings', '', 'Weekly', 'Hello all', '', '', NULL, NULL, 0, 'meeting', 0, NULL, 1);`;
  writeEncryptedLibrary(library, master, sql);
  const run = () => read({}, (sourcePath) => migrateRepriseExport({ sourcePath, db, rules }));
  expect(await run()).toMatchObject({ scanned: 3, imported: 2, filteredByExcludeApps: 1, errors: [] });
  expect(await run()).toMatchObject({ scanned: 3, imported: 0, errors: [] });
  expect(db.listRecords().map(({ title }) => title).sort()).toEqual(["Plan", "Weekly"]);
  // Also when the same library is there without encryption, given as its folder.
  const plain = join(dir, "plain");
  mkdirSync(plain);
  const open = new DatabaseSync(join(plain, "library.sqlite"));
  open.exec(sql);
  open.close();
  expect(await migrateRepriseExport({ sourcePath: plain, db, rules })).toMatchObject({ scanned: 3, imported: 0, errors: [] });
  expect((await migrateRepriseExport({ sourcePath: source, db, rules })).errors).toEqual([expect.stringContaining("recovery key")]);
});
