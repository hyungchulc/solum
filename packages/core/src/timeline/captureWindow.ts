import { spacePauses } from "../db/diskSpace.js";
import type { OneDb } from "../db/oneDb.js";
import { displayDuration, thinned, type LinePlace, type RailCapture, type TimelineFrame, type TimelineLine, type TimelineLines, type TimelineOverview, type TimelineWindow } from "./timeline.js";

const FORM = "'%Y-%m-%dT%H:%M:%fZ'";
/** As one form, so that times sort as texts. Nothing for one that is no time. */
const TIME = `strftime(${FORM}, at)`;
/** When something that was said was over. Without an end it is a moment. */
const END = `COALESCE(strftime(${FORM}, end_at), ${TIME})`;
/** Transcripts are captures of what was said. They belong below the frames and are none. */
export const SPOKEN_CAPTURE = `kind = 'transcript'`;
const OF_FRAMES = `kind <> 'transcript'`, OF_LINES = `kind = 'transcript'`;
/** Each kind has its own index, so that a lot of the one never stands in the way of the other. */
export const TIMELINE_SCHEMA = `
CREATE INDEX IF NOT EXISTS idx_records_frames ON records(strftime(${FORM}, COALESCE(start_at, created_at)), id) WHERE type = 'capture' AND NOT (COALESCE(json_extract(properties, '$.kind') = 'transcript', 0) OR COALESCE(json_extract(properties, '$.sourceId') LIKE 'transcripts:%', 0));
CREATE INDEX IF NOT EXISTS idx_records_lines ON records(strftime(${FORM}, COALESCE(start_at, created_at)), id, COALESCE(strftime(${FORM}, end_at), strftime(${FORM}, COALESCE(start_at, created_at)))) WHERE type = 'capture' AND (COALESCE(json_extract(properties, '$.kind') = 'transcript', 0) OR COALESCE(json_extract(properties, '$.sourceId') LIKE 'transcripts:%', 0));
CREATE INDEX IF NOT EXISTS idx_moments_frames ON moments(${TIME}, id) WHERE ${OF_FRAMES};
CREATE INDEX IF NOT EXISTS idx_moments_lines ON moments(${TIME}, id, ${END}) WHERE ${OF_LINES};
`;
/** SQLite would rather read all moments and sort them, so it is told which index to take. It goes only with exactly these texts. */
const FRAMES = `moments INDEXED BY idx_moments_frames WHERE ${OF_FRAMES}`, LINES = `moments INDEXED BY idx_moments_lines WHERE ${OF_LINES}`;

/** With a condition of its own, so many frames are looked at for one part. What is behind them comes with the next part. */
const LOOKED_AT = 5000;
const MOST = { frames: 400, frameText: 1200, lines: 60, lineText: 2000, overview: 8192 };
/** How far the rail reaches to either side, at least and at most (Reprise `timelineOverview`). */
const REACH_MS = { least: 600_000, most: 28_800_000 };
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

/**
 * A part of the frames in the order of their time, never all of them. Without a place, the newest. One that `may` refuses is passed
 * over, and those behind it take its place. The frames are moments, kept in their own store (#957), never records of One DB.
 */
export function captureWindow(db: OneDb, place: TimelinePlace = {}, limit = 200, may?: (id: string) => boolean): TimelineWindow {
  const most = Math.max(2, Math.min(MOST.frames, Math.floor(limit)));
  const read = (where: string, params: string[], newestFirst: boolean, count: number) => {
    const order = newestFirst ? "DESC" : "ASC";
    const query = db.sqlite.prepare(
      `SELECT id, title, substr(body, 1, ${MOST.frameText + 1}) AS text, ${TIME} AS at, app_name AS app, bundle_id AS bundle,
         bookmarked_at IS NOT NULL AS bookmarked,
         (SELECT a.id FROM attachments a WHERE a.moment_id = moments.id AND (a.kind = 'image' OR a.mime_type LIKE 'image/%') ORDER BY a.rowid LIMIT 1) AS picture
       FROM ${FRAMES} AND ${TIME} IS NOT NULL AND ${where} ORDER BY ${TIME} ${order}, id ${order} LIMIT ?`,
    ), rows: ReturnType<typeof query.all> = [];
    let looked = 0;
    for (const row of query.iterate(...params, may ? LOOKED_AT : count + 1)) {
      looked++;
      if (may && !may(row.id as string)) continue;
      rows.push(row);
      if (rows.length > count) break;
    }
    const frames = rows.slice(0, count).map((row): TimelineFrame => ({
      id: row.id as string, at: Date.parse(row.at as string), app: text(row.app), title: row.title as string, text: cut(row.text, MOST.frameText), bookmarked: !!row.bookmarked,
      ...(text(row.bundle) && { bundleId: text(row.bundle) }), ...(row.picture !== null && { picture: row.picture as string }),
    }));
    return { frames: newestFirst ? frames.reverse() : frames, more: rows.length > count || !!may && looked === LOOKED_AT };
  };
  // Up to the frame that is known already, so that no pause falls between two parts.
  const all = (window: TimelineWindow, from = window.frames[0]?.at ?? Infinity, until = window.newer ? window.frames.at(-1)?.at ?? -Infinity : Date.now()): TimelineWindow => {
    const pauses = from <= until ? spacePauses(db, from, until) : [];
    return { ...window, ...(pauses.length && { pauses }) };
  };
  if ("before" in place) {
    const at = iso(place.before.at), { frames, more } = read(`${TIME} <= ? AND (${TIME} < ? OR id < ?)`, [at, at, place.before.id], true, most);
    return all({ frames, older: more, newer: true }, undefined, place.before.at);
  }
  if ("after" in place) {
    const at = iso(place.after.at), { frames, more } = read(`${TIME} >= ? AND (${TIME} > ? OR id > ?)`, [at, at, place.after.id], false, most);
    return all({ frames, older: true, newer: more }, place.after.at);
  }
  if (place.around === undefined) {
    const { frames, more } = read("1", [], true, most);
    return all({ frames, older: more, newer: false });
  }
  const at = iso(place.around), half = Math.floor(most / 2);
  const left = read(`${TIME} < ?`, [at], true, half), right = read(`${TIME} >= ?`, [at], false, most - half);
  return all({ frames: [...left.frames, ...right.frames], older: left.more, newer: right.more });
}

