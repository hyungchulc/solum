import { resolveSrv } from "node:dns/promises";
import { isIP } from "node:net";
import { isHere } from "../adapters/mcpReach.js";
import { told } from "../texts.js";
import { ask, CalendarError, nextAddress, problemOf, type CalendarProvider, type Change, type FoundCalendar, type KnownFiles } from "./provider.js";
import { escapeXml, readXml, type Xml } from "./xml.js";

const DAV = "DAV:|", CAL = "urn:ietf:params:xml:ns:caldav|";
const NAMESPACES = 'xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav" xmlns:S="http://calendarserver.org/ns/"';
/** How many events are asked for at once. */
export const AT_ONCE = 50;
const MOST_FILES = 20_000;

interface Answer { href: string; status: number; props: Map<string, Xml> }
interface Login { username: string; password: string }
export type Lookup = (name: string) => Promise<{ name: string; port: number; priority: number }[]>;

const statusOf = (text = "") => Number(/^\s*HTTP\/\S+\s+(\d{3})/.exec(text)?.[1] ?? 0);
const all = ({ children }: Xml, name: string) => children.filter((child) => child.name === name);
const NOTHING: Xml = { name: "", children: [], text: "" };
const damaged = () => told(CalendarError, "The server's answer is damaged, so Solum has not used it.");

/** The answers of a 207, with only the properties that the server has found. */
function answersOf(text: string): { answers: Answer[]; token?: string } {
  const top = readXml(text);
  if (top.name !== `${DAV}multistatus`) throw damaged();
  const answers = all(top, `${DAV}response`).flatMap((one) => {
    const props = new Map(all(one, `${DAV}propstat`).filter((part) => { const status = statusOf(all(part, `${DAV}status`)[0]?.text); return status >= 200 && status < 300; })
      .flatMap((part) => all(part, `${DAV}prop`)).flatMap(({ children }) => children).map((prop) => [prop.name, prop] as const));
    const status = statusOf(all(one, `${DAV}status`)[0]?.text);
    return all(one, `${DAV}href`).map((href) => ({ href: href.text.trim(), status, props }));
  });
  return { answers, token: all(top, `${DAV}sync-token`)[0]?.text.trim() || undefined };
}

/** Whether this account can only read here (RFC 3744, 5.4). Undefined when the server does not say. */
function readonlyIn(props: Map<string, Xml>): boolean | undefined {
  const said = props.get(`${DAV}current-user-privilege-set`);
  if (!said) return undefined;
  const may = new Set(all(said, `${DAV}privilege`).flatMap(({ children }) => children).map(({ name }) => name.slice(DAV.length)));
  return !(may.has("all") || may.has("write") || (may.has("write-content") && may.has("bind")));
}

/** Two servers can write the same path in two ways. */
function samePath(path: string): string {
  try { return decodeURIComponent(path).replace(/\/+$/, ""); } catch { return path.replace(/\/+$/, ""); }
}

/** CalDAV (RFC 4791) with Basic, over https. iCloud, Fastmail and Nextcloud all have it. */
export class CalDav implements CalendarProvider {
  readonly dropsPast = false;
  private readonly headers: Record<string, string>;

  /** `typed` is what the user wrote. `homes` is where the calendars are, once that is known. */
  constructor(public typed: URL, { username, password }: Login, public homes: string[] = []) {
    this.headers = { Authorization: `Basic ${Buffer.from(`${username}:${password}`).toString("base64")}`, Accept: "application/xml, text/xml" };
  }

  private async send(url: URL, method: "PROPFIND" | "REPORT", xml: string, depth: "0" | "1", signal: AbortSignal) {
    const answer = await ask(url, this.typed, { method, xml: `<?xml version="1.0" encoding="utf-8"?>${xml}`, signal, secret: true, headers: { ...this.headers, Depth: depth } });
    const problem = problemOf(answer);
    if (problem) throw problem;
    if (answer.status !== 207) throw told(CalendarError, "{host} does not answer like a calendar server.", { host: answer.url.host });
    return { ...answersOf(answer.text), url: answer.url };
  }

  private find(url: URL, names: string, depth: "0" | "1", signal: AbortSignal) {
    return this.send(url, "PROPFIND", `<D:propfind ${NAMESPACES}><D:prop>${names.split(" ").map((name) => `<${name}/>`).join("")}</D:prop></D:propfind>`, depth, signal);
  }

