/** What of `fetch` is used, so that a test can bring its own. */
export type Fetch = (url: string, init: { method: string; headers: Record<string, string>; body?: string | Uint8Array<ArrayBuffer>; signal: AbortSignal; credentials: "omit"; cache: "no-store"; redirect: "error"; waitMs: number }) => Promise<{ status: number; headers: { get(name: string): string | null }; text(): Promise<string> }>;
export interface Answer { status: number; data: Record<string, unknown>; etag?: string; /** In seconds. */ retryAfter?: number }

/** The computer sleeps, is off, or the way to it is closed. That is normal every day, and whether the request came through is not known. */
export class Unreachable extends Error {
  constructor(/** Nothing of the request has gone out. */ readonly unsent = false, /** The phone does not let the app into the network at home. */ readonly denied = false) { super(); }
}

const WAIT_MS = 20_000;

/** One request of the protocol in docs/devices.md. Neither the token nor what is sent is ever in an error. */
export async function ask(fetch: Fetch, address: string, method: "GET" | "POST" | "PUT" | "DELETE", path: string, { token, body, bytes, etag, waitMs = WAIT_MS }: { token?: string; body?: object; bytes?: Uint8Array<ArrayBuffer>; etag?: string; waitMs?: number } = {}): Promise<Answer> {
  const over = new AbortController(), clock = setTimeout(() => over.abort(), waitMs);
  try {
    const response = await fetch(address + path, {
      method, waitMs, signal: over.signal, credentials: "omit", cache: "no-store", redirect: "error",
      headers: { Accept: "application/json", ...(body && { "Content-Type": "application/json" }), ...(bytes && { "Content-Type": "application/octet-stream" }), ...(token && { Authorization: `Bearer ${token}` }), ...(etag && { "If-None-Match": etag }) },
      ...(body && { body: JSON.stringify(body) }), ...(bytes && { body: bytes }),
    });
    const data = objectOf(await response.text()), wait = Number(response.headers.get("retry-after") ?? NaN);
    // What stands between the phone and Solum answers too, such as Tailscale while Solum is closed. It has no JSON of Solum.
    if (response.status !== 304 && !data) throw new Unreachable();
    return { status: response.status, data: data ?? {}, etag: response.headers.get("etag") ?? undefined, ...(wait >= 0 && { retryAfter: wait }) };
  } catch (error) {
    throw error instanceof Unreachable ? error : new Unreachable();
  } finally { clearTimeout(clock); }
}

function objectOf(text: string): Record<string, unknown> | undefined {
  try {
    const data: unknown = JSON.parse(text);
    return data && typeof data === "object" && !Array.isArray(data) ? data as Record<string, unknown> : undefined;
  } catch { return undefined; }
}
