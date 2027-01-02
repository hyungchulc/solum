import { describe, expect, it } from "vitest";
import {
  ARCHIVE_BACKLOG_GRACE_MS, ARCHIVE_BACKLOG_INTERVAL_MS, ARCHIVE_BALANCED_QUALITY, ARCHIVE_BATCH_FRAMES, ARCHIVE_COMPACT_AFTER_DAYS,
  ARCHIVE_COMPACT_LIMIT, ARCHIVE_COMPACT_MINIMUM_LONG_SIDE, ARCHIVE_COMPACT_QUERY_MAX, ARCHIVE_COMPACT_SHRINK_FLOOR, ARCHIVE_DAY_MS,
  ARCHIVE_DELAY_MS, ARCHIVE_DIRECTORY, ARCHIVE_FRAME_RATE, ARCHIVE_IDLE_INTERVAL_MS, ARCHIVE_KEY_FRAME_INTERVAL, ARCHIVE_MINIMUM_BATCH,
  ARCHIVE_POLL_STEP_MS, ARCHIVE_PURGE_BATCH, ARCHIVE_QUALITY_MAX, ARCHIVE_QUALITY_MIN, ARCHIVE_QUALITY_SHARPER, ARCHIVE_QUALITY_SMALLER,
  ARCHIVE_SELECT_LIMIT, ARCHIVE_START_DELAY_MS, ARCHIVE_STILL_PREFIX, FRAME_ARCHIVE_COMMAND, FRAME_ARCHIVE_MAX_DIMENSION,
  FRAME_ARCHIVE_MAX_KEEPING, FRAME_ARCHIVE_MAX_OFFSET_SECONDS, FRAME_ARCHIVE_MAX_PATH_BYTES, FRAME_ARCHIVE_MAX_STILLS,
  FRAME_ARCHIVE_REQUEST_MAX_BYTES, FRAME_ARCHIVE_WIRE_VERSION, REPRISE_ARCHIVE_DEFAULTS, archiveEncoderQuality, archiveEntries,
  archiveFrameTimeSeconds, archiveMovieFolder, archiveMoviePath, archiveNextRunDelayMs, archivePartialMovieName, archivePassDue,
  archivePassPlan, archiveSegmentCount, archiveSegmentIndex, archivedFrameOf, compactCutoffMs, encodeFrameArchiveAnswer,
  encodeFrameArchiveRequest, evenFrameSize, frameReference, frameURL, framesInArchive, isArchivableStill, isPartialArchiveMovie,
  mergeArchivedFrames, parseFrameArchiveAnswer, parseFrameArchiveRequest, planArchiveBatch, planArchiveMoves, planCompactMovie,
  planPurgeMovie, pruneCompactMarks, purgeRequestsOnDelete, rewriteFrameSize, rewriteScale, selectArchivable, selectCompactableMovies,
  selectKeptFrames, selectPendingPurges, settleArchiveGroup, settleArchiveReplacement, wantedFrameTimes,
  type ArchiveMoment,
} from "./archivePlan.js";
import type { FrameArchiveAnswer, FrameArchiveRequest } from "./archivePlan.js";

const NOW = Date.parse("2027-01-02T12:00:00.000Z");
const MIN = 60_000;

function still(id: string, over: Partial<ArchiveMoment> = {}): ArchiveMoment {
  return {
    id,
    at: NOW - 20 * MIN,
    kind: "screen",
    imagePath: `captures/${id}.heic`,
    bytes: 1_000_000,
    pixelSize: { width: 3024, height: 1964 },
    thumbnailBytes: 20_000,
    ...over,
  };
}

/** `count` stills, oldest first, `stepMs` apart. */
function series(count: number, firstAt: number, stepMs: number, over: (index: number) => Partial<ArchiveMoment> = () => ({})): ArchiveMoment[] {
  return Array.from({ length: count }, (_, index) => still(`s${String(index).padStart(4, "0")}`, { at: firstAt + index * stepMs, ...over(index) }));
}

const uuid = (...ids: string[]) => {
  let next = 0;
  return () => ids[next++] ?? `id-${next}`;
};

describe("Reprise's archive constants", () => {
  it("keeps the exact numbers from FrameArchive.swift, MomentStore.swift, Models.swift and AppModel.swift", () => {
    expect({
      balanced: ARCHIVE_BALANCED_QUALITY, smaller: ARCHIVE_QUALITY_SMALLER, sharper: ARCHIVE_QUALITY_SHARPER,
      floor: ARCHIVE_QUALITY_MIN, ceiling: ARCHIVE_QUALITY_MAX, keyFrameInterval: ARCHIVE_KEY_FRAME_INTERVAL,
      directory: ARCHIVE_DIRECTORY, frameRate: ARCHIVE_FRAME_RATE, delayMs: ARCHIVE_DELAY_MS, batchFrames: ARCHIVE_BATCH_FRAMES,
      minimumBatch: ARCHIVE_MINIMUM_BATCH, graceMs: ARCHIVE_BACKLOG_GRACE_MS, purgeBatch: ARCHIVE_PURGE_BATCH,
      compactQueryMax: ARCHIVE_COMPACT_QUERY_MAX, selectLimit: ARCHIVE_SELECT_LIMIT, minimumLongSide: ARCHIVE_COMPACT_MINIMUM_LONG_SIDE,
      compactLimit: ARCHIVE_COMPACT_LIMIT, shrinkFloor: ARCHIVE_COMPACT_SHRINK_FLOOR, compactAfterDays: ARCHIVE_COMPACT_AFTER_DAYS,
      dayMs: ARCHIVE_DAY_MS, startDelayMs: ARCHIVE_START_DELAY_MS, backlogMs: ARCHIVE_BACKLOG_INTERVAL_MS, idleMs: ARCHIVE_IDLE_INTERVAL_MS,
      pollMs: ARCHIVE_POLL_STEP_MS, stillPrefix: ARCHIVE_STILL_PREFIX,
    }).toEqual({
      balanced: 0.65, smaller: 0.5, sharper: 0.8, floor: 0.3, ceiling: 1, keyFrameInterval: 30, directory: "archive", frameRate: 1,
      delayMs: 900_000, batchFrames: 600, minimumBatch: 120, graceMs: 3_600_000, purgeBatch: 64, compactQueryMax: 64, selectLimit: 5000,
      minimumLongSide: 1280, compactLimit: 2, shrinkFloor: 0.9, compactAfterDays: 7, dayMs: 86_400_000, startDelayMs: 45_000,
      backlogMs: 5_000, idleMs: 600_000, pollMs: 5_000, stillPrefix: "captures/",
    });
  });

  it("defaults to Reprise's CaptureSettings for archiving and compacting", () => {
    expect(REPRISE_ARCHIVE_DEFAULTS).toEqual({ archiveOlderFrames: true, archiveQuality: 0.65, compactOlderFrames: true, compactAfterDays: 7 });
    expect(Object.isFrozen(REPRISE_ARCHIVE_DEFAULTS)).toBe(true);
    expect({ command: FRAME_ARCHIVE_COMMAND, wire: FRAME_ARCHIVE_WIRE_VERSION, requestMax: FRAME_ARCHIVE_REQUEST_MAX_BYTES,
      stills: FRAME_ARCHIVE_MAX_STILLS, keeping: FRAME_ARCHIVE_MAX_KEEPING, offset: FRAME_ARCHIVE_MAX_OFFSET_SECONDS,
      dimension: FRAME_ARCHIVE_MAX_DIMENSION, pathBytes: FRAME_ARCHIVE_MAX_PATH_BYTES })
      .toEqual({ command: "frame-archive", wire: 1, requestMax: 65_536, stills: 600, keeping: 600, offset: 10_000_000, dimension: 16_384, pathBytes: 4096 });
  });
});

