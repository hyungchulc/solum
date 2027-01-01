import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { OneDb } from "../db/oneDb.js";
import { RecordSearch } from "../db/recordSearch.js";
import { migrateCapturesToMoments, MOMENTS_BACKUP_TABLE, MOMENTS_STATE_KEY, momentsMigrationPending } from "./momentMigration.js";

let dir: string, db: OneDb;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "solum-moment-migration-"));
  db = new OneDb({ workspaceDir: dir });
});
afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

/** An old workspace kept every capture as a row of `records`. Write them as that version did (its guard triggers are not there). */
function legacyCaptures(count: number): void {
  db.sqlite.exec("DROP TRIGGER IF EXISTS records_no_capture_insert; DROP TRIGGER IF EXISTS records_no_capture_update;");
  const insert = db.sqlite.prepare(`INSERT INTO records (id, type, title, body, status, priority, due_at, start_at, end_at, repeats, tags, properties, provenance, created_at, updated_at)
    VALUES (?, 'capture', ?, ?, ?, 'medium', NULL, ?, NULL, NULL, ?, ?, 'ocr', ?, ?)`);
  const attachment = db.sqlite.prepare(`INSERT INTO attachments (id, record_id, name, mime_type, size_bytes, relative_path, kind, uploaded_at) VALUES (?, ?, 'screen.jpg', 'image/jpeg', 1234, ?, 'image', ?)`);
  db.transaction(() => {
    for (let i = 0; i < count; i++) {
      const id = "legacy-" + i, at = new Date(Date.UTC(2030, 0, 1, 0, 0, i)).toISOString();
      // One is in To Do, one is starred, one has a picture.
      const status = id === "legacy-7" ? "todo" : "inbox";
      insert.run(id, "Window " + i, "heron " + i, status, at, '["native-screen"]',
        JSON.stringify({ source: "solum-native-screen", appName: "Safari", bundleId: "com.apple.Safari", capturedAt: at }), at, at);
      if (i % 50 === 0) attachment.run("att-" + i, id, "uploads/att-" + i + "-screen.jpg", at);
    }
  });
  db.sqlite.prepare("INSERT INTO bookmarks (record_id, created_at) VALUES ('legacy-1', '2030-01-02T00:00:00.000Z')").run();
  // A search that found a capture, and a note that is part of a capture.
  new RecordSearch(db);
  db.sqlite.prepare("INSERT INTO saved_searches (id, query, filters, searched_at) VALUES ('s1', 'heron', '{}', '2030-01-02T00:00:00.000Z')").run();
  db.sqlite.prepare("INSERT INTO saved_search_hits (search_id, position, record_id, score) VALUES ('s1', 0, 'legacy-2', 1)").run();
  db.sqlite.prepare("INSERT INTO record_links (part_id, whole_id, created_at) VALUES ('note-1', 'legacy-2', '2030-01-02T00:00:00.000Z')").run();
}