/**
 * The captures that fill the rail for `span` to either side of a moment, where a long silence takes little room. It reads neither
 * texts nor pictures and leaves out what changes nothing on the rail, so it can go over hours of captures (Reprise `timelineOverview`).
 */
export function captureOverview(db: OneDb, around: number, span: number): TimelineOverview {
  const reach = Math.max(REACH_MS.least, Math.min(REACH_MS.most, span));
  const side = (newestFirst: boolean) => {
    const order = newestFirst ? "DESC" : "ASC", captures: RailCapture[] = [];
    const query = db.sqlite.prepare(
      `SELECT id, ${TIME} AS at, app_name AS app, bundle_id AS bundle FROM ${FRAMES} AND ${TIME} ${newestFirst ? "<=" : ">"} ? ORDER BY ${TIME} ${order}, id ${order} LIMIT ?`,
    );
    let way = 0, last = around, more = false;
    for (const row of query.iterate(iso(around), MOST.overview + 1)) {
      if (way >= reach || captures.length === MOST.overview) { more = true; break; }
      const at = Date.parse(row.at as string);
      way += displayDuration(Math.abs(at - last));
      last = at;
      captures.push({ id: row.id as string, at, app: text(row.app), ...(text(row.bundle) && { bundleId: text(row.bundle) }) });
    }
    return { captures, more };
  };
  const before = side(true), after = side(false), captures = thinned([...before.captures.reverse(), ...after.captures]);
  const from = captures[0]?.at ?? Infinity, until = after.more ? captures.at(-1)!.at : Date.now();
  const pauses = from <= until ? spacePauses(db, from, until) : [];
  return { captures, older: before.more, newer: after.more, ...(pauses.length && { pauses }) };
}

/** A moment, or a line up to which or from which on it goes. */
export type LinesPlace = { at: number } | { until: LinePlace } | { from: LinePlace };

/**
 * What was said within half a minute of a moment, also when it began long before. What is nearest to the moment is never left out for
 * something else. From there, `until: earlier` and `from: later` go on through everything else, each line once and in order.
 */
export function linesAround(db: OneDb, place: LinesPlace): TimelineLines {
  const read = (where: string, params: string[], order: "ASC" | "DESC", limit = MOST.lines) =>
    db.sqlite.prepare(
      `SELECT id, substr(body, 1, ${MOST.lineText + 1}) AS text, ${TIME} AS at, app_name AS app FROM ${LINES} AND ${where} ORDER BY ${TIME} ${order}, id ${order} LIMIT ?`,
    ).all(...params, limit).map((row): TimelineLine => ({ id: row.id as string, at: Date.parse(row.at as string), app: text(row.app), text: cut(row.text, MOST.lineText) }));
  const only = ({ at, id }: LinePlace): LinePlace => ({ at, id });
  const answer = (lines: TimelineLine[], [earlier]: LinePlace[], [later]: LinePlace[]) => ({ lines, ...(earlier && { earlier: only(earlier) }), ...(later && { later: only(later) }) });
  const BEFORE = `${TIME} <= ? AND (${TIME} < ? OR id < ?)`, AFTER = `${TIME} >= ? AND (${TIME} > ? OR id > ?)`;
  const next = (where: string, { at, id }: LinePlace, order: "ASC" | "DESC") => read(where, [iso(at), iso(at), id], order, 1);

  if (!("at" in place)) {
    const back = "until" in place, line = back ? place.until : place.from, at = iso(line.at);
    // The line itself, and what was said within a minute on that side of it.
    const lines = back ? read(`${TIME} <= ? AND (${TIME} < ? OR id <= ?) AND ${TIME} >= ?`, [at, at, line.id, iso(line.at - 2 * NEAR_MS)], "DESC").reverse()
      : read(`${TIME} >= ? AND (${TIME} > ? OR id >= ?) AND ${TIME} <= ?`, [at, at, line.id, iso(line.at + 2 * NEAR_MS)], "ASC");
    return answer(lines, next(BEFORE, lines[0] ?? line, "DESC"), next(AFTER, lines.at(-1) ?? line, "ASC"));
  }
  const at = iso(place.at), from = iso(place.at - NEAR_MS), to = iso(place.at + NEAR_MS);
  const before = read(`${TIME} >= ? AND ${TIME} <= ? AND ${END} >= ?`, [iso(place.at - LONGEST_MS), at, from], "DESC", MOST.lines + 1), after = read(`${TIME} > ? AND ${TIME} <= ?`, [at, to], "ASC", MOST.lines + 1);
  // Those that did not fit any more are nearer than those that are further than half a minute away, unless they began long before.
  const left = [...before.splice(MOST.lines), ...read(`${TIME} <= ? AND ${END} < ?`, [at, from], "DESC", 1)].sort((a, b) => b.at - a.at || (a.id < b.id ? 1 : -1));
  const right = [...after.splice(MOST.lines), ...read(`${TIME} > ?`, [to], "ASC", 1)];
  return answer([...before.reverse(), ...after], left, right);
}
