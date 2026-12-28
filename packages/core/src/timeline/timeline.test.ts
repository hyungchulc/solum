import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { OneDb } from "../db/oneDb.js";
import { captureWindow } from "./captureWindow.js";
import { appLook, frameOfDay, linesAt, moveStrip, nearestFrame, stripAround, type StripSizes } from "./timeline.js";

const start = Date.parse("2026-12-01T09:00:00.000Z");
const frames = (...seconds: number[]) => seconds.map((s) => ({ at: start + s * 1000 }));

describe("the strip", () => {
  const sizes: StripSizes = { step: 100, gap: 80, gapMs: 60_000 };

  it("finds the nearest frame and the first one of a day", () => {
    const some = frames(0, 10, 20, 500);
    expect([-5, 0, 4, 5, 6, 19, 300, 9999].map((s) => nearestFrame(some, start + s * 1000))).toEqual([0, 0, 0, 0, 1, 2, 3, 3]);
    expect(nearestFrame([], start)).toBe(-1);
    expect(frameOfDay(some, start + 5000, start + 15_000)).toEqual({ index: 1, found: true });
    expect(frameOfDay(some, start + 30_000, start + 40_000)).toEqual({ index: 2, found: false });
    expect(frameOfDay(some, start + 900_000, start + 990_000)).toEqual({ index: 3, found: false });
  });

  it("draws only what is on the screen, with a sign where nothing was captured", () => {
    const some = frames(0, 10, 20, 500, 510);
    expect(stripAround(some, 2, 0, 150, sizes).sort((a, b) => a.x - b.x)).toEqual([
      { kind: "frame", index: 0, x: -200 }, { kind: "frame", index: 1, x: -100 }, { kind: "frame", index: 2, x: 0 }, { kind: "gap", after: 2, x: 90, ms: 480_000 },
      { kind: "frame", index: 3, x: 180 }, { kind: "frame", index: 4, x: 280 },
    ]);
    const many = Array.from({ length: 200_000 }, (_, i) => ({ at: start + i * 90_000 }));
    expect(stripAround(many, 100_000, 0, 700, sizes).length).toBeLessThan(25);
    expect(stripAround([], 0, 0, 700, sizes)).toEqual([]);
  });

  it("moves by pixels to the frame in the middle, and stops at both ends", () => {
    const some = frames(0, 10, 20, 500, 510);
    expect(moveStrip(some, 0, 40, sizes)).toEqual({ index: 0, shift: 40 });
    expect(moveStrip(some, 0, 60, sizes)).toEqual({ index: 1, shift: -40 });
    expect(moveStrip(some, 0, 300, sizes)).toEqual({ index: 3, shift: -80 });
    expect(moveStrip(some, 3, -300, sizes)).toEqual({ index: 1, shift: -20 });
    expect(moveStrip(some, 3, 9999, sizes)).toEqual({ index: 4, shift: 0 });
    expect(moveStrip(some, 3, -9999, sizes)).toEqual({ index: 0, shift: 0 });
    // Older frames that come in later change nothing on the screen.
    const more = [...frames(-20, -10), ...some];
    const shape = (items: ReturnType<typeof stripAround>, by: number) => items.map((item) => (item.kind === "frame" ? [item.index - by, item.x] : [item.after - by, item.x, item.ms]));
    expect(shape(stripAround(more, 5, 12, 90, sizes), 2)).toEqual(shape(stripAround(some, 3, 12, 90, sizes), 0));
  });

  it("gives an app the same letters and color every time", () => {
    expect(appLook("Google Chrome")).toEqual({ letters: "C", color: "#557346" });
    expect(appLook("Code", "com.microsoft.VSCode").letters).toBe("VS");
    expect(appLook("My Tool")).toEqual(appLook("My Tool"));
    expect([appLook("My Tool").letters, appLook("한글 앱").letters, appLook("").letters]).toEqual(["MT", "한앱", "?"]);
  });

  it("shows what was said at a moment", () => {
    const line = (id: string, from: number, to: number) => ({ id, at: start + from * 1000, end: start + to * 1000, app: "", text: id });
    const lines = [line("long", 0, 600), line("past", 10, 40), line("soon", 120, 150), line("later", 200, 230), line("last", 900, 930)];
    const at = (index: number) => linesAt(lines, frames(0, 100, 400), index).map(({ id }) => id);
    expect([at(0), at(1), at(2), at(3)]).toEqual([["long", "past"], ["long", "soon", "later"], ["long", "last"], []]);
  });
});

