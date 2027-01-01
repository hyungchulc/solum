import { existsSync, readdirSync, readFileSync, mkdtempSync, rmSync } from "node:fs";
import { performance } from "node:perf_hooks";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OneDb } from "../db/oneDb.js";
import { RecordSearch } from "../db/recordSearch.js";
import { resetSettings, updateSettings } from "../settings/settings.js";
import { captureWindow } from "../timeline/captureWindow.js";
import { MAX_CAPTURE_PICTURE_BYTES, NativeCaptureWriter, SECURE_SKIPS_KEY, type NativeCaptureContext, type NativeCaptureSample } from "./nativeCaptureWriter.js";

/** Every answer about password fields that the owner could give. Only `false` is a no. */
const ANSWERS: unknown[] = [undefined, null, "false", 0, true, false];
const app = (name = "Notes", bundleId = "example.notes") => ({ name, bundleId });
const context: NativeCaptureContext = {
  activeApp: app(), windowTitle: "Synthetic window", windowIdentity: "window-1",
  displayId: 1, visibleApps: [app()], visibleNotificationApps: [],
  visibleWindowTitles: ["Synthetic window"], hasCompleteSourceInventory: true, secureFieldActive: false,
};
let dir: string, db: OneDb, other: OneDb, writer: NativeCaptureWriter, search: RecordSearch;
let permitted: boolean;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "solum-native-writer-"));
  db = new OneDb({ workspaceDir: dir });
  other = new OneDb({ workspaceDir: dir });
  search = new RecordSearch(db);
  permitted = true;
  writer = new NativeCaptureWriter(db, () => permitted);
});
afterEach(() => {
  other.close();
  db.close();
  rmSync(dir, { recursive: true, force: true });
});
function arm() {
  updateSettings(other, { connections: { repriseCaptureEnabled: true } });
  expect(writer.arm()).toBe(true);
}
function commit(ticket: NonNullable<ReturnType<NativeCaptureWriter["begin"]>>, text = "syntheticheron", source = context, capturedAt = new Date().toISOString()) {
  return writer.commit(ticket, { context: source, text, capturedAt });
}
async function noStorage() {
  expect(db.listRecords({ captures: true })).toEqual([]);
  expect(await search.search("syntheticheron")).toEqual([]);
  expect(db.sqlite.prepare("SELECT count(*) AS n FROM search_pending").get()!.n).toBe(0);
  expect(readdirSync(dir)).not.toContain("uploads");
}