describe("encoder quality and frame geometry", () => {
  it("clamps quality as Session.init does: 0.3…1, balanced 0.65 for a non-finite value", () => {
    expect([0.65, 0.5, 0.8, 0.1, -3, 2, 0.3, 1, NaN, Infinity, -Infinity].map(archiveEncoderQuality))
      .toEqual([0.65, 0.5, 0.8, 0.3, 0.3, 1, 0.3, 1, 0.65, 0.65, 0.65]);
  });

  it("clears the low bit of each side instead of resampling, and refuses a side under 2 pixels", () => {
    expect(evenFrameSize({ width: 3025, height: 1965 })).toEqual({ width: 3024, height: 1964 });
    expect(evenFrameSize({ width: 1920, height: 1080 })).toEqual({ width: 1920, height: 1080 });
    expect(evenFrameSize({ width: 2, height: 2 })).toEqual({ width: 2, height: 2 });
    expect(evenFrameSize({ width: 3, height: 2 })).toEqual({ width: 2, height: 2 });
    expect(evenFrameSize({ width: 2, height: 3 })).toEqual({ width: 2, height: 2 });
    expect(evenFrameSize({ width: 1, height: 2 })).toBeNull();
    expect(evenFrameSize({ width: 2, height: 1 })).toBeNull();
    expect(evenFrameSize({ width: 2.9, height: 2.9 })).toEqual({ width: 2, height: 2 });
    expect(evenFrameSize({ width: NaN, height: 2 })).toBeNull();
  });

  it("scales a rewrite down to longSide at most, never up", () => {
    expect(rewriteScale({ width: 3840, height: 2160 }, 1280)).toBe(1 / 3);
    expect(rewriteScale({ width: 3840, height: 2160 }, 5000)).toBe(1);
    expect(rewriteScale({ width: 3840, height: 2160 })).toBe(1);
    expect(rewriteScale({ width: 0, height: 0 }, 10)).toBe(1);
    expect(rewriteScale({ width: 0, height: 100 }, 10)).toBe(0.1);
    expect(rewriteFrameSize({ width: 3840, height: 2160 }, 1280)).toEqual({ width: 1280, height: 720 });
    expect(rewriteFrameSize({ width: 3841, height: 2161 }, 1280)).toEqual({ width: 1280, height: 720 });
    expect(rewriteFrameSize({ width: 2561, height: 1601 }, 1280)).toEqual({ width: 1280, height: 800 });
    expect(rewriteFrameSize({ width: 3840, height: 2160 })).toEqual({ width: 3840, height: 2160 });
  });

  it("presents frame i at i seconds and cuts a fragment every 30 frames", () => {
    expect([0, 1, 29, 30, 59, 60].map(archiveFrameTimeSeconds)).toEqual([0, 1, 29, 30, 59, 60]);
    expect([0, 1, 29, 30, 31, 59, 60, 599].map(archiveSegmentIndex)).toEqual([0, 0, 0, 1, 1, 1, 2, 19]);
    expect([0, 1, 30, 31, 600].map(archiveSegmentCount)).toEqual([0, 1, 1, 2, 20]);
  });
});

describe("movie folder, names and frame references", () => {
  it("puts a movie under the local calendar day of its first still, zero-padded", () => {
    expect(archiveMovieFolder(new Date(2027, 0, 2, 0, 0, 1).getTime())).toBe("archive/2027-01-02");
    expect(archiveMovieFolder(new Date(2027, 11, 31, 23, 59, 59).getTime())).toBe("archive/2027-12-31");
    expect(archiveMoviePath(new Date(2027, 0, 2, 9, 0).getTime(), "AB12")).toBe("archive/2027-01-02/AB12.mp4");
    expect(() => archiveMovieFolder(NaN)).toThrow(RangeError);
  });

  it("names the partial file written beside a destination", () => {
    expect(archivePartialMovieName("AB12")).toBe(".partial-AB12.mp4");
    expect(isPartialArchiveMovie(".partial-AB12.mp4")).toBe(true);
    expect(isPartialArchiveMovie(".partial-.mp4")).toBe(false);
    expect(isPartialArchiveMovie("archive/2027-01-02/.partial-AB12.mp4")).toBe(false);
    expect(isPartialArchiveMovie("AB12.mp4")).toBe(false);
  });

  it("carries a frame as movie#t=offset and reads back only a file URL with a finite non-negative offset", () => {
    expect(frameURL("file:///w/archive/2027-01-02/m.mp4", 3)).toBe("file:///w/archive/2027-01-02/m.mp4#t=3");
    expect(frameURL("file:///w/m.mp4#old", 0)).toBe("file:///w/m.mp4#t=0");
    expect(frameURL("file:///w/m.mp4", 2.5)).toBe("file:///w/m.mp4#t=2.5");
    expect(frameReference("file:///w/m.mp4#t=3")).toEqual({ movie: "/w/m.mp4", offset: 3 });
    expect(frameReference("file:///w/m.mp4#t=0")).toEqual({ movie: "/w/m.mp4", offset: 0 });
    expect(frameReference("file:///w/m.mp4#t=2.5")).toEqual({ movie: "/w/m.mp4", offset: 2.5 });
    expect(frameReference("file:///w/a%20b/m.mp4#t=1e2")).toEqual({ movie: "/w/a b/m.mp4", offset: 100 });
    expect(frameReference("file://localhost/w/m.mp4#t=1")).toEqual({ movie: "/w/m.mp4", offset: 1 });
    for (const bad of ["file:///w/m.mp4", "file:///w/m.mp4#x=1", "file:///w/m.mp4#t=", "file:///w/m.mp4#t=-1", "file:///w/m.mp4#t=abc",
      "file:///w/m.mp4#t=NaN", "file:///w/m.mp4#t=Infinity", "https://example.com/m.mp4#t=1", "/w/m.mp4#t=1", "file://host/w/m.mp4#t=1",
      "file:///w/m.mp4#t=1x", "file:w/m.mp4#t=1"]) {
      expect(frameReference(bad), bad).toBeNull();
    }
    const roundtrip = frameReference(frameURL("file:///w/archive/2027-01-02/m.mp4", 7));
    expect(roundtrip).toEqual({ movie: "/w/archive/2027-01-02/m.mp4", offset: 7 });
  });
});

