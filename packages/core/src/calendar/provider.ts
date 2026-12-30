import { createHash } from "node:crypto";
import { isHere, McpError, namedAddress, reach, type Reached } from "../adapters/mcpReach.js";
import { told } from "../texts.js";

/** A calendar server or address that did not do its part. The message is for the user. */
export class CalendarError extends McpError {
  /** It wants another name or password, so asking again with the same ones helps nobody and can lock an account. */
  signIn = false;
  /** The keychain did not give out the password, so the server was not asked at all. */
  locked?: true;
  /** How long it wants to be left alone. */
  waitMs?: number;
  /** What the server answered, when it did. */
  status?: number;
}

export interface FoundCalendar {
  href: string; name: string;
  /** What the server says of this account: it cannot change anything here. Missing when it says nothing. */
  readonly?: boolean;
  /** It has no events, only tasks. */
  noEvents?: true;
  /** It can hold tasks. */
  tasks?: { readonly?: boolean };
}
export type Change =
  | { href: string; etag: string | null; text: string }
  /** It is not there any more. */
  | { href: string; gone: true }
  /** The server has named it, and then did not give it. */
  | { href: string; missing: true }
  /** Comes last: from here on, only what changes later is news. */
  | { token: string | null };
/** What is known of a file. A `stale` one is read again, whatever its ETag says. */
export type KnownFiles = ReadonlyMap<string, { etag: string | null; stale: boolean }>;

/** Where calendars come from. It only reads: there is nothing here that could change something at the other end. What the user lets Solum write has ways of its own, see `CalDavTasks` and `EventWriting`. */
export interface CalendarProvider {
  calendars(signal: AbortSignal): Promise<FoundCalendar[]>;
  changes(calendar: { href: string; token: string | null }, known: KnownFiles, signal: AbortSignal): AsyncGenerator<Change>;
  /** Drops what is over, so what is missing in the past was not deleted. */
  readonly dropsPast: boolean;
}

/** To see that something has changed without keeping what it was. */
export const digest = (value: string | null | undefined) => createHash("sha256").update(value ?? "\0").digest("base64url").slice(0, 16);

/** Of a feed, as much as the parser takes. Of an account it is many events at once, and each can have a file in it. */
const MOST_FEED = 5 * 1024 * 1024, MOST_ANSWER = 48 * 1024 * 1024, WITHIN_MS = 60_000;

/** What the user wrote, as an address. `webcal:` is what calendar pages use for a link to subscribe. */
export function typedAddress(text: string): URL {
  const words = text.trim().replace(/^webcals?:\/\//i, "https://"), address = /^[a-z][a-z\d+.-]*:\/\//i.test(words) ? words : `https://${words}`;
  const url = words && address.length <= 2000 && URL.canParse(address) ? new URL(address) : undefined;
  if (!url || !["https:", "http:"].includes(url.protocol)) throw told(TypeError, "Write the address of the calendar, such as https://example.com/calendar.ics.");
  if (url.username || url.password) throw told(TypeError, "Leave the name and the password out of the address. There are fields for them.");
  if (url.protocol === "http:" && !isHere(url)) throw told(TypeError, "Solum reads calendars only over https, or from this computer.");
  url.hash = "";
  return url;
}

const isICloud = ({ protocol, port, hostname }: URL) => protocol === "https:" && !port && /(?:^|\.)icloud\.com$/.test(hostname);
/** iCloud keeps the calendars of each account on a host of its own. For everybody else, the password goes only to where the user has sent it. */
export const sameHouse = (typed: URL, next: URL) => typed.origin === next.origin || (isICloud(typed) && isICloud(next));

/** An address that the server has named. With a password it has to be the same server, and never one in the network of the user otherwise. */
export function nextAddress(raw: string, base: URL, typed: URL, secret: boolean): URL {
  if (!URL.canParse(raw, base.href)) throw told(CalendarError, "The server's answer is damaged, so Solum has not used it.");
  const next = new URL(raw, base);
  next.hash = "";
  if (secret && !sameHouse(typed, next)) throw told(CalendarError, "{host} sends Solum on to {other}. Your password goes only to an address that you wrote. If you trust that one, write it yourself.", { host: base.host, other: next.host });
  return next.origin === typed.origin ? next : namedAddress(next.href, isHere(typed));
}

/** One question, on the way that the server sends it. `typed` is what the user wrote, which can be in their own network. */
export async function ask(start: URL, typed: URL, options: Pick<Parameters<typeof reach>[1], "method" | "xml" | "text" | "headers"> & { signal: AbortSignal; secret: boolean }): Promise<Reached & { url: URL }> {
  const { secret, ...request } = options;
  for (let url = start, turn = 0; turn < 6; turn++) {
    const answer = await reach(url, { ...request, local: url.origin === typed.origin || isHere(typed), most: secret ? MOST_ANSWER : MOST_FEED, within: WITHIN_MS });
    if (![301, 302, 303, 307, 308].includes(answer.status) || !answer.headers.location) return { ...answer, url };
    url = nextAddress(answer.headers.location, url, typed, secret);
  }
  throw told(CalendarError, "{host} sends Solum around in a circle.", { host: typed.host });
}

/** Undefined when it went well. */
export function problemOf({ status, headers, url }: Pick<Reached, "status" | "headers"> & { url: URL }): CalendarError | undefined {
  if (status >= 200 && status < 300) return undefined;
  const refused = status === 401;
  const error = refused ? told(CalendarError, "{host} did not accept the name or the password. iCloud and Fastmail want a password that you make there for one app.", { host: url.host })
    : told(CalendarError, "{host} answered with the error {status}.", { host: url.host, status });
  error.signIn = refused;
  error.status = status;
  const after = headers["retry-after"], wait = after === undefined ? NaN : /^\d+$/.test(after) ? Number(after) * 1000 : Date.parse(after) - Date.now();
  if (wait > 0) error.waitMs = Math.min(wait, 86_400_000);
  return error;
}

/** An address that gives a whole calendar as one file. Such an address is often its own key, so no text here names more of it than its host. */
export class IcsFeed implements CalendarProvider {
  readonly dropsPast = true;
  constructor(private readonly address: URL) {}

  async read(signal: AbortSignal, etag?: string | null) {
    const answer = await ask(this.address, this.address, { signal, secret: false, headers: { Accept: "text/calendar, text/plain;q=0.5, */*;q=0.1", ...(etag && { "If-None-Match": etag }) } });
    if (answer.status === 304 && etag) return undefined;
    const problem = problemOf(answer);
    if (problem) throw problem;
    return { etag: answer.headers.etag ?? null, text: answer.text };
  }

  async calendars(): Promise<FoundCalendar[]> { return [{ href: "", name: "" }]; }

  async *changes(_: unknown, known: KnownFiles, signal: AbortSignal): AsyncGenerator<Change> {
    const last = known.get(""), now = await this.read(signal, last?.stale ? null : last?.etag);
    if (now) yield { href: "", ...now };
    yield { token: null };
  }
}