describe("native OCR write boundary", () => {
  it("requires explicit arm, persisted opt-in and current permission", async () => {
    expect(writer.arm()).toBe(false);
    expect(writer.begin(context)).toBeNull();
    updateSettings(other, { connections: { repriseCaptureEnabled: true } });
    expect(writer.begin(context)).toBeNull();
    permitted = false;
    expect(writer.arm()).toBe(false);
    expect(writer.begin(context)).toBeNull();
    await noStorage();
  });

  it("writes exactly one ordinary capture with OCR provenance and real Korean full text retrieval", async () => {
    arm();
    const ticket = writer.begin(context)!;
    expect(ticket).not.toBeNull();
    expect(writer.begin(context)).toBeNull();
    const result = commit(ticket, "syntheticheron 예산안은 다음 주에 확정한다")!;
    expect(result).toMatchObject({ type: "capture", provenance: "ocr", title: "Synthetic window",
      body: "syntheticheron 예산안은 다음 주에 확정한다", properties: { source: "solum-native-screen", appName: "Notes", bundleId: "example.notes" } });
    expect(commit(ticket)).toBeNull();
    expect(db.listRecords({ captures: true })).toHaveLength(1);
    expect(await search.search("예산안")).toMatchObject([{ recordId: result.id, inText: true }]);
    expect(readdirSync(dir)).not.toContain("uploads");
  });

  it("scrubs credential-shaped strings from stored OCR text and titles, before indexing", async () => {
    arm();
    const source = { ...context, windowTitle: "Deploy with Bearer syntheticBearerToken0123456789" };
    const result = commit(writer.begin(source)!, "Authorization: Bearer syntheticBearerToken0123456789\nkey sk-synthetic0123456789ABCDEF\npassword=syntheticPass123", source)!;
    expect(result.title).toBe("Deploy with Bearer [redacted]");
    expect(result.body).toBe("Authorization: Bearer [redacted]\nkey [redacted]\npassword=[redacted]");
    expect(JSON.stringify(db.listRecords({ captures: true }))).not.toMatch(/syntheticBearerToken|sk-synthetic|syntheticPass123/);
    expect(await search.search("syntheticBearerToken0123456789")).toEqual([]);
    expect(await search.search("syntheticPass123")).toEqual([]);
  });

  it("counts what it took out of a capture, and keeps the text as it is once the user wants that", () => {
    arm();
    const source = { ...context, windowTitle: "password: syntheticPass1" }, text = "비밀번호: syntheticPass2 / ghp_synthetic0123456789ABCDEF";
    const cleaned = commit(writer.begin(source)!, text, source)!;
    expect(cleaned).toMatchObject({ title: "password: [redacted]", body: "비밀번호: [redacted] / [redacted]", properties: { secretsRemoved: 3 } });
    expect(commit(writer.begin(context)!, "nothing in it")!.properties).not.toHaveProperty("secretsRemoved");
    // The answer of the moment when a capture begins counts for the whole of it.
    const ticket = writer.begin(source)!;
    updateSettings(other, { privacy: { scrubCaptures: false } });
    expect(commit(ticket, text, source)).toBeNull();
    const kept = commit(writer.begin(source)!, text, source)!;
    expect(kept).toMatchObject({ title: source.windowTitle, body: text });
    expect(kept.properties).not.toHaveProperty("secretsRemoved");
  });

  it("drops a capture whole that meets a password field, at its beginning or at its end, and keeps only a number", async () => {
    arm();
    const secure = { ...context, secureFieldActive: true };
    expect(writer.begin(secure)).toBeNull();
    expect(commit(writer.begin(context)!, "syntheticheron", secure)).toBeNull();
    // An owner that does not say it, or says something else, does not know.
    const { secureFieldActive: _, ...silent } = context;
    for (const unknown of [silent, { ...context, secureFieldActive: "false" }, { ...context, secureFieldActive: null }]) expect(writer.begin(unknown as unknown as NativeCaptureContext)).toBeNull();
    await noStorage();
    expect(db.getSetting(SECURE_SKIPS_KEY)).toBe(5);
    expect(db.sqlite.prepare("SELECT count(*) AS n FROM settings WHERE value LIKE '%ynthetic%'").get()!.n).toBe(0);
    expect(db.listAudit()).toEqual([]);

    updateSettings(other, { privacy: { skipSecureFields: false } });
    const ticket = writer.begin(secure)!;
    updateSettings(other, { privacy: { skipSecureFields: true } });
    expect(commit(ticket, "syntheticheron", secure)).toBeNull();
    await noStorage();
    updateSettings(other, { privacy: { skipSecureFields: false } });
    expect(commit(writer.begin(secure)!, "syntheticheron", secure)).not.toBeNull();
    const quiet = silent as NativeCaptureContext;
    expect(commit(writer.begin(quiet)!, "syntheticheron", quiet)).not.toBeNull();
    expect(db.getSetting(SECURE_SKIPS_KEY)).toBe(6);
  });

  it("keeps the picture beside the text, and not a byte of one that it refuses", () => {
    arm();
    const picture = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(3000, 7)]), at = () => new Date().toISOString();
    const take = (sample: Partial<NativeCaptureSample>) => writer.commit(writer.begin(context)!, { context, text: "syntheticheron", capturedAt: at(), picture, ...sample });
    const files = () => (existsSync(join(dir, "uploads")) ? readdirSync(join(dir, "uploads")) : []);
    const record = take({})!;
    expect(record.attachments).toMatchObject([{ kind: "image", mimeType: "image/jpeg", sizeBytes: picture.length }]);
    expect(readFileSync(join(dir, record.attachments[0]!.relativePath))).toEqual(picture);
    expect(captureWindow(db).frames).toMatchObject([{ id: record.id, picture: record.attachments[0]!.id }]);
    // A window without text, such as a photo.
    expect(take({ text: "" })).toMatchObject({ body: "", attachments: [{}] });
    expect(files()).toHaveLength(2);

    updateSettings(other, { privacy: { excludeNotificationKeywords: ["invented code"] } });
    for (const sample of [{ text: "Your invented code" }, { context: { ...context, secureFieldActive: true } }, { picture: Buffer.from("<svg/>") }, { picture: Buffer.alloc(0) },
      { text: "", picture: undefined }, { picture: Buffer.concat([picture, Buffer.alloc(MAX_CAPTURE_PICTURE_BYTES)]) }]) expect(take(sample)).toBeNull();
    // Changed right after the file was written, before it is listed.
    const store = vi.spyOn(db, "storeFile").mockImplementationOnce((input) => {
      store.mockRestore();
      const file = db.storeFile(input);
      updateSettings(other, { privacy: { excludeApps: ["Notes"] } });
      return file;
    });
    expect(take({})).toBeNull();
    expect([files().length, db.countRecords({ captures: true }), db.sqlite.prepare("SELECT count(*) AS n FROM deleted_files").get()!.n]).toEqual([2, 2, 0]);
  });

  it("takes only a clear no about password fields, unless the user switched that off", () => {
    arm();
    for (const skipSecureFields of [true, false]) {
      updateSettings(other, { privacy: { skipSecureFields } });
      for (const answer of ANSWERS) {
        const secureFieldActive = answer as boolean, expected = !skipSecureFields || answer === false;
        const ticket = writer.begin({ ...context, secureFieldActive });
        if (ticket) writer.cancel(ticket);
        expect(ticket !== null).toBe(expected);
      }
    }
  });

  it("watches the newer settings also in a workspace of an earlier version", () => {
    db.sqlite.exec(`DROP TRIGGER native_capture_policy_insert; CREATE TRIGGER native_capture_policy_insert AFTER INSERT ON settings
      WHEN new.key IN ('privacy.excludeApps') BEGIN UPDATE native_capture_policy SET generation = generation + 1 WHERE singleton = 1; END;`);
    writer = new NativeCaptureWriter(db, () => permitted);
    arm();
    const ticket = writer.begin(context)!;
    updateSettings(other, { privacy: { scrubCaptures: false } });
    updateSettings(other, { privacy: { scrubCaptures: true } });
    expect(commit(ticket)).toBeNull();
  });

  it("rejects incomplete inventory, unidentified windows, excluded visible apps or notifications before a ticket", async () => {
    arm();
    for (const source of [
      { ...context, hasCompleteSourceInventory: false },
      { ...context, windowIdentity: "" },
      { ...context, activeApp: app("", "") },
      { ...context, activeApp: app("Solum", "dev.solum.app") },
      { ...context, visibleApps: [app("1Password", "com.agilebits.onepassword")] },
      { ...context, visibleNotificationApps: [app("Authy", "example.authy")] },
    ]) expect(writer.begin(source)).toBeNull();
    await noStorage();
  });

  it("rejects excluded names in browser/window titles even when the app itself is allowed", async () => {
    arm();
    updateSettings(other, { privacy: { excludeApps: ["My Bank"] } });
    const browser = app("Safari", "com.apple.Safari");
    const allowed = { ...context, activeApp: browser, visibleApps: [browser] };
    expect(writer.begin({ ...allowed, windowTitle: "My Bank - Sign in" })).toBeNull();
    expect(writer.begin({ ...allowed, visibleWindowTitles: ["My Bank - Sign in"] })).toBeNull();
    await noStorage();
    expect(commit(writer.begin(allowed)!, "syntheticheron", allowed)).not.toBeNull();
  });

  it("keeps a window without a title under the name of its app, and still needs the identity of the screen", async () => {
    arm();
    expect(writer.begin({ ...context, windowIdentity: "" })).toBeNull();
    expect(writer.begin({ ...context, visibleWindowTitles: [""] })).toBeNull();
    const untitled = { ...context, windowTitle: "", visibleWindowTitles: [] };
    const ticket = writer.begin(untitled);
    expect(ticket).not.toBeNull();
    expect(commit(ticket!, "syntheticheron", untitled)).toMatchObject({ type: "capture", title: "Notes", body: "syntheticheron" });
  });

  it("bounds persistent title and OCR sizes and rejects oversized metadata", async () => {
    arm();
    const large = "x".repeat(1024 * 1024 + 1);
    expect(writer.begin({ ...context, windowTitle: large })).toBeNull();
    expect(writer.begin({ ...context, visibleWindowTitles: [large] })).toBeNull();
    expect(commit(writer.begin(context)!, large)).toBeNull();
    const nearLimit = "x".repeat(1024 * 1024 - 1);
    expect(commit(writer.begin(context)!, nearLimit)).toBeNull();
    await noStorage();
  });

  it("discards denied OCR keywords and changed source, with no record/index/attachment", async () => {
    arm();
    expect(commit(writer.begin(context)!, "syntheticheron 인증번호 123456")).toBeNull();
    expect(commit(writer.begin(context)!, "syntheticheron", { ...context, windowIdentity: "different" })).toBeNull();
    expect(commit(writer.begin(context)!, "syntheticheron", { ...context, visibleNotificationApps: [app("New", "example.new")] })).toBeNull();
    await noStorage();
  });

  it("invalidates work over a pause/resume or exclusion change/revert from a different DB connection", async () => {
    arm();
    const ticket = writer.begin(context)!;
    updateSettings(other, { connections: { repriseCaptureEnabled: false } });
    updateSettings(other, { connections: { repriseCaptureEnabled: true } });
    expect(commit(ticket)).toBeNull();
    const next = writer.begin(context)!;
    updateSettings(other, { privacy: { excludeApps: ["Notes"] } });
    resetSettings(other, "privacy");
    expect(commit(next)).toBeNull();
    await noStorage();
    expect(commit(writer.begin(context)!)).not.toBeNull();
  });

  it("does not let a local pause or permission loss commit a queued result", async () => {
    arm();
    const ticket = writer.begin(context)!;
    writer.pause();
    expect(writer.arm()).toBe(true);
    expect(commit(ticket)).toBeNull();
    const otherTicket = writer.begin(context)!;
    permitted = false;
    expect(commit(otherTicket)).toBeNull();
    permitted = true;
    expect(commit(otherTicket)).toBeNull();
    await noStorage();
  });

  it("cancels an unsuccessful native attempt and drops expired or foreign tickets", async () => {
    arm();
    const ticket = writer.begin(context)!;
    writer.cancel(ticket);
    expect(commit(ticket)).toBeNull();
    const clock = vi.spyOn(performance, "now").mockReturnValue(100);
    try {
      const old = writer.begin(context)!;
      clock.mockReturnValue(300_101);
      const fresh = writer.begin(context)!;
      expect(fresh).not.toBeNull();
      expect(fresh).not.toBe(old);
      expect(commit(old)).toBeNull();
      expect(commit("foreign-ticket")).toBeNull();
      await noStorage();
      expect(commit(fresh)).not.toBeNull();
    } finally { clock.mockRestore(); }
  });

  it("checks notification text in window titles as well as OCR and ignores whitespace-only OCR", async () => {
    arm();
    expect(writer.begin({ ...context, windowTitle: "verification code" })).toBeNull();
    expect(commit(writer.begin(context)!, "  ")).toBeNull();
    await noStorage();
  });

  it("rejects stale timestamps and does not invalidate a capture for unrelated theme changes", async () => {
    arm();
    expect(commit(writer.begin(context)!, "syntheticheron", context, "2020-01-01T00:00:00Z")).toBeNull();
    expect(commit(writer.begin(context)!, "syntheticheron", context, new Date().toISOString().replace(/\.\d{3}Z$/, "Z"))).toBeNull();
    const ticket = writer.begin(context)!;
    updateSettings(other, { appearance: { theme: "dark" } });
    expect(commit(ticket)).not.toBeNull();
  });
});
