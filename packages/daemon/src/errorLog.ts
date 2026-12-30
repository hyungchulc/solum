import path from "node:path";
import { describeError, noteError } from "@solum/core";
import { VERSION } from "./version.js";

/** The same error is written once in this time at most, so that a fault that comes with every request does not keep the disk busy. */
const AGAIN_MS = 60_000;

/**
 * Keeps solumd's own errors in the workspace (#724): what it writes with `console.error`, and the one that ends it. The output stays as
 * it is, for whoever started solumd by hand. The app throws that away. Only for the process that owns the workspace.
 * `mayKeep` is asked each time, because an incognito session writes nothing.
 */
export function keepErrors(workspace: string, mayKeep: () => boolean): { /** The error that solumd ends with. */ fatal(error: unknown): void } {
  const print = console.error, seen = new Map<string, { at: number; times: number }>();
  let ended = false;
  const note = (error: unknown, fatal?: true) => {
    // Whatever goes wrong here must not become another error.
    try {
      if (ended || !mayKeep()) return;
      ended = fatal === true;
      const found = describeError(error, { daemon: path.dirname(import.meta.dirname) }), key = JSON.stringify(found), now = Date.now(), last = seen.get(key);
      if (!fatal && last && now >= last.at && now - last.at < AGAIN_MS) return void last.times++;
      if (seen.size > 200) seen.clear();
      seen.set(key, { at: now, times: 0 });
      noteError(workspace, { ...found, version: VERSION, ...(fatal && { fatal }) }, { times: 1 + (last?.times ?? 0) });
    } catch { /* The error is on the output all the same. */ }
  };
  console.error = (...values: unknown[]) => {
    print(...values);
    const error = values.find((value) => value instanceof Error);
    if (error) return note(error);
    // Only a text, which stays out. Where it was written says enough.
    const here = new Error();
    Error.captureStackTrace(here, console.error);
    note(here);
  };
  // Node ends the process after this as it would without it, also for a promise that nobody handled.
  process.on("uncaughtExceptionMonitor", (error) => note(error, true));
  return { fatal: (error) => note(error, true) };
}