describe("choosing stills that are due", () => {
  it("knows a screen that moved into a movie (Models.swift archivedFrame)", () => {
    expect(archivedFrameOf(still("a", { imagePath: "", videoPath: "archive/2027-01-02/m.mp4", videoOffset: 0 })))
      .toEqual({ videoPath: "archive/2027-01-02/m.mp4", offset: 0 });
    expect(archivedFrameOf(still("a", { imagePath: "", videoPath: "archive/m.mp4", videoOffset: 4 }))).toEqual({ videoPath: "archive/m.mp4", offset: 4 });
    expect(archivedFrameOf(still("a", { imagePath: "", videoPath: "archive/m.mp4", videoOffset: null }))).toBeNull();
    expect(archivedFrameOf(still("a", { imagePath: "", videoPath: "", videoOffset: 1 }))).toBeNull();
    expect(archivedFrameOf(still("a", { imagePath: "", videoPath: null, videoOffset: 1 }))).toBeNull();
    expect(archivedFrameOf(still("a", { imagePath: "captures/a.heic", videoPath: "archive/m.mp4", videoOffset: 1 }))).toBeNull();
    expect(archivedFrameOf(still("a", { kind: "meeting", imagePath: "", videoPath: "archive/m.mp4", videoOffset: 1 }))).toBeNull();
    expect(archivedFrameOf(still("a", { imagePath: "", videoPath: "archive/m.mp4", videoOffset: NaN }))).toBeNull();
  });

  it("selects only screens older than the cutoff that are stills in captures/ and not bookmarked", () => {
    const before = NOW - ARCHIVE_DELAY_MS;
    expect(isArchivableStill(still("a", { at: before - 1 }), before)).toBe(true);
    expect(isArchivableStill(still("a", { at: before }), before)).toBe(false);
    expect(isArchivableStill(still("a", { at: before - 1, kind: "meeting" }), before)).toBe(false);
    expect(isArchivableStill(still("a", { at: before - 1, bookmarked: true }), before)).toBe(false);
    expect(isArchivableStill(still("a", { at: before - 1, imagePath: "imports/a.heic" }), before)).toBe(false);
    expect(isArchivableStill(still("a", { at: before - 1, imagePath: "" }), before)).toBe(false);
    expect(isArchivableStill(still("a", { at: before - 1, videoPath: "archive/m.mp4" }), before)).toBe(false);
    // A movie not yet sealed is not `video_path IS NULL` either.
    expect(isArchivableStill(still("a", { at: before - 1, videoPath: "" }), before)).toBe(false);
    // SQLite LIKE is ASCII case-insensitive.
    expect(isArchivableStill(still("a", { at: before - 1, imagePath: "Captures/a.heic" }), before)).toBe(true);
    // Solum keeps pictures in uploads/: the adapter passes its prefix, and the default stays Reprise's.
    expect(isArchivableStill(still("a", { at: before - 1, imagePath: "uploads/a.heic" }), before)).toBe(false);
    expect(isArchivableStill(still("a", { at: before - 1, imagePath: "uploads/a.heic" }), before, "uploads/")).toBe(true);
    expect(isArchivableStill(still("a", { at: before - 1, imagePath: "captures/a.heic" }), before, "")).toBe(false);
  });

  it("orders by time then id, and clamps the limit to 0…5000 as the SQL bind does", () => {
    const before = NOW - ARCHIVE_DELAY_MS;
    const rows = [
      still("b", { at: before - 1000 }), still("a", { at: before - 1000 }), still("c", { at: before - 5000 }),
      still("x", { at: before - 1000, bookmarked: true }), still("y", { at: before }),
    ];
    expect(selectArchivable(rows, before, 10).map(({ id }) => id)).toEqual(["c", "a", "b"]);
    expect(selectArchivable(rows, before, 2).map(({ id }) => id)).toEqual(["c", "a"]);
    expect(selectArchivable(rows, before, 0)).toEqual([]);
    expect(selectArchivable(rows, before, -5)).toEqual([]);
    expect(selectArchivable(rows, before, NaN)).toEqual([]);
    const many = Array.from({ length: ARCHIVE_SELECT_LIMIT + 1 }, (_, index) => still(`m${index}`, { at: before - (ARCHIVE_SELECT_LIMIT + 1 - index) }));
    expect(selectArchivable(many, before, 10_000).length).toBe(ARCHIVE_SELECT_LIMIT);
  });
});

describe("planning one archive batch", () => {
  it("returns nothing for no stills", () => {
    expect(planArchiveBatch([], { nowMs: NOW })).toEqual({ backlog: false, waitingForMore: false, groups: [], unreadable: [] });
  });

  it("waits 15 minutes: a still at the cutoff is not due, one millisecond older is", () => {
    const atCutoff = still("a", { at: NOW - ARCHIVE_DELAY_MS });
    const justDue = still("b", { at: NOW - ARCHIVE_DELAY_MS - 1 });
    expect(planArchiveBatch([atCutoff], { nowMs: NOW, minimumBatch: 1 }).groups).toEqual([]);
    const plan = planArchiveBatch([atCutoff, justDue], { nowMs: NOW, minimumBatch: 1, newMovieId: uuid("m1") });
    expect(plan.groups.map((g) => g.stills.map(({ id }) => id))).toEqual([["b"]]);
    expect(plan.groups[0]!.moviePath).toBe(`archive/2027-01-02/m1.mp4`);
  });

  it("holds a short recording until 120 readable stills, unless its oldest has waited an extra hour", () => {
    const short = series(ARCHIVE_MINIMUM_BATCH - 1, NOW - 20 * MIN, 1000);
    const waiting = planArchiveBatch(short, { nowMs: NOW });
    expect(waiting).toMatchObject({ backlog: false, waitingForMore: true, groups: [] });
    const full = planArchiveBatch(series(ARCHIVE_MINIMUM_BATCH, NOW - 20 * MIN, 1000), { nowMs: NOW, newMovieId: uuid("m1") });
    expect(full.waitingForMore).toBe(false);
    expect(full.groups).toHaveLength(1);
    expect(full.groups[0]!.stills).toHaveLength(ARCHIVE_MINIMUM_BATCH);

    // 5 stills, oldest exactly at delay + 1 h: still waits; 1 ms older: goes now.
    const boundary = NOW - ARCHIVE_DELAY_MS - ARCHIVE_BACKLOG_GRACE_MS;
    const five = series(5, boundary, 1000);
    expect(planArchiveBatch(five, { nowMs: NOW })).toMatchObject({ waitingForMore: true, groups: [] });
    const older = series(5, boundary - 1, 1000);
    const went = planArchiveBatch(older, { nowMs: NOW, newMovieId: uuid("m1") });
    expect(went.waitingForMore).toBe(false);
    expect(went.groups.map((g) => g.stills.length)).toEqual([5]);
  });

  it("takes 600 stills a pass and flags a backlog when a 601st is due", () => {
    const many = series(ARCHIVE_BATCH_FRAMES + 1, NOW - 10_000_000, 1000);
    const plan = planArchiveBatch(many, { nowMs: NOW, newMovieId: uuid("m1") });
    expect(plan.backlog).toBe(true);
    expect(plan.groups).toHaveLength(1);
    expect(plan.groups[0]!.stills).toHaveLength(ARCHIVE_BATCH_FRAMES);
    expect(plan.groups[0]!.stills.at(-1)!.id).toBe("s0599");
    expect(planArchiveBatch(many.slice(0, ARCHIVE_BATCH_FRAMES), { nowMs: NOW, newMovieId: uuid("m1") }).backlog).toBe(false);
  });

  it("clears the backlog when a short batch still waits", () => {
    const usable = series(ARCHIVE_MINIMUM_BATCH - 1, NOW - 20 * MIN, 1000);
    const broken = series(500, NOW - 30 * MIN, 1000, (index) => ({ id: `b${index}`, pixelSize: null }));
    const plan = planArchiveBatch([...usable, ...broken], { nowMs: NOW });
    expect(plan).toMatchObject({ backlog: false, waitingForMore: true, groups: [] });
    expect(plan.unreadable).toHaveLength(500);
  });

  it("groups consecutive stills of one pixel size only, across apps and days, skipping unreadable stills without splitting", () => {
    const a = still("a");
    const b = still("b", { appName: "Google Chrome", bundleId: "com.google.Chrome" });
    const c = still("c", { pixelSize: null }); // unreadable: skipped, no boundary
    const d = still("d", { pixelSize: { width: 3024, height: 1964 } }); // same header size as a, b, from another app
    const e = still("e", { pixelSize: { width: 1920, height: 1080 } });
    const f = still("f", { bytes: undefined }); // unreadable: skipped
    const g = still("g");
    const h = still("h", { pixelSize: { width: 1920, height: 1080 } });
    const plan = planArchiveBatch([a, b, c, d, e, f, g, h], { nowMs: NOW, minimumBatch: 1, newMovieId: uuid("m1", "m2", "m3") });
    expect(plan.unreadable).toEqual(["c", "f"]);
    expect(plan.groups.map((group) => group.stills.map(({ id }) => id))).toEqual([["a", "b", "d"], ["e"], ["g"], ["h"]]);
    expect(plan.groups.map((group) => group.size)).toEqual([
      { width: 3024, height: 1964 }, { width: 1920, height: 1080 }, { width: 3024, height: 1964 }, { width: 1920, height: 1080 },
    ]);
    expect(plan.groups.map((group) => group.moviePath)).toEqual([
      "archive/2027-01-02/m1.mp4", "archive/2027-01-02/m2.mp4", "archive/2027-01-02/m3.mp4", "archive/2027-01-02/id-4.mp4",
    ]);
  });

  it("makes each frame size even and keeps the group's header size", () => {
    const plan = planArchiveBatch([still("a", { pixelSize: { width: 3025, height: 1965 } }), still("b", { pixelSize: { width: 3025, height: 1965 } })],
      { nowMs: NOW, minimumBatch: 1, newMovieId: uuid("m1") });
    expect(plan.groups[0]).toMatchObject({ size: { width: 3025, height: 1965 }, frame: { width: 3024, height: 1964 } });
  });

  it("has no app or midnight boundary: one movie holds both, under the folder of its first still", () => {
    const beforeMidnight = new Date(2027, 0, 2, 23, 59, 30).getTime();
    const afterMidnight = new Date(2027, 0, 3, 0, 0, 30).getTime();
    const now = new Date(2027, 0, 4, 12, 0, 0).getTime();
    const plan = planArchiveBatch([
      still("a", { at: beforeMidnight, appName: "Safari", bundleId: "com.apple.Safari" }),
      still("b", { at: afterMidnight, appName: "Notes", bundleId: "com.apple.Notes" }),
    ], { nowMs: now, minimumBatch: 1, newMovieId: uuid("m1") });
    expect(plan.groups).toHaveLength(1);
    expect(plan.groups[0]!.stills.map(({ id }) => id)).toEqual(["a", "b"]);
    expect(plan.groups[0]!.folder).toBe("archive/2027-01-02");
    expect(plan.groups[0]!.moviePath).toBe("archive/2027-01-02/m1.mp4");
  });

  it("drops unreadable stills into `unreadable` and never counts them as readable", () => {
    const bad = [
      still("no-bytes", { bytes: undefined }), still("neg-bytes", { bytes: -1 }), still("nan-bytes", { bytes: NaN }),
      still("no-size", { pixelSize: null }), still("thin", { pixelSize: { width: 1, height: 100 } }),
      still("fraction", { pixelSize: { width: 100.5, height: 100 } }),
    ];
    const plan = planArchiveBatch([...bad, still("good")], { nowMs: NOW, minimumBatch: 1, newMovieId: uuid("m1") });
    expect(plan.unreadable).toEqual(bad.map(({ id }) => id).sort());
    expect(plan.groups.map((group) => group.stills.map(({ id }) => id))).toEqual([["good"]]);
  });

  it("leaves bookmarked, imported, archived and spoken moments alone and takes uploads/ with the Solum prefix", () => {
    const rows = [
      ...series(ARCHIVE_MINIMUM_BATCH, NOW - 20 * MIN, 1000, (index) => ({ id: `u${index}`, imagePath: `uploads/u${index}.heic` })),
      still("bookmarked", { bookmarked: true }), still("imported", { imagePath: "imports/i.heic" }),
      still("archived", { imagePath: "", videoPath: "archive/2027-01-01/o.mp4", videoOffset: 2 }), still("meeting", { kind: "meeting", imagePath: "" }),
    ];
    const plan = planArchiveBatch(rows, { nowMs: NOW, stillPrefix: "uploads/", newMovieId: uuid("m1") });
    expect(plan.groups).toHaveLength(1);
    expect(plan.groups[0]!.stills.every(({ id }) => id.startsWith("u"))).toBe(true);
    expect(plan.groups[0]!.stills).toHaveLength(ARCHIVE_MINIMUM_BATCH);
  });

  it("makes a UUID name by default", () => {
    const plan = planArchiveBatch(series(ARCHIVE_MINIMUM_BATCH, NOW - 20 * MIN, 1000), { nowMs: NOW });
    expect(plan.groups[0]!.moviePath).toMatch(/^archive\/\d{4}-\d{2}-\d{2}\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.mp4$/);
  });
});

