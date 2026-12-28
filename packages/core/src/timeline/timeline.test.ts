import { describe, expect, it } from "vitest";
import type { OneDbRecord } from "../types.js";
import { buildTimeline, captureTime, contextFrames, deriveAppIdentity, formatShortcut, isValidShortcut, jumpToDay, localDay,
  matchesShortcut, nearestFrame, parseShortcut, recordedDays, shortcutFromEvent, stepSeconds, timelineItems, transcriptsForFrame } from "./timeline.js";

const start = new Date(2026, 11, 28, 12).getTime();
const record = (id: string, seconds: number, extra: Partial<OneDbRecord> = {}): OneDbRecord => ({
  id, type: "capture", title: id, body: `Screen ${id}`, status: "inbox", priority: "medium", tags: [],
  properties: { appName: "Safari", capturedAt: new Date(start + seconds * 1000).toISOString() }, provenance: "ocr", attachments: [],
  createdAt: new Date(start).toISOString(), updatedAt: new Date(start).toISOString(), ...extra,
});
const frames = () => buildTimeline([0, 10, 20, 30, 40, 50, 60, 3600, 86400].map((at, i) => record(String(i), at))).frames;

describe("canonical timeline", () => {
  it("sorts only captures, falls back from malformed capture times, and preserves canonical metadata", () => {
    const records = [record("b", 30, { bookmarkedAt: "2026-12-28" }), record("a", 0), record("note", 0, { type: "note" })];
    const before = structuredClone(records);
    expect(buildTimeline(records).frames.map(frame => frame.id)).toEqual(["a", "b"]);
    expect(buildTimeline(records).frames[1]).toMatchObject({ app: "Safari", bookmarked: true, text: "Screen b" });
    expect(records).toEqual(before);
    expect(captureTime(record("bad", 0, { properties: { capturedAt: "broken" }, startAt: new Date(start + 1000).toISOString() }))).toBe(start + 1000);
    expect(buildTimeline([record("bad", 0, { properties: {}, createdAt: "bad" })]).frames).toEqual([]);
  });
  it("compresses even a sparse two-frame archive into an explicit gap without phantom frames", () => {
    const timeline = buildTimeline([record("a", 0), record("b", 86400)]);
    expect(timeline.items).toEqual([{ kind: "frame", index: 0 }, { kind: "gap", after: 0, from: start, to: start + 86400000, durationMs: 86400000 }, { kind: "frame", index: 1 }]);
    expect(timelineItems(frames()).filter(item => item.kind === "gap")).toHaveLength(2);
    expect(buildTimeline([])).toEqual({ frames: [], transcripts: [], items: [] });
    expect(() => timelineItems(frames(), 0)).toThrow();
  });
  it("moves by 30 seconds, progresses over gaps, and clamps both endpoints", () => {
    const f = frames();
    expect(stepSeconds(f, 0, 30)).toBe(3);
    expect(stepSeconds(f, 6, -30)).toBe(3);
    expect(stepSeconds(f, 6, 30)).toBe(7);
    expect(stepSeconds(f, 7, -30)).toBe(6);
    expect(stepSeconds(f, 0, -30)).toBe(0);
    expect(stepSeconds(f, 8, 30)).toBe(8);
    expect(stepSeconds(f, 2, 0)).toBe(2);
    expect(stepSeconds([], 0, 30)).toBe(-1);
    expect(nearestFrame(f, start + 15000)).toBe(1);
  });
  it("jumps to local calendar dates, nearest missing days, and rejects invalid dates", () => {
    const f = frames();
    expect(recordedDays(f)).toEqual(["2026-12-28", "2026-12-29"]);
    expect(jumpToDay(f, "2026-12-29")).toBe(8);
    expect(jumpToDay(f, "2026-12-27")).toBe(0);
    for (const day of ["2026-02-30", "2026-13-01", "nope", "2026-1-1"]) expect(jumpToDay(f, day)).toBe(-1);
    expect(localDay(f[0]!.at)).toBe("2026-12-28");
  });
  it("keeps left and right context in order without wrapping or duplication", () => {
    const f = frames(), context = contextFrames(f, 3, 2);
    expect(context.left.map(frame => frame.id)).toEqual(["1", "2"]);
    expect(context.current?.id).toBe("3");
    expect(context.right.map(frame => frame.id)).toEqual(["4", "5"]);
    expect(contextFrames(f, 0).left).toEqual([]);
    expect(contextFrames(f, 8).right).toEqual([]);
    expect(contextFrames([], 0)).toEqual({ left: [], current: undefined, right: [] });
  });
  it("derives muted brand accents from icon identity, with deterministic Unicode monograms for unknown apps", () => {
    expect(deriveAppIdentity("Safari")).toEqual({ monogram: "S", iconKind: "browser", accentColor: "#356781" });
    expect(deriveAppIdentity("Editor", "com.microsoft.VSCode")).toEqual(deriveAppIdentity("Visual Studio Code"));
    expect(deriveAppIdentity("한글 메모").monogram).toBe("한메");
    expect(deriveAppIdentity("  My Tool ")).toEqual(deriveAppIdentity("my tool"));
    expect(deriveAppIdentity("").monogram).toBe("?");
    expect(deriveAppIdentity("Other").accentColor).not.toBe(deriveAppIdentity("My Tool").accentColor);
  });
  it("normalizes audio/meeting/imported/embedded transcripts and syncs intervals without bleeding across gaps", () => {
    const timeline = buildTimeline([
      record("a", 0), record("b", 30), record("c", 60), record("later", 3600),
      record("meeting", 0, { tags: ["meeting"], properties: { transcriptSegments: [
        { text: "First words", startMs: 0, endMs: 10000, speaker: "Lee" },
        { text: "Next words", startMs: 30000, endMs: 40000 },
        { text: "bad", startMs: -1 }, { text: "bad", startMs: 5000, endMs: 0 }, null,
      ] } }),
      record("audio", 60, { tags: ["audio"], body: "Audio words", startAt: new Date(start + 60000).toISOString(), endAt: new Date(start + 65000).toISOString() }),
      record("import", 3600, { body: "Imported words", properties: { sourceId: "transcripts:42", capturedAt: new Date(start + 3600000).toISOString() } }),
    ]);
    expect(timeline.frames.map(frame => frame.id)).toEqual(["a", "b", "c", "later"]);
    expect(timeline.transcripts).toHaveLength(4);
    expect(transcriptsForFrame(timeline, 0).map(s => s.text)).toEqual(["First words"]);
    expect(transcriptsForFrame(timeline, 1).map(s => s.text)).toEqual(["Next words"]);
    expect(transcriptsForFrame(timeline, 2).map(s => s.text)).toEqual(["Audio words"]);
    expect(transcriptsForFrame(timeline, 3).map(s => s.text)).toEqual(["Imported words"]);
    expect(transcriptsForFrame(timeline, -1)).toEqual([]);
    const embedded = buildTimeline([record("embedded", 0, { properties: { transcript: "On screen", appName: "Zoom" } })]);
    expect(embedded.frames).toHaveLength(1);
    expect(transcriptsForFrame(embedded, 0)[0]?.text).toBe("On screen");
    expect(transcriptsForFrame(buildTimeline([record("quiet", 0)]), 0)).toEqual([]);
  });
});

