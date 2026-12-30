import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryHub } from "../memory/memoryHub.js";
import { Recordings } from "../meetings/recordings.js";
import { Notices, type Notice } from "../notices.js";
import { NativeCaptureWriter } from "../reprise/nativeCaptureWriter.js";
import { SchedulerEngine } from "../scheduler/scheduler.js";
import { updateSettings } from "../settings/settings.js";
import { captureWindow } from "../timeline/captureWindow.js";
import { DiskSpace, isPausedForSpace, lowMark, requireRoom, roomOn, spacePauses, startDiskSpace, type DiskRoom } from "./diskSpace.js";
import { OneDb } from "./oneDb.js";
import { spaceUse } from "./storage.js";

const GB = 1e9;
/** While on, a file is written only half, and then the disk is full. */
const disk = vi.hoisted(() => ({ full: false }));
vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  return { ...fs, writeFileSync: ((path: never, data: Uint8Array | string, options: never) => {
    if (!disk.full) return fs.writeFileSync(path, data, options);
    fs.writeFileSync(path, data.slice(0, data.length / 2), options);
    throw Object.assign(new Error("ENOSPC: no space left on device, write"), { code: "ENOSPC" });
  }) as typeof fs.writeFileSync };
});

let dir: string, db: OneDb, free: number | null;
const read = async (): Promise<DiskRoom | null> => (free === null ? null : { free, total: 500 * GB });
const at = (minute: number) => new Date(Date.UTC(2026, 11, 30, 12, minute));
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "solum-space-")); db = new OneDb({ workspaceDir: dir }); free = 12 * GB; });
afterEach(() => { disk.full = false; vi.restoreAllMocks(); db.close(); rmSync(dir, { recursive: true, force: true }); });

const capture = (id: string, when: Date) => db.createRecord({ id, type: "capture", title: id, provenance: "ocr", startAt: when.toISOString() });

