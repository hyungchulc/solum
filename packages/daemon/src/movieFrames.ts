import { told, type ReadFrames } from "@solum/core";
import { askHelper } from "./helperRun.js";
import type { TrustedHelper } from "./nativeSpeechOwner.js";

/** As in MovieFrames.swift. */
const MOST_OFFSETS = 500, MOST_BYTES = 64 * 1024 * 1024;
/** For one frame. Reprise writes a whole picture for every 30 at least, so none needs more than that many decoded. */
const PATIENCE_MS = 60_000;

/**
 * Asks the program of the Mac app for single frames of a movie. It gets the path and the offsets, and answers with each picture behind its
 * length. What it does not answer for counts as not read.
 */
export function movieFrameReader(helper: TrustedHelper, patience = PATIENCE_MS): ReadFrames {
  return async function* (movie, offsets, signal) {
    for (let at = 0; at < offsets.length; at += MOST_OFFSETS) yield* readSome(helper, patience, movie, offsets.slice(at, at + MOST_OFFSETS), signal);
  };
}

async function* readSome(helper: TrustedHelper, patience: number, movie: string, offsets: number[], signal?: AbortSignal): AsyncGenerator<Buffer | null> {
  const notStarted = () => told(Error, "The program of Solum that reads movies could not be started. Install Solum again.");
  const run = askHelper(helper, "movie-frames", [JSON.stringify([1, "movieFrames", movie, offsets])], patience, signal);
  if (!run) throw notStarted();
  try {
    for (let index = 0, ended = false; index < offsets.length; index++) {
      const length = ended ? undefined : (await run.take(4))?.readUInt32LE(0);
      const picture = length && length <= MOST_BYTES ? await run.take(length) : undefined;
      signal?.throwIfAborted();
      if (!run.started()) throw notStarted();
      // Without the whole of one, where the next begins is not known either.
      if (length === undefined || (length > 0 && !picture)) ended = true;
      yield picture ?? null;
    }
  } finally {
    // The movie is removed next, and nobody may be reading it then.
    await run.close();
  }
}
