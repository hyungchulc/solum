import type { OneDb } from "../db/oneDb.js";
import { HAPPENED_MS } from "../db/recordSearch.js";
import { Recordings } from "./recordings.js";
import { transcriptOf } from "./transcript.js";

const DAY_MS = 86_400_000;
const SOUND = "a.record_id = r.id AND a.mime_type LIKE 'audio/%'";
const MEETING = "r.type = 'event' AND json_extract(r.properties, '$.kind') = 'meeting'";
/** When it was over. A long one that has just ended is not old, and an end before the start or without sense does not count. */
const OVER_MS = `MAX(${HAPPENED_MS}, COALESCE(unixepoch(r.end_at, 'subsec') * 1000, 0))`;
const BOOKMARKED = "EXISTS (SELECT 1 FROM bookmarks b WHERE b.record_id = r.id)";

export interface SoundAudit {
  meetings: number;
  bytes: number;
  oldest?: string;
}

export interface SoundCleanup {
  /** Meetings whose sound was removed. */
  removed: number;
  bytes: number;
  /** Older ones that keep it, because they are bookmarked or because nobody has written down what was said. */
  kept: number;
  filesLeft: number;
  stopped: boolean;
}

/** What the attached sound of meetings takes. The file of a recording that is still going on is not attached yet, so it is not counted. */
export function auditSound(db: OneDb): SoundAudit {
  const row = db.sqlite.prepare(`SELECT COUNT(DISTINCT r.id) meetings, COALESCE(SUM(a.size_bytes), 0) bytes, MIN(${HAPPENED_MS}) oldest FROM records r JOIN attachments a ON ${SOUND} WHERE ${MEETING}`).get()!;
  return { meetings: row.meetings as number, bytes: row.bytes as number, ...(row.oldest !== null && { oldest: new Date(row.oldest as number).toISOString() }) };
}

/**
 * Removes the sound of meetings that have ended more than the days of the setting ago, and nothing else of them. One that is still
 * being recorded keeps all of its sound, also what was attached to it. `current` is asked again for
 * each one, in the same step as it is removed: it ends when that says 0, and goes by the longer time when that has changed.
 */
export function removeOldSound(db: OneDb, days: number, now = new Date(), current = () => days): SoundCleanup {
  if (!Number.isInteger(days) || days < 1) throw new TypeError("The number of days must be a whole number of at least 1.");
  const before = (keep: number) => now.getTime() - Math.max(days, keep) * DAY_MS;
  const result: SoundCleanup = { removed: 0, bytes: 0, kept: 0, filesLeft: 0, stopped: false };
  const old = db.sqlite.prepare(`SELECT r.id FROM records r WHERE ${MEETING} AND ${OVER_MS} < ? AND EXISTS (SELECT 1 FROM attachments a WHERE ${SOUND})`).all(before(0));
  const look = db.sqlite.prepare(`SELECT ${BOOKMARKED} AS bookmarked FROM records r WHERE r.id = ? AND ${MEETING} AND ${OVER_MS} < ?`), recordings = new Recordings(db);
  const remove = db.sqlite.prepare("DELETE FROM attachments WHERE record_id = ? AND mime_type LIKE 'audio/%' RETURNING size_bytes");
  for (const { id } of old as { id: string }[]) {
    const more = db.transaction(() => {
      const keep = current();
      if (keep === 0) return false;
      const row = look.get(id, before(keep)), record = row && db.getRecord(id);
      if (!row || !record || recordings.state()?.recordId === id) return true;
      // Without a transcript, the sound is all that there is of the meeting.
      if (row.bookmarked || !transcriptOf(record.body).length) {
        result.kept++;
        return true;
      }
      const files = remove.all(id);
      if (!files.length) return true;
      result.bytes += files.reduce((sum, { size_bytes }) => sum + (size_bytes as number), 0);
      result.removed++;
      // The sound leaves the database here; the scrub mark goes in with the same transaction.
      db.markScrubNeeded();
      db.updateOwnRecord(id, { properties: { ...record.properties, soundRemovedAt: now.toISOString() } });
      return true;
    });
    if (!more) {
      result.stopped = true;
      break;
    }
  }
  const filesLeft = db.removeDeletedFiles({ scrub: false });
  // Also retry a scrub mark that an earlier run left pending when this run removed nothing.
  db.flushScrub();
  return { ...result, filesLeft };
}