  /**
   * Finds where the calendars are (RFC 6764, 5397): at the address itself, or where its well-known place leads. For a domain, the
   * entry in the DNS comes first. Anybody on the way can forge that one, so only a name in the same domain gets the password.
   */
  async discover(domain: boolean, signal: AbortSignal, lookup: Lookup = resolveSrv): Promise<void> {
    const places: { url: URL; typed: URL }[] = [], add = (path: string, typed = this.typed) => places.push({ url: new URL(path, typed), typed });
    const written = this.typed;
    let elsewhere: string | undefined;
    if (this.typed.pathname !== "/") add(this.typed.pathname);
    if (domain && !isHere(this.typed) && !isIP(this.typed.hostname.replace(/^\[|\]$/g, ""))) {
      const [first] = (await lookup(`_caldavs._tcp.${this.typed.hostname}`).catch(() => [])).sort((a, b) => a.priority - b.priority), name = first?.name.toLowerCase().replace(/\.$/, "");
      if (first && name && URL.canParse(`https://${name}:${first.port}`)) {
        if (name === this.typed.hostname || name.endsWith(`.${this.typed.hostname}`)) add("/.well-known/caldav", new URL(`https://${name}:${first.port}`)); else elsewhere = name;
      }
    }
    add("/.well-known/caldav");
    add("/");
    let problem: unknown;
    for (const { url, typed } of places) {
      // From here on, this is where the password goes.
      this.typed = typed;
      try {
        this.homes = await this.homesFrom(url, signal);
        if (this.homes.length) return;
      } catch (error) {
        signal.throwIfAborted();
        // The same name and password at the next place would only be one more wrong try.
        if ((error as CalendarError).signIn) throw error;
        problem ??= error;
      }
    }
    this.typed = written;
    if (elsewhere) throw told(CalendarError, "{host} sends Solum on to {other}. Your password goes only to an address that you wrote. If you trust that one, write it yourself.", { host: this.typed.host, other: elsewhere });
    throw problem ?? told(CalendarError, "{host} does not answer like a calendar server.", { host: this.typed.host });
  }

  private async homesFrom(url: URL, signal: AbortSignal): Promise<string[]> {
    const read = async (at: URL) => {
      const { answers: [first], url: from } = await this.find(at, "D:current-user-principal C:calendar-home-set", "0", signal);
      const hrefs = (name: string) => all(first?.props.get(name) ?? NOTHING, `${DAV}href`).map(({ text }) => nextAddress(text.trim(), from, this.typed, true));
      return { homes: hrefs(`${CAL}calendar-home-set`), principal: hrefs(`${DAV}current-user-principal`)[0] };
    };
    const { homes, principal } = await read(url);
    return (homes.length || !principal ? homes : (await read(principal)).homes).slice(0, 5).map(({ href }) => href);
  }

  async calendars(signal: AbortSignal): Promise<FoundCalendar[]> {
    const found = new Map<string, FoundCalendar>();
    for (const home of this.homes) {
      const { answers, url } = await this.find(new URL(home), "D:resourcetype D:displayname C:supported-calendar-component-set D:current-user-privilege-set", "1", signal);
      for (const { href: raw, props } of answers) {
        const kinds = props.get(`${CAL}supported-calendar-component-set`), href = nextAddress(raw, url, this.typed, true).href;
        // Without the list of what can be in it, everything can (RFC 4791, 5.2.3).
        const holds = (kind: string) => !kinds?.children.length || kinds.children.some(({ attributes }) => attributes?.name?.toUpperCase() === kind), readonly = readonlyIn(props);
        if (!all(props.get(`${DAV}resourcetype`) ?? NOTHING, `${CAL}calendar`).length || !(holds("VEVENT") || holds("VTODO"))) continue;
        found.set(href, { href, ...(readonly !== undefined && { readonly }), ...(!holds("VEVENT") && { noEvents: true as const }), ...(holds("VTODO") && { tasks: { ...(readonly !== undefined && { readonly }) } }), name: props.get(`${DAV}displayname`)?.text.trim().slice(0, 200) || (samePath(new URL(href).pathname).split("/").at(-1) ?? href) });
      }
    }
    return [...found.values()];
  }

