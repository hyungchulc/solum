import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { appendFileSync, existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { OneDb } from "../db/oneDb.js";
import { CapturePictures, type PictureCompactionResult, type PictureRun } from "./pictureStorage.js";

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

function startRecording() {
  // A recording belongs to a meeting (a record of One DB), never to a moment (#957); it only says that one is going on.
  if (!db.sqlite.prepare("SELECT 1 FROM records WHERE id = 'recording-meeting'").get())
    db.createRecord({ id: "recording-meeting", type: "event", title: "Call", provenance: "user_direct" });
  db.sqlite.prepare("INSERT INTO recordings (lane, record_id, lease, attachment_id, started_at, heard_at) VALUES (1, 'recording-meeting', 'lease', 'att', ?, ?)")
    .run(NOW.toISOString(), NOW.toISOString());
}

function setDays(days: number) {
  db.setSetting("advanced.shrinkCapturePicturesDays", days);
}

function pendingCount(): number {
  return (db.sqlite.prepare("SELECT COUNT(*) AS n FROM picture_compaction_pending").get() as { n: number }).n;
}

/** The identity a note records for a path: device and inode as text, and size in bytes. */
function identity(path: string) {
  const info = lstatSync(path, { bigint: true });
  return { dev: info.dev.toString(), ino: info.ino.toString(), size: Number(info.size) };
}

interface PendingInput {
  outputPath: string;
  tempDir: string;
  runId?: string;
  phase?: string;
  tempDev?: string | null;
  tempIno?: string | null;
  fileDev?: string | null;
  fileIno?: string | null;
  fileSize?: number | null;
  sourcePath?: string | null;
  sourceDev?: string | null;
  sourceIno?: string | null;
  sourceSize?: number | null;
}

/** Writes the note an interrupted run leaves in `picture_compaction_pending`. */
function insertPending(input: PendingInput): void {
  db.sqlite.prepare(`
    INSERT INTO picture_compaction_pending
      (output_path, temp_dir, run_id, created_at, phase, temp_dev, temp_ino, file_dev, file_ino, file_size,
       source_path, source_dev, source_ino, source_size)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(input.outputPath, input.tempDir, input.runId ?? "interrupted-run", NOW.toISOString(), input.phase ?? "encoding",
    input.tempDev ?? null, input.tempIno ?? null, input.fileDev ?? null, input.fileIno ?? null, input.fileSize ?? null,
    input.sourcePath ?? null, input.sourceDev ?? null, input.sourceIno ?? null, input.sourceSize ?? null);
}

beforeEach(() => {
  // macOS' temporary directory is itself a symlink (/var → /private/var): use the real path so the fixture has one canonical form.
  dir = realpathSync(mkdtempSync(join(tmpdir(), "solum-pictures-")));
  db = new OneDb({ workspaceDir: dir });
  mac = fakeMac();
});
afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true, maxRetries: 10 });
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
    if (process.platform !== "win32") expect(statSync(newPath).mode & 0o777).toBe(0o600); // Windows has no file modes.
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
    expect(dirname(tempOut)).toMatch(new RegExp(`^${join(dir, "uploads").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}[\\\\/]\\.shrink-[0-9a-f-]{36}$`));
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
        if (program === "/usr/bin/pmset" && ++pmset === 2) queueMicrotask(() => startRecording());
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
      "INSERT INTO attachments (id, moment_id, name, mime_type, size_bytes, relative_path, kind, uploaded_at) VALUES (?, 'old', 'shot.png', 'image/png', 1000, ?, 'image', ?)",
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

  it("removes the new files and temporary folders that an interrupted run recorded before commit", async () => {
    new CapturePictures(db);
    mkdirSync(join(dir, "uploads"), { mode: 0o700 });
    const tempName = `.shrink-${randomUUID()}`;
    const tempDir = join(dir, "uploads", tempName);
    mkdirSync(tempDir, { mode: 0o700 });
    const tempId = identity(tempDir);
    // The encoded file in the temporary folder, with its final-name link, as a stop after link and before commit leaves them.
    const orphanName = `${randomUUID()}-shot.png`;
    const left = join(tempDir, orphanName);
    const orphanPath = join(dir, "uploads", orphanName);
    writeFileSync(left, "orphan");
    linkSync(left, orphanPath);
    const fileId = identity(left);
    insertPending({ outputPath: `uploads/${orphanName}`, tempDir: `uploads/${tempName}`, phase: "linked",
      tempDev: tempId.dev, tempIno: tempId.ino, fileDev: fileId.dev, fileIno: fileId.ino, fileSize: fileId.size });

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
    // Put back what a stop right after the commit and before the clean-up would have left: the old file and its note
    // (with the identity the old file had), and the temporary folder with the new file's other link.
    writeFileSync(oldPath, Buffer.alloc(1000, 1));
    const oldId = identity(oldPath);
    const outId = identity(join(dir, after.relativePath));
    const tempName = `.shrink-${randomUUID()}`;
    const tempDir = join(dir, "uploads", tempName);
    mkdirSync(tempDir, { mode: 0o700 });
    const tempId = identity(tempDir);
    linkSync(join(dir, after.relativePath), join(tempDir, basename(after.relativePath)));
    insertPending({ outputPath: after.relativePath, tempDir: `uploads/${tempName}`, phase: "committed",
      tempDev: tempId.dev, tempIno: tempId.ino, fileDev: outId.dev, fileIno: outId.ino, fileSize: outId.size,
      sourcePath: before.relativePath, sourceDev: oldId.dev, sourceIno: oldId.ino, sourceSize: oldId.size });
    // Nothing of it goes through the generic, path-only list of deleted files.
    expect(db.sqlite.prepare("SELECT COUNT(*) AS n FROM deleted_files").get()).toEqual({ n: 0 });

    expect(await shrink()).toEqual({ compressed: 0, bytesSaved: 0, kept: 0, unchanged: 0, failed: 0 });
    expect(existsSync(oldPath)).toBe(false);
    expect(existsSync(join(dir, after.relativePath))).toBe(true);
    expect(existsSync(tempDir)).toBe(false);
    expect(pendingCount()).toBe(0);
    expect(readdirSync(join(dir, "uploads"))).toEqual([basename(after.relativePath)]);
  });

  it("keeps the original and its note when the freshly taken-over picture is deleted during the yield after the commit", async () => {
    db.createRecord({ id: "old", ...OLD, title: "Old" });
    const meta = attach("old");
    const oldPath = join(dir, meta.relativePath);
    let output = "";
    const result = await shrink(7, {
      onCall: (program, args) => {
        if (program === "/usr/bin/sips" && args.includes("-z")) {
          output = join(dir, "uploads", basename(args[args.indexOf("--out") + 1]!));
          // Deleted in the yield right after the commit, before the run's clean-up.
          queueMicrotask(() => rmSync(output));
        }
      },
    });
    expect(result).toEqual({ compressed: 1, bytesSaved: 500, kept: 0, unchanged: 0, failed: 0 });
    expect(existsSync(output)).toBe(false);
    // Missing output is no permission to delete the original: it and the unresolved note stay.
    expect(existsSync(oldPath)).toBe(true);
    expect(pendingCount()).toBe(1);
    expect(db.getRecord("old")!.attachments[0]!.relativePath).toBe(`uploads/${basename(output)}`);
  });

  it("keeps the original and its note when the freshly taken-over picture is replaced by an unrelated same-size file during the yield", async () => {
    db.createRecord({ id: "old", ...OLD, title: "Old" });
    const meta = attach("old");
    const oldPath = join(dir, meta.relativePath);
    let output = "";
    const moved = join(dir, "moved-output.png");
    const result = await shrink(7, {
      onCall: (program, args) => {
        if (program === "/usr/bin/sips" && args.includes("-z")) {
          output = join(dir, "uploads", basename(args[args.indexOf("--out") + 1]!));
          // The committed output is moved away and an unrelated file of the same size put at its final name.
          queueMicrotask(() => { renameSync(output, moved); writeFileSync(output, Buffer.alloc(500, 9)); });
        }
      },
    });
    expect(result).toEqual({ compressed: 1, bytesSaved: 500, kept: 0, unchanged: 0, failed: 0 });
    expect(readFileSync(output).equals(Buffer.alloc(500, 9))).toBe(true);
    expect(existsSync(moved)).toBe(true);
    // The recorded output identity no longer matches the final name: the original and the note are conserved.
    expect(existsSync(oldPath)).toBe(true);
    expect(pendingCount()).toBe(1);
    expect(db.getRecord("old")!.attachments[0]!.relativePath).toBe(`uploads/${basename(output)}`);
  });

  it("leaves an unrelated file at the old pathname of a taken-over picture alone, even during the yield after the commit", async () => {
    db.createRecord({ id: "first", ...OLD, title: "First" });
    db.createRecord({ id: "second", ...OLD, title: "Second" });
    const first = attach("first");
    attach("second");
    const oldPath = join(dir, first.relativePath);
    const saved = join(dir, "kept-original.png");
    let pmset = 0;
    const result = await shrink(7, {
      onCall: (program) => {
        // The run yields right after taking the first picture over. In that yield the original is moved away and an
        // unrelated file is put at its old pathname.
        if (program === "/usr/bin/pmset" && ++pmset === 2) queueMicrotask(() => {
          renameSync(oldPath, saved);
          writeFileSync(oldPath, "unrelated replacement");
        });
      },
    });
    expect(result).toEqual({ compressed: 2, bytesSaved: 1000, kept: 0, unchanged: 0, failed: 0 });
    // The unrelated file at the old pathname and the moved original are both untouched, and nothing was put on the
    // generic path-only list of deleted files.
    expect(readFileSync(oldPath, "utf8")).toBe("unrelated replacement");
    expect(existsSync(saved)).toBe(true);
    expect(db.sqlite.prepare("SELECT COUNT(*) AS n FROM deleted_files").get()).toEqual({ n: 0 });
    // The note for the first picture stays unresolved because its recorded original is no longer at that pathname.
    expect(pendingCount()).toBe(1);
    expect(readdirSync(join(dir, "uploads"))).toContain(basename(oldPath));
  });

  it("leaves an unrelated file at the recorded old pathname of an interrupted committed note alone, and keeps the note", async () => {
    new CapturePictures(db);
    db.createRecord({ id: "old", ...OLD, title: "Old" });
    const before = attach("old");
    const oldPath = join(dir, before.relativePath);
    const oldId = identity(oldPath);
    // What an interrupted run left: the attachment already points at the new file, the original moved away and
    // something else put at its pathname, with the previous original's identity in the note.
    const saved = join(dir, "kept-original.png");
    renameSync(oldPath, saved);
    writeFileSync(oldPath, "unrelated replacement");
    const afterName = `${randomUUID()}-shot.png`;
    writeFileSync(join(dir, "uploads", afterName), Buffer.alloc(500, 2));
    db.sqlite.prepare("UPDATE attachments SET relative_path = ?, size_bytes = 500 WHERE id = ?").run(`uploads/${afterName}`, before.id);
    db.sqlite.prepare(
      "INSERT INTO picture_compaction (attachment_id, compacted_at, original_bytes, new_bytes, original_width, original_height, width, height) VALUES (?, ?, 1000, 500, 100, 80, 50, 40)",
    ).run(before.id, NOW.toISOString());
    insertPending({ outputPath: `uploads/${afterName}`, tempDir: `uploads/.shrink-${randomUUID()}`, phase: "committed",
      sourcePath: before.relativePath, sourceDev: oldId.dev, sourceIno: oldId.ino, sourceSize: oldId.size });

    expect(await shrink()).toEqual({ compressed: 0, bytesSaved: 0, kept: 0, unchanged: 0, failed: 0 });
    expect(readFileSync(oldPath, "utf8")).toBe("unrelated replacement");
    expect(existsSync(saved)).toBe(true);
    expect(pendingCount()).toBe(1);
  });

  it("keeps the pending journal when an unowned file already holds the final name before the link", async () => {
    db.createRecord({ id: "old", ...OLD, title: "Old" });
    const meta = attach("old");
    const oldPath = join(dir, meta.relativePath);
    let dummyPath = "";
    const result = await shrink(7, {
      onCall: (program, args) => {
        // During the read-back of the encoded file, before the exclusive link, an unowned file appears at its final name.
        const out = program === "/usr/bin/sips" && args.includes("-g") ? args[args.length - 1]! : "";
        if (!dummyPath && basename(dirname(out)).startsWith(".shrink-")) {
          dummyPath = join(dir, "uploads", basename(out));
          writeFileSync(dummyPath, "someone else's file");
        }
      },
    });
    expect(dummyPath).not.toBe("");
    expect(result).toEqual({ compressed: 0, bytesSaved: 0, kept: 0, unchanged: 0, failed: 1 });
    // The exclusive link refused, so the original and the unowned file survive, and the unresolved note stays.
    expect(existsSync(oldPath)).toBe(true);
    expect(readFileSync(dummyPath, "utf8")).toBe("someone else's file");
    expect(db.getRecord("old")!.attachments[0]).toEqual(meta);
    expect(pendingCount()).toBe(1);
    // The temporary folder of the failed run was cleaned up when it was still this run's own.
    expect(readdirSync(join(dir, "uploads")).filter((name) => name.startsWith(".shrink-"))).toEqual([]);
    // A later run's recovery does not remove the unowned file either, and the note remains for it.
    expect(await shrink(0)).toEqual({ compressed: 0, bytesSaved: 0, kept: 0, unchanged: 0, failed: 0 });
    expect(readFileSync(dummyPath, "utf8")).toBe("someone else's file");
    expect(pendingCount()).toBe(1);
  });

  it("never removes a folder or file that a note without a recorded identity happens to name", async () => {
    new CapturePictures(db);
    mkdirSync(join(dir, "uploads"), { mode: 0o700 });
    const tempName = `.shrink-${randomUUID()}`;
    const dummyDir = join(dir, "uploads", tempName);
    mkdirSync(dummyDir, { mode: 0o700 });
    writeFileSync(join(dummyDir, "keep.txt"), "unrelated");
    const dummyOutput = join(dir, "uploads", `${randomUUID()}-shot.png`);
    writeFileSync(dummyOutput, "unrelated too");
    // A note written before any identity was recorded, as the earlier version of this feature did.
    db.sqlite.prepare("INSERT INTO picture_compaction_pending (output_path, temp_dir, run_id, created_at) VALUES (?, ?, ?, ?)")
      .run(`uploads/${basename(dummyOutput)}`, `uploads/${tempName}`, "interrupted-run", NOW.toISOString());

    expect(await shrink()).toEqual({ compressed: 0, bytesSaved: 0, kept: 0, unchanged: 0, failed: 0 });
    expect(readFileSync(join(dummyDir, "keep.txt"), "utf8")).toBe("unrelated");
    expect(readFileSync(dummyOutput, "utf8")).toBe("unrelated too");
    expect(pendingCount()).toBe(1);
    expect(mac.calls).toEqual([]);
  });

  it("leaves an unrelated file at the final name when the recorded file was never linked there, and keeps the note", async () => {
    new CapturePictures(db);
    mkdirSync(join(dir, "uploads"), { mode: 0o700 });
    const tempName = `.shrink-${randomUUID()}`;
    const tempDir = join(dir, "uploads", tempName);
    mkdirSync(tempDir, { mode: 0o700 });
    const tempId = identity(tempDir);
    const encoded = join(tempDir, "encoded.png");
    writeFileSync(encoded, "ours");
    const fileId = identity(encoded);
    const dummyOutput = join(dir, "uploads", `${randomUUID()}-shot.png`);
    writeFileSync(dummyOutput, "someone else's file");
    insertPending({ outputPath: `uploads/${basename(dummyOutput)}`, tempDir: `uploads/${tempName}`, phase: "encoded",
      tempDev: tempId.dev, tempIno: tempId.ino, fileDev: fileId.dev, fileIno: fileId.ino, fileSize: fileId.size });

    expect(await shrink()).toEqual({ compressed: 0, bytesSaved: 0, kept: 0, unchanged: 0, failed: 0 });
    // Our own temporary folder is gone, but the unrelated file at the final name and the unresolved note stay.
    expect(existsSync(tempDir)).toBe(false);
    expect(readFileSync(dummyOutput, "utf8")).toBe("someone else's file");
    expect(pendingCount()).toBe(1);
    expect(mac.calls).toEqual([]);
  });

  it("keeps a symlink that replaced an interrupted run's folder or file, and keeps the note", async () => {
    new CapturePictures(db);
    mkdirSync(join(dir, "uploads"), { mode: 0o700 });
    const elsewhere = join(dir, "elsewhere");
    mkdirSync(elsewhere, { mode: 0o700 });
    writeFileSync(join(elsewhere, "keep.txt"), "unrelated");

    // A temporary folder that was replaced by a symlink to an unrelated folder.
    const tempNameA = `.shrink-${randomUUID()}`;
    const tempDirA = join(dir, "uploads", tempNameA);
    mkdirSync(tempDirA, { mode: 0o700 });
    const tempIdA = identity(tempDirA);
    rmSync(tempDirA, { recursive: true, force: true });
    symlinkSync(elsewhere, tempDirA, "dir");
    insertPending({ outputPath: `uploads/${randomUUID()}-shot.png`, tempDir: `uploads/${tempNameA}`, phase: "encoding",
      tempDev: tempIdA.dev, tempIno: tempIdA.ino });

    // An output file that was replaced by a symlink while the temporary folder is still ours.
    const tempNameB = `.shrink-${randomUUID()}`;
    const tempDirB = join(dir, "uploads", tempNameB);
    mkdirSync(tempDirB, { mode: 0o700 });
    const tempIdB = identity(tempDirB);
    writeFileSync(join(tempDirB, "encoded.png"), "ours");
    const fileIdB = identity(join(tempDirB, "encoded.png"));
    const outPathB = join(dir, "uploads", `${randomUUID()}-shot.png`);
    symlinkSync(join(elsewhere, "keep.txt"), outPathB, "file");
    insertPending({ outputPath: `uploads/${basename(outPathB)}`, tempDir: `uploads/${tempNameB}`, phase: "linked",
      tempDev: tempIdB.dev, tempIno: tempIdB.ino, fileDev: fileIdB.dev, fileIno: fileIdB.ino, fileSize: fileIdB.size });

    expect(await shrink()).toEqual({ compressed: 0, bytesSaved: 0, kept: 0, unchanged: 0, failed: 0 });
    // The unrelated folder behind the first symlink is untouched, and the symlinks themselves are retained.
    expect(readFileSync(join(elsewhere, "keep.txt"), "utf8")).toBe("unrelated");
    expect(lstatSync(tempDirA).isSymbolicLink()).toBe(true);
    expect(lstatSync(outPathB).isSymbolicLink()).toBe(true);
    // The second run's own temporary folder was removed, but the replaced output left both notes unresolved.
    expect(existsSync(tempDirB)).toBe(false);
    expect(pendingCount()).toBe(2);
  });

  it("keeps the note when the temporary folder is replaced by a symlink while a picture is encoded", async () => {
    db.createRecord({ id: "old", ...OLD, title: "Old" });
    const meta = attach("old");
    const elsewhere = join(dir, "elsewhere");
    mkdirSync(elsewhere, { mode: 0o700 });
    writeFileSync(join(elsewhere, "keep.txt"), "unrelated");
    let swapped = false;
    const result = await shrink(7, {
      onCall: (program, args) => {
        if (swapped || program !== "/usr/bin/sips" || !args.includes("-z")) return;
        swapped = true;
        const tempDir = dirname(args[args.indexOf("--out") + 1]!);
        rmSync(tempDir, { recursive: true, force: true });
        symlinkSync(elsewhere, tempDir, "dir");
      },
    });
    expect(result).toEqual({ compressed: 0, bytesSaved: 0, kept: 0, unchanged: 0, failed: 1 });
    expect(readFileSync(join(elsewhere, "keep.txt"), "utf8")).toBe("unrelated");
    const entries = readdirSync(join(dir, "uploads"));
    expect(entries).toContain(basename(meta.relativePath));
    const tempEntry = entries.find((name) => name.startsWith(".shrink-"));
    expect(tempEntry).toBeDefined();
    expect(lstatSync(join(dir, "uploads", tempEntry!)).isSymbolicLink()).toBe(true);
    expect(pendingCount()).toBe(1);
    expect(db.getRecord("old")!.attachments[0]).toEqual(meta);
  });

  it("keeps an unrelated file that an interrupted note names and preserves the note", async () => {
    new CapturePictures(db);
    db.createRecord({ id: "note", type: "note", provenance: "user_direct", title: "Note", startAt: "2001-01-01T00:00:00Z" });
    const meta = db.addAttachment({ recordId: "note", name: "keep.png", mimeType: "image/png", bytes: Buffer.alloc(10, 1) });
    insertPending({ outputPath: meta.relativePath, tempDir: `uploads/.shrink-${randomUUID()}`, phase: "linked",
      tempDev: "1", tempIno: "2", fileDev: "3", fileIno: "4", fileSize: 10 });

    expect(await shrink()).toEqual({ compressed: 0, bytesSaved: 0, kept: 0, unchanged: 0, failed: 0 });
    expect(existsSync(join(dir, meta.relativePath))).toBe(true);
    expect(pendingCount()).toBe(1);
  });

  it("does not let a second connection clean up the temporary folder of a live run", async () => {
    db.createRecord({ id: "old", ...OLD, title: "Old" });
    const meta = attach("old");
    const oldPath = join(dir, meta.relativePath);
    let other: OneDb | undefined;
    let second: Promise<PictureCompactionResult> | undefined;
    const result = await shrink(7, {
      onCall: (program, args) => {
        if (second || program !== "/usr/bin/sips" || !args.includes("-z")) return;
        other = new OneDb({ workspaceDir: dir });
        second = new CapturePictures(other).shrink(0, { platform: "darwin", run: mac.run, now: NOW });
      },
    });
    const secondResult = await second!;
    other!.close();
    expect(secondResult).toEqual({ compressed: 0, bytesSaved: 0, kept: 0, unchanged: 0, failed: 0, skipped: "busy" });
    expect(result).toEqual({ compressed: 1, bytesSaved: 500, kept: 0, unchanged: 0, failed: 0 });
    expect(existsSync(oldPath)).toBe(false);
    expect(readdirSync(join(dir, "uploads"))).toEqual([basename(db.getRecord("old")!.attachments[0]!.relativePath)]);
    expect(pendingCount()).toBe(0);
    // Once the live run has finished the lock is free again.
    expect(await shrink()).toEqual({ compressed: 0, bytesSaved: 0, kept: 0, unchanged: 0, failed: 0 });
  });

  it("refuses to run while another process holds the compaction lock, and runs once that process ends", async () => {
    db.createRecord({ id: "old", ...OLD, title: "Old" });
    const meta = attach("old");
    mkdirSync(join(dir, "locks"), { recursive: true });
    const id = createHash("sha256").update("picture-compaction").digest("hex").slice(0, 16);
    const lockFile = join(dir, "locks", `solum.db-${id}`);
    const child = spawn(process.execPath, ["--no-warnings", "--input-type=module", "-e", `
      import { DatabaseSync } from "node:sqlite";
      const lock = new DatabaseSync(process.argv[1]);
      lock.exec("PRAGMA busy_timeout = 0; BEGIN IMMEDIATE");
      console.log("held");
      setTimeout(() => {}, 60000);
    `, lockFile], { stdio: ["ignore", "pipe", "inherit"] });
    await new Promise<void>((resolve, reject) => {
      child.stdout.once("data", () => resolve());
      child.once("error", reject);
    });
    try {
      expect(await shrink()).toEqual({ compressed: 0, bytesSaved: 0, kept: 0, unchanged: 0, failed: 0, skipped: "busy" });
      expect(mac.calls).toEqual([]);
      expect(existsSync(join(dir, meta.relativePath))).toBe(true);
      expect(pendingCount()).toBe(0);
    } finally {
      child.kill();
      await new Promise<void>((resolve) => child.once("exit", () => resolve()));
    }
    expect(await shrink()).toEqual({ compressed: 1, bytesSaved: 500, kept: 0, unchanged: 0, failed: 0 });
  });
});