describe("archiving a group: entries, commit and bytes saved", () => {
  const groupOf = (stills: ArchiveMoment[]) => {
    const plan = planArchiveBatch(stills, { nowMs: NOW, minimumBatch: 1, newMovieId: uuid("m1") });
    return plan.groups[0]!;
  };
  const rows = (stills: ArchiveMoment[], change: (moment: ArchiveMoment) => Partial<ArchiveMoment> = () => ({})) =>
    new Map(stills.map((moment) => [moment.id, { kind: moment.kind, imagePath: moment.imagePath, videoPath: moment.videoPath, bookmarked: moment.bookmarked, ...change(moment) }]));

  it("makes one entry per written frame with thumbnail bytes plus an equal share (Int64 division truncates)", () => {
    const stills = [still("a"), still("b"), still("c")];
    const group = groupOf(stills);
    expect(archiveEntries(group, [0, 1, 2], 300_000)).toEqual([
      { id: "a", imagePath: "captures/a.heic", offset: 0, byteCount: 120_000 },
      { id: "b", imagePath: "captures/b.heic", offset: 1, byteCount: 120_000 },
      { id: "c", imagePath: "captures/c.heic", offset: 2, byteCount: 120_000 },
    ]);
    expect(archiveEntries(group, [0, 1, 2], 100).map((entry) => entry.byteCount)).toEqual([20_033, 20_033, 20_033]);
    expect(archiveEntries(group, [0, 2], 200_000).map((entry) => [entry.id, entry.offset, entry.byteCount])).toEqual([["a", 0, 120_000], ["c", 1, 120_000]]);
    expect(archiveEntries(group, [0], 0)[0]).toEqual({ id: "a", imagePath: "captures/a.heic", offset: 0, byteCount: 20_000 });
    const noThumb = groupOf([still("a", { thumbnailBytes: undefined, thumbnailPath: "" })]);
    expect(archiveEntries(noThumb, [0], 90)[0]!.byteCount).toBe(90);
    expect(() => archiveEntries(group, [3], 10)).toThrow(RangeError);
    expect(() => archiveEntries(group, [-1], 10)).toThrow(RangeError);
    expect(() => archiveEntries(group, [0.5], 10)).toThrow(RangeError);
    expect(() => archiveEntries(group, [0, 0], 10)).not.toThrow();
    expect(() => archiveEntries(group, [0], -1)).toThrow(RangeError);
    expect(() => archiveEntries(group, [0], NaN)).toThrow(RangeError);
  });

  it("settles a full commit: frames at their offsets, bytes saved, stills released only when unreferenced", () => {
    const stills = [still("a"), still("b"), still("c")];
    const group = groupOf(stills);
    const outcome = settleArchiveGroup({
      group, moviePath: group.moviePath, movieBytes: 300_000, written: [0, 1, 2],
      current: (id) => rows(stills).get(id), isReferenced: (path) => path === "captures/b.heic",
    });
    expect(outcome.archivedIds).toEqual(["a", "b", "c"]);
    expect(outcome.frames).toEqual({
      a: { videoPath: "archive/2027-01-02/m1.mp4", offset: 0 },
      b: { videoPath: "archive/2027-01-02/m1.mp4", offset: 1 },
      c: { videoPath: "archive/2027-01-02/m1.mp4", offset: 2 },
    });
    expect(outcome.savedBytes).toBe(3_000_000 - 300_000);
    expect(outcome.discardMovie).toBe(false);
    expect(outcome.purgeMovie).toBe(false);
    expect(outcome.releasedStills).toEqual(["captures/a.heic", "captures/c.heic"]);
    expect(outcome.entries).toHaveLength(3);
  });

  it("keeps a still skipped during encoding as it is and still numbers the written frames from 0", () => {
    const stills = [still("a"), still("b"), still("c")];
    const group = groupOf(stills);
    const outcome = settleArchiveGroup({ group, moviePath: group.moviePath, movieBytes: 200_000, written: [0, 2], current: (id) => rows(stills).get(id) });
    expect(outcome.archivedIds).toEqual(["a", "c"]);
    expect(outcome.frames).toEqual({
      a: { videoPath: "archive/2027-01-02/m1.mp4", offset: 0 }, c: { videoPath: "archive/2027-01-02/m1.mp4", offset: 1 },
    });
    expect(outcome.savedBytes).toBe(2_000_000 - 200_000);
    expect(outcome.releasedStills).toEqual(["captures/a.heic", "captures/c.heic"]);
  });

  it("queues the movie for a purge when a screen changed, was bookmarked or was deleted during encoding", () => {
    const stills = [still("a"), still("b"), still("c")];
    const group = groupOf(stills);
    const current = rows(stills, (moment) => {
      if (moment.id === "b") return { bookmarked: true };
      if (moment.id === "c") return { imagePath: "captures/other.heic" };
      return {};
    });
    current.delete("c");
    const outcome = settleArchiveGroup({ group, moviePath: group.moviePath, movieBytes: 300_000, written: [0, 1, 2], current: (id) => current.get(id) });
    expect(outcome.archivedIds).toEqual(["a"]);
    expect(outcome.frames).toEqual({ a: { videoPath: "archive/2027-01-02/m1.mp4", offset: 0 } });
    expect(outcome.purgeMovie).toBe(true);
    expect(outcome.discardMovie).toBe(false);
    expect(outcome.savedBytes).toBe(1_000_000 - 100_000);
    expect(outcome.releasedStills).toEqual(["captures/a.heic"]);
  });

  it("does not commit a row that is no longer archivable: wrong kind, already in a movie, nothing left", () => {
    const stills = [still("a"), still("b"), still("c")];
    const group = groupOf(stills);
    const current = rows(stills, (moment) => {
      if (moment.id === "a") return { kind: "meeting" };
      if (moment.id === "b") return { videoPath: "" };
      return {};
    });
    current.delete("c");
    const outcome = settleArchiveGroup({ group, moviePath: group.moviePath, movieBytes: 300_000, written: [0, 1, 2], current: (id) => current.get(id) });
    expect(outcome).toEqual({
      entries: archiveEntries(group, [0, 1, 2], 300_000), archivedIds: [], discardMovie: true, purgeMovie: false, frames: {}, savedBytes: 0, releasedStills: [],
    });
  });
});

