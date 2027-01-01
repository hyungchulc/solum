import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OneDb, type CreateRecordInput } from "./oneDb.js";
import { RecordSearch } from "./recordSearch.js";
import { CaptureStorage } from "./storage.js";

const now = new Date("2030-06-15T12:00:00Z");
const ago = (days: number) => new Date(now.getTime() - days * 86_400_000).toISOString();
let dir: string;
let db: OneDb;
let storage: CaptureStorage;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "solum-storage-"));
  db = new OneDb({ workspaceDir: dir });
  storage = new CaptureStorage(db);
});

afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

const add = (id: string, days: number, more: Partial<CreateRecordInput> = {}) =>
  db.createRecord({ id, type: "capture", title: "Window", body: "heron", provenance: "ocr", startAt: ago(days), ...more });
// The captures of the screen are moments, in their own store (#957).
const left = () => db.moments.list().map(({ id }) => id).sort();

describe("bookmarks", () => {
  it("marks a record without changing it, lists marked ones and forgets the mark with the record", () => {
    const record = add("a", 1);
    add("b", 1);
    const marked = db.setBookmark("a", true)!;
    expect(marked).toEqual({ ...record, bookmarkedAt: expect.any(String) });
    expect(db.setBookmark("a", true)).toEqual(marked);
    expect(db.listRecords({ bookmarked: true, captures: true }).map(({ id }) => id)).toEqual(["a"]);
    expect(db.listRecords({ bookmarked: false, captures: true }).map(({ id }) => id)).toEqual(["b"]);
    expect(db.setBookmark("gone", true)).toBeNull();
    db.deleteRecord("a");
    expect(add("a", 1).bookmarkedAt).toBeUndefined();
    db.setBookmark("b", true);
    expect(db.setBookmark("b", false)).not.toHaveProperty("bookmarkedAt");
  });
});

