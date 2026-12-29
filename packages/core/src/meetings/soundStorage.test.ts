import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { OneDb } from "../db/oneDb.js";
import { RecordTrash } from "../db/recordTrash.js";
import { CaptureStorage } from "../db/storage.js";
import { Recordings } from "./recordings.js";
import { removeOldSound } from "./soundStorage.js";

const now = new Date("2026-06-30T12:00:00Z"), TEXT = "Notes of my own\n\n## Summary\n\nWe ship.\n\n## Transcript\n\n- [00:01] Ana: Hello\n";
let dir: string, db: OneDb;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "solum-sound-")); db = new OneDb({ workspaceDir: dir }); });
afterEach(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });

function meeting(daysAgo: number, { body = TEXT, kind = "meeting", bookmark = false } = {}) {
  const startAt = new Date(now.getTime() - daysAgo * 86_400_000).toISOString();
  const { id } = db.createRecord({ type: "event", title: `${daysAgo} days`, body, startAt, provenance: "user_direct", properties: { kind, mine: 1 } });
  const { relativePath } = db.addAttachment({ name: "a.wav", mimeType: "audio/wav", bytes: Buffer.alloc(100), recordId: id });
  db.addAttachment({ name: "slides.png", mimeType: "image/png", bytes: Buffer.alloc(10), recordId: id });
  if (bookmark) db.setBookmark(id, true, "test");
  return { id, sound: join(dir, relativePath) };
}
const files = (id: string) => db.getRecord(id)!.attachments.map(({ name }) => name);

it("removes only the sound of old meetings, and leaves their text and other files", async () => {
  const old = meeting(40), recent = meeting(20), other = meeting(40, { kind: "talk" });
  expect((await new CaptureStorage(db).audit()).sound).toEqual({ meetings: 2, bytes: 200, oldest: "2026-05-21T12:00:00.000Z" });
  expect(removeOldSound(db, 30, now)).toEqual({ removed: 1, bytes: 100, kept: 0, filesLeft: 0, stopped: false });
  expect([files(old.id), files(recent.id), files(other.id)]).toEqual([["slides.png"], ["a.wav", "slides.png"], ["a.wav", "slides.png"]]);
  expect([old, recent, other].map(({ sound }) => existsSync(sound))).toEqual([false, true, true]);
  expect(db.getRecord(old.id)).toMatchObject({ title: "40 days", body: TEXT, properties: { kind: "meeting", mine: 1, soundRemovedAt: now.toISOString() } });
  expect(removeOldSound(db, 30, now)).toMatchObject({ removed: 0, bytes: 0 });
  expect(() => removeOldSound(db, 0, now)).toThrow(TypeError);
});

it("keeps the sound of a bookmarked meeting, of one that nobody has written down, and of one in the trash", () => {
  const marked = meeting(40, { bookmark: true }), silent = meeting(40, { body: "Only my notes" }), trashed = meeting(40);
  new RecordTrash(db).put(trashed.id, "test");
  expect(removeOldSound(db, 30, now)).toMatchObject({ removed: 0, kept: 2 });
  expect([marked, silent, trashed].map(({ sound }) => existsSync(sound))).toEqual([true, true, true]);
});

it("does not touch a recording that is going on, however old it is", () => {
  const recordings = new Recordings(db), start = new Date(now.getTime() - 40 * 86_400_000), { record, lease } = recordings.start("Long", start);
  recordings.add(lease, 0, Buffer.alloc(3200), start);
  db.updateRecord(record.id, { body: TEXT });
  expect(removeOldSound(db, 30, now)).toMatchObject({ removed: 0, kept: 0 });
  recordings.stop(lease, start);
  expect(files(record.id)).toHaveLength(1);
});

it("does not touch other sound that is attached to a recording that is going on", () => {
  const recordings = new Recordings(db), start = new Date(now.getTime() - 40 * 86_400_000), { record, lease } = recordings.start("Long", start);
  recordings.add(lease, 0, Buffer.alloc(3200), start);
  db.updateRecord(record.id, { body: TEXT });
  db.addAttachment({ name: "other.wav", mimeType: "audio/wav", bytes: Buffer.alloc(100), recordId: record.id });
  expect(removeOldSound(db, 30, now)).toMatchObject({ removed: 0, kept: 0 });
  expect([files(record.id), db.getRecord(record.id)!.properties.soundRemovedAt]).toEqual([["other.wav"], undefined]);
  // When it has ended long ago, both go.
  recordings.stop(lease, start);
  expect(removeOldSound(db, 30, now)).toMatchObject({ removed: 1 });
  expect(files(record.id)).toEqual([]);
});

it("counts from the end of a meeting", () => {
  const long = meeting(31), odd = meeting(31), before = meeting(31);
  db.updateRecord(long.id, { endAt: new Date(now.getTime() - 29 * 86_400_000).toISOString() });
  db.sqlite.prepare("UPDATE records SET end_at = 'some day' WHERE id = ?").run(odd.id);
  db.updateRecord(before.id, { endAt: new Date(now.getTime() - 50 * 86_400_000).toISOString() });
  expect(removeOldSound(db, 30, now)).toMatchObject({ removed: 2 });
  expect([long, odd, before].map(({ sound }) => existsSync(sound))).toEqual([true, false, false]);
});

it("follows the setting while it goes on", () => {
  const meetings = [meeting(50), meeting(60), meeting(70)], days = [30, 65, 0];
  expect(removeOldSound(db, 30, now, () => days.shift()!)).toMatchObject({ removed: 1, stopped: true });
  expect(meetings.map(({ sound }) => existsSync(sound)).filter(Boolean)).toHaveLength(2);
});
