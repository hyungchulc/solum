import type { DatabaseSync } from "node:sqlite";
import { setImmediate, setTimeout } from "node:timers/promises";
import type { OneDb } from "./oneDb.js";
import { copyLogInThread, isBusyError } from "./scrub.js";
import { headingOf, indexed } from "./searchIndex.js";

/** A step ends after so long, because nothing else of this program goes on meanwhile. One record is always done as a whole. */
const STEP_MS = 8;
/** After so many steps the log is copied into the database, so that it does not grow with everything that came in. */
const COPY_AFTER = 50;
/** Another program can write for a while, such as an import. Whoever waits for the index is told only after this long. */
const BUSY = { waitMs: 50, mostMs: 5_000 };

/** The steps of one connection. Whoever waits shares them, so that two searches at once do not do more of them than one. */
interface Work {
  loops: number;
  step?: Promise<Step>;
  /** Steps since the log was copied. Missing while SQLite copies it by itself. */
  steps?: number;
}
/** `more` when something is left, and `busy` when another program was writing. */
type Step = { more: boolean; busy?: unknown };

const works = new WeakMap<OneDb, Work>();
const isOpen = (sqlite: DatabaseSync) => sqlite.isOpen !== false;

/** How many records the index does not have yet as they are now. */
export const leftToIndex = (sqlite: DatabaseSync): number => sqlite.prepare("SELECT COUNT(*) AS n FROM search_pending").get()!.n as number;

/** The next records, in a transaction of its own. A stop between two of them loses nothing, because what waits is in the database. */
function nextRecords(db: OneDb): boolean {
  const { sqlite } = db;
  const waiting = sqlite.prepare("SELECT record_id AS id FROM search_pending LIMIT 1");
  // One by one. A join of the two tables reads all records from the first one each time, also those that are done.
  const read = sqlite.prepare(`SELECT r.title, r.body, r.tags, json_extract(r.properties, '$.appName') AS app,
    (SELECT doc FROM search_docs d WHERE d.record_id = r.id) AS doc FROM records r WHERE r.id = ?`);
  // A moment is indexed in the same index, under its own id and with no tags (#957).
  const readMoment = sqlite.prepare(`SELECT title, body, '[]' AS tags, app_name AS app,
    (SELECT doc FROM search_docs d WHERE d.record_id = moments.id) AS doc FROM moments WHERE id = ?`);
  const addDoc = sqlite.prepare("INSERT INTO search_docs (record_id) VALUES (?)");
  const drop = sqlite.prepare("DELETE FROM search_index WHERE rowid = ?");
  const add = sqlite.prepare("INSERT INTO search_index (rowid, title, body) VALUES (?, ?, ?)");
  const done = sqlite.prepare("DELETE FROM search_pending WHERE record_id = ?");
  const until = performance.now() + STEP_MS;
  for (let next = waiting.get(); next; next = waiting.get()) {
    const id = next.id as string, row = read.get(id) ?? readMoment.get(id);
    if (row) {
      if (row.doc !== null) drop.run(row.doc as number);
      const doc = row.doc ?? addDoc.run(id).lastInsertRowid;
      add.run(doc as number, indexed(headingOf(row)), indexed(row.body as string));
    }
    done.run(id);
    if (performance.now() > until) break;
  }
  return waiting.get() !== undefined;
}

/** Without a wait for another program that writes. SQLite would hold up this one for up to five seconds. */
function unlessBusy(db: OneDb, work: () => boolean): Step {
  const { sqlite } = db, { timeout } = sqlite.prepare("PRAGMA busy_timeout").get() as { timeout: number };
  let began = false;
  const patient = () => { sqlite.exec(`PRAGMA busy_timeout = ${timeout}`); began = true; };
  sqlite.exec("PRAGMA busy_timeout = 0");
  try {
    return { more: db.transaction(() => { patient(); return work(); }) };
  } catch (error) {
    if (began || !isBusyError(error)) throw error;
    patient();
    return { more: true, busy: error };
  }
}

async function step(db: OneDb, work: Work): Promise<Step> {
  if (work.steps !== undefined && work.steps >= COPY_AFTER) {
    work.steps = 0;
    await copyLogInThread(db.dbPath);
  }
  await db.scrubbing;
  if (!isOpen(db.sqlite)) return { more: false };
  const found = unlessBusy(db, () => nextRecords(db));
  if (work.steps !== undefined) work.steps++;
  else if (found.more && db.dbPath !== ":memory:") {
    // More than a moment of work. SQLite copies the log in the middle of a commit, which takes a few hundred milliseconds on a slow
    // disk, and everything waits. So a thread does it until all is indexed.
    db.sqlite.exec("PRAGMA wal_autocheckpoint = 0");
    work.steps = 1;
  }
  return found;
}

/** SQLite copies its log by itself again, once what is in it now has been copied without anybody waiting. */
async function settle(db: OneDb, work: Work): Promise<void> {
  if (isOpen(db.sqlite)) await copyLogInThread(db.dbPath);
  // Somebody may have begun again meanwhile, and then the last one of those does it.
  if (work.loops || work.steps === undefined) return;
  work.steps = undefined;
  if (isOpen(db.sqlite)) db.sqlite.exec("PRAGMA wal_autocheckpoint = 1000");
}

/**
 * Indexes what has changed since the last time, in small steps. Everything else goes on between them, also on a slow disk. After a
 * stop, or a crash, the next one goes on where it was. `gently` leaves half of the time to others.
 */
export async function catchUp(db: OneDb, { signal, gently }: { signal?: AbortSignal; gently?: boolean } = {}): Promise<void> {
  let work = works.get(db);
  if (!work) works.set(db, work = { loops: 0 });
  work.loops++;
  try {
    let busySince: number | undefined;
    while (!signal?.aborted && isOpen(db.sqlite) && db.sqlite.prepare("SELECT 1 FROM search_pending LIMIT 1").get()) {
      const { busy } = await (work.step ??= step(db, work).finally(() => { work.step = undefined; }));
      if (busy) {
        busySince ??= performance.now();
        if (performance.now() - busySince > BUSY.mostMs) throw busy;
        await setTimeout(BUSY.waitMs);
        continue;
      }
      busySince = undefined;
      // Nobody else waits for it, so there is no hurry.
      if (gently && work.loops === 1) await setTimeout(STEP_MS);
      else await setImmediate();
    }
  } finally {
    if (!--work.loops && work.steps !== undefined) void settle(db, work).catch(() => {});
  }
}

/**
 * Looks again and again whether something came in, from this program or another one on the same workspace, and indexes it, so that
 * no search has to wait for that. Gives back how to stop it.
 */
export function startIndexing(db: OneDb, prepare: () => void, { firstMs = 500, everyMs = 5_000 } = {}): () => Promise<void> {
  const stopping = new AbortController(), { signal } = stopping;
  let told = "";
  const pause = (ms: number) => setTimeout(ms, undefined, { signal, ref: false }).catch(() => {});
  const running = (async () => {
    await pause(firstMs);
    while (!signal.aborted) {
      try {
        // Without a search there may be no index yet, or one from an earlier version of Solum.
        await db.scrubbing;
        if (signal.aborted) return;
        prepare();
        await catchUp(db, { signal, gently: true });
        told = "";
      } catch (error) {
        // Such as a full disk. It is tried again each time, and told once.
        const { message } = error as Error;
        if (message !== told) console.error(`The search index: ${message}`);
        told = message;
      }
      await pause(everyMs);
    }
  })();
  return () => { stopping.abort(); return running; };
}
