import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OneDb, type CreateRecordInput } from "./oneDb.js";
import { RecordSearch } from "./recordSearch.js";
import { CAPTURE_LIMIT, CaptureStorage, captureLimitBytes } from "./storage.js";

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

describe("CaptureStorage limit", () => {
  // A capture's text is its title and body (6 + 5 bytes here); its picture is the file kept with it.
  const TEXT = 11;
  const picture = (momentId: string, bytes = 1000) =>
    join(dir, db.addAttachment({ name: `${momentId}.heic`, bytes: new Uint8Array(bytes), mimeType: "image/heic", recordId: momentId }).relativePath);
  // A pass for these tests, with the recent window and the newest floor out of the way unless a test asks for them.
  const pass = (maxBytes: number, options: Parameters<CaptureStorage["cleanOverLimit"]>[1] = {}) =>
    storage.cleanOverLimit(maxBytes, { now, keepRecentMinutes: 0, keepNewest: 0, ...options });

  it("removes the oldest captures, pictures included, until what is left fits the cap", async () => {
    add("c1", 10, { properties: { memoryIndexed: true } });
    add("c2", 9);
    add("c3", 8);
    const [p1, p2, p3] = [picture("c1"), picture("c2"), picture("c3")];
    const each = TEXT + 1000;

    // Room for two captures and one byte: the oldest goes, with its picture and its memory page left behind.
    const first = await pass(each * 2 + 1);
    expect(first).toMatchObject({ limitBytes: each * 2 + 1, beforeBytes: each * 3, afterBytes: each * 2, captures: 1, textBytes: TEXT, memoryPages: 1, kept: 0, filesLeft: 0, stopped: false });
    expect(left()).toEqual(["c2", "c3"]);
    expect([existsSync(p1), existsSync(p2), existsSync(p3)]).toEqual([false, true, true]);
    expect(db.listAttachments("c1")).toEqual([]);

    // Once they fit, a pass changes nothing.
    expect(await pass(each * 2 + 1)).toMatchObject({ limitBytes: each * 2 + 1, beforeBytes: each * 2, afterBytes: each * 2, captures: 0, textBytes: 0, filesLeft: 0, freedBytes: 0, stopped: false });
    expect(left()).toEqual(["c2", "c3"]);
  });

  it("takes the oldest first, breaks a tie by id, and stops as soon as it fits", async () => {
    add("b", 5);
    add("a", 5);
    add("older", 6);
    add("newest", 1);
    for (const id of ["b", "a", "older", "newest"]) picture(id);
    // Room for two: the two oldest in time and id go ("older", then "a"), and "b" with them is one too many.
    const result = await pass((TEXT + 1000) * 2 + 5);
    expect(result).toMatchObject({ captures: 2, textBytes: TEXT * 2, afterBytes: (TEXT + 1000) * 2 });
    expect(left()).toEqual(["b", "newest"]);
  });

  it("never removes a starred capture or one that a note or task leads to, even while the library stays above the cap", async () => {
    add("starred", 10);
    add("linked", 9);
    add("old", 8);
    add("newer", 1);
    for (const id of ["starred", "linked", "old", "newer"]) picture(id);
    db.setBookmark("starred", true);
    db.updateRecord("linked", { status: "todo" });
    expect(db.sqlite.prepare("SELECT COUNT(*) AS n FROM moment_links WHERE whole_id = ?").get("linked")!.n).toBe(1);

    // Room for one capture: everything that may go does, and the protected two keep the library over the cap.
    const cap = TEXT + 1000;
    const result = await pass(cap);
    expect(result).toMatchObject({ limitBytes: cap, beforeBytes: (TEXT + 1000) * 4, afterBytes: (TEXT + 1000) * 2, captures: 2, textBytes: TEXT * 2, kept: 2, stopped: false });
    expect(result.afterBytes).toBeGreaterThan(result.limitBytes);
    expect(left()).toEqual(["linked", "starred"]);
    // A second pass leaves them where they are.
    expect(await pass(cap)).toMatchObject({ captures: 0, kept: 2, beforeBytes: (TEXT + 1000) * 2, afterBytes: (TEXT + 1000) * 2 });
    expect(left()).toEqual(["linked", "starred"]);
  });

  it("keeps what was captured in the last few minutes and the newest captures, whatever the cap says", async () => {
    add("oldest", 10);
    add("older", 9);
    add("keptByFloor", 8);
    add("recent", 0, { startAt: new Date(now.getTime() - 60_000).toISOString() });
    for (const id of ["oldest", "older", "keptByFloor", "recent"]) picture(id);
    const each = TEXT + 1000;

    // The newest two (recent and keptByFloor) stay; among the rest, two go and the cap of two fits them.
    const result = await storage.cleanOverLimit(each * 2, { now, keepRecentMinutes: 5, keepNewest: 2 });
    expect(result).toMatchObject({ captures: 2, textBytes: TEXT * 2, beforeBytes: each * 4, afterBytes: each * 2, kept: 0, stopped: false });
    expect(left()).toEqual(["keptByFloor", "recent"]);

    // The recent window alone spares a capture too, even when the cap asks for everything else to go.
    db.transaction(() => { db.sqlite.exec("DELETE FROM attachments; DELETE FROM moment_links; DELETE FROM moments;"); });
    add("old", 10);
    add("justNow", 0, { startAt: new Date(now.getTime() - 60_000).toISOString() });
    for (const id of ["old", "justNow"]) picture(id);
    expect(await storage.cleanOverLimit(1, { now, keepRecentMinutes: 5, keepNewest: 0 })).toMatchObject({ captures: 1, afterBytes: each, stopped: false });
    expect(left()).toEqual(["justNow"]);
  });

  it("touches nothing when the cap is 0, missing or not a number, or when the captures already fit", async () => {
    add("a", 10);
    const file = picture("a");
    const unchanged = { beforeBytes: 1011, afterBytes: 1011, captures: 0, textBytes: 0, memoryPages: 0, kept: 0, filesLeft: 0, freedBytes: 0, stopped: false };
    for (const off of [0, -1, Number.NaN, Number.POSITIVE_INFINITY, undefined as unknown as number]) {
      expect(await storage.cleanOverLimit(off, { now })).toEqual({ limitBytes: 0, ...unchanged });
    }
    expect(await pass(1011)).toEqual({ limitBytes: 1011, ...unchanged });
    expect(left()).toEqual(["a"]);
    expect(existsSync(file)).toBe(true);
  });

  it("reads a limit in GB as Reprise's capture engine did: off at 0 or none, kept between 0.1 and 10,000 GB", async () => {
    expect([0, -5, null, undefined, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY].map(captureLimitBytes)).toEqual([0, 0, 0, 0, 0, 0, 0]);
    expect(captureLimitBytes(10)).toBe(10_000_000_000);
    expect(captureLimitBytes(0.5)).toBe(500_000_000);
    expect(captureLimitBytes(0.01)).toBe(100_000_000);
    expect(captureLimitBytes(99_999)).toBe(10_000_000_000_000);
    expect(CAPTURE_LIMIT.keepRecentMinutes).toBe(5);
    expect(CAPTURE_LIMIT.keepNewest).toBe(20);
    await expect(storage.cleanOverLimit(1, { keepNewest: 1.5 })).rejects.toThrow("whole number");
    await expect(storage.cleanOverLimit(1, { keepRecentMinutes: -1 })).rejects.toThrow("at least 0");
  });

  it("works in batches of 128, and spares a capture that another process stars while it works", async () => {
    db.transaction(() => { for (let i = 0; i < 300; i++) add(`c${String(i).padStart(3, "0")}`, 400 - i); });
    for (const { id } of db.moments.list()) picture(id);
    const each = TEXT + 1000;
    const other = new OneDb({ workspaceDir: dir });
    const cleaning = pass(each * 100);
    // The first batch of 128 is gone; the next one waits for its turn.
    other.setBookmark("c128", true);
    const result = await cleaning;
    expect(result).toMatchObject({ captures: 200, textBytes: TEXT * 200, afterBytes: each * 100, kept: 0, stopped: false });
    expect(left()).toEqual(["c128", ...Array.from({ length: 99 }, (_, i) => `c${String(201 + i)}`)].sort());
    other.close();
  });

  it("follows a limit that changes while it works: it stops when it is turned off, and goes by a larger one", async () => {
    const make = () => db.transaction(() => { db.sqlite.exec("DELETE FROM attachments; DELETE FROM moment_links; DELETE FROM moments;"); for (let i = 0; i < 300; i++) add(`c${String(i).padStart(3, "0")}`, 400 - i); });
    const each = TEXT;
    make();
    let calls = 0;
    const stopping = pass(each * 100, { currentMaxBytes: () => (++calls === 1 ? each * 100 : 0) });
    expect(await stopping).toMatchObject({ captures: 128, stopped: true });
    expect(left()).toHaveLength(172);

    // Turned up to fit everything while it works: the second look stops it with the rest still there.
    make();
    calls = 0;
    const looser = pass(each * 100, { currentMaxBytes: () => (++calls === 1 ? each * 100 : each * 1000) });
    expect(await looser).toMatchObject({ captures: 128, limitBytes: each * 1000, stopped: false });
    expect(left()).toHaveLength(172);
  });
});
