import { stat, statfs } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { told } from "../texts.js";
import type { SpacePause } from "../timeline/timeline.js";
import type { OneDb } from "./oneDb.js";

const GB = 1e9;
/** What a disk has, in bytes. `total` is 0 when it does not say. */
export interface DiskRoom { free: number; total: number }
/** Null when nobody knows. That is never a reason to stop something. */
export type ReadRoom = (dir: string) => Promise<DiskRoom | null>;

/** Below it Solum says so. A small disk is not called full with a tenth of it free, and a large one not with hundreds of GB. */
export const lowMark = (total: number) => Math.max(4 * GB, total ? Math.min(10 * GB, total * 0.05) : 10 * GB);
/** Below it waits what can wait. */
export const PAUSE_BELOW = 2 * GB;
/** So much more than a mark has to be free before it counts as passed, so that a disk right at the mark does not switch back and forth. */
const BACK = 1 * GB;
/** Below it a recording ends too. What is left is for the database, and for making a file whole that is open. */
export const LAST_ROOM = 0.3 * GB;
/** How often a disk may give no number before what is known of it counts for nothing. */
const BLIND = 3;
/** A disk on a network can take for ever to answer. */
const ANSWER_MS = 3000;

/** A call that hangs is not made again while it does, because each one keeps a thread of Node. */
const hanging = new Set<string>();

/** What the disk with this folder has. Costs one call to the system and reads no file. */
export async function roomOn(dir: string): Promise<DiskRoom | null> {
  if (hanging.has(dir)) return null;
  hanging.add(dir);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const asked = statfs(dir).then(({ bavail, blocks, bsize }) => {
    // Some network drives say 0 of 0.
    const free = bavail * bsize, total = blocks * bsize;
    return Number.isFinite(free) && free >= 0 && total > 0 ? { free, total } : null;
  }, () => null).finally(() => { hanging.delete(dir); });
  try {
    return await Promise.race([asked, new Promise<null>((done) => { timer = setTimeout(done, ANSWER_MS, null); timer.unref(); })]);
  } finally {
    clearTimeout(timer);
  }
}

/** Full, by what the system or SQLite has said. */
export function isDiskFull(error: unknown): boolean {
  const { code, errcode } = (error ?? {}) as { code?: unknown; errcode?: unknown };
  return code === "ENOSPC" || code === "EDQUOT" || typeof errcode === "number" && (errcode & 0xff) === 13;
}

/** Something that needs more than there is. Nothing has been written. */
export class NoSpaceError extends Error {}

/** So much of something goes into this folder. */
export interface SpaceNeed { dir: string; bytes: number }

/**
 * Before the first byte: throws when it does not fit. What goes onto the same disk counts together. `keep` stays free on each of them.
 * A disk that gives no number is let through, because the write itself says it then.
 */
export async function requireRoom(needs: readonly SpaceNeed[], { keep = LAST_ROOM, read = roomOn, Kind = NoSpaceError as new (message: string) => Error } = {}): Promise<void> {
  const disks = new Map<number, SpaceNeed>();
  for (const { dir, bytes } of needs) {
    // A folder that hangs would hang here too, so its disk is asked first.
    if (!await read(dir)) continue;
    const { dev } = await stat(dir).catch(() => stat(dirname(resolve(dir))));
    const before = disks.get(dev);
    disks.set(dev, { dir, bytes: bytes + (before?.bytes ?? 0) });
  }
  for (const { dir, bytes } of disks.values()) {
    const room = await read(dir);
    if (room && room.free < bytes + keep) throw told(Kind, "This needs {neededBytes}, and {freeBytes} are free.", { neededBytes: bytes + keep, freeBytes: room.free });
  }
}

/**
 * `low` is there for as long as there is little room, for the one notice about it. `paused` stays when it is over: it says in the
 * Timeline why nothing was captured then. In One DB, so that a restart, the stdio program and every write know of it.
 */
const SCHEMA = `CREATE TABLE IF NOT EXISTS disk_space (
  kind TEXT NOT NULL CHECK (kind IN ('low', 'paused')), began_at TEXT NOT NULL, ended_at TEXT, PRIMARY KEY (kind, began_at)
) WITHOUT ROWID;`;

export interface DiskState {
  /** Since when there is little room. */
  low?: string;
  /** Since when Solum has stopped what can wait. */
  paused?: string;
  /** Of the last look of this program. Missing when the disk gives no number. */
  room?: DiskRoom;
}
/** The last look of this program. It counts more than the database, which a full disk can keep from being written. */
const known = new WeakMap<OneDb, DiskState>();

