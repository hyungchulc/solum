import { FakeGoogle, visitCallback, CLIENT_ID, CLIENT_SECRET, type FakeAnswer, type FakeRequest } from "../connectors/google.testServer.js";
import type { GoogleConnection } from "../connectors/google.js";
import { parseIcs } from "./ics.js";
import { momentOf, occurrencesOf, wallAt } from "./recurrence.js";

type Json = Record<string, unknown>;
const error = (code: number, reason = "error"): FakeAnswer => ({ status: code, body: { error: { code, message: reason, errors: [{ reason }] } } });
/** A PATCH as Google describes it: what is named is changed, inside of an object too, and null takes a field away. */
const patched = (old: Json, change: Json): Json => {
  const next = { ...old };
  for (const [name, value] of Object.entries(change)) {
    if (value === null) delete next[name];
    else if (typeof value === "object" && !Array.isArray(value)) next[name] = patched((next[name] ?? {}) as Json, value as Json);
    else next[name] = value;
  }
  return next;
};

/** Calendar v3 and Tasks v1 as their documents describe them, as far as Solum uses them. It was never compared with the real ones. */
export class FakeWorkspace {
  readonly google = new FakeGoogle();
  events = new Map<string, Json & { id: string; etag: string; changed: number }>();
  tasks = new Map<string, Json & { id: string; etag: string }>();
  role = "owner";
  /** Every change that was asked for, with who gets a mail about it. */
  sent: { method: string; path: string; body: Json; updates: string | null; match?: string }[] = [];
  /** Does it, and then the connection breaks. */
  loseAnswer = false;
  /** Somebody else is faster: done once, right before one event or task is asked for by itself. */
  meanwhile?: () => void;
  forgetsTokens = false;
  /** Its documents do not say what becomes of the times of a row that are other ones when the row itself moves. So it does it either way. */
  whenRowMoves: "keep" | "drop" = "keep";
  /** The connection breaks before the change after so many more. */
  breaksAfter?: number;
  /** Refuses the changes that this says yes to. */
  refuses?: (id: string, body: Json) => boolean;
  now = () => new Date();
  private count = 0;

  event(value: Json & { id: string }): void {
    const n = ++this.count;
    // It answers with the distance from UTC, also when only the zone was given.
    for (const name of ["start", "end"]) {
      const time = value[name] as { dateTime?: string; timeZone?: string } | undefined;
      if (time?.dateTime && !/Z$|[+-]\d\d:\d\d$/.test(time.dateTime)) value = { ...value, [name]: { ...time, dateTime: new Date(momentOf(Date.parse(`${time.dateTime}Z`), time.timeZone!)).toISOString() } };
    }
    this.events.set(value.id, { status: "confirmed", iCalUID: `${value.id}@google.com`, organizer: { email: "owner@example.com", self: true }, updated: this.now().toISOString(), reminders: { useDefault: true }, ...value, etag: `"${n}"`, changed: n });
  }
  task(value: Json & { id: string }): void { this.tasks.set(value.id, { status: "needsAction", updated: this.now().toISOString(), title: "", ...value, etag: `"t${++this.count}"` }); }
  writes() { return this.sent.splice(0); }