describe("the history", () => {
  let dir: string, db: OneDb;
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "solum-timeline-")); db = new OneDb({ workspaceDir: dir }); });
  afterEach(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  const capture = (id: string, startAt: string | undefined, more: Record<string, unknown> = {}, body = "Text of " + id) =>
    db.createRecord({ id, type: "capture", title: "Title " + id, body, startAt, provenance: "ocr", properties: more });
  const ids = (window: ReturnType<typeof captureWindow>) => [window.frames.map(({ id }) => id).join(""), window.older, window.newer];

  it("comes in parts that fit together, also when many have the same time", () => {
    const at = (s: number) => new Date(start + s * 1000).toISOString();
    // Made in another order, and one with its time written another way.
    for (const [id, s] of [["e", 40], ["a", 0], ["c", 20], ["d", 20], ["f", 50]] as const) capture(id, at(s));
    capture("b", "2026-12-01T18:00:10+09:00");
    db.createRecord({ type: "note", title: "No capture", startAt: at(15), provenance: "user_direct" });
    expect(ids(captureWindow(db))).toEqual(["abcdef", false, false]);
    const newest = captureWindow(db, {}, 2);
    expect(ids(newest)).toEqual(["ef", true, false]);
    const older = captureWindow(db, { before: newest.frames[0]! }, 2);
    expect(ids(older)).toEqual(["cd", true, true]);
    expect(ids(captureWindow(db, { before: older.frames[1]! }, 2))).toEqual(["bc", true, true]);
    expect(ids(captureWindow(db, { before: older.frames[0]! }, 2))).toEqual(["ab", false, true]);
    expect(ids(captureWindow(db, { after: older.frames[0]! }, 2))).toEqual(["de", true, true]);
    expect(ids(captureWindow(db, { after: older.frames[1]! }, 2))).toEqual(["ef", true, false]);
    expect(ids(captureWindow(db, { around: start + 20_000 }, 4))).toEqual(["abcd", false, true]);
    expect(ids(captureWindow(db, { around: 0 }, 4))).toEqual(["ab", false, true]);
    expect(captureWindow(db, { around: start + 10_000 }).frames[1]).toMatchObject({ id: "b", at: start + 10_000 });
  });

  it("has the app, the picture and the bookmark of a frame, and only the start of a long text", () => {
    capture("a", "2026-12-01T09:00:00.000Z", { appName: "Safari", bundleId: "com.apple.Safari" }, "x".repeat(5000));
    const { id: picture } = db.addAttachment({ recordId: "a", name: "a.png", mimeType: "image/png", bytes: Buffer.from("x") });
    db.setBookmark("a", true);
    capture("b", undefined, { appName: 5 });
    const [a, b] = captureWindow(db).frames;
    expect(a).toEqual({ id: "a", at: start, app: "Safari", bundleId: "com.apple.Safari", title: "Title a", text: "x".repeat(1200), bookmarked: true, picture });
    expect(b).toEqual({ id: "b", at: Date.parse(db.getRecord("b")!.createdAt), app: "", title: "Title b", text: "Text of b", bookmarked: false });
  });

  it("puts what was said beside the frames and not among them", () => {
    capture("a", "2026-12-01T09:00:00.000Z");
    capture("said", "2026-12-01T09:00:05.000Z", { sourceId: "transcripts:1", appName: "Zoom" }, "Hello");
    capture("also", "2026-12-01T09:00:20.000Z", { kind: "transcript" }, "Good morning");
    capture("after", "2026-12-01T11:00:00.000Z", { kind: "transcript" }, "Bye");
    db.updateRecord("also", { endAt: "2026-12-01T09:05:00.000Z" });
    const { frames, lines } = captureWindow(db);
    expect(frames.map(({ id }) => id)).toEqual(["a"]);
    expect(lines).toEqual([{ id: "said", at: start + 5000, end: start + 35_000, app: "Zoom", text: "Hello" }, { id: "also", at: start + 20_000, end: start + 300_000, app: "", text: "Good morning" }, expect.objectContaining({ id: "after" })]);
    // Only those of its own part.
    capture("b", "2026-12-01T10:00:00.000Z"); capture("c", "2026-12-01T12:00:00.000Z");
    expect(captureWindow(db, { around: 0 }, 2).lines.map(({ id }) => id)).toEqual(["said", "also"]);
    expect(captureWindow(db, {}, 2).lines.map(({ id }) => id)).toEqual(["after"]);
  });

  it("goes straight to its place in a long history", () => {
    db.transaction(() => {
      const add = db.sqlite.prepare("INSERT INTO records (id, type, title, body, status, priority, start_at, tags, properties, provenance, created_at, updated_at) VALUES (?, 'capture', 't', 'b', 'inbox', 'medium', ?, '[]', '{}', 'ocr', ?, ?)");
      for (let i = 0; i < 30_000; i++) { const at = new Date(start + i * 10_000).toISOString(); add.run("r" + i, at, at, at); }
    });
    for (const place of [{}, { around: start + 150_000_000 }, { before: { at: start + 150_000_000, id: "r15000" } }, { after: { at: start + 150_000_000, id: "r15000" } }]) {
      const began = performance.now(), { frames } = captureWindow(db, place);
      expect([frames.length, performance.now() - began < 60]).toEqual([200, true]);
    }
  });
});
