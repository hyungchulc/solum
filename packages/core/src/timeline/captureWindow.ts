import type { OneDb } from "../db/oneDb.js";
import type { TimelineFrame, TimelineLines, TimelineWindow } from "./timeline.js";

const FORM = "'%Y-%m-%dT%H:%M:%fZ'";
/** As one form, so that times sort as texts. Nothing for one that is no time. */
const TIME = `strftime(${FORM}, COALESCE(start_at, created_at))`;
/** When something that was said was over. Without an end it is a moment. */
const END = `COALESCE(strftime(${FORM}, end_at), ${TIME})`;
/** Transcripts are captures of what was said. They belong below the frames and are none. */
const SPOKEN = "(COALESCE(json_extract(properties, '$.kind') = 'transcript', 0) OR COALESCE(json_extract(properties, '$.sourceId') LIKE 'transcripts:%', 0))";
const OF_FRAMES = `type = 'capture' AND NOT ${SPOKEN}`, OF_LINES = `type = 'capture' AND ${SPOKEN}`;
/** Each kind has its own index, so that a lot of the one never stands in the way of the other. */
export const TIMELINE_SCHEMA = `
CREATE INDEX IF NOT EXISTS idx_records_frames ON records(${TIME}, id) WHERE ${OF_FRAMES};
CREATE INDEX IF NOT EXISTS idx_records_lines ON records(${TIME}, id, ${END}) WHERE ${OF_LINES};
`;
/** SQLite would rather read all captures and sort them, so it is told which index to take. It goes only with exactly these texts. */
const FRAMES = `records INDEXED BY idx_records_frames WHERE ${OF_FRAMES}`, LINES = `records INDEXED BY idx_records_lines WHERE ${OF_LINES}`;
/** The rows of the newest frames, and of the newest lines. Each takes how many. */
export const NEWEST_CAPTURES = [FRAMES, LINES].map((from) => `SELECT * FROM (SELECT rowid FROM ${from} ORDER BY ${TIME} DESC, id DESC LIMIT ?)`).join(" UNION ALL ");

const MOST = { frames: 400, frameText: 1200, lines: 60, lineText: 2000 };
/** What was said this long before or after a frame is shown with it. */
const NEAR_MS = 30_000;
/** Nothing is said for longer than this, so no search for what goes on until a moment has to look further back. */
const LONGEST_MS = 86_400_000;

const iso = (time: number) => new Date(time).toISOString();
const text = (value: unknown) => (typeof value === "string" ? value : "");
/** `value` was read with one more character than there may be. */
const cut = (value: unknown, most: number) => (text(value).length > most ? text(value).slice(0, most) + "…" : text(value));

/** A place in the history: a moment, or the frame that is known already and next to which it goes on. */
export type TimelinePlace = { around?: number } | { before: { at: number; id: string } } | { after: { at: number; id: string } };

/** A part of the frames in the order of their time, never all of them. Without a place, the newest. */
export function captureWindow(db: OneDb, place: TimelinePlace = {}, limit = 200): TimelineWindow {
  const most = Math.max(2, Math.min(MOST.frames, Math.floor(limit)));
  const read = (where: string, params: string[], newestFirst: boolean, count: number) => {
    const order = newestFirst ? "DESC" : "ASC";
    const rows = db.sqlite.prepare(
      `SELECT id, title, substr(body, 1, ${MOST.frameText + 1}) AS text, ${TIME} AS at, json_extract(properties, '$.appName') AS app, json_extract(properties, '$.bundleId') AS bundle,
         EXISTS (SELECT 1 FROM bookmarks WHERE record_id = records.id) AS bookmarked,
         (SELECT a.id FROM attachments a WHERE a.record_id = records.id AND (a.kind = 'image' OR a.mime_type LIKE 'image/%') ORDER BY a.rowid LIMIT 1) AS picture
       FROM ${FRAMES} AND ${TIME} IS NOT NULL AND ${where} ORDER BY ${TIME} ${order}, id ${order} LIMIT ?`,
    ).all(...params, count + 1);
    const frames = rows.slice(0, count).map((row): TimelineFrame => ({
      id: row.id as string, at: Date.parse(row.at as string), app: text(row.app), title: row.title as string, text: cut(row.text, MOST.frameText), bookmarked: !!row.bookmarked,
      ...(text(row.bundle) && { bundleId: text(row.bundle) }), ...(row.picture !== null && { picture: row.picture as string }),
    }));
    return { frames: newestFirst ? frames.reverse() : frames, more: rows.length > count };
  };
  if ("before" in place) {
    const at = iso(place.before.at), { frames, more } = read(`${TIME} <= ? AND (${TIME} < ? OR id < ?)`, [at, at, place.before.id], true, most);
    return { frames, older: more, newer: true };
  }
  if ("after" in place) {
    const at = iso(place.after.at), { frames, more } = read(`${TIME} >= ? AND (${TIME} > ? OR id > ?)`, [at, at, place.after.id], false, most);
    return { frames, older: true, newer: more };
  }
  if (place.around === undefined) {
    const { frames, more } = read("1", [], true, most);
    return { frames, older: more, newer: false };
  }
  const at = iso(place.around), half = Math.floor(most / 2);
  const left = read(`${TIME} < ?`, [at], true, half), right = read(`${TIME} >= ?`, [at], false, most - half);
  return { frames: [...left.frames, ...right.frames], older: left.more, newer: right.more };
}

/**
 * What was said within half a minute of a moment, also when it began long before. What is nearest to the moment is never left out for
 * something else, and what is not in here can be reached through `earlier` and `later`.
 */
export function linesAround(db: OneDb, moment: number): TimelineLines {
  const at = iso(moment), from = iso(moment - NEAR_MS), to = iso(moment + NEAR_MS), oldest = iso(moment - LONGEST_MS);
  const read = (where: string, params: string[], order: "ASC" | "DESC") =>
    db.sqlite.prepare(
      `SELECT id, substr(body, 1, ${MOST.lineText + 1}) AS text, ${TIME} AS at, json_extract(properties, '$.appName') AS app FROM ${LINES} AND ${where} ORDER BY ${TIME} ${order}, id ${order} LIMIT ?`,
    ).all(...params, MOST.lines + 1).map((row) => ({ id: row.id as string, at: Date.parse(row.at as string), app: text(row.app), text: cut(row.text, MOST.lineText) }));
  const next = (where: string, params: string[], order: "ASC" | "DESC") => {
    const row = db.sqlite.prepare(`SELECT ${TIME} AS at FROM ${LINES} AND ${where} ORDER BY ${TIME} ${order}, id ${order} LIMIT 1`).get(...params);
    return row ? [Date.parse(row.at as string)] : [];
  };
  const before = read(`${TIME} >= ? AND ${TIME} <= ? AND ${END} >= ?`, [oldest, at, from], "DESC"), after = read(`${TIME} > ? AND ${TIME} <= ?`, [at, to], "ASC");
  const earlier = [...before.splice(MOST.lines).map((line) => line.at), ...next(`${TIME} <= ? AND ${END} < ?`, [at, from], "DESC")];
  const later = [...after.splice(MOST.lines).map((line) => line.at), ...next(`${TIME} > ?`, [to], "ASC")];
  return { lines: [...before.reverse(), ...after], ...(earlier.length && { earlier: Math.max(...earlier) }), ...(later.length && { later: Math.min(...later) }) };
}