  async *changes(calendar: { href: string; token: string | null }, known: KnownFiles, signal: AbortSignal): AsyncGenerator<Change> {
    const place = new URL(calendar.href), { answers: [self] } = await this.find(place, "D:sync-token D:supported-report-set", "0", signal);
    const token = self?.props.get(`${DAV}sync-token`)?.text.trim() || null;
    const syncs = !!token && JSON.stringify(self!.props.get(`${DAV}supported-report-set`) ?? "").includes(`"${DAV}sync-collection"`);
    const listed = new Map<string, string | null>(), gone = new Set<string>();
    let next: string | null = null, whole = true;
    if (!syncs) for (const [href, etag] of await this.list(place, signal)) listed.set(href, etag);
    else if (token === calendar.token) [next, whole] = [token, false];
    else {
      const since = calendar.token ? await this.since(place, calendar.token, signal) : undefined, news = since ?? (await this.since(place, "", signal))!;
      [next, whole] = [news.token, !since];
      for (const [href, etag] of news.changed) listed.set(href, etag);
      if (!whole) for (const href of news.gone) gone.add(href);
    }
    if (listed.size > MOST_FILES) throw told(CalendarError, "This calendar has more events than Solum can take in.");
    if (whole) for (const href of known.keys()) if (!listed.has(href)) gone.add(href);
    const wanted = [...listed].filter(([href, etag]) => etag === null || known.get(href)?.stale !== false || known.get(href)?.etag !== etag).map(([href]) => href);
    for (const [href, { stale }] of known) if (stale && !listed.has(href) && !gone.has(href)) wanted.push(href);
    for (let index = 0; index < wanted.length; index += AT_ONCE) {
      const asked = wanted.slice(index, index + AT_ONCE), got = await this.files(calendar.href, asked, signal);
      for (const href of asked) {
        const file = got.get(href);
        if (file === null) gone.add(href);
        // The ETag of the list, and not the one that comes along here: when both differ, it has changed in between, and is asked for once more.
        else if (file) yield { href, etag: listed.get(href) ?? known.get(href)?.etag ?? file.etag ?? null, text: file.text };
        else yield { href, missing: true };
      }
    }
    for (const href of gone) yield { href, gone: true };
    yield { token: next };
  }

  /** These files as they are now, at most `AT_ONCE`. Null for one that is not there. One that the server says nothing of is left out. */
  async files(calendar: string, asked: readonly string[], signal: AbortSignal): Promise<Map<string, { etag?: string; text: string } | null>> {
    const place = new URL(calendar), found = new Map<string, { etag?: string; text: string } | null>();
    const { answers } = await this.send(place, "REPORT", `<C:calendar-multiget ${NAMESPACES}><D:prop><D:getetag/><C:calendar-data/></D:prop>${asked.map((href) => `<D:href>${escapeXml(href)}</D:href>`).join("")}</C:calendar-multiget>`, "1", signal);
    for (const { href: raw, status, props } of answers) {
      // It is told as it was asked for, so one event does not become two because of how its path is written.
      const path = this.pathOf(raw, place), href = path && (asked.includes(path) ? path : asked.find((one) => samePath(one) === samePath(path)));
      if (!href || found.has(href)) continue;
      const text = props.get(`${CAL}calendar-data`)?.text;
      if (status === 404 || status === 410) found.set(href, null); else if (text?.trim()) found.set(href, { etag: props.get(`${DAV}getetag`)?.text.trim() || undefined, text });
    }
    return found;
  }

  /** A mark that is another one as soon as anything in the calendar has changed, where the server has such a thing, and whether it lets this account change something now. */
  async standing(calendar: string, signal: AbortSignal): Promise<{ mark?: string; readonly?: boolean }> {
    const { answers: [self] } = await this.find(new URL(calendar), "D:sync-token S:getctag D:current-user-privilege-set", "0", signal);
    if (!self) throw damaged();
    const mark = [`${DAV}sync-token`, "http://calendarserver.org/ns/|getctag"].map((name) => self.props.get(name)?.text.trim()).find(Boolean);
    return { mark, readonly: readonlyIn(self.props) };
  }

  /** Every file with a task in it, with its text and the ETag of that text. One without a text is there, and the server did not give it. */
  async tasks(calendar: string, signal: AbortSignal): Promise<{ href: string; etag?: string; text?: string }[]> {
    const place = new URL(calendar), { answers } = await this.send(place, "REPORT", `<C:calendar-query ${NAMESPACES}><D:prop><D:getetag/><C:calendar-data/></D:prop><C:filter><C:comp-filter name="VCALENDAR"><C:comp-filter name="VTODO"/></C:comp-filter></C:filter></C:calendar-query>`, "1", signal);
    return answers.flatMap(({ href, status, props }) => {
      const path = this.pathOf(href, place);
      // Said of the list itself: this is not all of it, and what is missing would look deleted.
      if (!path) { if (status >= 300) throw damaged(); return []; }
      return [{ href: path, etag: props.get(`${DAV}getetag`)?.text.trim() || undefined, text: props.get(`${CAL}calendar-data`)?.text }];
    });
  }