describe("CaptureStorage", () => {
  it("says what captures take, by app and month", async () => {
    expect(await storage.audit()).toMatchObject({ captures: 0, textBytes: 0, bookmarked: 0, apps: [], months: [] });
    add("a", 40, { title: "회의", body: "", properties: { appName: "Slack" } });
    add("b", 1, { body: "x".repeat(100), properties: { appName: "Safari" } });
    add("c", 1, { startAt: "2030-06-14" });
    db.createRecord({ type: "note", title: "Not a capture", provenance: "user_direct" });
    db.setBookmark("a", true);
    const audit = await storage.audit();
    expect(audit).toMatchObject({
      captures: 3, textBytes: 6 + 106 + 11, bookmarked: 1, oldest: ago(40), newest: ago(1),
      apps: [{ app: "Safari", captures: 1, textBytes: 106 }, { app: "", captures: 1 }, { app: "Slack", captures: 1, textBytes: 6 }],
      months: [{ month: "2030-06", captures: 2 }, { month: "2030-05", captures: 1 }],
    });
    expect(audit.disk.map(({ name }) => name)).toContain("solum.db");
  });

  it("removes only old captures, and none that is bookmarked, in use or something else", async () => {
    add("old", 31, { properties: { memoryIndexed: true } });
    add("edge", 30);
    add("new", 1);
    add("marked", 31);
    add("todo", 31, { status: "todo" });
    add("archived", 31, { status: "archived" });
    add("note", 31, { type: "note" });
    add("undated", 31, { startAt: "yesterday-ish" });
    const file = join(dir, db.addAttachment({ name: "a.txt", bytes: new Uint8Array([1]), mimeType: "text/plain", recordId: "old" }).relativePath);
    db.setBookmark("marked", true);
    await new RecordSearch(db).catchUp();

    const plan = { before: ago(30), captures: 2, textBytes: 22, kept: 2, memoryPages: 1, receipt: expect.any(String) };
    expect(storage.plan(30, now)).toEqual(plan);
    expect(left()).toHaveLength(7);
    expect(await storage.clean(30, now)).toEqual({ ...plan, freedBytes: expect.any(Number), filesLeft: 0, stopped: false });
    expect(left()).toEqual(["edge", "marked", "new", "todo", "undated"]);
    expect(existsSync(file)).toBe(false);
    expect((await new RecordSearch(db).search("heron", { limit: 9 })).map(({ recordId }) => recordId)).not.toContain("old");
    expect(await storage.clean(30, now)).toMatchObject({ captures: 0, freedBytes: 0 });
    for (const days of [0, -1, 1.5, Number.NaN]) expect(() => storage.plan(days, now)).toThrow("at least 1");
  });

  it("remembers a file it could not remove, and removes it later", async () => {
    const attach = (recordId: string) => join(dir, db.addAttachment({ name: "a.txt", bytes: new Uint8Array([1]), mimeType: "text/plain", recordId }).relativePath);
    add("a", 40);
    add("b", 40);
    add("new", 1);
    const [first, second, kept] = [attach("a"), attach("b"), attach("new")] as [string, string, string];
    rmSync(first);
    mkdirSync(join(first, "in the way"), { recursive: true });
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await storage.clean(30, now)).toMatchObject({ captures: 2, filesLeft: 1 });
    expect([first, second, kept].map((path) => existsSync(path))).toEqual([true, false, true]);
    // Also after a restart, and with nothing else to clean.
    const other = new OneDb({ workspaceDir: dir });
    expect(await new CaptureStorage(other).clean(30, now)).toMatchObject({ captures: 0, filesLeft: 1 });
    rmSync(first, { recursive: true });
    writeFileSync(first, "back");
    expect(await new CaptureStorage(other).clean(30, now)).toMatchObject({ filesLeft: 0 });
    expect([first, kept].map((path) => existsSync(path))).toEqual([false, true]);
    expect(log).toHaveBeenCalledTimes(2);
    log.mockRestore();
    other.close();
  });

  it("follows a setting that changes while it works: it stops at 0 and never removes more than at the start", async () => {
    const many = () => db.transaction(() => { for (let i = 0; i < 1200; i++) add(`c${i}`, i < 600 ? 40 : 90); });
    many();
    let keep = 30;
    const stopping = storage.clean(30, now, () => keep);
    keep = 0;
    expect(await stopping).toMatchObject({ captures: 500, stopped: true });
    expect(left()).toHaveLength(700);

    // Captures are moments, in their own store (#957); their pictures and links go too.
    db.sqlite.exec("DELETE FROM attachments; DELETE FROM moment_links; DELETE FROM moments;");
    many();
    keep = 30;
    const longer = storage.clean(30, now, () => keep);
    const first = 600 - db.listRecords({ captures: true }).filter(({ startAt }) => startAt === ago(40)).length;
    keep = 60;
    await longer;
    expect(left()).toHaveLength(600 - first);
    keep = 60;
    const shorter = storage.clean(60, now, () => keep);
    keep = 1;
    expect(await shorter).toMatchObject({ captures: 0, stopped: false });
  });

  it("does not follow links when it measures the workspace", async () => {
    const outside = mkdtempSync(join(tmpdir(), "solum-outside-"));
    writeFileSync(join(outside, "big"), "x".repeat(123_456));
    mkdirSync(join(dir, "uploads"), { recursive: true });
    symlinkSync(outside, join(dir, "uploads", "link"));
    symlinkSync(dir, join(dir, "uploads", "loop"));
    const { disk } = await storage.audit();
    expect(disk.find(({ name }) => name === "uploads")!.bytes).toBeLessThan(1000);
    rmSync(outside, { recursive: true });
  });

  it("gives the space back, and spares a capture that another process bookmarks while it works", async () => {
    db.transaction(() => { for (let i = 0; i < 1200; i++) add(`c${String(i).padStart(4, "0")}`, 40, { body: "heron ".repeat(200) }); });
    const other = new OneDb({ workspaceDir: dir });
    const cleaning = storage.clean(30, now);
    // The first batch is done, and the next one waits for its turn.
    const [spared] = other.listRecords({ captures: true });
    other.setBookmark(spared!.id, true);
    const { captures, freedBytes } = await cleaning;
    expect(captures).toBe(1199);
    expect(left()).toEqual([spared!.id]);
    expect(freedBytes).toBeGreaterThan(1_000_000);
    other.close();
  });

  it("removes exactly what a plan showed, or nothing", async () => {
    const make = () => { add("old", 40); add("older", 90); add("marked", 40); add("new", 1); db.setBookmark("marked", true); };
    make();
    const plan = storage.plan(30, now);
    expect(plan).toMatchObject({ captures: 2, kept: 1 });
    // Any of these makes it another set, also with the same number of captures.
    for (const change of [
      () => add("late", 50),
      () => { db.deleteRecord("old"); add("substitute", 40); },
      () => db.setBookmark("old", true),
      () => { const { updatedAt } = db.getRecord("old")!; while (new Date().toISOString() === updatedAt); db.updateRecord("old", { body: "egret" }); },
    ]) {
      change();
      const before = left();
      await expect(storage.cleanPlanned(plan.before, plan.receipt, now)).rejects.toThrow("Stale plan");
      expect(left()).toEqual(before);
      for (const id of before) db.deleteRecord(id);
      make();
      Object.assign(plan, storage.plan(30, now));
    }
    await expect(storage.cleanPlanned(ago(20), plan.receipt, now)).rejects.toThrow("Stale plan");
    for (const wrong of [now.toISOString(), "soon"]) await expect(storage.cleanPlanned(wrong, plan.receipt, now)).rejects.toThrow("not valid");
    expect(await storage.cleanPlanned(plan.before, plan.receipt, now)).toMatchObject({ captures: 2, textBytes: plan.textBytes, stopped: false });
    expect(left()).toEqual(["marked", "new"]);
  });

  it("leaves out what is added, bookmarked or edited while it removes the captures of a plan", async () => {
    db.transaction(() => { for (let i = 0; i < 1200; i++) add(`c${String(i).padStart(4, "0")}`, 40); });
    const plan = storage.plan(30, now);
    const cleaning = storage.cleanPlanned(plan.before, plan.receipt, now);
    // The first batch is gone. The others are still to come.
    add("late", 50);
    db.setBookmark("c1100", true);
    db.updateRecord("c1101", { title: "Mine now" });
    expect(await cleaning).toMatchObject({ captures: 1198 });
    expect(left()).toEqual(["c1100", "c1101", "late"]);
  });
});
