import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { OneDb } from "../db/oneDb.js";
import { RecordSearch } from "../db/recordSearch.js";
import { beginIncognito, endIncognito } from "../incognito/session.js";
import { resetSettings, updateSettings } from "../settings/settings.js";
import { NativeCaptureWriter, type NativeCaptureContext } from "../reprise/nativeCaptureWriter.js";
import { captureWindow, linesAround } from "../timeline/captureWindow.js";

let dir: string, db: OneDb;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "solum-moments-"));
  db = new OneDb({ workspaceDir: dir });
});
afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

const app = (name = "Notes", bundleId = "example.notes") => ({ name, bundleId });
const context: NativeCaptureContext = {
  activeApp: app(), windowTitle: "Synthetic window", windowIdentity: "window-1", displayId: 1,
  visibleApps: [app()], visibleNotificationApps: [], visibleWindowTitles: ["Synthetic window"],
  hasCompleteSourceInventory: true, secureFieldActive: false,
};

describe("the store of moments (#957)", () => {
  it("keeps one hour of screen captures out of records, in a table of their own with no status or tags", () => {
    // One hour at the Reprise interval of every ten seconds: 360 captures.
    db.transaction(() => {
      for (let i = 0; i < 360; i++) {
        db.moments.create({
          title: "Window " + i, body: "heron " + i, at: new Date(Date.UTC(2030, 0, 1, 9, 0, i * 10)).toISOString(),
          appName: "Safari", bundleId: "com.apple.Safari", source: "solum-native-screen", provenance: "ocr",
        });
      }
    });
    expect(db.sqlite.prepare("SELECT COUNT(*) AS n FROM records").get()!.n).toBe(0);
    expect(db.sqlite.prepare("SELECT COUNT(*) AS n FROM records WHERE type = 'capture'").get()!.n).toBe(0);
    expect(db.moments.count()).toBe(360);
    expect(db.countRecords({ type: "capture" })).toBe(360);
    // A row of records can no longer be made a capture, by a direct write or otherwise.
    expect(() => db.sqlite.prepare("INSERT INTO records (id, type, title, body, status, priority, tags, properties, provenance, created_at, updated_at) VALUES ('bad', 'capture', 't', 'b', 'inbox', 'medium', '[]', '{}', 'ocr', '2030-01-01', '2030-01-01')").run())
      .toThrow(/moment, not a record/);
    // The Timeline reads the new table, frames and the lines below them in their own tables.
    expect(captureWindow(db, {}, 5).frames).toHaveLength(5);
    db.moments.create({ title: "", body: "what was said", at: "2030-01-01T09:00:05.000Z", kind: "transcript", provenance: "ocr" });
    expect(linesAround(db, { at: Date.parse("2030-01-01T09:00:05.000Z") }).lines.map(({ text }) => text)).toEqual(["what was said"]);
    expect(db.moments.count()).toBe(361);
  });

  it("searches records and moments apart: a moment never pushes a record out of its group or the other way", async () => {
    db.createRecord({ id: "note", type: "note", title: "Heron note", body: "heron report is due", provenance: "user_direct" });
    db.transaction(() => {
      for (let i = 0; i < 60; i++) db.moments.create({ id: "m" + i, title: "Window", body: "heron on screen " + i, at: `2030-01-01T09:${String(i).padStart(2, "0")}:00.000Z`, provenance: "ocr" });
    });
    const search = new RecordSearch(db);
    const records = await search.search("heron", { captures: false, limit: 50 });
    expect(records.map(({ recordId }) => recordId)).toEqual(["note"]);
    const moments = await search.search("heron", { type: "capture", limit: 5 });
    expect(moments.every(({ type }) => type === "capture")).toBe(true);
    expect(moments).toHaveLength(5);
    // Without a type both are found; a search saved from that reopens with both and forgets a deleted moment.
    const both = await search.search("heron", { limit: 100 });
    expect(both.some(({ recordId }) => recordId === "note")).toBe(true);
    expect(both.some(({ recordId }) => recordId === "m0")).toBe(true);
    const saved = search.save("heron", {}, both)!;
    expect(saved.hitCount).toBe(61);
    expect(search.reopen(saved.id)!.hits.map(({ recordId }) => recordId).sort()).toEqual(both.map(({ recordId }) => recordId).sort());
    db.moments.remove("m0");
    expect(search.reopen(saved.id)!.hits.some(({ recordId }) => recordId === "m0")).toBe(false);
    // A browse over a day has both too, and a browse of the type has the moments alone.
    const browsed = search.browse({}, 100).map(({ recordId }) => recordId);
    expect(browsed).toContain("note");
    expect(browsed.some((id) => id.startsWith("m"))).toBe(true);
    expect(search.browse({ type: "capture" }, 10).every(({ recordId }) => recordId.startsWith("m"))).toBe(true);
  });

  it("keeps the privacy boundary: incognito and excluded apps write no moment, and nothing to records", () => {
    updateSettings(db, { connections: { repriseCaptureEnabled: true } });
    let permitted = true;
    const writer = new NativeCaptureWriter(db, () => permitted);
    expect(writer.arm()).toBe(true);
    // Incognito: no ticket is even issued, and no moment is kept.
    beginIncognito(db, true);
    expect(writer.begin(context)).toBeNull();
    endIncognito(db);
    // An excluded app: the same.
    updateSettings(db, { privacy: { excludeApps: ["Notes"] } });
    expect(writer.begin(context)).toBeNull();
    resetSettings(db, "privacy");
    // A password field: the same.
    expect(writer.begin({ ...context, secureFieldActive: true })).toBeNull();
    permitted = false;
    expect(writer.begin(context)).toBeNull();
    permitted = true;
    expect(db.moments.count()).toBe(0);
    expect(db.sqlite.prepare("SELECT COUNT(*) AS n FROM records").get()!.n).toBe(0);
    // When it may be kept, it goes to moments, with its picture, and never into records.
    const ticket = writer.begin(context)!;
    const picture = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(100, 7)]);
    const saved = writer.commit(ticket, { context, text: "synthetic heron", capturedAt: new Date().toISOString(), picture })!;
    expect(saved).toMatchObject({ type: "capture", title: "Synthetic window", body: "synthetic heron", properties: { source: "solum-native-screen", appName: "Notes" } });
    expect(saved.attachments).toMatchObject([{ kind: "image", mimeType: "image/jpeg" }]);
    expect(db.moments.count()).toBe(1);
    expect(db.sqlite.prepare("SELECT COUNT(*) AS n FROM records").get()!.n).toBe(0);
    // A star stays at its moment, and a capture given the status of work becomes a linked note.
    expect(db.setBookmark(saved.id, true)!.bookmarkedAt).toEqual(expect.any(String));
    expect(db.sqlite.prepare("SELECT bookmarked_at FROM moments WHERE id = ?").get(saved.id)!.bookmarked_at).toEqual(expect.any(String));
    db.updateRecord(saved.id, { status: "todo" });
    expect(db.getRecord(`moment-note-${saved.id}`)).toMatchObject({ type: "note", status: "todo" });
    expect(db.sqlite.prepare("SELECT 1 FROM moment_links WHERE part_id = ? AND whole_id = ?").get(`moment-note-${saved.id}`, saved.id)).toBeDefined();
  });
});