describe("free space", () => {
  it("gives one notice at 8 GB, a pause at 1 GB, and goes on by itself at 12 GB, with the gap in the Timeline", async () => {
    const hub = new MemoryHub(dir); await hub.init();
    const notices = new Notices(db, hub), space = new DiskSpace(db, read), seen: (Notice | undefined)[] = [];
    capture("before", at(0));
    for (const [minute, room] of [[0, 12], [1, 8], [2, 1], [3, 12]] as const) {
      free = room * GB;
      await space.look(at(minute));
      const found = (await notices.list(at(minute))).notices.filter(({ kind }) => kind === "disk_space");
      expect(found.length).toBeLessThan(2);
      seen.push(found[0]);
    }
    expect(seen).toEqual([undefined, expect.objectContaining({ paused: false, freeBytes: 8 * GB, at: at(1).toISOString() }), expect.objectContaining({ paused: true, freeBytes: GB, seen: false }), undefined]);
    expect(isPausedForSpace(db)).toBe(false);
    capture("after", at(4));
    expect(captureWindow(db).pauses).toEqual([{ from: at(2).getTime(), until: at(3).getTime() }]);
    // A part that begins after a frame that is known has the pause between the two.
    expect(captureWindow(db, { after: { at: at(0).getTime(), id: "before" } }).pauses).toHaveLength(1);
    expect(captureWindow(db, { before: { at: at(4).getTime(), id: "after" } }).pauses).toHaveLength(1);
    capture("later", at(9));
    expect(captureWindow(db, { after: { at: at(4).getTime(), id: "after" } }).pauses).toBeUndefined();
  });

  it("does not switch back and forth at a mark, and knows after a restart that it has paused", async () => {
    const space = new DiskSpace(db, read), paused: boolean[] = [];
    for (const [minute, room] of [2.1, 1.9, 2.1, 2.9, 1.9, 3.1, 2.1].entries()) {
      free = room * GB;
      await space.look(at(minute));
      paused.push(isPausedForSpace(db));
    }
    expect(paused).toEqual([false, true, true, true, true, false, false]);
    free = GB; await space.look(at(10));
    db.close(); db = new OneDb({ workspaceDir: dir });
    expect(isPausedForSpace(db)).toBe(true);
    free = 2.5 * GB; await new DiskSpace(db, read).look(at(11));
    expect(spacePauses(db, 0, at(60).getTime())).toEqual([{ from: at(1).getTime(), until: at(5).getTime() }, { from: at(10).getTime() }]);
  });

  it("stops nothing for a disk that gives no number, and ends a pause when it stays silent", async () => {
    const space = new DiskSpace(db, read);
    free = null; await space.look(at(0));
    expect((await space.look(at(1))).paused).toBeUndefined();
    free = GB; await space.look(at(2));
    free = null; await space.look(at(3)); await space.look(at(4));
    expect(isPausedForSpace(db)).toBe(true);
    await space.look(at(5));
    expect(isPausedForSpace(db)).toBe(false);
    expect(await roomOn(join(dir, "nowhere"))).toBeNull();
    expect((await roomOn(dir))!.free).toBeGreaterThan(0);
    expect([lowMark(500 * GB), lowMark(100 * GB), lowMark(20 * GB), lowMark(4000 * GB)]).toEqual([10 * GB, 5 * GB, 4 * GB, 10 * GB]);
  });

  it("pauses also when that cannot be written down, and writes it down later", async () => {
    const space = new DiskSpace(db, read);
    vi.spyOn(db, "transaction").mockImplementationOnce(() => { throw Object.assign(new Error("database or disk is full"), { errcode: 13 }); });
    free = 0; await space.look(at(0));
    expect([isPausedForSpace(db), spacePauses(db, 0, at(60).getTime())]).toEqual([true, []]);
    free = GB; await space.look(at(1));
    expect(spacePauses(db, 0, at(60).getTime())).toEqual([{ from: at(0).getTime() }]);
  });

  it("looks more often while there is little room, and not any more after its end", async () => {
    let looks = 0;
    const space = new DiskSpace(db, async () => { looks++; return { free: looks === 1 ? 12 * GB : GB, total: 500 * GB }; });
    const states: boolean[] = [];
    const end = startDiskSpace(space, ({ paused }) => states.push(!!paused), { everyMs: 20, closeMs: 1 });
    await vi.waitFor(() => expect(states.length).toBeGreaterThan(3));
    end();
    expect(states.slice(0, 3)).toEqual([false, true, true]);
    const now = states.length; await new Promise((done) => setTimeout(done, 40));
    expect(states.length).toBe(now);
  });

  it("counts what goes onto one disk together, and says both numbers", async () => {
    free = 10 * GB;
    await requireRoom([{ dir, bytes: 9 * GB }], { read });
    await expect(requireRoom([{ dir, bytes: 5 * GB }, { dir: join(dir, "."), bytes: 5.7 * GB }], { read })).rejects.toThrow("This needs 11 GB, and 10 GB are free.");
    free = null;
    await requireRoom([{ dir, bytes: 1e15 }], { read });
  });

  it("says what Solum uses by kind, with the backups on the same disk", async () => {
    const folder = mkdtempSync(join(tmpdir(), "solum-space-b-"));
    try {
      updateSettings(db, { advanced: { backupDir: folder } });
      writeFileSync(join(folder, "solum-backup-20261230-120000"), "x".repeat(70)); writeFileSync(join(folder, "theirs.txt"), "x".repeat(900));
      capture("c", at(0)); db.addAttachment({ name: "a.png", mimeType: "image/png", bytes: Buffer.alloc(3000), recordId: "c" });
      db.createRecord({ id: "n", type: "note", title: "n", provenance: "user_direct" }); db.addAttachment({ name: "a.pdf", bytes: Buffer.alloc(500), recordId: "n" });
      const { uses, room } = await spaceUse(db, read), of = Object.fromEntries(uses.map(({ kind, bytes }) => [kind, bytes]));
      expect([of.pictures, of.files, of.backups, of.database! > 4096, room!.free]).toEqual([3000, 500, 70, true, 12 * GB]);
      expect(uses.map(({ bytes }) => bytes)).toEqual(uses.map(({ bytes }) => bytes).sort((a, b) => b - a));
    } finally { rmSync(folder, { recursive: true, force: true }); }
  });
});

