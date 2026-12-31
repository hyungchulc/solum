import { Unreachable, type Fetch } from "./requests";

/** Where a computer is reached, as its code and its answers say it: a private https address, the network at home, or both. */
export interface Reach { address?: string; /** Numbers with a port, such as `192.168.1.23:47824`. */ home?: string[]; /** By this the phone knows the computer at home. */ key?: string }

/** The part of the system. Everything that a page could ask of it is here: bytes to a computer with this key, and to no other one. */
export interface HomeLine {
  /**
   * Connects with TLS 1.3, compares the public key, sends `request`, and gives what comes until the other side closes. Without a request it
   * only looks whether the right computer is there. An error with the code `ERR_UNSENT` says that nothing has gone out, and `ERR_DENIED`
   * that the person does not let the app into this network.
   */
  exchange(to: string, key: string, request: Uint8Array<ArrayBuffer>, connectMs: number, waitMs: number): Promise<Uint8Array>;
  /** The networks that the phone is in now. */
  networks(): Promise<{ address: string; prefix: number }[]>;
}

/** As long as this the phone waits for a computer at home before it takes the other way. */
const CONNECT_MS = 2_500;
/** While the person looks, and may have to answer a question of the system first. */
export const PATIENT_MS = 20_000;
/** Which computer it is, the key says. This only keeps a code from sending the phone somewhere into the internet. */
const PRIVATE = /^(?:10|127|192\.168|172\.(?:1[6-9]|2\d|3[01])|169\.254)\./;
export const isHome = (to: string) => /^(?:\d{1,3}\.){3}\d{1,3}:\d{1,5}$/.test(to) && PRIVATE.test(to) && to.split(/[.:]/).every((part, index) => Number(part) <= (index < 4 ? 255 : 65_535));

/** The same as `fetch`, for a computer in the network at home. */
export function fetchAt(line: HomeLine, key: string, connectMs = CONNECT_MS): Fetch {
  return async (url, { method, headers, body, signal, waitMs }) => {
    const [, to, path] = /^https:\/\/([^/]+)(\/.*)$/.exec(url)!, bytes = typeof body === "string" ? new TextEncoder().encode(body) : body ?? new Uint8Array(0);
    const all = { Host: to!, ...headers, Connection: "close", ...((method !== "GET" || bytes.length) && { "Content-Length": String(bytes.length) }) };
    // Nothing of it can begin another line.
    const head = new TextEncoder().encode([`${method} ${path} HTTP/1.1`, ...Object.entries(all).map(([name, value]) => `${name}: ${value}`)].map((one) => one.replace(/[^\x20-\x7e]/g, "")).join("\r\n") + "\r\n\r\n");
    const request = new Uint8Array(head.length + bytes.length);
    request.set(head); request.set(bytes, head.length);
    const over = new Promise<never>((_, reject) => { signal.addEventListener("abort", () => reject(new Unreachable())); });
    try { return answerOf(await Promise.race([line.exchange(to!, key, request, connectMs, waitMs), over])); } catch (error) {
      if (error instanceof Unreachable) throw error;
      const { code } = error as { code?: string };
      throw new Unreachable(code === "ERR_UNSENT" || code === "ERR_DENIED", code === "ERR_DENIED");
    }
  };
}

/** What solumd answers over a connection that it closes: whole, with its length, or in chunks. */
export function answerOf(all: Uint8Array): Awaited<ReturnType<Fetch>> {
  const words = (part: Uint8Array) => new TextDecoder().decode(part), end = (from: number) => { for (let at = from; at + 1 < all.length; at++) if (all[at] === 13 && all[at + 1] === 10) return at; throw new Unreachable(); };
  const headers = new Map<string, string>();
  let at = end(0);
  const status = Number(/^HTTP\/1\.1 (\d{3})/.exec(words(all.subarray(0, at)))?.[1] ?? NaN);
  if (!status) throw new Unreachable();
  for (at += 2; ;) {
    const next = end(at);
    if (next === at) { at += 2; break; }
    const line = words(all.subarray(at, next)), colon = line.indexOf(":");
    headers.set(line.slice(0, colon).toLowerCase(), line.slice(colon + 1).trim());
    at = next + 2;
  }
  const parts: Uint8Array[] = [];
  if (/chunked/i.test(headers.get("transfer-encoding") ?? "")) for (;;) {
    const next = end(at), length = Number.parseInt(words(all.subarray(at, next)), 16);
    if (!(length >= 0) || next + 2 + length > all.length) throw new Unreachable();
    if (!length) break;
    parts.push(all.subarray(next + 2, next + 2 + length)); at = next + 4 + length;
  } else {
    const length = Number(headers.get("content-length") ?? all.length - at);
    // Cut off in the middle.
    if (at + length > all.length) throw new Unreachable();
    parts.push(all.subarray(at, at + length));
  }
  const body = new Uint8Array(parts.reduce((sum, { length }) => sum + length, 0));
  let to = 0;
  for (const part of parts) { body.set(part, to); to += part.length; }
  return { status, headers: { get: (name) => headers.get(name.toLowerCase()) ?? null }, text: async () => words(body) };
}

/** At most so many addresses at a time. */
const AT_ONCE = 16;
/** Looks for the computer in the networks of the phone, by its key. Asking a wrong one says nothing to it. Not in a network with more than 254 places. */
export async function search(line: HomeLine, { home = [], key }: Reach): Promise<string | undefined> {
  const port = home[0]?.split(":")[1];
  if (!port || !key) return undefined;
  for (const { address, prefix } of await line.networks()) {
    if (prefix < 24 || prefix > 30 || !PRIVATE.test(address)) continue;
    const [last, ...before] = address.split(".").reverse().map(Number), size = 2 ** (32 - prefix), first = Math.floor(last! / size) * size, net = before.reverse().join(".");
    const places = Array.from({ length: size - 2 }, (_, index) => `${net}.${first + 1 + index}:${port}`).filter((to) => to !== `${address}:${port}` && !home.includes(to));
    let found: string | undefined;
    await Promise.all(Array.from({ length: AT_ONCE }, async () => { for (let to; !found && (to = places.shift());) try { await line.exchange(to, key, new Uint8Array(0), 1_000, 1_000); found = to; } catch { /* Not this one. */ } }));
    if (found) return found;
  }
  return undefined;
}
