import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { OneDb } from "../db/oneDb.js";
import { getSettings, updateSettings } from "../settings/settings.js";
import { STEPS, type StepCall } from "./steps.js";

// The nightly `old_captures` step runs the cap on what captures take (GB) that Reprise kept (`storageLimitGB`), through
// `CaptureStorage.cleanOverLimit`, after the cleanup by age. A limit of 0 is off, as the default is.
const GB = 1_000_000_000;
let dir: string;
let db: OneDb;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "solum-capture-limit-"));
  db = new OneDb({ workspaceDir: dir });
});

afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true, maxRetries: 10 });
});

const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
// A capture's text is its title and body (6 + 5 bytes here).
const add = (id: string, minutes: number) =>
  db.createRecord({ id, type: "capture", title: "Window", body: "heron", provenance: "ocr", startAt: minutesAgo(minutes) });
// The file on disk is one byte; its recorded size stands for a capture picture that takes `sizeBytes`.
const picture = (id: string, sizeBytes: number) => {
  const meta = db.addAttachment({ name: `${id}.heic`, bytes: new Uint8Array([1]), mimeType: "image/heic", recordId: id });
  db.sqlite.prepare("UPDATE attachments SET size_bytes = ? WHERE id = ?").run(sizeBytes, meta.id);
  return join(dir, meta.relativePath);
};
const left = () => db.moments.list().map(({ id }) => id).sort();
const cap = (captureStorageLimitGB: number) => updateSettings(db, { advanced: { captureStorageLimitGB } });
const run = () => STEPS.old_captures.run({ db, work: {}, isOn: () => true } as StepCall);

describe("the old captures step with a storage cap", () => {
  it("is off at the default 0: nothing is removed or looked at, however much the captures take", async () => {
    // 25 captures, the oldest with a 5 GB picture, all older than the recent window and the newest floor.
    for (let i = 0; i < 25; i++) add(`c${String(i).padStart(2, "0")}`, 25 * 60 - i * 60);
    const file = picture("c00", 5 * GB);
    const before = left();

    // With no number of days either, the step has nothing to do.
    expect(await run()).toBeNull();
    expect(left()).toEqual(before);
    expect(existsSync(file)).toBe(true);

    // With a number of days but the cap at 0, only the days count: nothing is that old, and the cap removes nothing.
    updateSettings(db, { advanced: { dataRetentionDays: 365 } });
    expect(await run()).toMatchObject({ summary: "Removed 0 captures older than 365 days.", metrics: { capturesRemoved: 0, capturesKept: 0 } });
    expect(left()).toEqual(before);
    expect(existsSync(file)).toBe(true);
  });

  it("removes the oldest captures until the rest fit the limit in GB, and says so", async () => {
    for (let i = 0; i < 25; i++) add(`c${String(i).padStart(2, "0")}`, 25 * 60 - i * 60);
    const file = picture("c00", 1.5 * GB);
    cap(1);

    // The newest 20 stay (`CAPTURE_LIMIT.keepNewest`), so the oldest five may go; only the first has to, with its picture.
    const result = await run();
    expect(result).toMatchObject({
      summary: "Removed 1 captures to keep them under 1 GB.",
      metrics: { capturesRemoved: 1, capturesKept: 0 },
    });
    expect(left()).toEqual(Array.from({ length: 24 }, (_, i) => `c${String(i + 1).padStart(2, "0")}`));
    expect(existsSync(file)).toBe(false);
    expect(db.listAttachments("c00")).toEqual([]);

    // A second run finds them under the limit and removes nothing.
    expect(await run()).toMatchObject({ summary: "Removed 0 captures to keep them under 1 GB.", metrics: { capturesRemoved: 0, capturesKept: 0 } });
    expect(left()).toHaveLength(24);
  });

  it("keeps starred captures and those a note or task leads to, even when the library stays above the limit", async () => {
    for (let i = 0; i < 25; i++) add(`c${String(i).padStart(2, "0")}`, 25 * 60 - i * 60);
    picture("c00", 1.5 * GB);
    db.setBookmark("c00", true);
    cap(1);

    // c00 stays; the next four (the rest past the newest 20) go, and the cap cannot be met without the starred one.
    const result = await run();
    expect(result).toMatchObject({
      summary: "Removed 4 captures to keep them under 1 GB.\nKept 1 that are bookmarked or in use.",
      metrics: { capturesRemoved: 4, capturesKept: 1 },
    });
    expect(left()).toContain("c00");
    expect(left()).toHaveLength(21);
  });

  it("runs after the cleanup by age when both are set, in the same pass", async () => {
    // Ten captures older than a day; thirty in the last day but older than five minutes, the oldest with a 1.5 GB picture.
    for (let i = 0; i < 10; i++) add(`c${String(i).padStart(2, "0")}`, 40 * 60 - i * 60);
    for (let i = 10; i < 40; i++) add(`c${String(i).padStart(2, "0")}`, 1400 - (i - 10) * 45);
    const file = picture("c10", 1.5 * GB);
    updateSettings(db, { advanced: { dataRetentionDays: 1 } });
    cap(1);

    const result = await run();
    expect(result).toMatchObject({
      summary: "Removed 10 captures older than 1 days.\nRemoved 1 captures to keep them under 1 GB.",
      metrics: { capturesRemoved: 11, capturesKept: 0 },
    });
    expect(left()).toEqual(Array.from({ length: 29 }, (_, i) => `c${String(i + 11).padStart(2, "0")}`));
    expect(existsSync(file)).toBe(false);
  });

  it("stops when the limit is turned off while the pass is working", async () => {
    // 300 captures with a 1 MB picture each: 300 MB, over the 0.1 GB limit (100 MB) and more than one batch of 128.
    db.transaction(() => {
      for (let i = 0; i < 300; i++) add(`c${String(i).padStart(3, "0")}`, 400 * 60 - i * 60);
      for (let i = 0; i < 300; i++) picture(`c${String(i).padStart(3, "0")}`, 1_000_000);
    });
    cap(0.1);

    // The setting is turned off right after the first batch of 128 is removed.
    const off = setImmediate(() => cap(0));
    const result = await run();
    clearImmediate(off);
    expect(result).toMatchObject({
      summary: "Removed 128 captures to keep them under 0.1 GB.\nStopped, because you chose to keep them all.",
      metrics: { capturesRemoved: 128, capturesKept: 0 },
    });
    expect(left()).toHaveLength(172);
    expect(getSettings(db).advanced.captureStorageLimitGB).toBe(0);
  });
});