describe("deleted screens: purge requests, rewrites and replacement", () => {
  const archived = (id: string, movie: string, offset: number | null, over: Partial<ArchiveMoment> = {}) =>
    still(id, { imagePath: "", videoPath: movie, videoOffset: offset, thumbnailPath: `captures/${id}-thumb.heic`, ...over });

  it("queues a shared movie for a purge when a screen in it is deleted, and none when it was the last screen", () => {
    const a = archived("a", "archive/2027-01-01/m.mp4", 0), b = archived("b", "archive/2027-01-01/m.mp4", 1);
    expect(purgeRequestsOnDelete([a], [b])).toEqual(["archive/2027-01-01/m.mp4"]);
    expect(purgeRequestsOnDelete([a, b], [])).toEqual([]);
    expect(purgeRequestsOnDelete([a], [still("c")])).toEqual([]);
    // A meeting keeps its files, even one that names a movie path.
    expect(purgeRequestsOnDelete([archived("m", "archive/2027-01-01/m.mp4", 0, { kind: "meeting" })], [b])).toEqual([]);
    // A still that never went into a movie requests nothing.
    expect(purgeRequestsOnDelete([still("c")], [b])).toEqual([]);
    // One request per movie, sorted.
    const z = archived("z", "archive/2027-01-01/z.mp4", 0), y = archived("y", "archive/2027-01-01/y.mp4", 0);
    expect(purgeRequestsOnDelete([z, y, a], [archived("k", "archive/2027-01-01/z.mp4", 1), archived("j", "archive/2027-01-01/y.mp4", 1), b]))
      .toEqual(["archive/2027-01-01/m.mp4", "archive/2027-01-01/y.mp4", "archive/2027-01-01/z.mp4"]);
  });

  it("takes the pending purges oldest request first, then path, at most 64 a pass", () => {
    expect(selectPendingPurges([{ path: "b", requested: 2 }, { path: "a", requested: 2 }, { path: "c", requested: 1 }])).toEqual(["c", "a", "b"]);
    const many = Array.from({ length: 70 }, (_, index) => ({ path: `m${String(index).padStart(2, "0")}`, requested: 100 - index }));
    expect(selectPendingPurges(many)).toHaveLength(ARCHIVE_PURGE_BATCH);
    expect(selectPendingPurges(many)[0]).toBe("m69");
    expect(selectPendingPurges(many, 0)).toEqual([]);
    expect(selectPendingPurges(many, 3)).toHaveLength(3);
  });

  it("finds a movie's screens by offset then id, with no offset first, and leaves other memories out", () => {
    const moments = [
      archived("b", "m", 3), archived("c", "m", 0), archived("a", "m", 0), archived("d", "m", 0, { videoOffset: null }),
      archived("e", "other", 0), still("f"), archived("g", "m", 1, { kind: "meeting" }),
    ];
    expect(framesInArchive(moments, "m").map(({ id }) => id)).toEqual(["d", "a", "c", "b"]);
    expect(framesInArchive([], "m")).toEqual([]);
  });

  it("rounds frame times away from zero and keeps wanted frames in movie order", () => {
    expect([...wantedFrameTimes([0, 2.4, 2.5, 3.5, 5])].sort((a, b) => a - b)).toEqual([0, 2, 3, 4, 5]);
    expect([...wantedFrameTimes([NaN, 1])]).toEqual([1]);
    expect(selectKeptFrames([0, 1, 2, 3, 5, 7], [0, 2, 5])).toEqual([0, 2, 5]);
    expect(selectKeptFrames([2, 3], [2.5])).toEqual([3]);
    expect(selectKeptFrames([2, 3], [2.4])).toEqual([2]);
    expect(selectKeptFrames([1, 1, 2], [1])).toEqual([1, 1]);
    expect(selectKeptFrames([], [1, 2])).toEqual([]);
    expect(selectKeptFrames([0, 1, 2], [])).toEqual([]);
    expect(selectKeptFrames([0, 1, 2], [2, 0])).toEqual([0, 2]);
  });

  it("plans moves onto the new frame indices with thumbnail bytes plus an equal share", () => {
    const set = (offsets: (number | null)[]) => offsets.map((offset, index) => (offset === null
      ? still(`f${index}`, { imagePath: "", videoPath: "old.mp4", videoOffset: null, thumbnailBytes: 10 })
      : archived(`f${index}`, "old.mp4", offset, { thumbnailBytes: 10 })));
    const moves = planArchiveMoves(set([0, 1, 2, 3, 4]), [0, 2, 4], 300);
    expect(moves).toEqual([
      { id: "f0", from: 0, to: 0, byteCount: 110 }, { id: "f2", from: 2, to: 1, byteCount: 110 }, { id: "f4", from: 4, to: 2, byteCount: 110 },
    ]);
    // 2.4 rounds to 2, 2.5 rounds to 3; `from` keeps the stored value.
    expect(planArchiveMoves(set([2.4, 2.5]), [2, 3], 20)).toEqual([
      { id: "f0", from: 2.4, to: 0, byteCount: 20 }, { id: "f1", from: 2.5, to: 1, byteCount: 20 },
    ]);
    // A repeated kept time belongs to its first index.
    expect(planArchiveMoves(set([2, 5]), [2, 2, 5], 30).map(({ id, to }) => [id, to])).toEqual([["f0", 0], ["f1", 2]]);
    // A screen without an offset stays out, and the share truncates.
    expect(planArchiveMoves(set([null, 1]), [1], 10).map(({ id, to, byteCount }) => [id, to, byteCount])).toEqual([["f1", 0, 20]]);
    expect(() => planArchiveMoves(set([0]), [0], -1)).toThrow(RangeError);
  });

  it("settles a replacement: frames move, a partial move purges the new movie, the old purges and removes when unreferenced", () => {
    const moves = [{ id: "a", from: 0, to: 0, byteCount: 10 }, { id: "b", from: 1, to: 1, byteCount: 10 }, { id: "c", from: 2, to: 2, byteCount: 10 }];
    expect(settleArchiveReplacement({ oldPath: "old.mp4", newPath: "new.mp4", moves, movedIds: ["a", "b", "c"], oldReferenced: false })).toEqual({
      frames: { a: { videoPath: "new.mp4", offset: 0 }, b: { videoPath: "new.mp4", offset: 1 }, c: { videoPath: "new.mp4", offset: 2 } },
      purgeNext: null, settledPurge: "old.mp4", discardNewMovie: false, compactMark: null, dropOldCompact: true, removeOldMovie: true,
    });
    const partial = settleArchiveReplacement({ oldPath: "old.mp4", newPath: "new.mp4", moves, movedIds: ["a", "c"], oldReferenced: false });
    expect(partial.purgeNext).toBe("new.mp4");
    expect(partial.discardNewMovie).toBe(false);
    expect(Object.keys(partial.frames)).toEqual(["a", "c"]);
    const none = settleArchiveReplacement({ oldPath: "old.mp4", newPath: "new.mp4", moves, movedIds: [], oldReferenced: false });
    expect(none).toMatchObject({ frames: {}, purgeNext: null, discardNewMovie: true, compactMark: null });
    const unknown = settleArchiveReplacement({ oldPath: "old.mp4", newPath: "new.mp4", moves, movedIds: ["a", "x"], oldReferenced: false });
    expect(unknown.purgeNext).toBe("new.mp4");
    expect(Object.keys(unknown.frames)).toEqual(["a"]);
  });

  it("keeps a compact mark through a rewrite, and marks a compact replacement", () => {
    const moves = [{ id: "a", from: 0, to: 0, byteCount: 10 }];
    const base = { oldPath: "old.mp4", moves, movedIds: ["a"], oldReferenced: false };
    expect(settleArchiveReplacement({ ...base, newPath: "new.mp4", compact: true })).toMatchObject({ compactMark: "new.mp4", purgeNext: null });
    expect(settleArchiveReplacement({ ...base, newPath: "new.mp4", compact: false, oldCompacted: true })).toMatchObject({ compactMark: "new.mp4" });
    expect(settleArchiveReplacement({ ...base, newPath: "new.mp4", compact: false, oldCompacted: false }).compactMark).toBeNull();
    expect(settleArchiveReplacement({ ...base, newPath: null, compact: true, oldCompacted: true })).toEqual({
      frames: {}, purgeNext: null, settledPurge: "old.mp4", discardNewMovie: false, compactMark: null, dropOldCompact: true, removeOldMovie: true,
    });
  });

  it("drops a movie with no source or no frames and rewrites it with the offsets that remain", () => {
    const frames = [archived("a", "m", 0), archived("b", "m", 2), archived("c", "m", null)];
    expect(planPurgeMovie("m", frames, true)).toEqual({ movie: "m", action: "reencode", keeping: [0, 2], firstAt: frames[0]!.at });
    expect(planPurgeMovie("m", frames, false)).toEqual({ movie: "m", action: "drop", keeping: [], firstAt: null });
    expect(planPurgeMovie("m", [], true)).toEqual({ movie: "m", action: "drop", keeping: [], firstAt: null });
    const noOffsets = [archived("a", "m", null)];
    expect(planPurgeMovie("m", noOffsets, true)).toEqual({ movie: "m", action: "reencode", keeping: [], firstAt: noOffsets[0]!.at });
  });
});

