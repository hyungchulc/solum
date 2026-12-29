import { existsSync, mkdtempSync, readdirSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { OneDb } from "../db/oneDb.js";
import { CapturePictures, type PictureRun } from "./pictureStorage.js";

interface Picture { width: number; height: number; bytes: number }

/** A fake sips and pmset that remember the pictures it wrote, so a new file can be read back. */
function fakeMac() {
  const pictures = new Map<string, Picture>();
  const calls: { program: string; args: string[] }[] = [];
  let battery = false, fail = false, wrongSize = false, ratio = 0.5;
  const run: PictureRun = (program, args) => {
    calls.push({ program, args });
    if (program.endsWith("pmset")) return { status: 0, stdout: battery ? "Now drawing from 'Battery Power'\n" : "Now drawing from 'AC Power'\n", stderr: "" };
    if (fail) return { status: 1, stdout: "", stderr: "failed" };
    if (args.includes("-g")) {
      const file = args[args.length - 1]!, picture = pictures.get(file);
      return picture
        ? { status: 0, stdout: `${file}\n  pixelWidth: ${picture.width}\n  pixelHeight: ${picture.height}\n`, stderr: "" }
        : { status: 1, stdout: "", stderr: "not a picture" };
    }
    const at = args.indexOf("-z"), out = args[args.indexOf("--out") + 1];
    if (at < 0 || !out) return { status: 1, stdout: "", stderr: "unexpected arguments" };
    const height = Number(args[at + 1]), width = Number(args[at + 2]), source = args[at + 3]!, original = pictures.get(source);
    if (!original) return { status: 1, stdout: "", stderr: "not a picture" };
    const bytes = Math.max(1, Math.round(original.bytes * ratio));
    writeFileSync(out, Buffer.alloc(bytes, 2));
    pictures.set(out, { width: wrongSize ? width + 1 : width, height, bytes });
    return { status: 0, stdout: "", stderr: "" };
  };
  return {
    run, calls, pictures,
    battery: (value: boolean) => { battery = value; }, fail: (value: boolean) => { fail = value; },
    wrongSize: (value: boolean) => { wrongSize = value; }, ratio: (value: number) => { ratio = value; },
  };
}

const NOW = new Date("2030-01-01T00:00:00Z");
const OLD = { type: "capture" as const, provenance: "ocr" as const, startAt: "2001-01-01T00:00:00Z" };

let dir: string, db: OneDb, mac: ReturnType<typeof fakeMac>;

function attach(recordId: string, name = "shot.png", bytes = 1000, width = 100, height = 80) {
  const meta = db.addAttachment({ recordId, name, mimeType: "image/png", bytes: Buffer.alloc(bytes, 1) });
  mac.pictures.set(join(dir, meta.relativePath), { width, height, bytes });
  return meta;
}

function shrink(days = 7, options: { platform?: NodeJS.Platform; now?: Date } = {}) {
  return new CapturePictures(db).shrink(days, { platform: options.platform ?? "darwin", run: mac.run, now: options.now ?? NOW });
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "solum-pictures-"));
  db = new OneDb({ workspaceDir: dir });
  mac = fakeMac();
});
afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("old capture pictures", () => {
  it("makes an old picture half the width and height, confirms the new file, switches the attachment and removes the old file once", async () => {
    db.createRecord({ id: "old", ...OLD, title: "Old screen" });
    const before = attach("old");
    const oldPath = join(dir, before.relativePath);

    expect(await shrink()).toEqual({ compressed: 1, bytesSaved: 500, kept: 0, unchanged: 0, failed: 0 });
    const attachments = db.getRecord("old")!.attachments;
    expect(attachments).toHaveLength(1);
    const [after] = attachments;
    expect(after).toMatchObject({ id: before.id, name: "shot.png", mimeType: "image/png", kind: "image", sizeBytes: 500, uploadedAt: before.uploadedAt });
    expect(after!.relativePath).not.toBe(before.relativePath);
    expect(after!.relativePath).toMatch(/^uploads\/[0-9a-f-]+-shot\.png$/);
    expect(existsSync(oldPath)).toBe(false);
    expect(existsSync(join(dir, after!.relativePath))).toBe(true);
    // The record itself stays the same capture at the same moment.
    expect(db.getRecord("old")).toMatchObject({ type: "capture", title: "Old screen", startAt: "2001-01-01T00:00:00Z" });

    const newPath = join(dir, after!.relativePath);
    expect(mac.calls.slice(1).map(({ program, args }) => [program, args])).toEqual([
      ["/usr/bin/sips", ["-g", "pixelWidth", "-g", "pixelHeight", oldPath]],
      ["/usr/bin/sips", ["-z", "40", "50", oldPath, "--out", newPath]],
      ["/usr/bin/sips", ["-g", "pixelWidth", "-g", "pixelHeight", newPath]],
    ]);

    // The next night has nothing left to do, and the picture is not halved again.
    mac.calls.length = 0;
    expect(await shrink()).toEqual({ compressed: 0, bytesSaved: 0, kept: 0, unchanged: 0, failed: 0 });
    expect(mac.calls).toEqual([]);
  });

  it("keeps bookmarked captures and younger pictures whole", async () => {
    db.createRecord({ id: "marked", ...OLD, title: "Marked" });
    attach("marked");
    db.setBookmark("marked", true);
    db.createRecord({ id: "young", type: "capture", provenance: "ocr", title: "Young", startAt: "2029-12-30T00:00:00Z" });
    const young = attach("young");

    expect(await shrink()).toEqual({ compressed: 0, bytesSaved: 0, kept: 0, unchanged: 0, failed: 0 });
    expect(db.getRecord("marked")!.attachments[0]!.sizeBytes).toBe(1000);
    expect(db.getRecord("young")!.attachments[0]).toEqual(young);
    expect(mac.calls).toEqual([]);
  });

  it("leaves a picture alone when its file is missing or no longer the size the database has", async () => {
    db.createRecord({ id: "old", ...OLD, title: "Old" });
    const meta = attach("old");
    truncateSync(join(dir, meta.relativePath), 12);
    expect(await shrink()).toEqual({ compressed: 0, bytesSaved: 0, kept: 1, unchanged: 0, failed: 0 });
    expect(db.getRecord("old")!.attachments[0]).toEqual(meta);
    expect(mac.calls.map(({ program }) => program)).toEqual(["/usr/bin/pmset"]);
  });

  it("touches only image attachments of captures that are not in use", async () => {
    db.createRecord({ id: "note", type: "note", provenance: "user_direct", title: "A note", startAt: "2001-01-01T00:00:00Z" });
    attach("note");
    db.createRecord({ id: "work", ...OLD, title: "Made part of the work", status: "todo" });
    attach("work");
    db.createRecord({ id: "talk", ...OLD, title: "A talk" });
    const sound = db.addAttachment({ recordId: "talk", name: "a.wav", mimeType: "audio/wav", bytes: Buffer.alloc(1000, 1) });
    mac.pictures.set(join(dir, sound.relativePath), { width: 100, height: 80, bytes: 1000 });

    expect(await shrink()).toEqual({ compressed: 0, bytesSaved: 0, kept: 0, unchanged: 0, failed: 0 });
    expect(mac.calls).toEqual([]);
  });

  it("keeps the original and removes the new file when the encoder fails or reads back a different size", async () => {
    db.createRecord({ id: "old", ...OLD, title: "Old" });
    const meta = attach("old");
    const oldPath = join(dir, meta.relativePath);
    mac.fail(true);
    expect(await shrink()).toEqual({ compressed: 0, bytesSaved: 0, kept: 0, unchanged: 0, failed: 1 });
    expect(db.getRecord("old")!.attachments[0]).toEqual(meta);
    expect(existsSync(oldPath)).toBe(true);

    mac.fail(false); mac.wrongSize(true);
    mac.calls.length = 0;
    expect(await shrink()).toEqual({ compressed: 0, bytesSaved: 0, kept: 0, unchanged: 0, failed: 1 });
    expect(db.getRecord("old")!.attachments[0]).toEqual(meta);
    expect(existsSync(oldPath)).toBe(true);
    // Only the original is in uploads: the rejected new file is gone.
    expect(db.listAttachments()).toHaveLength(1);
    expect(readdirSync(join(dir, "uploads"))).toEqual([basename(meta.relativePath)]);
  });

  it("remembers a picture that the encoder did not make smaller and keeps it as it is", async () => {
    db.createRecord({ id: "old", ...OLD, title: "Old" });
    const meta = attach("old");
    mac.ratio(1);
    expect(await shrink()).toEqual({ compressed: 0, bytesSaved: 0, kept: 0, unchanged: 1, failed: 0 });
    expect(db.getRecord("old")!.attachments[0]).toEqual(meta);
    expect(existsSync(join(dir, meta.relativePath))).toBe(true);
    mac.calls.length = 0;
    expect(await shrink()).toEqual({ compressed: 0, bytesSaved: 0, kept: 0, unchanged: 0, failed: 0 });
    expect(mac.calls).toEqual([]);
  });

  it("does nothing on other systems, when it is off, on battery power or during a recording", async () => {
    db.createRecord({ id: "old", ...OLD, title: "Old" });
    const meta = attach("old");
    expect(await shrink(0)).toEqual({ compressed: 0, bytesSaved: 0, kept: 0, unchanged: 0, failed: 0 });
    expect(await shrink(7, { platform: "linux" })).toEqual({ compressed: 0, bytesSaved: 0, kept: 0, unchanged: 0, failed: 0, skipped: "unsupported" });
    expect(mac.calls).toEqual([]);

    mac.battery(true);
    expect(await shrink()).toEqual({ compressed: 0, bytesSaved: 0, kept: 0, unchanged: 0, failed: 0, skipped: "battery" });
    expect(mac.calls.map(({ program }) => program)).toEqual(["/usr/bin/pmset"]);

    mac.battery(false);
    db.sqlite.prepare("INSERT INTO recordings (lane, record_id, lease, attachment_id, started_at, heard_at) VALUES (1, 'old', 'lease', 'att', '2030-01-01T00:00:00Z', '2030-01-01T00:00:00Z')").run();
    expect(await shrink()).toEqual({ compressed: 0, bytesSaved: 0, kept: 0, unchanged: 0, failed: 0, skipped: "recording" });
    expect(db.getRecord("old")!.attachments[0]).toEqual(meta);
  });
});
