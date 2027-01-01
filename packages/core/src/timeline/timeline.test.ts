import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { OneDb } from "../db/oneDb.js";
import { captureWindow, linesAround, type LinesPlace } from "./captureWindow.js";
import { appLook, frameOfDay, moveStrip, nearestFrame, stripAround, type StripSizes } from "./timeline.js";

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

  it("shows a pause for a full disk as a gap, however short, and moves by it the same way", () => {
    const some = frames(0, 10, 20), pause = { from: start + 12_000, until: start + 15_000 }, paused = { ...sizes, pauses: [pause] };
    expect(stripAround(some, 1, 0, 150, paused).sort((a, b) => a.x - b.x)).toEqual([
      { kind: "frame", index: 0, x: -100 }, { kind: "frame", index: 1, x: 0 }, { kind: "gap", after: 1, x: 90, ms: 10_000, pause }, { kind: "frame", index: 2, x: 180 },
    ]);
    expect(moveStrip(some, 1, 180, paused)).toEqual({ index: 2, shift: 0 });
    // One that goes on is after the last frame, where there is no gap yet.
    expect(stripAround(some, 1, 0, 150, { ...sizes, pauses: [{ from: start + 25_000 }] }).some(({ kind }) => kind === "gap")).toBe(false);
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
    expect(a).toEqual({ id: "a", at: start, app: "Safari", bundleId: "com.apple.Safari", title: "Title a", text: "x".repeat(1200) + "…", bookmarked: true, picture });
    expect(b).toEqual({ id: "b", at: Date.parse(db.getRecord("b")!.createdAt), app: "", title: "Title b", text: "Text of b", bookmarked: false });
  });

  it("finds what was said at a moment, however much was said at other times", () => {
    const at = (s: number) => new Date(start + s * 1000).toISOString();
    const say = (id: string, from: number, to?: number, more: Record<string, unknown> = { kind: "transcript" }) =>
      db.createRecord({ id, type: "capture", title: "", body: "Said " + id, startAt: at(from), ...(to !== undefined && { endAt: at(to) }), provenance: "ocr", properties: more });
    const year = 365 * 86_400;
    capture("old", at(0)); capture("new", at(year));
    db.transaction(() => { for (let i = 0; i < 2001; i++) say("x" + i, i); });
    say("long", year - 7200, year + 600); say("short", year - 7000, year - 6990); say("now", year + 1, undefined, { sourceId: "transcripts:1", appName: "Zoom" }); say("end", year + 40);
    expect(captureWindow(db).frames.map(({ id }) => id)).toEqual(["old", "new"]);
    expect(linesAround(db, { at: start + year * 1000 })).toEqual({
      lines: [{ id: "long", at: start + (year - 7200) * 1000, app: "", text: "Said long" }, { id: "now", at: start + (year + 1) * 1000, app: "Zoom", text: "Said now" }],
      earlier: { id: "short", at: start + (year - 7000) * 1000 }, later: { id: "end", at: start + (year + 40) * 1000 },
    });
    expect(linesAround(db, { at: start - 86_400_000 })).toEqual({ lines: [], later: { id: "x0", at: start } });
    expect(walk({ at: start }, "later").slice(-5)).toEqual(["x2000", "long", "short", "now", "end"]);
  });

  /** Every line that is reached from a place in one direction. */
  const walk = (place: LinesPlace, way: "earlier" | "later") => {
    const seen: string[] = [];
    for (let next: LinesPlace | undefined = place; next;) {
      const found = linesAround(db, next), ids = found.lines.map(({ id }) => id);
      seen.push(...(way === "later" ? ids : ids.reverse()));
      next = found[way] && (way === "later" ? { from: found.later! } : { until: found.earlier! });
    }
    return seen;
  };

  it("goes through lines of the same time once each, in both directions", () => {
    const say = (id: string, s: number) => db.createRecord({ id, type: "capture", title: "", body: id, startAt: new Date(start + s * 1000).toISOString(), provenance: "ocr", properties: { kind: "transcript" } });
    const tied = Array.from({ length: 321 }, (_, i) => "t" + String(i).padStart(3, "0"));
    db.transaction(() => { say("before", -300); for (const id of [...tied].reverse()) say(id, 0); say("next", 1); say("later", 500); });
    const all = ["before", ...tied, "next", "later"];
    const { lines, earlier, later } = linesAround(db, { at: start });
    expect([lines.map(({ id }) => id), earlier, later]).toEqual([[...tied.slice(-60), "next"], { id: "t260", at: start }, { id: "later", at: start + 500_000 }]);
    expect([...walk({ until: earlier! }, "earlier").reverse(), ...lines.map(({ id }) => id), ...walk({ from: later! }, "later")]).toEqual(all);
    expect(walk({ from: { id: "before", at: start - 300_000 } }, "later")).toEqual(all);
    expect(walk({ until: { id: "later", at: start + 500_000 } }, "earlier").reverse()).toEqual(all);
    // One that was deleted meanwhile is only a place.
    expect(linesAround(db, { until: { id: "t0005", at: start } }).lines.at(-1)!.id).toBe("t000");
  });

  it("leaves out what is further away when a lot is said at once, and cuts what is very long", () => {
    db.transaction(() => { for (let i = 0; i < 400; i++) db.createRecord({ id: "x" + i, type: "capture", title: "", body: "x".repeat(i === 200 ? 5000 : 1), startAt: new Date(start + i * 100).toISOString(), provenance: "ocr", properties: { kind: "transcript" } }); });
    const { lines, earlier, later } = linesAround(db, { at: start + 20_000 });
    expect([lines.length, lines[0]!.id, lines.at(-1)!.id, earlier, later]).toEqual([120, "x141", "x260", { id: "x140", at: start + 14_000 }, { id: "x261", at: start + 26_100 }]);
    expect(lines.find(({ id }) => id === "x200")!.text).toBe("x".repeat(2000) + "…");
  });

  it("goes straight to its place in a long history", () => {
    db.transaction(() => {
      // The history is moments, in their own store (#957), never rows of records.
      const add = db.sqlite.prepare("INSERT INTO moments (id, at, kind, title, body, provenance, properties, created_at, updated_at) VALUES (?, ?, 'frame', 't', 'b', 'ocr', '{}', ?, ?)");
      for (let i = 0; i < 30_000; i++) { const at = new Date(start + i * 10_000).toISOString(); add.run("r" + i, at, at, at); }
    });
    for (const place of [{}, { around: start + 150_000_000 }, { before: { at: start + 150_000_000, id: "r15000" } }, { after: { at: start + 150_000_000, id: "r15000" } }]) {
      const began = performance.now(), { frames } = captureWindow(db, place);
      expect([frames.length, performance.now() - began < 60]).toEqual([200, true]);
    }
  });
});