const open = ({ sqlite }: Pick<OneDb, "sqlite">): DiskState => {
  if (!sqlite.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'disk_space'").get()) return {};
  return Object.fromEntries(sqlite.prepare("SELECT kind, MIN(began_at) AS at FROM disk_space WHERE ended_at IS NULL GROUP BY kind").all().map(({ kind, at }) => [kind, at])) as DiskState;
};
export const diskState = (db: OneDb): DiskState => known.get(db) ?? open(db);
/** Asked right before each write of something that can wait. */
export const isPausedForSpace = (db: OneDb): boolean => diskState(db).paused !== undefined;
/** So little that not even a recording goes on. */
export const isLastRoom = (db: OneDb): boolean => { const { paused, room } = diskState(db); return paused !== undefined && room !== undefined && room.free < LAST_ROOM; };

/** For what the user starts by hand and what can wait. With the numbers, so that they know how much to make free. */
export function assertRoomToStart(db: OneDb): void {
  const { paused, room } = diskState(db);
  if (paused !== undefined) throw room ? told(NoSpaceError, "This needs {neededBytes}, and {freeBytes} are free.", { neededBytes: PAUSE_BELOW + BACK, freeBytes: room.free }) : told(NoSpaceError, "The disk is almost full, so this waits until there is room.");
}

/** When nothing was captured because the disk was almost full, oldest first. */
export function spacePauses({ sqlite }: Pick<OneDb, "sqlite">, from: number, until: number): SpacePause[] {
  if (!sqlite.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'disk_space'").get()) return [];
  const iso = (at: number) => new Date(at).toISOString();
  return sqlite.prepare("SELECT began_at, ended_at FROM disk_space WHERE kind = 'paused' AND began_at <= ? AND (ended_at IS NULL OR ended_at >= ?) ORDER BY began_at").all(iso(until), iso(from))
    .map(({ began_at, ended_at }) => ({ from: Date.parse(began_at as string), ...(ended_at !== null && { until: Date.parse(ended_at as string) }) }));
}

/** A pause of the backup is over with it. The next look says how the disk of now is. */
export function endRestoredSpace(sqlite: OneDb["sqlite"], at: string): void {
  if (!sqlite.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'disk_space'").get()) return;
  sqlite.exec("DELETE FROM disk_space WHERE kind = 'low'");
  sqlite.prepare("UPDATE disk_space SET ended_at = MAX(began_at, ?) WHERE ended_at IS NULL").run(at);
}

/** Looks how much is free where the workspace is, and says when something has to wait. */
export class DiskSpace {
  private blind = 0;
  private looking?: Promise<DiskState>;
  private last = -Infinity;

  constructor(private readonly db: OneDb, readonly read: ReadRoom = roomOn) {
    db.sqlite.exec(SCHEMA);
  }

  /** One at a time. With `age`, one that is not older than so many milliseconds is good enough. */
  look(now = new Date(), age = 0): Promise<DiskState> {
    if (age && performance.now() - this.last < age) return Promise.resolve(diskState(this.db));
    return this.looking ??= this.judge(now).finally(() => { this.looking = undefined; this.last = performance.now(); });
  }

  private async judge(now: Date): Promise<DiskState> {
    const room = await this.read(this.db.workspaceDir).catch(() => null), before = diskState(this.db);
    if (!room && ++this.blind < BLIND) return before;
    if (room) this.blind = 0;
    const at = now.toISOString();
    const is = (mark: number, since?: string) => room && room.free < (since ? mark + BACK : mark) ? since ?? at : undefined;
    const low = room ? is(lowMark(room.total), before.low) : undefined, paused = is(PAUSE_BELOW, before.paused);
    const state: DiskState = { ...(low && { low }), ...(paused && { paused }), ...(room && { room }) };
    // First, so that the pause counts also when it cannot be written down. The next look tries that again.
    known.set(this.db, state);
    this.note(state, at);
    return state;
  }

  private note(state: DiskState, at: string): void {
    const there = open(this.db);
    if (there.low === state.low && there.paused === state.paused) return;
    try {
      this.db.transaction(() => {
        for (const kind of ["low", "paused"] as const) {
          if (there[kind] === state[kind]) continue;
          if (kind === "low") this.db.sqlite.exec("DELETE FROM disk_space WHERE kind = 'low'");
          else this.db.sqlite.prepare("UPDATE disk_space SET ended_at = ? WHERE kind = 'paused' AND ended_at IS NULL").run(at);
          if (state[kind]) this.db.sqlite.prepare("INSERT OR IGNORE INTO disk_space (kind, began_at) VALUES (?, ?)").run(kind, state[kind]);
        }
      });
    } catch (error) {
      if (!isDiskFull(error)) throw error;
    }
  }
}

const EVERY_MS = 60_000, CLOSE_MS = 10_000;

/** Looks now and then every minute, and more often while there is little room. `then` hears of each look. The returned function ends it. */
export function startDiskSpace(disk: DiskSpace, then: (state: DiskState) => void = () => {}, { everyMs = EVERY_MS, closeMs = CLOSE_MS } = {}): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined, ended = false;
  const look = () => void disk.look().then((state) => { if (!ended) then(state); return state; }).catch((error: Error) => { console.error(error.message); return {} as DiskState; }).then((state) => {
    if (ended) return;
    timer = setTimeout(look, state.low || state.paused ? closeMs : everyMs);
    timer.unref();
  });
  look();
  return () => { ended = true; clearTimeout(timer); };
}