describe("halving old movies", () => {
  it("cuts off at compactAfterDays, at least one day", () => {
    expect(compactCutoffMs(NOW, 7)).toBe(NOW - 7 * ARCHIVE_DAY_MS);
    expect(compactCutoffMs(NOW, 30)).toBe(NOW - 30 * ARCHIVE_DAY_MS);
    expect(compactCutoffMs(NOW, 0)).toBe(NOW - ARCHIVE_DAY_MS);
    expect(compactCutoffMs(NOW, -3)).toBe(NOW - ARCHIVE_DAY_MS);
    expect(compactCutoffMs(NOW, 7.9)).toBe(NOW - 7 * ARCHIVE_DAY_MS);
    expect(compactCutoffMs(NOW, NaN)).toBe(NOW - ARCHIVE_DAY_MS);
  });

  it("picks the target long side max(1280, longSide / 2) and marks a movie that is empty or would not shrink below 0.9", () => {
    const frames = [still("a", { imagePath: "", videoPath: "m", videoOffset: 0 }), still("b", { imagePath: "", videoPath: "m", videoOffset: 1 })];
    expect(planCompactMovie("m", frames, { width: 3840, height: 2160 })).toEqual({ movie: "m", action: "reencode", targetLongSide: 1920, keeping: [0, 1], firstAt: frames[0]!.at });
    expect(planCompactMovie("m", frames, { width: 2560, height: 1600 })).toMatchObject({ action: "reencode", targetLongSide: 1280 });
    expect(planCompactMovie("m", frames, { width: 2160, height: 3840 })).toMatchObject({ action: "reencode", targetLongSide: 1920 });
    // 1280 < 0.9 × longSide holds from longSide 1423; at 1422 it does not.
    expect(planCompactMovie("m", frames, { width: 1423, height: 800 })).toMatchObject({ action: "reencode", targetLongSide: 1280 });
    expect(planCompactMovie("m", frames, { width: 1422, height: 800 })).toEqual({ movie: "m", action: "mark", reason: "large-enough" });
    expect(planCompactMovie("m", frames, { width: 1280, height: 720 })).toEqual({ movie: "m", action: "mark", reason: "large-enough" });
    expect(planCompactMovie("m", [], { width: 3840, height: 2160 })).toEqual({ movie: "m", action: "mark", reason: "no-frames" });
    expect(planCompactMovie("m", [still("a", { imagePath: "", videoPath: "m", videoOffset: null })], { width: 3840, height: 2160 }))
      .toMatchObject({ action: "reencode", keeping: [] });
    expect(planCompactMovie("m", frames, { width: 3840, height: 2160 }, 1600)).toMatchObject({ targetLongSide: 1920 });
    expect(planCompactMovie("m", frames, { width: 2000, height: 1000 }, 1600)).toMatchObject({ targetLongSide: 1600 });
  });

  it("drops stale compact marks and lists only movies whose every screen is older than the cutoff", () => {
    expect(pruneCompactMarks(["a", "b", "c"], ["b"])).toEqual(["a", "c"]);
    expect(pruneCompactMarks([], ["b"])).toEqual([]);
    const day = ARCHIVE_DAY_MS;
    const before = NOW - 5 * day;
    const movie = (id: string, at: number, offset = 0) => still(id, { at, imagePath: "", videoPath: id.split("-")[0]!, videoOffset: offset });
    const moments = [
      movie("a-old1", NOW - 10 * day, 0), movie("a-old2", NOW - 9 * day, 1),
      movie("b-old", NOW - 12 * day, 0), movie("b-new", NOW - day, 1),
      movie("c-compacted", NOW - 20 * day, 0), movie("d-purged", NOW - 20 * day, 0),
      movie("e-old", NOW - 15 * day, 0), movie("f-boundary", before, 0),
      still("g-still", { at: NOW - 30 * day, videoPath: "g-still.mp4", imagePath: "captures/g.heic" }),
      still("h-meeting", { at: NOW - 30 * day, kind: "meeting", imagePath: "", videoPath: "h.mp4", videoOffset: 0 }),
    ];
    const picked = selectCompactableMovies(moments, { beforeMs: before, compacted: ["c", "gone"], pendingPurges: ["d"] });
    expect(picked).toEqual(["e", "a"]);
  });

  it("orders eligible movies by their first screen and clamps the limit to 1…64", () => {
    const day = ARCHIVE_DAY_MS, before = NOW - 5 * day;
    const m = (name: string, ageDays: number) =>
      [still(`${name}-b`, { at: NOW - ageDays * day, imagePath: "", videoPath: name, videoOffset: 0 }),
        still(`${name}-a`, { at: NOW - (ageDays + 1) * day, imagePath: "", videoPath: name, videoOffset: 1 })];
    const moments = [...m("late", 6), ...m("early", 20), ...m("middle", 10)];
    expect(selectCompactableMovies(moments, { beforeMs: before })).toEqual(["early", "middle", "late"]);
    expect(selectCompactableMovies(moments, { beforeMs: before, limit: 1 })).toEqual(["early"]);
    expect(selectCompactableMovies(moments, { beforeMs: before, limit: 0 })).toEqual(["early"]); // clamp 1…64
    const seventy = Array.from({ length: 70 }, (_, index) => m(`m${String(index).padStart(2, "0")}`, 100 - index)).flat();
    expect(selectCompactableMovies(seventy, { beforeMs: before, limit: 100 })).toHaveLength(ARCHIVE_COMPACT_QUERY_MAX);
    expect(selectCompactableMovies(seventy, { beforeMs: before, limit: 100 })[0]).toBe("m00");
    expect(selectCompactableMovies(seventy, { beforeMs: before })).toHaveLength(ARCHIVE_COMPACT_LIMIT + 1);
  });
});

