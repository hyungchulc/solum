import type { OneDb } from "../db/oneDb.js";
import { LimitChecks, mayLook } from "./limitChecks.js";
import { refreshQuotaStatus } from "./quotaStatus.js";

const MINUTE_MS = 60_000;
/** Ten minutes, and up to one more or less, so that it falls into no step with anything else. */
const pause = () => (9 + 2 * Math.random()) * MINUTE_MS;

/** Asks the programs that are at their limit for their usage. Nothing is started while there is none. */
export async function lookAtLimits(db: OneDb, signal: AbortSignal): Promise<void> {
  if (!mayLook(db)) return;
  const only = new LimitChecks(db).atLimit();
  if (!only.length) return;
  const found = await refreshQuotaStatus(signal, { only });
  // It took a while, and the user can have gone incognito.
  if (!signal.aborted && mayLook(db)) new LimitChecks(db).read(found);
}

/** Only solumd does this. Returns what stops it, with the program that it is asking. */
export function startLimitWatch(db: OneDb, { mayRun = () => true, pauseMs = pause }: { mayRun?: () => boolean; pauseMs?: () => number } = {}): () => Promise<void> {
  const stopped = new AbortController();
  let timer: NodeJS.Timeout | undefined, working = Promise.resolve();
  const next = () => {
    if (stopped.signal.aborted) return;
    timer = setTimeout(() => {
      working = (async () => { if (mayRun()) await lookAtLimits(db, stopped.signal); })()
        .catch((error: Error) => { if (!stopped.signal.aborted) console.error(error.message); }).finally(next);
    }, pauseMs());
    timer.unref();
  };
  next();
  return async () => { stopped.abort(); clearTimeout(timer); await working; };
}