describe("what waits below the second mark", () => {
  it("is a capture, which goes on afterwards without a new yes", async () => {
    updateSettings(db, { connections: { repriseCaptureEnabled: true } });
    const space = new DiskSpace(db, read), writer = new NativeCaptureWriter(db, () => true, true);
    const context = { activeApp: { name: "Safari", bundleId: "com.apple.Safari" }, windowTitle: "One", windowIdentity: "1", displayId: 1, visibleApps: [{ name: "Safari", bundleId: "com.apple.Safari" }],
      visibleNotificationApps: [], visibleWindowTitles: ["One"], hasCompleteSourceInventory: true, secureFieldActive: false } as const;
    const take = async (room: number, then = room) => {
      free = room * GB; await space.look();
      const ticket = writer.begin(context as never);
      if (!ticket) return "no ticket";
      free = then * GB; await space.look();
      return writer.commit(ticket, { context: context as never, text: "words", capturedAt: new Date().toISOString() })?.body ?? "not kept";
    };
    expect(writer.arm()).toBe(true);
    expect([await take(12), await take(1), await take(12, 1), await take(12)]).toEqual(["words", "no ticket", "not kept", "words"]);
  });

  it("is a scheduled backup, whose time stays open and is caught up with the reason", async () => {
    const hub = new MemoryHub(dir); await hub.init();
    const engine = new SchedulerEngine(db), space = new DiskSpace(db, read), folder = mkdtempSync(join(tmpdir(), "solum-space-b-"));
    try {
      await engine.init();
      updateSettings(db, { advanced: { backupDir: folder } });
      for (const { id } of await engine.listJobs()) await engine.toggleJob(id, false);
      await engine.registerJob({ id: "b", name: "Backup", type: "backup", schedule: "0 * * * *", owner: "solum_daemon", enabled: true, description: "" } as never);
      // The next whole hour is the first time of the job, whenever this test runs.
      const hour = new Date(); hour.setHours(hour.getHours() + 1, 0, 0, 0);
      const then = (minutes: number) => new Date(hour.getTime() + minutes * 60_000);
      free = GB; await space.look(then(-2));
      for (let minute = -2; minute < 45; minute++) { engine.look(then(minute), (minute + 2) * 60_000); expect(await engine.runDue(hub, then(minute))).toEqual([]); }
      free = 12 * GB; await space.look(then(45));
      expect(await engine.runDue(hub, then(45))).toEqual([expect.objectContaining({ status: "ok", late: expect.objectContaining({ why: "no_room" }) })]);
      expect(readdirSync(folder)).toHaveLength(1);
    } finally { rmSync(folder, { recursive: true, force: true }); }
  });

  it("is a new recording, while a running one goes on until the last room and stays whole", async () => {
    const recordings = new Recordings(db), space = new DiskSpace(db, read), { record, lease } = recordings.start("Meeting"), second = new Uint8Array(32_000).fill(7);
    recordings.add(lease, 0, second);
    free = GB; await space.look();
    expect(recordings.endOnLastRoom()).toBe(false);
    expect(recordings.add(lease, 32_000, second)).toEqual({ bytes: 64_000 });
    free = 0.2 * GB; await space.look();
    expect(recordings.endOnLastRoom()).toBe(true);
    expect(() => recordings.add(lease, 64_000, second)).toThrow("What was recorded until then is kept.");
    const [sound] = db.listAttachments(record.id);
    expect(readFileSync(join(dir, sound!.relativePath)).length).toBe(44 + 64_000);
    free = GB; await space.look();
    expect(() => recordings.start("Another")).toThrow("This needs 3 GB, and 1 GB are free.");
    expect(recordings.state()).toBeNull();
    // What is written by hand goes on.
    expect(db.createRecord({ type: "note", title: "n", provenance: "user_direct" }).title).toBe("n");
  });
});

describe("a write that finds the disk full", () => {
  it("leaves no half file and no record of one", () => {
    disk.full = true;
    expect(() => db.addAttachment({ name: "a.bin", bytes: Buffer.alloc(1000) })).toThrow("ENOSPC");
    disk.full = false;
    expect([existsSync(join(dir, "uploads")) ? readdirSync(join(dir, "uploads")) : [], db.listAttachments()]).toEqual([[], []]);
  });

  it("keeps nothing of a transaction, also when only an inner part has failed and the outer one goes on", () => {
    const set = db.sqlite.prepare("INSERT INTO settings (key, value, updated_at) VALUES (?, ?, 'x')");
    // SQLite itself says that it is full then, as on a full disk.
    const pages = Object.values(db.sqlite.prepare("PRAGMA page_count").get()!)[0] as number;
    db.sqlite.exec(`PRAGMA max_page_count = ${pages + 2}`);
    const fill = () => { for (let i = 0; i < 100; i++) set.run(`full.${i}`, "x".repeat(4000)); };
    expect(() => db.transaction(() => {
      set.run("outer.before", "1");
      expect(() => db.transaction(() => {
        // On a real full disk SQLite then takes back everything by itself. With a limit of its own it may leave that to the caller.
        try { fill(); } catch (error) { if (db.sqlite.isTransaction) db.sqlite.exec("ROLLBACK"); throw error; }
      })).toThrow("full");
      set.run("outer.after", "1");
    })).toThrow("full");
    expect(db.sqlite.prepare("SELECT key FROM settings WHERE key LIKE 'outer.%' OR key LIKE 'full.%'").all()).toEqual([]);
    expect(db.sqlite.prepare("PRAGMA integrity_check").get()).toEqual({ integrity_check: "ok" });
    db.sqlite.exec("PRAGMA max_page_count = 1000000");
    expect(db.transaction(() => { set.run("after", "1"); return db.transaction(() => 7); })).toBe(7);
  });
});