describe("one pass and its cadence", () => {
  it("purges first, then archives if on, then compacts if on, with Reprise's cutoffs", () => {
    expect(archivePassPlan(REPRISE_ARCHIVE_DEFAULTS, NOW)).toEqual({
      quality: 0.65, purge: true,
      archive: { beforeMs: NOW - ARCHIVE_DELAY_MS, delayMs: ARCHIVE_DELAY_MS },
      compact: { beforeMs: NOW - 7 * ARCHIVE_DAY_MS, minimumLongSide: ARCHIVE_COMPACT_MINIMUM_LONG_SIDE, limit: ARCHIVE_COMPACT_LIMIT },
    });
    expect(archivePassPlan({ archiveOlderFrames: false, archiveQuality: 2, compactOlderFrames: false, compactAfterDays: 3 }, NOW)).toEqual({
      quality: 1, purge: true, archive: null, compact: null,
    });
    expect(archivePassPlan({ archiveOlderFrames: true, archiveQuality: NaN, compactOlderFrames: true, compactAfterDays: 0 }, NOW)).toMatchObject({
      quality: 0.65, archive: { beforeMs: NOW - ARCHIVE_DELAY_MS }, compact: { beforeMs: NOW - ARCHIVE_DAY_MS, minimumLongSide: 1280, limit: 2 },
    });
  });

  it("waits 5 s with a backlog and 600 s when idle, waking at once on a request", () => {
    expect(archiveNextRunDelayMs(true)).toBe(5_000);
    expect(archiveNextRunDelayMs(false)).toBe(600_000);
    expect(archivePassDue(false, 0, false)).toBe(false);
    expect(archivePassDue(false, 599_999, false)).toBe(false);
    expect(archivePassDue(false, 600_000, false)).toBe(true);
    expect(archivePassDue(true, 4_999, false)).toBe(false);
    expect(archivePassDue(true, 5_000, false)).toBe(true);
    expect(archivePassDue(false, 0, true)).toBe(true);
    expect(ARCHIVE_START_DELAY_MS).toBe(45_000);
    expect(ARCHIVE_POLL_STEP_MS).toBe(5_000);
  });

  it("merges report frames with the later report winning", () => {
    expect(mergeArchivedFrames(
      { a: { videoPath: "old.mp4", offset: 0 }, b: { videoPath: "old.mp4", offset: 1 } },
      { b: { videoPath: "new.mp4", offset: 0 }, c: { videoPath: "new.mp4", offset: 1 } },
    )).toEqual({
      a: { videoPath: "old.mp4", offset: 0 }, b: { videoPath: "new.mp4", offset: 0 }, c: { videoPath: "new.mp4", offset: 1 },
    });
    expect(mergeArchivedFrames()).toEqual({});
  });
});