describe("moving old captures into moments", () => {
  it("moves 10,000 captures losslessly in parts, can be stopped in the middle and begun again, and is idempotent", () => {
    const note = db.createRecord({ id: "note-1", type: "note", title: "A note", body: "keep", provenance: "user_direct" });
    legacyCaptures(10_000);
    const attachmentsBefore = db.sqlite.prepare("SELECT COUNT(*) AS n FROM attachments").get()!.n;
    expect(db.sqlite.prepare("SELECT COUNT(*) AS n FROM records WHERE type = 'capture'").get()!.n).toBe(10_000);
    expect(momentsMigrationPending(db)).toBe(true);

    // Stopped after three parts of 1,000: what was moved stays moved, the rest waits.
    const part = migrateCapturesToMoments(db, { batch: 1000, mostBatches: 3 });
    expect(part).toMatchObject({ state: "pending", moved: 3000, remaining: 7000 });
    expect(db.moments.count()).toBe(3000);
    expect(JSON.parse(db.sqlite.prepare("SELECT value FROM settings WHERE key = ?").get(MOMENTS_STATE_KEY)!.value as string)).toMatchObject({ state: "pending", moved: 3000 });

    // Begun again: the rest is moved, and nothing that was moved is made twice.
    const done = migrateCapturesToMoments(db);
    expect(done).toMatchObject({ state: "done", moved: 10_000, remaining: 0 });
    expect(db.moments.count()).toBe(10_000);
    expect(db.sqlite.prepare("SELECT COUNT(*) AS n FROM records WHERE type = 'capture'").get()!.n).toBe(0);
    expect(db.sqlite.prepare("SELECT COUNT(*) AS n FROM " + MOMENTS_BACKUP_TABLE).get()!.n).toBe(10_000);

    // Pictures, star, link and saved search hit are all there, at the same moment.
    expect(db.sqlite.prepare("SELECT COUNT(*) AS n FROM attachments WHERE moment_id IS NOT NULL AND record_id IS NULL").get()!.n).toBe(attachmentsBefore);
    expect(db.moments.get("legacy-0")).toMatchObject({ id: "legacy-0", type: "capture", title: "Window 0", body: "heron 0", startAt: "2030-01-01T00:00:00.000Z", properties: { appName: "Safari", source: "solum-native-screen" }, attachments: [{ id: "att-0", relativePath: "uploads/att-0-screen.jpg" }] });
    expect(db.moments.get("legacy-1")!.bookmarkedAt).toBe("2030-01-02T00:00:00.000Z");
    expect(db.sqlite.prepare("SELECT 1 FROM moment_links WHERE part_id = 'note-1' AND whole_id = 'legacy-2'").get()).toBeDefined();
    expect(db.getRecord("note-1")!.partOf).toEqual(["legacy-2"]);
    expect(db.sqlite.prepare("SELECT COUNT(*) AS n FROM saved_search_hits WHERE record_id = 'legacy-2'").get()!.n).toBe(0);
    expect(db.sqlite.prepare("SELECT moment_id FROM saved_moment_hits WHERE search_id = 's1'").get()!.moment_id).toBe("legacy-2");
    // One capture was in To Do: a note of that status, linked to its moment, takes its place.
    const noteOf = db.getRecord("moment-note-legacy-7")!;
    expect(noteOf).toMatchObject({ type: "note", status: "todo", title: "Window 7", properties: { fromMoment: "legacy-7" } });
    expect(noteOf.partOf).toEqual(["legacy-7"]);

    // A second run does nothing and counts nothing twice.
    const moved = JSON.parse(db.sqlite.prepare("SELECT value FROM settings WHERE key = ?").get(MOMENTS_STATE_KEY)!.value as string);
    expect(migrateCapturesToMoments(db)).toEqual({ state: "done", moved: 10_000, notes: 1, remaining: 0 });
    expect(JSON.parse(db.sqlite.prepare("SELECT value FROM settings WHERE key = ?").get(MOMENTS_STATE_KEY)!.value as string)).toEqual(moved);
    expect(db.moments.count()).toBe(10_000);
    expect(db.sqlite.prepare("SELECT COUNT(*) AS n FROM records WHERE id = 'note-1' OR id = 'moment-note-legacy-7'").get()!.n).toBe(2);
  });

  it("opens an older workspace and moves its captures at once, keeping a meeting as an event", () => {
    db.createRecord({ id: "note-1", type: "note", title: "A note", body: "keep", provenance: "user_direct" });
    legacyCaptures(3);
    // A meeting that an earlier import of Reprise kept as a capture is an event, not a moment.
    db.sqlite.prepare("UPDATE records SET properties = ? WHERE id = 'legacy-1'").run(JSON.stringify({ source: "reprise", kind: "meeting" }));
    db.sqlite.prepare("DELETE FROM bookmarks WHERE record_id = 'legacy-1'").run();
    db.close();
    db = new OneDb({ workspaceDir: dir });
    expect(db.sqlite.prepare("SELECT COUNT(*) AS n FROM records WHERE type = 'capture'").get()!.n).toBe(0);
    expect(db.moments.count()).toBe(2);
    expect(db.getRecord("legacy-1")).toMatchObject({ type: "event", properties: { kind: "meeting" } });
    // A workspace that never held a capture has no note of a move in its settings.
    const fresh = mkdtempSync(join(tmpdir(), "solum-moment-fresh-"));
    try {
      const empty = new OneDb({ workspaceDir: fresh });
      expect(empty.sqlite.prepare("SELECT 1 FROM settings WHERE key = ?").get(MOMENTS_STATE_KEY)).toBeUndefined();
      empty.close();
    } finally { rmSync(fresh, { recursive: true, force: true }); }
  });
});
