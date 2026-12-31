import os from "node:os";

/** How often a deadline is looked at while somebody works. */
const LOOK_MS = 1_000;
/** So long this process has not run at all: the computer was asleep. A busy moment of solumd is far shorter. */
export const ASLEEP_MS = 15_000;
const AT_START = { steady: performance.now(), up: os.uptime() * 1000 };
/**
 * Time since the start of this process, with the time that the computer was asleep. Node has no clock that is known to leave sleep out:
 * its steady clock goes on during sleep on a Mac and stands still then on Linux, where only the uptime goes on. The later of the two is
 * right on both, and neither moves when somebody sets the clock on the wall.
 */
export const sinceStart = () => Math.max(performance.now() - AT_START.steady, os.uptime() * 1000 - AT_START.up);

/** By the clock on the wall, to be told to the user. */
export interface Sleep { from: number; to: number }
export interface WorkTime {
  /** Looks at the clock first, so that nobody who comes right after a sleep reads what was true before it. */
  left(): number;
  slept(): Sleep | undefined;
  clear(): void;
}

/**
 * Calls `over` once `ms` of working time have passed. A gap between two looks in which nothing ran was sleep, and does not count.
 * A short sleep counts, because nobody can tell it from a busy moment.
 */
export function afterWorking(ms: number, over: () => void, { watch = sinceStart, now = Date.now, onSleep }: { watch?: () => number; now?: () => number; onSleep?: (sleep: Sleep, left: number) => void } = {}): WorkTime {
  let left = ms, last = watch(), seen = now(), sleep: Sleep | undefined, timer: NodeJS.Timeout | undefined, done = false;
  const look = () => {
    if (done) return left;
    const at = watch(), gap = at - last, from = seen;
    last = at; seen = now();
    if (gap < ASLEEP_MS) left -= Math.max(0, gap);
    else {
      sleep = { from, to: seen };
      onSleep?.(sleep, left);
    }
    return left;
  };
  const next = () => { timer = setTimeout(() => { if (look() <= 0) { done = true; over(); } else next(); }, Math.min(LOOK_MS, Math.max(1, left))); };
  next();
  return { left: look, slept: () => { look(); return sleep; }, clear: () => { done = true; clearTimeout(timer); } };
}
