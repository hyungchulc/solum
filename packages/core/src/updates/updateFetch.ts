import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { open, rename, rm } from "node:fs/promises";
import { told } from "../texts.js";
import { UpdateCheckError, type UpdateFile } from "./updateCheck.js";

/** Gives the same as `fetch`. A test has a server of its own on this computer behind it. */
export type UpdateFetch = (url: string, init: RequestInit) => Promise<Response>;

const FEED_BYTES = 256 * 1024;
const FEED_MS = 30_000;
/** Nothing came for so long. The whole of a large file may take hours. */
const QUIET_MS = 60_000;
const REDIRECTS = 3;

const unreached = () => told(UpdateCheckError, "Solum could not reach the place for updates. Check the internet connection, then try again.");
const oddAnswer = () => told(UpdateCheckError, "The place for updates did not answer as expected. Try again later.");
const notIt = () => told(UpdateCheckError, "The downloaded update is not the one that was announced, so Solum deleted it. Try again.");

/**
 * The same words for everybody: no version, no system, no language, no cookie and no id. The server sees the address that the request
 * comes from, as every server does, and which file it is for.
 */
const HEADERS = { "User-Agent": "Solum", "Accept": "*/*", "Accept-Language": "*", "Accept-Encoding": "identity" };
const ask = (fetcher: UpdateFetch, url: URL, signal: AbortSignal) =>
  fetcher(url.href, { method: "GET", headers: HEADERS, redirect: "manual", credentials: "omit", referrerPolicy: "no-referrer", cache: "no-store", signal });

/** The text of the feed, which nobody has checked yet. A redirect is no answer: the address is part of the build, and there is no other. */
export async function fetchUpdateFeed(feed: URL, { fetcher = fetch as UpdateFetch, signal = new AbortController().signal, ms = FEED_MS } = {}): Promise<string> {
  const within = AbortSignal.any([signal, AbortSignal.timeout(ms)]);
  try {
    const answer = await ask(fetcher, feed, within);
    if (answer.status !== 200 || !answer.body) {
      await answer.body?.cancel();
      throw oddAnswer();
    }
    const parts: Uint8Array[] = [];
    let bytes = 0;
    for await (const part of answer.body as unknown as AsyncIterable<Uint8Array>) {
      // Leaving the loop closes the connection too.
      if ((bytes += part.byteLength) > FEED_BYTES) throw oddAnswer();
      parts.push(part);
    }
    return Buffer.concat(parts).toString("utf8");
  } catch (error) {
    signal.throwIfAborted();
    throw error instanceof UpdateCheckError ? error : unreached();
  }
}

/**
 * Gets the file of a release that was checked, into `to`. It has that name only when it is whole and exactly what the release says, and
 * whatever goes wrong or is stopped leaves nothing. Only the host of `place` is asked, also after a redirect.
 */
export async function downloadUpdate(file: UpdateFile, place: URL, to: string, { fetcher = fetch as UpdateFetch, signal = new AbortController().signal, onBytes = (_done: number): void => {}, quietMs = QUIET_MS } = {}): Promise<void> {
  const part = `${to}.partial`, quiet = new AbortController(), within = AbortSignal.any([signal, quiet.signal]);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const alive = () => { clearTimeout(timer); timer = setTimeout(() => quiet.abort(), quietMs); };
  await rm(part, { force: true });
  try {
    alive();
    let url = new URL(file.url), answer: Response;
    for (let hops = 0; ; hops++) {
      if (url.origin !== place.origin || url.username || url.password) throw oddAnswer();
      answer = await ask(fetcher, url, within);
      const next = [301, 302, 303, 307, 308].includes(answer.status) ? answer.headers.get("location") : null;
      if (next === null) break;
      await answer.body?.cancel();
      if (hops === REDIRECTS || !URL.canParse(next, url)) throw oddAnswer();
      url = new URL(next, url);
    }
    if (answer.status !== 200 || !answer.body) {
      await answer.body?.cancel();
      throw oddAnswer();
    }
    const length = answer.headers.get("content-length");
    if (length !== null && Number(length) !== file.size) {
      await answer.body.cancel();
      throw notIt();
    }
    const hash = createHash("sha256"), out = await open(part, "wx", 0o600);
    let bytes = 0;
    try {
      for await (const piece of answer.body as unknown as AsyncIterable<Uint8Array>) {
        alive();
        if ((bytes += piece.byteLength) > file.size) throw notIt();
        hash.update(piece);
        await out.writeFile(piece);
        onBytes(bytes);
      }
      await out.sync();
    } finally {
      await out.close();
    }
    if (bytes !== file.size || hash.digest("hex") !== file.sha256) throw notIt();
    signal.throwIfAborted();
    await rename(part, to);
  } catch (error) {
    await rm(part, { force: true });
    signal.throwIfAborted();
    // What the disk says stays what it is. Everything else that is not one of the above is the connection.
    throw error instanceof UpdateCheckError || (error as NodeJS.ErrnoException).syscall ? error : unreached();
  } finally {
    clearTimeout(timer);
  }
}

/** Whether a file from before is still exactly the one of the release. Reads it whole, and in pieces. */
export async function isUpdateFile(path: string, file: UpdateFile, signal?: AbortSignal): Promise<boolean> {
  const hash = createHash("sha256");
  let bytes = 0;
  try {
    for await (const piece of createReadStream(path, { signal }) as AsyncIterable<Buffer>) {
      if ((bytes += piece.byteLength) > file.size) return false;
      hash.update(piece);
    }
  } catch (error) {
    signal?.throwIfAborted();
    return false;
  }
  return bytes === file.size && hash.digest("hex") === file.sha256;
}