describe("the encoder wire contract", () => {
  const writeRequest: FrameArchiveRequest = {
    v: 1, op: "write", destination: "/w/archive/2027-01-02/m.mp4", width: 3025, height: 1965, quality: 0.65,
    stills: ["/w/uploads/a.heic", "/w/uploads/b.heic"],
  };
  const rewriteRequest: FrameArchiveRequest = {
    v: 1, op: "rewrite", source: "/w/archive/old.mp4", destination: "/w/archive/new.mp4", keeping: [0, 2, 5], quality: 0.65,
  };
  const frameSizeRequest: FrameArchiveRequest = { v: 1, op: "frameSize", source: "/w/archive/old.mp4" };
  const roundtrip = (request: FrameArchiveRequest) => parseFrameArchiveRequest(encodeFrameArchiveRequest(request));

  it("round-trips the three requests and their answers", () => {
    expect(roundtrip(writeRequest)).toEqual(writeRequest);
    expect(roundtrip(rewriteRequest)).toEqual(rewriteRequest);
    expect(roundtrip({ ...rewriteRequest, longSide: 1280 })).toEqual({ ...rewriteRequest, longSide: 1280 });
    expect(roundtrip(frameSizeRequest)).toEqual(frameSizeRequest);
    expect(parseFrameArchiveRequest(JSON.stringify(writeRequest))).toEqual(writeRequest);
    expect(parseFrameArchiveRequest(new TextEncoder().encode(JSON.stringify(writeRequest)))).toEqual(writeRequest);
    expect(parseFrameArchiveRequest(Buffer.from(JSON.stringify(frameSizeRequest)))).toEqual(frameSizeRequest);

    const answers: FrameArchiveAnswer[] = [
      { v: 1, ok: true, op: "write", written: [0, 2, 5] },
      { v: 1, ok: true, op: "rewrite", kept: [0, 2, 5] },
      { v: 1, ok: true, op: "frameSize", width: 1920, height: 1080 },
      { v: 1, ok: false, error: "HEVC encoding is unavailable on this Mac." },
    ];
    for (const answer of answers) {
      expect(parseFrameArchiveAnswer(encodeFrameArchiveAnswer(answer))).toEqual(answer);
      expect(parseFrameArchiveAnswer(Buffer.from(encodeFrameArchiveAnswer(answer)))).toEqual(answer);
    }
  });

  it("takes at most 600 stills of up to 4096 bytes each, absolute paths without NUL", () => {
    const many = Array.from({ length: 600 }, (_, index) => `/w/uploads/${index}.heic`);
    expect(roundtrip({ ...writeRequest, stills: many })).toMatchObject({ stills: many });
    const asText = (value: unknown): string => JSON.stringify(value) ?? "undefined";
    const invalid: unknown[] = [
      { ...writeRequest, stills: [] }, { ...writeRequest, stills: Array.from({ length: 601 }, (_, index) => `/w/${index}.heic`) },
      { ...writeRequest, stills: ["uploads/a.heic"] }, { ...writeRequest, stills: ["/w/a\0.heic"] },
      { ...writeRequest, stills: [`/${"a".repeat(FRAME_ARCHIVE_MAX_PATH_BYTES)}`] },
      { ...writeRequest, destination: "archive/m.mp4" }, { ...writeRequest, destination: "/w/a\0.mp4" },
      { ...writeRequest, width: 1 }, { ...writeRequest, height: 16_385 }, { ...writeRequest, width: 1920.5 }, { ...writeRequest, height: "1080" },
      { ...writeRequest, quality: 1.1 }, { ...writeRequest, quality: -0.1 }, { ...writeRequest, quality: NaN }, { ...writeRequest, quality: "0.65" },
      { ...writeRequest, extra: 1 }, { ...writeRequest, v: 2 }, { ...writeRequest, op: "write2" }, { ...frameSizeRequest, extra: true },
      { v: 1, op: "rewrite", source: "/w/old.mp4", destination: "/w/new.mp4", keeping: [], quality: 0.65, longSide: 1 },
      { ...rewriteRequest, longSide: 16_385 }, { ...rewriteRequest, longSide: 1280.5 },
      { ...rewriteRequest, keeping: Array.from({ length: 601 }, (_, index) => index) },
      { ...rewriteRequest, keeping: [-1] }, { ...rewriteRequest, keeping: [FRAME_ARCHIVE_MAX_OFFSET_SECONDS] },
      { ...rewriteRequest, keeping: [Infinity] }, { ...rewriteRequest, keeping: [NaN] }, { ...rewriteRequest, source: "old.mp4" },
      { ...frameSizeRequest, source: "old.mp4" }, { ...frameSizeRequest, op: "frameSize2" },
      null, undefined, 5, "text", [], { ...writeRequest, v: 1, op: "unknown" },
    ];
    for (const value of invalid) {
      expect(parseFrameArchiveRequest(asText(value)), asText(value)).toBeNull();
      expect(() => encodeFrameArchiveRequest(value as FrameArchiveRequest)).toThrow(TypeError);
    }
    expect(parseFrameArchiveRequest("{not json")).toBeNull();
    expect(parseFrameArchiveRequest(new Uint8Array([0xff, 0xfe]))).toBeNull();
    expect(parseFrameArchiveRequest(" ".repeat(FRAME_ARCHIVE_REQUEST_MAX_BYTES + 1))).toBeNull();
    expect(encodeFrameArchiveRequest(writeRequest).length).toBeLessThanOrEqual(FRAME_ARCHIVE_REQUEST_MAX_BYTES);
    // An oversized request built from valid fields is refused by encode as well.
    const oversized = `${"/w/".padEnd(FRAME_ARCHIVE_MAX_PATH_BYTES, "a")}`;
    const tooBig = { ...writeRequest, destination: oversized, stills: Array.from({ length: 20 }, () => `${"/w/".padEnd(FRAME_ARCHIVE_MAX_PATH_BYTES, "b")}`) };
    expect(() => encodeFrameArchiveRequest(tooBig)).toThrow(RangeError);
    expect(parseFrameArchiveRequest(JSON.stringify(tooBig))).toBeNull();
  });

  it("checks answers: written indices rising within 600, kept times rising, valid frame sizes, bounded errors", () => {
    const valid: FrameArchiveAnswer[] = [
      { v: 1, ok: true, op: "write", written: [0] }, { v: 1, ok: true, op: "write", written: [0, 599] },
      { v: 1, ok: true, op: "rewrite", kept: [0, 0, 5] }, { v: 1, ok: true, op: "rewrite", kept: [FRAME_ARCHIVE_MAX_OFFSET_SECONDS - 1] },
      { v: 1, ok: true, op: "frameSize", width: 2, height: 2 }, { v: 1, ok: true, op: "frameSize", width: 3024, height: 1964 },
      { v: 1, ok: false, error: "The archived screen frame could not be decoded." },
    ];
    for (const answer of valid) expect(parseFrameArchiveAnswer(encodeFrameArchiveAnswer(answer))).toEqual(answer);
    const invalid: unknown[] = [
      { v: 1, ok: true, op: "write", written: [] }, { v: 1, ok: true, op: "write", written: [1, 1] }, { v: 1, ok: true, op: "write", written: [2, 1] },
      { v: 1, ok: true, op: "write", written: [-1] }, { v: 1, ok: true, op: "write", written: [600] }, { v: 1, ok: true, op: "write", written: [0.5] },
      { v: 1, ok: true, op: "write", written: [0], extra: 1 }, { v: 1, ok: true, op: "write", written: Array.from({ length: 601 }, (_, index) => index) },
      { v: 1, ok: true, op: "rewrite", kept: [] }, { v: 1, ok: true, op: "rewrite", kept: [2, 1] }, { v: 1, ok: true, op: "rewrite", kept: [1.5] },
      { v: 1, ok: true, op: "rewrite", kept: [-1] }, { v: 1, ok: true, op: "rewrite", kept: [FRAME_ARCHIVE_MAX_OFFSET_SECONDS] },
      { v: 1, ok: true, op: "rewrite", kept: [1], op2: "x" }, { v: 1, ok: true, op: "frameSize", width: 1, height: 2 },
      { v: 1, ok: true, op: "frameSize", width: 16_385, height: 2 }, { v: 1, ok: true, op: "frameSize", width: 1920 },
      { v: 1, ok: true, op: "other" }, { v: 1, ok: true }, { v: 1, ok: "yes", op: "write", written: [0] },
      { v: 1, ok: false, error: "" }, { v: 1, ok: false, error: "x".repeat(1025) }, { v: 1, ok: false },
      { v: 2, ok: true, op: "write", written: [0] }, null, [], "answer",
    ];
    const asText = (value: unknown): string => JSON.stringify(value) ?? "undefined";
    for (const value of invalid) {
      expect(parseFrameArchiveAnswer(asText(value)), asText(value)).toBeNull();
      expect(() => encodeFrameArchiveAnswer(value as FrameArchiveAnswer)).toThrow(TypeError);
    }
    expect(parseFrameArchiveAnswer("nope")).toBeNull();
    expect(parseFrameArchiveAnswer(" ".repeat(65 * 1024))).toBeNull();
  });

  it("carries a batch plan and its encoder answer through to the commit", () => {
    const rows = series(ARCHIVE_MINIMUM_BATCH, NOW - 20 * MIN, 1000, (index) => ({ pixelSize: index < 5 ? { width: 3024, height: 1964 } : { width: 1920, height: 1080 } }));
    const plan = planArchiveBatch(rows, { nowMs: NOW, newMovieId: uuid("m1", "m2") });
    expect(plan.groups.map((group) => group.stills.length)).toEqual([5, ARCHIVE_MINIMUM_BATCH - 5]);
    const group = plan.groups[0]!;
    const request: FrameArchiveRequest = {
      v: 1, op: "write", destination: `/w/${group.moviePath}`, width: group.size.width, height: group.size.height, quality: REPRISE_ARCHIVE_DEFAULTS.archiveQuality,
      stills: group.stills.map((moment) => `/w/${moment.imagePath}`),
    };
    const parsed = parseFrameArchiveRequest(encodeFrameArchiveRequest(request));
    expect(parsed).toEqual(request);
    const answer = parseFrameArchiveAnswer(JSON.stringify({ v: 1, ok: true, op: "write", written: [0, 1, 2, 3] }));
    if (!answer || !answer.ok || answer.op !== "write") throw new Error("expected a write answer");
    const current = new Map(group.stills.map((moment) => [moment.id, { kind: moment.kind, imagePath: moment.imagePath }]));
    const outcome = settleArchiveGroup({ group, moviePath: group.moviePath, movieBytes: 200_000, written: answer.written, current: (id) => current.get(id) });
    expect(outcome.archivedIds).toEqual(group.stills.slice(0, 4).map(({ id }) => id));
    expect(outcome.frames[group.stills[3]!.id]).toEqual({ videoPath: group.moviePath, offset: 3 });
    expect(outcome.purgeMovie).toBe(false);
  });
});