const event = (more: Partial<Parameters<typeof matchesShortcut>[0]> = {}) => ({ key: " ", code: "Space", metaKey: false, ctrlKey: true, altKey: false, shiftKey: true, ...more });
describe("shared shortcut grammar", () => {
  it.each(["CommandOrControl+Shift+Space", "CmdOrCtrl+T", "Control+Alt+Backquote", "Super+Comma", "Shift+F12", "Ctrl+9", "Alt+Left"])("parses %s", spec => expect(isValidShortcut(spec)).toBe(true));
  it.each(["", "T", "Ctrl", "Ctrl++", "Ctrl+Shift", "Ctrl+Ctrl+T", "CommandOrControl+Ctrl+T", "Ctrl+nope", "Ctrl+T+Shift", "constructor+T", "Ctrl+constructor", "Ctrl+F99"])("rejects %s", spec => {
    expect(isValidShortcut(spec)).toBe(false); expect(() => parseShortcut(spec)).toThrow();
  });
  it("matches the platform modifier exactly and ignores repeats/composition", () => {
    const spec = "CommandOrControl+Shift+Space";
    expect(matchesShortcut(event(), spec, false)).toBe(true);
    expect(matchesShortcut(event({ metaKey: true, ctrlKey: false }), spec, true)).toBe(true);
    for (const change of [{ altKey: true }, { shiftKey: false }, { repeat: true }, { isComposing: true }, { metaKey: true }]) expect(matchesShortcut(event(change), spec, false)).toBe(false);
    expect(matchesShortcut(event({ key: "ㅅ", code: "KeyT", shiftKey: false }), "Ctrl+T", false)).toBe(true);
    expect(matchesShortcut(event({ key: "ArrowLeft", code: "", shiftKey: false }), "Ctrl+Left", false)).toBe(true);
    expect(matchesShortcut(event(), "invalid", false)).toBe(false);
  });
  it("records physical punctuation and letters, ignores modifier-only input, and formats each platform", () => {
    expect(shortcutFromEvent(event(), false)).toBe("CommandOrControl+Shift+Space");
    expect(shortcutFromEvent(event({ key: "<", code: "Comma" }), false)).toBe("CommandOrControl+Shift+Comma");
    expect(shortcutFromEvent(event({ key: "ㅅ", code: "KeyT", ctrlKey: false, metaKey: true }), true)).toBe("CommandOrControl+Shift+T");
    expect(shortcutFromEvent(event({ key: "Control", code: "ControlLeft" }), false)).toBeNull();
    expect(shortcutFromEvent(event({ ctrlKey: false, shiftKey: false }), false)).toBeNull();
    expect(formatShortcut("CommandOrControl+Shift+Space", true)).toBe("⌘⇧Space");
    expect(formatShortcut("CommandOrControl+Shift+Space", false)).toBe("Ctrl+Shift+Space");
  });
});