  async listen(): Promise<void> {
    await this.google.listen();
    this.google.on(/^\/calendar\/v3\//, (request) => this.calendar(request));
    this.google.on(/^\/tasks\/v1\//, (request) => this.lists(request));
  }
  close() { return this.google.close(); }

  private allowed({ auth, method }: FakeRequest, read: string[], write: string): boolean {
    const scopes = this.google.accessTokens.get(auth?.replace("Bearer ", "") ?? "")?.scopes ?? [], has = (name: string) => scopes.includes(`https://www.googleapis.com/auth/${name}`);
    return method === "GET" ? [...read, write].some(has) : has(write);
  }
  private note({ method, url, body, headers }: FakeRequest): Json {
    const json = body ? JSON.parse(body) as Json : {};
    this.sent.push({ method, path: url.pathname, body: { ...json }, updates: url.searchParams.get("sendUpdates"), ...(headers["if-match"] && { match: headers["if-match"] }) });
    return json;
  }
  private faster(id?: string) { const { meanwhile } = this; if (id !== undefined && meanwhile) { this.meanwhile = undefined; meanwhile(); } }
  private answer(body: unknown): FakeAnswer { if (!this.loseAnswer) return { body }; this.loseAnswer = false; return error(503); }

  private live(id: string) { return [...this.events.values()].filter((one) => one.recurringEventId === id); }
  /** Every time of a row, as `events.instances` gives them. One that is as the row says is made up from it, with an id of its own. */
  instances(id: string): Json[] {
    const row = this.events.get(id)!, start = row.start as Record<string, string>, end = row.end as Record<string, string>, zone = start.timeZone ?? "UTC", day = !!start.date, made = new Map(this.live(id).map((one) => [one.id, one]));
    const text = (time: Record<string, string>) => (day ? `;VALUE=DATE:${time.date!.replaceAll("-", "")}` : `;TZID=${zone}:${new Date(wallAt(Date.parse(time.dateTime!), zone)).toISOString().replace(/[-:]|\.\d+Z/g, "")}`);
    const file = parseIcs(["BEGIN:VCALENDAR", "VERSION:2.0", "BEGIN:VEVENT", "UID:x", `DTSTART${text(start)}`, `DTEND${text(end)}`, ...row.recurrence as string[], "END:VEVENT", "END:VCALENDAR"].join("\r\n")), time = (value: string) => (day ? { date: value } : { dateTime: value, timeZone: zone });
    return occurrencesOf(file.events, { from: 0, to: Date.now() + 400 * 86_400_000 }, "UTC").found.map(({ startAt, endAt = startAt }) => {
      const own = `${id}_${startAt.replace(/[-:]|\.\d+/g, "")}`, { recurrence: _, changed: __, ...rest } = row;
      return made.get(own) ?? { ...rest, id: own, etag: `"i${row.etag.slice(1)}`, recurringEventId: id, originalStartTime: time(startAt), start: time(startAt), end: day ? { date: new Date(Date.parse(endAt) + 86_400_000).toISOString().slice(0, 10) } : time(endAt) };
    });
  }

  private calendar(request: FakeRequest): FakeAnswer {
    const { url, method, headers } = request, path = url.pathname.replace("/calendar/v3", ""), entry = { id: "owner@example.com", summary: "Mine", accessRole: this.role, defaultReminders: [{ method: "popup", minutes: 30 }, { method: "email", minutes: 60 }] };
    if (path.startsWith("/users/me/calendarList")) {
      if (!this.allowed(request, ["calendar.calendarlist.readonly"], "calendar.calendarlist")) return error(403, "insufficientPermissions");
      return path === "/users/me/calendarList" ? { body: { items: [entry, { id: "busy", summary: "Busy", accessRole: "freeBusyReader" }] } } : decodeURIComponent(path).endsWith("/owner@example.com") ? { body: entry } : error(404);
    }
    if (!this.allowed(request, ["calendar.events.readonly"], "calendar.events")) return error(403, "insufficientPermissions");
    const [, id, instances] = /^\/calendars\/owner%40example\.com\/events(?:\/([^/]+)(\/instances)?)?$/.exec(path) ?? [];
    this.faster(id);
    const of = id?.replace(/_[^_]+$/, ""), old = id === undefined ? undefined : this.events.get(id) ?? (of !== id && this.events.get(of!)?.recurrence ? this.instances(of!).find((one) => one.id === id) as Json & { id: string; etag: string } | undefined : undefined), bare = ({ changed: _, ...event }: Json) => event;
    if (method === "GET" && id === undefined) {
      const since = url.searchParams.get("syncToken"), uid = url.searchParams.get("iCalUID");
      if (since && this.forgetsTokens) return error(410, "fullSyncRequired");
      const all = [...this.events.values()].filter((one) => (since ? one.changed > Number(since) : one.status !== "cancelled" || one.recurringEventId) && (!uid || one.iCalUID === uid)), from = Number(url.searchParams.get("pageToken") ?? 0), more = all.length > from + 2;
      return { body: { items: all.slice(from, from + 2).map((one) => (one.status === "cancelled" && !one.recurringEventId ? { id: one.id, status: "cancelled", etag: one.etag } : bare(one))), ...(more ? { nextPageToken: String(from + 2) } : { nextSyncToken: String(this.count) }) } };
    }
    if (instances) {
      const start = url.searchParams.get("originalStart"), [min, max] = [url.searchParams.get("timeMin"), url.searchParams.get("timeMax")].map((value) => (value ? Date.parse(value) : undefined)), at = (when: unknown) => Date.parse((when as Record<string, string>).date ?? (when as Record<string, string>).dateTime!);
      const all = this.instances(id!).filter((one) => (one.status !== "cancelled" || url.searchParams.get("showDeleted") === "true") && (!start || at(one.originalStartTime) === Date.parse(start)) && (!min || at(one.end) > min) && (!max || at(one.start) < max));
      return { body: { items: all } };
    }
    if (method === "GET") return old ? { body: bare(old) } : error(404);
    if (this.breaksAfter !== undefined && this.breaksAfter-- <= 0) return error(503);
    const json = this.note(request);
    if (this.refuses?.(id ?? String(json.id), json)) return error(400, "invalid");
    if (method === "POST") {
      if (!/^[a-v0-9]{5,1024}$/.test(String(json.id))) return error(400, "invalid");
      if (this.events.has(String(json.id))) return error(409, "duplicate");
      this.event(json as Json & { id: string });
      return this.answer(bare(this.events.get(String(json.id))!));
    }
    if (!old || (old.status === "cancelled" && json.status !== "confirmed")) return error(old ? 410 : 404, "deleted");
    if (headers["if-match"] && headers["if-match"] !== old.etag) return error(412, "conditionNotMet");
    const row = old.recurrence && !old.recurringEventId, next = method === "DELETE" ? { ...old, status: "cancelled" } : patched(old, json);
    // The other times of a row go with it, and so do those that it does not have any more, or not at that time.
    if (row && (method === "DELETE" || json.start || json.recurrence)) for (const one of this.live(old.id)) if (method === "DELETE" || this.whenRowMoves === "drop") this.events.delete(one.id);
    this.event({ ...next, id: old.id, updated: this.now().toISOString() });
    return method === "DELETE" ? { status: 204, text: "" } : this.answer(bare(this.events.get(old.id)!));
  }

  private lists(request: FakeRequest): FakeAnswer {
    const { url, method } = request, path = url.pathname.replace("/tasks/v1", ""), id = /^\/lists\/L1\/tasks(?:\/([^/]+))?$/.exec(path)?.[1];
    this.faster(id);
    const old = id === undefined ? undefined : this.tasks.get(id);
    if (!this.allowed(request, ["tasks.readonly"], "tasks")) return error(403, "insufficientPermissions");
    if (path === "/users/@me/lists") return { body: { items: [{ id: "L1", title: "My tasks" }] } };
    if (method === "GET" && id === undefined) {
      const from = Number(url.searchParams.get("pageToken") ?? 0), all = [...this.tasks.values()].filter(({ deleted }) => !deleted);
      return { body: { items: all.slice(from, from + 2), ...(all.length > from + 2 && { nextPageToken: String(from + 2) }) } };
    }
    if (method === "GET") return old ? { body: old } : error(404);
    const json = this.note(request);
    // Only the day counts, and its time is dropped.
    if (typeof json.due === "string") json.due = `${json.due.slice(0, 10)}T00:00:00.000Z`;
    if (json.status === "completed") json.completed = this.now().toISOString();
    if (method === "POST") { const made = `google-task-${++this.count}`; this.task({ ...json, id: made }); return this.answer(this.tasks.get(made)); }
    if (!old || old.deleted) return error(404);
    // It says nothing of If-Match in its documents, so this one does not look at it.
    this.task({ ...(method === "DELETE" ? { ...old, deleted: true } : patched(old, json)), id: old.id, updated: this.now().toISOString() });
    return method === "DELETE" ? { status: 204, text: "" } : this.answer(this.tasks.get(old.id));
  }

  /** The person says yes on the consent page, to all or to these scopes. */
  async allow(google: GoogleConnection, serviceId: "calendar" | "tasks", capability: "read" | "write"): Promise<string[]> {
    if (!await google.client()) await google.saveClient({ clientId: CLIENT_ID, clientSecret: CLIENT_SECRET });
    const { address, scopes } = await google.beginSignIn({ serviceId, capabilities: [capability] });
    if (address) {
      const asked = new URL(address).searchParams;
      await visitCallback(asked.get("redirect_uri")!, { state: asked.get("state")!, code: this.google.grant(asked) });
      await google.settled();
    }
    return scopes;
  }
}