  /** Writes one file, only when it is as it was read, or not there yet. Gives its new ETag, unless the server has changed what it was given (RFC 4791, 5.3.4). */
  async write(calendar: string, path: string, text: string, etag: string | null, signal: AbortSignal): Promise<string | undefined> {
    const { headers } = await this.change(calendar, path, "PUT", etag === null ? { "If-None-Match": "*" } : { "If-Match": etag }, signal, { type: "text/calendar; charset=utf-8", body: text });
    return typeof headers.etag === "string" ? headers.etag : undefined;
  }

  /** Deletes one file, only when it is as it was read. */
  async erase(calendar: string, path: string, etag: string, signal: AbortSignal): Promise<void> {
    await this.change(calendar, path, "DELETE", { "If-Match": etag }, signal);
  }

  private async change(calendar: string, path: string, method: "PUT" | "DELETE", guard: Record<string, string>, signal: AbortSignal, text?: { type: string; body: string }) {
    const place = new URL(calendar);
    // Never the list itself, or anything outside of it.
    if (this.pathOf(path, place) === undefined) throw damaged();
    const answer = await ask(new URL(path, place), this.typed, { method, text, signal, secret: true, headers: { ...this.headers, ...guard } }), problem = problemOf(answer);
    if (problem) throw problem;
    return answer;
  }

  /** The path of a file in this calendar. Anything else in an answer is not from it. */
  private pathOf(raw: string, place: URL): string | undefined {
    const url = nextAddress(raw, place, this.typed, true), own = samePath(place.pathname), path = samePath(url.pathname);
    return url.origin === place.origin && path.startsWith(`${own}/`) && path !== own ? url.pathname : undefined;
  }

  private filesOf(answers: Answer[], place: URL): [string, string | null][] {
    return answers.flatMap(({ href, props }) => {
      const path = this.pathOf(href, place), folder = all(props.get(`${DAV}resourcetype`) ?? NOTHING, `${DAV}collection`).length;
      return path && !folder ? [[path, props.get(`${DAV}getetag`)?.text.trim() || null] as [string, string | null]] : [];
    });
  }

  private async list(place: URL, signal: AbortSignal) {
    const { answers } = await this.find(place, "D:getetag D:resourcetype", "1", signal);
    // A list without the calendar itself is not a whole one, and what is missing in it would go to the trash.
    if (!answers.some(({ href }) => samePath(nextAddress(href, place, this.typed, true).pathname) === samePath(place.pathname))) throw damaged();
    return this.filesOf(answers, place);
  }

  /** What has changed since a token (RFC 6578), or everything for an empty one. Undefined when the server does not know the token any more. */
  private async since(place: URL, start: string, signal: AbortSignal) {
    const changed = new Map<string, string | null>(), gone = new Set<string>();
    for (let token = start; ;) {
      const { answers, token: next } = await this.send(place, "REPORT", `<D:sync-collection ${NAMESPACES}><D:sync-token>${escapeXml(token)}</D:sync-token><D:sync-level>1</D:sync-level><D:prop><D:getetag/><D:resourcetype/></D:prop></D:sync-collection>`, "0", signal)
        .catch((error: CalendarError & { status?: number }) => { if (start && [400, 403, 409, 410, 412].includes(error.status ?? 0)) return { answers: [], token: undefined }; throw error; });
      if (!next) { if (start) return undefined; throw damaged(); }
      let more = false;
      for (const one of answers) {
        const path = this.pathOf(one.href, place);
        // Said of the calendar itself: there is more, from the new token on.
        if (!path) more ||= one.status === 507;
        else if (one.status === 404 || one.status === 410) { changed.delete(path); gone.add(path); }
        else for (const [href, etag] of this.filesOf([one], place)) { gone.delete(href); changed.set(href, etag); }
      }
      if (changed.size > MOST_FILES) break;
      if (!more) return { token: next, changed, gone };
      if (next === token) throw damaged();
      token = next;
    }
    throw told(CalendarError, "This calendar has more events than Solum can take in.");
  }
}
