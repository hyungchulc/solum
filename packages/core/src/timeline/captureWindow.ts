import type { OneDb } from "../db/oneDb.js";
import { LINE_MS, type TimelineFrame, type TimelineLine, type TimelineWindow } from "./timeline.js";

/** As one form, so that times sort as texts. Nothing for one that is no time. */
const TIME = "strftime('%Y-%m-%dT%H:%M:%fZ', COALESCE(start_at, created_at))";
/** The queries below use exactly this expression, so they start at the right place without looking at any other capture. */
export const TIMELINE_SCHEMA = `CREATE INDEX IF NOT EXISTS idx_records_capture_time ON records(${TIME}, id) WHERE type = 'capture';`;

/** SQLite would rather read all captures and sort them, so it is told. */
const CAPTURES = "records INDEXED BY idx_records_capture_time WHERE type = 'capture'";

/** Transcripts are captures of what was said. They belong below the frames and are none. */
const SPOKEN = "(COALESCE(json_extract(properties, '$.kind') = 'transcript', 0) OR COALESCE(json_extract(properties, '$.sourceId') LIKE 'transcripts:%', 0))";
const MOST = { frames: 400, lines: 2000, frameText: 1200, lineText: 600 };

/** A place in the history: a moment, or the frame that is known already and next to which it goes on. */
export type TimelinePlace = { around?: number } | { before: { at: number; id: string } } | { after: { at: number; id: string } };

const iso = (time: number) => new Date(time).toISOString();
const text = (value: unknown) => (typeof value === "string" ? value : "");

/** A part of the captures in the order of their time, never all of them. Without a place, the newest. */
export function captureWindow(db: OneDb, place: TimelinePlace = {}, limit = 200): TimelineWindow {
  const most = Math.max(2, Math.min(MOST.frames, Math.floor(limit)));
  const read = (where: string, params: string[], newestFirst: boolean, count: number) => {
    const order = newestFirst ? "DESC" : "ASC";
    const rows = db.sqlite.prepare(
      `SELECT id, title, substr(body, 1, ${MOST.frameText}) AS text, ${TIME} AS at, json_extract(properties, '$.appName') AS app, json_extract(properties, '$.bundleId') AS bundle,
         EXISTS (SELECT 1 FROM bookmarks WHERE record_id = records.id) AS bookmarked,
         (SELECT a.id FROM attachments a WHERE a.record_id = records.id AND (a.kind = 'image' OR a.mime_type LIKE 'image/%') ORDER BY a.rowid LIMIT 1) AS picture
       FROM ${CAPTURES} AND ${TIME} IS NOT NULL AND NOT ${SPOKEN} AND ${where} ORDER BY ${TIME} ${order}, id ${order} LIMIT ?`,
    ).all(...params, count + 1);
    const frames = rows.slice(0, count).map((row): TimelineFrame => ({
      id: row.id as string, at: Date.parse(row.at as string), app: text(row.app), title: row.title as string, text: row.text as string, bookmarked: !!row.bookmarked,
      ...(text(row.bundle) && { bundleId: text(row.bundle) }), ...(row.picture !== null && { picture: row.picture as string }),
    }));
    return { frames: newestFirst ? frames.reverse() : frames, more: rows.length > count };
  };
  const before = ({ at, id }: { at: number; id: string }) => read(`${TIME} <= ? AND (${TIME} < ? OR id < ?)`, [iso(at), iso(at), id], true, most);
  const after = ({ at, id }: { at: number; id: string }) => read(`${TIME} >= ? AND (${TIME} > ? OR id > ?)`, [iso(at), iso(at), id], false, most);

  let found: Pick<TimelineWindow, "frames" | "older" | "newer">;
  if ("before" in place) {
    const { frames, more } = before(place.before);
    found = { frames, older: more, newer: true };
  } else if ("after" in place) {
    const { frames, more } = after(place.after);
    found = { frames, older: true, newer: more };
  } else if (place.around === undefined) {
    const { frames, more } = read("1", [], true, most);
    found = { frames, older: more, newer: false };
  } else {
    const at = iso(place.around), half = Math.floor(most / 2);
    const left = read(`${TIME} < ?`, [at], true, half), right = read(`${TIME} >= ?`, [at], false, most - half);
    found = { frames: [...left.frames, ...right.frames], older: left.more, newer: right.more };
  }
  return { ...found, lines: found.frames.length ? linesBetween(db, found.older ? found.frames[0]!.at - LINE_MS : 0, found.newer ? found.frames.at(-1)!.at + LINE_MS : Date.UTC(9999, 0)) : [] };
}

function linesBetween(db: OneDb, from: number, to: number): TimelineLine[] {
  return db.sqlite.prepare(
    `SELECT id, substr(body, 1, ${MOST.lineText}) AS text, ${TIME} AS at, end_at AS until, json_extract(properties, '$.appName') AS app
     FROM ${CAPTURES} AND ${TIME} >= ? AND ${TIME} <= ? AND ${SPOKEN} ORDER BY ${TIME}, id LIMIT ?`,
  ).all(iso(from), iso(to), MOST.lines).map((row) => {
    const at = Date.parse(row.at as string), until = Date.parse(text(row.until));
    return { id: row.id as string, at, end: until >= at ? until : at + LINE_MS, app: text(row.app), text: row.text as string };
  });
}
