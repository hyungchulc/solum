import { randomUUID } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, statSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { OneDb } from "../db/oneDb.js";
import { CapturePictures, type PictureRun } from "./pictureStorage.js";

interface Picture { width: number; height: number; bytes: number }

type Power = "ac" | "battery" | "unknown" | "fail";

/** A fake sips and pmset that remember the pictures it wrote, so a new file can be read back. */
function fakeMac() {
  const pictures = new Map<string, Picture>();
  const calls: { program: string; args: string[] }[] = [];
  let power: Power = "ac", fail = false, wrongSize = false, ratio = 0.5;
  const run: PictureRun = (program, args) => {
    calls.push({ program, args });
    if (program.endsWith("pmset")) {
      if (power === "fail") return { status: 1, stdout: "", stderr: "pmset unavailable" };
      const source = power === "battery" ? "Battery Power" : power === "unknown" ? "UPS Power" : "AC Power";
      return { status: 0, stdout: `Now drawing from '${source}'\n`, stderr: "" };
    }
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
    battery: (value: boolean) => { power = value ? "battery" : "ac"; },
    power: (value: Power) => { power = value; },
    fail: (value: boolean) => { fail = value; },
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

function shrink(days = 7, options: { platform?: NodeJS.Platform; now?: Date; onCall?: (program: string, args: string[]) => void } = {}) {
  const run: PictureRun = (program, args) => {
    const result = mac.run(program, args);
    options.onCall?.(program, args);
    return result;
  };
  return new CapturePictures(db).shrink(days, { platform: options.platform ?? "darwin", run, now: options.now ?? NOW });
}

function startRecording(recordId = "old") {
  db.sqlite.prepare("INSERT INTO recordings (lane, record_id, lease, attachment_id, started_at, heard_at) VALUES (1, ?, 'lease', 'att', ?, ?)")
    .run(recordId, NOW.toISOString(), NOW.toISOString());
}

function setDays(days: number) {
  db.setSetting("advanced.shrinkCapturePicturesDays", days);
}

function pendingCount(): number {
  return (db.sqlite.prepare("SELECT COUNT(*) AS n FROM picture_compaction_pending").get() as { n: number }).n;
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
    const newPath = join(dir, after!.relativePath);
    expect(existsSync(newPath)).toBe(true);
    // The new file is this run's own file: private permissions, one link, and no temporary folder left behind.
    expect(statSync(newPath).mode & 0o777).toBe(0o600);
    expect(statSync(newPath).nlink).toBe(1);
    expect(readdirSync(join(dir, "uploads"))).toEqual([basename(after!.relativePath)]);
    expect(pendingCount()).toBe(0);
    // The record itself stays the same capture at the same moment.
    expect(db.getRecord("old")).toMatchObject({ type: "capture", title: "Old screen", startAt: "2001-01-01T00:00:00Z" });

    const sips = mac.calls.filter(({ program }) => program === "/usr/bin/sips").map(({ args }) => args);
    expect(sips).toHaveLength(3);
    expect(sips[0]).toEqual(["-g", "pixelWidth", "-g", "pixelHeight", oldPath]);
    expect(sips[1]!.slice(0, 4)).toEqual(["-z", "40", "50", oldPath]);
    expect(sips[1]![4]).toBe("--out");
    const tempOut = sips[1]![5]!;
    expect(dirname(tempOut)).toMatch(new RegExp(`^${join(dir, "uploads").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/\\.shrink-[0-9a-f-]{36}$`));
    expect(sips[2]).toEqual(["-g", "pixelWidth", "-g", "pixelHeight", tempOut]);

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
    // Only the original is in uploads: the rejected new file and its folder are gone.
    expect(db.listAttachments()).toHaveLength(1);
    expect(readdirSync(join(dir, "uploads"))).toEqual([basename(meta.relativePath)]);
    expect(pendingCount()).toBe(0);
  });

  it("remembers a picture that the encoder did not make smaller and keeps it as it is", async () => {
    db.createRecord({ id: "old", ...OLD, title: "Old" });
    const meta = attach("old");
    mac.ratio(1);
    expect(await shrink()).toEqual({ compressed: 0, bytesSaved: 0, kept: 0, unchanged: 1, failed: 0 });
    expect(db.getRecord("old")!.attachments[0]).toEqual(meta);
    expect(existsSync(join(dir, meta.relativePath))).toBe(true);
    expect(readdirSync(join(dir, "uploads"))).toEqual([basename(meta.relativePath)]);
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
    startRecording();
    expect(await shrink()).toEqual({ compressed: 0, bytesSaved: 0, kept: 0, unchanged: 0, failed: 0, skipped: "recording" });
    expect(db.getRecord("old")!.attachments[0]).toEqual(meta);
  });

  it("treats power it cannot confirm as a reason not to run", async () => {
    db.createRecord({ id: "old", ...OLD, title: "Old" });
    const meta = attach("old");

    mac.power("unknown");
    expect(await shrink()).toEqual({ compressed: 0, bytesSaved: 0, kept: 0, unchanged: 0, failed: 0, skipped: "power-unknown" });
    mac.power("fail");
    expect(await shrink()).toEqual({ compressed: 0, bytesSaved: 0, kept: 0, unchanged: 0, failed: 0, skipped: "power-unknown" });
    expect(mac.calls.some(({ program }) => program === "/usr/bin/sips")).toBe(false);
    expect(db.getRecord("old")!.attachments[0]).toEqual(meta);
  });

  it("stops before taking a picture over when a recording starts while it is encoded", async () => {
    db.createRecord({ id: "old", ...OLD, title: "Old" });
    const meta = attach("old");
    const oldPath = join(dir, meta.relativePath);

    const result = await shrink(7, { onCall: (program, args) => { if (program === "/usr/bin/sips" && args.includes("-z")) startRecording(); } });
    expect(result).toEqual({ compressed: 0, bytesSaved: 0, kept: 0, unchanged: 0, failed: 0, skipped: "recording" });
    expect(db.getRecord("old")!.attachments[0]).toEqual(meta);
    expect(existsSync(oldPath)).toBe(true);
    expect(readdirSync(join(dir, "uploads"))).toEqual([basename(meta.relativePath)]);
    expect(pendingCount()).toBe(0);
  });

  it("stops at the next picture when a recording starts after an earlier one was taken over", async () => {
    db.createRecord({ id: "first", ...OLD, title: "First" });
    db.createRecord({ id: "second", ...OLD, title: "Second" });
    const first = attach("first");
    const second = attach("second");

    let pmset = 0;
    const result = await shrink(7, {
      onCall: (program) => {
        if (program === "/usr/bin/pmset" && ++pmset === 2) queueMicrotask(() => startRecording("first"));
      },
    });
    expect(result).toEqual({ compressed: 1, bytesSaved: 500, kept: 0, unchanged: 0, failed: 0, skipped: "recording" });
    expect(db.getRecord("first")!.attachments[0]!.sizeBytes).toBe(500);
    expect(db.getRecord("first")!.attachments[0]!.relativePath).not.toBe(first.relativePath);
    expect(db.getRecord("second")!.attachments[0]).toEqual(second);
  });

  it("stops at the next picture when the setting is turned off mid-run", async () => {
    db.createRecord({ id: "first", ...OLD, title: "First" });
    db.createRecord({ id: "second", ...OLD, title: "Second" });
    attach("first");
    const second = attach("second");

    let pmset = 0;
    const result = await shrink(7, {
      onCall: (program) => {
        if (program === "/usr/bin/pmset" && ++pmset === 2) queueMicrotask(() => setDays(0));
      },
    });
    expect(result).toEqual({ compressed: 1, bytesSaved: 500, kept: 0, unchanged: 0, failed: 0, skipped: "off" });
    expect(db.getRecord("second")!.attachments[0]).toEqual(second);
  });

  it("stops at the next picture when the cutoff moves past it after the setting changes", async () => {
    db.createRecord({ id: "first", ...OLD, title: "First" });
    // 17 days before NOW: older than 7 days, not older than 30 days.
    db.createRecord({ id: "second", type: "capture", provenance: "ocr", title: "Second", startAt: "2029-12-15T00:00:00Z" });
    attach("first");
    const second = attach("second");

    let pmset = 0;
    const result = await shrink(7, {
      onCall: (program) => {
        if (program === "/usr/bin/pmset" && ++pmset === 2) queueMicrotask(() => setDays(30));
      },
    });
    expect(result).toEqual({ compressed: 1, bytesSaved: 500, kept: 0, unchanged: 0, failed: 0 });
    expect(db.getRecord("second")!.attachments[0]).toEqual(second);
  });

  it("does not take over a picture that is no longer old enough when the setting changes before commit", async () => {
    // 20 days before NOW: older than 7 days, not older than 25 days.
    db.createRecord({ id: "old", type: "capture", provenance: "ocr", title: "Old", startAt: "2029-12-12T00:00:00Z" });
    const meta = attach("old");
    const oldPath = join(dir, meta.relativePath);

    const result = await shrink(7, {
      onCall: (program, args) => { if (program === "/usr/bin/sips" && args.includes("-z")) setDays(25); },
    });
    expect(result).toEqual({ compressed: 0, bytesSaved: 0, kept: 1, unchanged: 0, failed: 0 });
    expect(db.getRecord("old")!.attachments[0]).toEqual(meta);
    expect(existsSync(oldPath)).toBe(true);
    expect(readdirSync(join(dir, "uploads"))).toEqual([basename(meta.relativePath)]);
    expect(pendingCount()).toBe(0);
  });

  it("stops before taking a picture over when the Mac goes on battery while it is encoded", async () => {
    db.createRecord({ id: "old", ...OLD, title: "Old" });
    const meta = attach("old");
    const oldPath = join(dir, meta.relativePath);

    const result = await shrink(7, {
      onCall: (program, args) => { if (program === "/usr/bin/sips" && args.includes("-z")) mac.power("battery"); },
    });
    expect(result).toEqual({ compressed: 0, bytesSaved: 0, kept: 0, unchanged: 0, failed: 0, skipped: "battery" });
    expect(db.getRecord("old")!.attachments[0]).toEqual(meta);
    expect(existsSync(oldPath)).toBe(true);
    expect(readdirSync(join(dir, "uploads"))).toEqual([basename(meta.relativePath)]);
    expect(pendingCount()).toBe(0);
  });

  it("stops at the next picture when the Mac goes on battery after an earlier one was taken over", async () => {
    db.createRecord({ id: "first", ...OLD, title: "First" });
    db.createRecord({ id: "second", ...OLD, title: "Second" });
    attach("first");
    const second = attach("second");

    let pmset = 0;
    const result = await shrink(7, {
      onCall: (program) => {
        if (program === "/usr/bin/pmset" && ++pmset === 2) queueMicrotask(() => mac.power("battery"));
      },
    });
    expect(result).toEqual({ compressed: 1, bytesSaved: 500, kept: 0, unchanged: 0, failed: 0, skipped: "battery" });
    expect(db.getRecord("second")!.attachments[0]).toEqual(second);
  });

  it("does not follow a symlinked uploads folder or a symlinked picture", async () => {
    db.createRecord({ id: "old", ...OLD, title: "Old" });
    const meta = attach("old");
    // The uploads folder becomes a link to another folder that holds the same file.
    const elsewhere = join(dir, "elsewhere");
    mkdirSync(elsewhere, { mode: 0o700 });
    renameSync(join(dir, "uploads"), join(elsewhere, "uploads"));
    symlinkSync(join(elsewhere, "uploads"), join(dir, "uploads"), "dir");
    expect(await shrink()).toMatchObject({ compressed: 0, bytesSaved: 0, kept: 1 });
    expect(existsSync(join(elsewhere, "uploads", basename(meta.relativePath)))).toBe(true);
    expect(db.getRecord("old")!.attachments[0]).toEqual(meta);
    expect(mac.calls.some(({ program }) => program === "/usr/bin/sips")).toBe(false);

    // A real uploads folder whose picture has been swapped for a link to a picture outside.
    rmSync(join(dir, "uploads"));
    rmSync(elsewhere, { recursive: true, force: true });
    db.createRecord({ id: "other", ...OLD, title: "Other" });
    const other = attach("other");
    const outside = join(dir, "outside.png");
    writeFileSync(outside, Buffer.alloc(1000, 3));
    mac.pictures.set(outside, { width: 100, height: 80, bytes: 1000 });
    rmSync(join(dir, other.relativePath));
    symlinkSync(outside, join(dir, other.relativePath));
    mac.calls.length = 0;
    expect(await shrink()).toMatchObject({ compressed: 0, kept: 2 });
    expect(existsSync(outside)).toBe(true);
    expect(db.getRecord("other")!.attachments[0]).toEqual(other);
    expect(mac.calls.some(({ program }) => program === "/usr/bin/sips")).toBe(false);
  });

  it("only touches canonical uploads paths directly inside the uploads folder", async () => {
    db.createRecord({ id: "old", ...OLD, title: "Old" });
    const add = (id: string, relativePath: string) => db.sqlite.prepare(
      "INSERT INTO attachments (id, record_id, name, mime_type, size_bytes, relative_path, kind, uploaded_at) VALUES (?, 'old', 'shot.png', 'image/png', 1000, ?, 'image', ?)",
    ).run(id, relativePath, new Date().toISOString());
    writeFileSync(join(dir, "outside.png"), Buffer.alloc(1000, 1));
    mac.pictures.set(join(dir, "outside.png"), { width: 100, height: 80, bytes: 1000 });
    mkdirSync(join(dir, "uploads", "sub"), { recursive: true, mode: 0o700 });
    writeFileSync(join(dir, "uploads", "sub", "nested.png"), Buffer.alloc(1000, 1));
    mac.pictures.set(join(dir, "uploads", "sub", "nested.png"), { width: 100, height: 80, bytes: 1000 });
    add("up", "uploads/../outside.png");
    add("nested", "uploads/sub/nested.png");
    add("dot", "uploads/./shot.png");
    add("backslash", "uploads\\shot.png");

    expect(await shrink()).toEqual({ compressed: 0, bytesSaved: 0, kept: 4, unchanged: 0, failed: 0 });
    expect(mac.calls.some(({ program }) => program === "/usr/bin/sips")).toBe(false);
    expect(existsSync(join(dir, "outside.png"))).toBe(true);
    expect(existsSync(join(dir, "uploads", "sub", "nested.png"))).toBe(true);
    expect(db.listAttachments()).toHaveLength(4);
  });

  it("keeps the original and removes the new file when the source changes while it is encoded", async () => {
    db.createRecord({ id: "old", ...OLD, title: "Old" });
    const meta = attach("old");
    const oldPath = join(dir, meta.relativePath);

    const appended = await shrink(7, {
      onCall: (program, args) => { if (program === "/usr/bin/sips" && args.includes("-z")) appendFileSync(oldPath, Buffer.alloc(100, 9)); },
    });
    expect(appended).toEqual({ compressed: 0, bytesSaved: 0, kept: 1, unchanged: 0, failed: 0 });
    expect(db.getRecord("old")!.attachments[0]).toEqual(meta);
    expect(readdirSync(join(dir, "uploads"))).toEqual([basename(meta.relativePath)]);
    expect(pendingCount()).toBe(0);
  });

  it("keeps the original when the source is replaced by another file of the same size while it is encoded", async () => {
    db.createRecord({ id: "old", ...OLD, title: "Old" });
    const meta = attach("old");
    const oldPath = join(dir, meta.relativePath);
    const replacement = join(dir, "replacement.png");
    writeFileSync(replacement, Buffer.alloc(1000, 7));

    const result = await shrink(7, {
      onCall: (program, args) => { if (program === "/usr/bin/sips" && args.includes("-z")) renameSync(replacement, oldPath); },
    });
    expect(result).toEqual({ compressed: 0, bytesSaved: 0, kept: 1, unchanged: 0, failed: 0 });
    expect(db.getRecord("old")!.attachments[0]).toEqual(meta);
    expect(readdirSync(join(dir, "uploads"))).toEqual([basename(meta.relativePath)]);
    expect(pendingCount()).toBe(0);
  });

  it("keeps a capture that is bookmarked while its picture is encoded whole", async () => {
    db.createRecord({ id: "old", ...OLD, title: "Old" });
    const meta = attach("old");
    const oldPath = join(dir, meta.relativePath);

    const result = await shrink(7, {
      onCall: (program, args) => { if (program === "/usr/bin/sips" && args.includes("-z")) db.setBookmark("old", true); },
    });
    expect(result).toEqual({ compressed: 0, bytesSaved: 0, kept: 1, unchanged: 0, failed: 0 });
    expect(db.getRecord("old")!.attachments[0]).toEqual(meta);
    expect(existsSync(oldPath)).toBe(true);
    expect(readdirSync(join(dir, "uploads"))).toEqual([basename(meta.relativePath)]);
    expect(pendingCount()).toBe(0);
  });

  it("removes the new files and temporary folders that an interrupted run left before commit", async () => {
    new CapturePictures(db);
    mkdirSync(join(dir, "uploads"), { mode: 0o700 });
    const tempName = `.shrink-${randomUUID()}`;
    const tempDir = join(dir, "uploads", tempName);
    mkdirSync(tempDir, { mode: 0o700 });
    writeFileSync(join(tempDir, "left.png"), "partial");
    const orphanName = `${randomUUID()}-shot.png`;
    const orphanPath = join(dir, "uploads", orphanName);
    writeFileSync(orphanPath, "orphan");
    db.sqlite.prepare("INSERT INTO picture_compaction_pending (output_path, temp_dir, run_id, created_at) VALUES (?, ?, ?, ?)")
      .run(`uploads/${orphanName}`, `uploads/${tempName}`, "interrupted-run", NOW.toISOString());

    expect(await shrink()).toEqual({ compressed: 0, bytesSaved: 0, kept: 0, unchanged: 0, failed: 0 });
    expect(existsSync(tempDir)).toBe(false);
    expect(existsSync(orphanPath)).toBe(false);
    expect(pendingCount()).toBe(0);
    expect(mac.calls).toEqual([]);
  });

  it("takes up the leftovers of a run that stopped right after taking a picture over", async () => {
    db.createRecord({ id: "old", ...OLD, title: "Old" });
    const before = attach("old");
    const oldPath = join(dir, before.relativePath);
    expect(await shrink()).toEqual({ compressed: 1, bytesSaved: 500, kept: 0, unchanged: 0, failed: 0 });
    const after = db.getRecord("old")!.attachments[0]!;
    // Put back what a stop right after the commit and before the clean-up would have left: the old file and its note,
    // and the temporary folder with the new file's other link.
    writeFileSync(oldPath, Buffer.alloc(1000, 1));
    db.sqlite.prepare("INSERT OR IGNORE INTO deleted_files VALUES (?)").run(before.relativePath);
    const tempName = `.shrink-${randomUUID()}`;
    const tempDir = join(dir, "uploads", tempName);
    mkdirSync(tempDir, { mode: 0o700 });
    writeFileSync(join(tempDir, basename(after.relativePath)), "copy");
    db.sqlite.prepare("INSERT INTO picture_compaction_pending (output_path, temp_dir, run_id, created_at) VALUES (?, ?, ?, ?)")
      .run(after.relativePath, `uploads/${tempName}`, "interrupted-run", NOW.toISOString());

    expect(await shrink()).toEqual({ compressed: 0, bytesSaved: 0, kept: 0, unchanged: 0, failed: 0 });
    expect(existsSync(oldPath)).toBe(false);
    expect(existsSync(join(dir, after.relativePath))).toBe(true);
    expect(existsSync(tempDir)).toBe(false);
    expect(pendingCount()).toBe(0);
    expect(readdirSync(join(dir, "uploads"))).toEqual([basename(after.relativePath)]);
  });

  it("keeps a file an interrupted note names when an attachment now uses it", async () => {
    new CapturePictures(db);
    db.createRecord({ id: "note", type: "note", provenance: "user_direct", title: "Note", startAt: "2001-01-01T00:00:00Z" });
    const meta = db.addAttachment({ recordId: "note", name: "keep.png", mimeType: "image/png", bytes: Buffer.alloc(10, 1) });
    db.sqlite.prepare("INSERT INTO picture_compaction_pending (output_path, temp_dir, run_id, created_at) VALUES (?, ?, ?, ?)")
      .run(meta.relativePath, `uploads/.shrink-${randomUUID()}`, "interrupted-run", NOW.toISOString());

    expect(await shrink()).toEqual({ compressed: 0, bytesSaved: 0, kept: 0, unchanged: 0, failed: 0 });
    expect(existsSync(join(dir, meta.relativePath))).toBe(true);
    expect(pendingCount()).toBe(0);
  });
});
