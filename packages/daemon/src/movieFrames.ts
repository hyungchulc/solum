import { spawn } from "node:child_process";
import { once } from "node:events";
import { told, type ReadFrames } from "@solum/core";
import type { TrustedHelper } from "./nativeSpeechOwner.js";

/** As in MovieFrames.swift. */
const MOST_OFFSETS = 500, MOST_BYTES = 64 * 1024 * 1024;
/** For one frame. Reprise writes a whole picture for every 30 at least, so none needs more than that many decoded. */
const PATIENCE_MS = 60_000;

/**
 * Asks the program of the Mac app for single frames of a movie. It is the one that recognizes speech, so that the app has only one to
 * build, sign and check. It gets the path and the offsets on its input, never as arguments, and answers with each picture behind its
 * length. What it does not answer for counts as not read.
 */
export function movieFrameReader(helper: TrustedHelper, patience = PATIENCE_MS): ReadFrames {
  return async function* (movie, offsets, signal) {
    for (let at = 0; at < offsets.length; at += MOST_OFFSETS) yield* readSome(helper, patience, movie, offsets.slice(at, at + MOST_OFFSETS), signal);
  };
}

async function* readSome(helper: TrustedHelper, patience: number, movie: string, offsets: number[], signal?: AbortSignal): AsyncGenerator<Buffer | null> {
  signal?.throwIfAborted();
  const notStarted = () => told(Error, "The program of Solum that reads movies could not be started. Install Solum again.");
  if (!helper.current()) throw notStarted();
  const child = spawn(helper.path, ["movie-frames"], { env: { PATH: "/usr/bin:/bin" }, stdio: ["pipe", "pipe", "ignore"], windowsHide: true });
  const gone = once(child, "close").catch(() => undefined), stop = () => { child.kill("SIGKILL"); };
  let failed = false;
  child.on("error", () => { failed = true; });
  child.stdin.on("error", () => undefined);
  signal?.addEventListener("abort", stop, { once: true });
  const pieces = child.stdout[Symbol.asyncIterator]() as AsyncIterator<Buffer>;
  let waiting = Buffer.alloc(0), have: Buffer[] = [], size = 0;
  /** Exactly `length` bytes, or nothing when the program has ended or says nothing for too long. */
  const take = async (length: number): Promise<Buffer | undefined> => {
    have = [waiting];
    size = waiting.length;
    while (size < length) {
      const timer = setTimeout(stop, patience);
      const { value, done } = await pieces.next().catch(() => ({ value: undefined, done: true as const })).finally(() => clearTimeout(timer));
      if (done || !value) return undefined;
      have.push(value);
      size += value.length;
    }
    const all = Buffer.concat(have, size);
    waiting = all.subarray(length);
    return all.subarray(0, length);
  };
  try {
    child.stdin.end(JSON.stringify([1, "movieFrames", movie, offsets]));
    for (let index = 0, ended = false; index < offsets.length; index++) {
      const length = ended ? undefined : (await take(4))?.readUInt32LE(0);
      const picture = length && length <= MOST_BYTES ? await take(length) : undefined;
      signal?.throwIfAborted();
      if (failed) throw notStarted();
      // Without the whole of one, where the next begins is not known either.
      if (length === undefined || (length > 0 && !picture)) ended = true;
      yield picture ?? null;
    }
  } finally {
    signal?.removeEventListener("abort", stop);
    stop();
    // The movie is removed next, and nobody may be reading it then.
    if (!failed) await gone;
  }
}
