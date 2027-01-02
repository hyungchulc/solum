import http from "node:http";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { Devices } from "../adapters/devices.js";
import { OneDb } from "../db/oneDb.js";
import { beginIncognito, endIncognito } from "../incognito/session.js";
import { RecordTrash } from "../db/recordTrash.js";
import { DueReminders } from "../reminders/due.js";
import { DEFAULT_EXCLUSION_RULES } from "../security/ingestFilter.js";
import { Calendars } from "./calendars.js";
import { nextAddress, sameHouse } from "./provider.js";

const signal = new AbortController().signal, PASSWORD = "made-up-app-password", NOW = Date.UTC(2026, 2, 1, 3);
const ics = (uid: string, title: string, lines = "", start = "DTSTART:20260310T010000Z") => `BEGIN:VEVENT\r\nUID:${uid}\r\nSUMMARY:${title}\r\n${start}\r\n${lines && `${lines}\r\n`}END:VEVENT\r\n`;
const calendar = (...events: string[]) => `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//x//EN\r\nX-WR-CALNAME:Team\r\n${events.join("")}END:VCALENDAR\r\n`;

/** A CalDAV server as RFC 4791, 5397, 6578 and 6764 say, with one calendar of events and one of tasks. `/feed.ics` is a subscription. */
class FakeServer {
  display = "Work &amp; more";
  files = new Map<string, { etag: string; text: string; at: number }>();
  feed = calendar(ics("f1", "Feed"));
  asked: string[] = [];
  syncs = true;
  clock = 1;
  /** From this change on, a token is known. */
  oldest = 0;
  removed = new Map<string, number>();
  /** Says something else than the rules, or nothing. */
  answer: (key: string, body: string, res: http.ServerResponse) => boolean = () => false;
  readonly server = http.createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const path = req.url!, kind = body.match(/<\w:(sync-collection|calendar-multiget)/)?.[1] ?? req.method!, key = `${kind} ${path} ${req.headers.depth ?? ""}`.trim();
    this.asked.push(key);
    if (this.answer(key, body, res)) return;
    const send = (status: number, text = "", headers = {}) => { res.writeHead(status, headers); res.end(text); };
    if (path === "/feed.ics") {
      const etag = `"${this.feed.length}"`;
      return req.headers["if-none-match"] === etag ? send(304) : send(200, this.feed, { ETag: etag });
    }
    if (req.headers.authorization !== `Basic ${Buffer.from(`ann:${PASSWORD}`).toString("base64")}`) return send(401);
    const multi = (inner: string) => send(207, `<?xml version="1.0"?><d:multistatus xmlns:d="DAV:" xmlns:cal="urn:ietf:params:xml:ns:caldav">${inner}</d:multistatus>`);
    const one = (href: string, props: string) => `<d:response><d:href>${href}</d:href><d:propstat><d:prop>${props}</d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`;
    const gone = (href: string) => `<d:response><d:href>${href}</d:href><d:status>HTTP/1.1 404 Not Found</d:status></d:response>`;
    if (path === "/.well-known/caldav") return send(301, "", { Location: "/dav/" });
    if (path === "/dav/") return multi(one(path, "<d:current-user-principal><d:href>/p/ann/</d:href></d:current-user-principal>"));
    if (path === "/p/ann/") return multi(one(path, "<cal:calendar-home-set><d:href>/c/</d:href></cal:calendar-home-set>"));
    const type = "<d:resourcetype><d:collection/><cal:calendar/></d:resourcetype>";
    if (path === "/c/") return multi(one("/c/", "<d:resourcetype><d:collection/></d:resourcetype>") + one("/c/work/", `${type}<d:displayname>${this.display}</d:displayname><cal:supported-calendar-component-set><cal:comp name="VEVENT"/></cal:supported-calendar-component-set>`)
      + one("/c/tasks/", `${type}<d:displayname>Tasks</d:displayname><cal:supported-calendar-component-set><cal:comp name="VTODO"/></cal:supported-calendar-component-set>`));
    if (path !== "/c/work/") return send(404);
    const etags = (files: [string, { etag: string }][]) => files.map(([href, { etag }]) => one(href, `<d:getetag>${etag}</d:getetag><d:resourcetype/>`)).join("");
    if (kind === "PROPFIND") return req.headers.depth === "1" ? multi(one(path, type) + etags([...this.files]))
      : multi(one(path, this.syncs ? `<d:sync-token>t${this.clock}</d:sync-token><d:supported-report-set><d:supported-report><d:report><d:sync-collection/></d:report></d:supported-report></d:supported-report-set>` : ""));
    if (kind === "calendar-multiget") return multi([...body.matchAll(/<D:href>(.*?)<\/D:href>/g)].map(([, href]) => { const file = this.files.get(href!); return file ? one(encodeURI(decodeURI(href!)), `<d:getetag>${file.etag}</d:getetag><cal:calendar-data><![CDATA[${file.text}]]></cal:calendar-data>`) : gone(href!); }).join(""));
    const [, sort, from] = /<D:sync-token>([tp]?)(\d*)</.exec(body)!, since = Number(from || 0);
    if (sort === "t" && since < this.oldest) return send(403, `<d:error xmlns:d="DAV:"><d:valid-sync-token/></d:error>`);
    // Two at a time, so that there is always a next page.
    const news = [...[...this.files].map(([href, file]) => ({ href, at: file.at, file })), ...(since ? [...this.removed].map(([href, at]) => ({ href, at, file: undefined })) : [])].filter(({ at }) => at > since).sort((a, b) => a.at - b.at), page = news.slice(0, 2);
    multi(page.map(({ href, file }) => (file ? etags([[href, file]]) : gone(href))).join("") + (news.length > 2 ? `<d:response><d:href>${path}</d:href><d:status>HTTP/1.1 507 Insufficient Storage</d:status></d:response>` : "") + `<d:sync-token>${news.length > 2 ? `p${page.at(-1)!.at}` : `t${this.clock}`}</d:sync-token>`);
  });
  put(name: string, text: string, etag?: string) { this.clock++; this.removed.delete(`/c/work/${name}`); this.files.set(`/c/work/${name}`, { etag: etag ?? `"${this.clock}"`, text, at: this.clock }); }
  drop(name: string) { this.files.delete(`/c/work/${name}`); this.removed.set(`/c/work/${name}`, ++this.clock); }
  count(kind: string) { return this.asked.filter((key) => key.startsWith(kind)).length; }
  get url() { return `http://127.0.0.1:${(this.server.address() as { port: number }).port}`; }
}

let dir: string, db: OneDb, fake: FakeServer, calendars: Calendars, now: number;
const open = () => new Calendars(db, () => DEFAULT_EXCLUSION_RULES, { now: () => new Date(now), zone: "Asia/Seoul", lookup: async () => [] });
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "solum-calendars-"));
  now = NOW;
  db = new OneDb({ workspaceDir: dir });
  fake = new FakeServer();
  await new Promise<void>((resolve) => { fake.server.listen(0, "127.0.0.1", resolve); });
  calendars = open();
});
afterEach(async () => {
  await calendars.close();
  db.close();
  fake.server.closeAllConnections();
  await new Promise((resolve) => { fake.server.close(resolve); });
  rmSync(dir, { recursive: true, force: true });
});

const records = () => db.listRecords({ type: "event" }).sort((a, b) => (a.startAt ?? "").localeCompare(b.startAt ?? "")), titles = () => records().map(({ title }) => title).sort();
const trash = () => new RecordTrash(db).list().items.map(({ record, deletedBy }) => [record.title, deletedBy]);
async function connect() {
  const account = await calendars.add({ kind: "caldav", address: fake.url, username: "ann", password: PASSWORD }, signal);
  await calendars.choose(account.id, account.calendars[0]!.id, true);
  await calendars.sync(account.id);
  return account.id;
}
const again = async (id: string, minutes = 15) => { now += minutes * 60_000; await calendars.sync(id); return calendars.get(id)!; };

it("finds the calendars of an account, reads nothing before one is chosen, and then its events with all that they say", async () => {
  fake.put("a.ics", calendar(ics("a", "Dinner\\, late", "DTEND:20260310T030000Z\r\nLOCATION:Seoul\r\nDESCRIPTION:Bring\\nwine\r\nURL:https://example.com/a\r\nATTENDEE:mailto:bo@example.com")));
  fake.put("b c.ics".replace(" ", "%20"), calendar(ics("b", "Trip", "DTEND;VALUE=DATE:20260404", "DTSTART;VALUE=DATE:20260401")));
  const { id, calendars: found } = await calendars.add({ kind: "caldav", address: fake.url, username: "ann", password: PASSWORD }, signal);
  await calendars.sync(id);
  expect([found.map(({ name, chosen }) => [name, chosen]), records()]).toEqual([[["Work & more", false]], []]);
  await calendars.choose(id, found[0]!.id, true);
  await calendars.sync(id);
  expect(records()).toMatchObject([
    { type: "event", title: "Dinner, late", body: "Bring\nwine", startAt: "2026-03-10T01:00:00.000Z", endAt: "2026-03-10T03:00:00.000Z", provenance: "web", properties: { location: "Seoul", link: "https://example.com/a", timeZone: "UTC", calendar: "Work & more", calendarEvent: "a" } },
    { title: "Trip", startAt: "2026-04-01", endAt: "2026-04-03" },
  ]);
  // Nobody but the credentials has the password, and nobody has started anything.
  const files = ["solum.db", "solum.db-wal"].map((name) => readFileSync(join(dir, name)).toString("latin1")).join("");
  expect([files.includes(PASSWORD), readdirSync(join(dir, "credentials-calendar")).length, JSON.stringify(calendars.list()).includes(PASSWORD)]).toEqual([false, 1, false]);
  expect(fake.asked.every((key) => /^(PROPFIND|sync-collection|calendar-multiget) /.test(key))).toBe(true);
});

it.each([true, false])("keeps up with changes and deletions, with sync tokens: %s", async (syncs) => {
  fake.syncs = syncs;
  for (const name of ["a", "b", "c", "d", "e"]) fake.put(`${name}.ics`, calendar(ics(name, name)));
  const id = await connect(), first = records().find(({ title }) => title === "a");
  expect(titles()).toEqual(["a", "b", "c", "d", "e"]);
  const before = fake.count("calendar-multiget");
  await again(id);
  expect(fake.count("calendar-multiget")).toBe(before);
  fake.put("a.ics", calendar(ics("a", "a2", "LOCATION:Busan")));
  fake.drop("b.ics");
  await again(id);
  expect([titles(), db.getRecord(first!.id)!.properties.location, trash()]).toEqual([["a2", "c", "d", "e"], "Busan", [["b", "calendar"]]]);
  // It comes back as the same record.
  const old = records().map((one) => one.id);
  fake.put("b.ics", calendar(ics("b", "b again")));
  await again(id);
  expect([titles(), trash(), records().filter((one) => !old.includes(one.id)).map(({ createdAt, updatedAt }) => createdAt < updatedAt)]).toEqual([["a2", "b again", "c", "d", "e"], [], [true]]);
  // A token that the server has forgotten: everything is compared, and what is missing is gone.
  fake.drop("c.ics"); fake.oldest = fake.clock; fake.removed.clear();
  const { problem } = await again(id);
  expect([problem, titles()]).toEqual([undefined, ["a2", "b again", "d", "e"]]);
});

it("keeps what the user has changed until that field changes there, and then keeps it in the history", async () => {
  fake.put("a.ics", calendar(ics("a", "Dinner", "DESCRIPTION:old")));
  const id = await connect(), record = records()[0]!.id;
  db.updateRecord(record, { title: "My dinner", body: "my notes", tags: ["food"], properties: { ...db.getRecord(record)!.properties, mine: 1 } }, "desktop_ui");
  fake.put("a.ics", calendar(ics("a", "Dinner at 8", "DESCRIPTION:old\r\nLOCATION:Seoul")));
  await again(id);
  expect(db.getRecord(record)).toMatchObject({ title: "Dinner at 8", body: "my notes", tags: ["food"], properties: { mine: 1, location: "Seoul" } });
  expect(new RecordTrash(db).history(record)[0]).toMatchObject({ actor: "calendar", before: { title: "My dinner" } });
  // What the user deletes here stays deleted, and the server never hears of it.
  new RecordTrash(db).put(record, "desktop_ui");
  fake.put("a.ics", calendar(ics("a", "Dinner at 9")));
  await again(id);
  fake.drop("a.ics");
  await again(id);
  expect([records(), trash()]).toEqual([[], [["Dinner at 8", "desktop_ui"]]]);
  fake.put("a.ics", calendar(ics("a", "Dinner at 10")));
  await again(id);
  expect(records()).toEqual([]);
});

it("has a repeating event only for a window, moves that window on, and does not count on ETags", async () => {
  const series = (time: string, more = "") => ics("s", "Standup", `RRULE:FREQ=DAILY${more}`, `DTSTART;TZID=Asia/Seoul:20260201T${time}`);
  fake.put("s.ics", calendar(series("090000")), '"same"');
  const id = await connect(), first = records().map((one) => one.id);
  expect([first.length, records().at(-1)!.startAt]).toEqual([209, "2026-08-28T00:00:00.000Z"]);
  await again(id, 8 * 24 * 60);
  expect([records().length, records().at(-1)!.startAt, records().slice(0, 209).map((one) => one.id)]).toEqual([217, "2026-09-05T00:00:00.000Z", first]);
  // Another time, with one day out and one moved, and the server says that nothing has changed. The records stay the same ones.
  fake.files.set("/c/work/s.ics", { etag: '"same"', at: 1, text: calendar(series("100000", "\r\nEXDATE;TZID=Asia/Seoul:20260320T100000"), ics("s", "Standup, long", "RECURRENCE-ID;TZID=Asia/Seoul:20260321T100000", "DTSTART;TZID=Asia/Seoul:20260321T150000")) });
  await again(id);
  expect(records()[0]!.startAt).toBe("2026-02-01T00:00:00.000Z");
  await again(id, 8 * 24 * 60);
  const moved = records().find(({ title }) => title === "Standup, long")!;
  expect([records()[0]!.startAt, records()[0]!.id, moved.startAt, first.includes(moved.id), trash()]).toEqual(["2026-02-01T01:00:00.000Z", first[0], "2026-03-21T06:00:00.000Z", true, [["Standup", "calendar"]]]);
});

it("goes on taking events of a busy calendar after years, when 10,000 of them are long over", async () => {
  fake.put("a.ics", calendar(ics("a", "Today")));
  const id = await connect(), of = calendars.get(id)!.calendars[0]!.id;
  const note = db.sqlite.prepare("INSERT INTO calendar_events (calendar_id, uid, day, href, record_id, starts, seen) VALUES (?, ?, '', '/c/work/old.ics', ?, ?, '{}')");
  const fill = (name: string, starts: number) => db.transaction(() => { for (let i = 0; i < 10_000; i++) note.run(of, name + i, name + i, starts); });
  fill("old", now - 200 * 86_400_000);
  fake.put("b.ics", calendar(ics("b", "New")));
  expect([(await again(id)).calendars[0]!.unread, titles()]).toEqual([0, ["New", "Today"]]);
  // So many of now are still more than a calendar brings, and that is said.
  fill("more", now);
  fake.put("c.ics", calendar(ics("c", "One too many")));
  expect([(await again(id)).calendars[0]!.unreadNames, titles()]).toEqual([[{ title: "One too many", date: "2026-03-10" }], ["New", "Today"]]);
});

it("keeps the record of an event that begins to repeat", async () => {
  fake.put("a.ics", calendar(ics("a", "Lesson")));
  const id = await connect(), record = records()[0]!.id;
  fake.put("a.ics", calendar(ics("a", "Lesson", "RRULE:FREQ=WEEKLY;COUNT=3")));
  await again(id);
  expect([records().map(({ startAt }) => startAt!.slice(0, 10)), records()[0]!.id, trash()]).toEqual([["2026-03-10", "2026-03-17", "2026-03-24"], record, []]);
});

it("gives a paired device each time of a repeating event in the next two weeks, as the app has it, and nothing but title and time", async () => {
  fake.put("a.ics", calendar(ics("a", "Lesson", "RRULE:FREQ=WEEKLY\r\nEXDATE;TZID=America/New_York:20260309T090000\r\nLOCATION:Private place\r\nDESCRIPTION:Private text\r\nATTENDEE:mailto:bo@example.com", "DTSTART;TZID=America/New_York:20260302T090000\r\nDURATION:PT1H")));
  fake.put("b.ics", calendar(ics("b", "Trip", "DTEND;VALUE=DATE:20260404", "DTSTART;VALUE=DATE:20260301")));
  await connect();
  // The clocks change there in between.
  const { items } = new Devices(db, () => NOW + 24 * 3_600_000 * 7).ahead({ id: "d1", name: "Phone" });
  expect(items.map(({ id, ...item }) => [records().some((one) => one.id === id), item])).toEqual([
    [true, { type: "event", title: "Trip", allDay: true, startAt: "2026-03-01", endAt: "2026-04-03", done: false }],
    [true, { type: "event", title: "Lesson", allDay: false, startAt: "2026-03-16T13:00:00.000Z", endAt: "2026-03-16T14:00:00.000Z", timeZone: "America/New_York", done: false }]]);
});

it("leaves alone what it cannot read, and says so", async () => {
  fake.put("a.ics", calendar(ics("a", "Fine")));
  fake.put("b.ics", calendar(ics("b", "Zone")));
  const id = await connect();
  fake.put("a.ics", "BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:a");
  fake.put("b.ics", calendar(ics("b", "Zone 2", "", "DTSTART;TZID=My own zone:20260310T010000")));
  fake.put("c.ics", calendar(ics("c", "New"), ics("d", "No date", "", "DTSTART:20260230T010000Z")));
  const { problem, calendars: [one] } = await again(id);
  expect([problem, titles(), one!.unread, trash()]).toEqual([undefined, ["Fine", "New", "Zone"], 3, []]);
  // Named by the server and then not given. It is asked for once more the next time, without a token that is news again.
  fake.put("e.ics", calendar(ics("e", "Late")));
  fake.answer = (key, _, res) => key.startsWith("calendar-multiget") && !!res.writeHead(207).end('<multistatus xmlns="DAV:"/>');
  expect((await again(id)).calendars[0]!.unread).toBe(4);
  fake.answer = () => false;
  expect([(await again(id)).calendars[0]!.unread, titles().includes("Late")]).toEqual([3, true]);
});

it("applies the exclusion rules: none of an event by its title, and only the notes when it is in them", async () => {
  fake.put("a.ics", calendar(ics("a", "Your one-time code", "DESCRIPTION:123")));
  fake.put("b.ics", calendar(ics("b", "Call", "DESCRIPTION:Passcode: 991")));
  const id = await connect();
  expect([records().map(({ title, body }) => [title, body]), calendars.get(id)!.calendars[0]!.withheld]).toEqual([[["Call", ""]], 2]);
});

it("changes nothing when a server fails, waits longer each time, and does not knock again with a password that is wrong", async () => {
  for (const name of ["a", "b"]) fake.put(`${name}.ics`, calendar(ics(name, name)));
  const id = await connect(), waits = async () => { const { nextAt, problem } = await again(id); return [Math.round((Date.parse(nextAt ?? "") - now) / 60_000), problem?.error]; };
  fake.answer = (_key, _body, res) => !!res.writeHead(503, { "Retry-After": "1800" }).end();
  fake.put("a.ics", calendar(ics("a", "a2")));
  const host = new URL(fake.url).host;
  expect([await waits(), await waits()]).toEqual([[30, `${host} answered with the error 503.`], [30, `${host} answered with the error 503.`]]);
  // Cut off, no XML, and a list that has not even the calendar in it: nothing of it counts.
  fake.syncs = false;
  fake.answer = (key, _, res) => { if (!key.endsWith("1")) return false; res.writeHead(207, { "Content-Length": "500" }); res.write("<a>"); setTimeout(() => res.destroy(), 5); return true; };
  expect(await waits()).toEqual([20, `Could not reach ${host}.`]);
  for (const body of ["<html>Sign in</html>", '<multistatus xmlns="DAV:"/>', '<!DOCTYPE x><multistatus xmlns="DAV:"/>']) {
    fake.answer = (key, _, res) => key.endsWith("1") && !!res.writeHead(207).end(body);
    expect((await waits())[1]).toContain("damaged");
  }
  expect([titles(), trash()]).toEqual([["a", "b"], []]);
  fake.answer = (_key, _body, res) => !!res.writeHead(401).end();
  expect(await again(id)).toMatchObject({ problem: { signIn: true } });
  const { length } = fake.asked;
  now += 30 * 86_400_000;
  await calendars.runDue();
  expect([calendars.get(id)!.nextAt, fake.asked.length]).toEqual([undefined, length]);
  fake.answer = () => false;
  await calendars.renew(id, { password: PASSWORD }, signal);
  await calendars.sync(id);
  expect([calendars.get(id)!.problem, titles(), readdirSync(join(dir, "credentials-calendar")).length]).toEqual([undefined, ["a2", "b"], 1]);
});

it("reads on when the clock was a year ahead for a while", async () => {
  fake.put("a.ics", calendar(ics("a", "a")));
  const id = await connect(), right = now;
  now += 365 * 86_400_000;
  await calendars.sync(id);
  now = right + 60_000;
  fake.put("b.ics", calendar(ics("b", "b")));
  await calendars.runDue();
  expect([titles(), Date.parse(calendars.get(id)!.nextAt!) - now]).toEqual([["a", "b"], 15 * 60_000]);
  // A server that asks for a whole day has it.
  fake.answer = (_key, _body, res) => !!res.writeHead(503, { "Retry-After": "86400" }).end();
  await again(id); fake.asked = [];
  await calendars.runDue();
  expect(fake.asked).toEqual([]);
});

it("reads nothing by itself while Solum is incognito, and catches up afterwards", async () => {
  for (let index = 0; index < 120; index++) fake.put(`${index}.ics`, calendar(ics(`u${index}`, `n${index}`)));
  const account = await calendars.add({ kind: "caldav", address: fake.url, username: "ann", password: PASSWORD }, signal);
  // The session begins while the second part is on its way.
  fake.answer = (key) => { if (!key.startsWith("calendar-multiget") || fake.count("calendar-multiget") < 2) return false; beginIncognito(db, true); void calendars.rest(); return true; };
  await calendars.choose(account.id, account.calendars[0]!.id, true);
  await expect.poll(() => fake.count("calendar-multiget") === 2 && !calendars.list()[0]!.running).toBe(true);
  expect([records().length, calendars.list()[0]!.problem]).toEqual([50, undefined]);
  fake.answer = () => false; fake.asked = []; now += 86_400_000;
  await calendars.runDue();
  expect([records().length, fake.asked]).toEqual([50, []]);
  endIncognito(db);
  await calendars.runDue();
  expect(records()).toHaveLength(120);
  // What the user asks for by hand is theirs, also in a session.
  beginIncognito(db, true); fake.put("new.ics", calendar(ics("new", "new")));
  await calendars.sync(account.id);
  expect(titles()).toContain("new");
});

it("goes on where it stopped, and ends at once when it is switched off", async () => {
  for (let index = 0; index < 120; index++) fake.put(`${index}.ics`, calendar(ics(`u${index}`, `n${index}`)));
  const account = await calendars.add({ kind: "caldav", address: fake.url, username: "ann", password: PASSWORD }, signal);
  // solumd stops while the second part is on its way.
  fake.answer = (key) => { if (!key.startsWith("calendar-multiget") || fake.count("calendar-multiget") < 2) return false; void calendars.close(); return true; };
  await calendars.choose(account.id, account.calendars[0]!.id, true);
  await calendars.sync(account.id);
  await expect.poll(() => calendars.list()[0]!.running).toBe(false);
  expect([records().length, calendars.list()[0]!.problem]).toEqual([50, undefined]);
  db.close();
  db = new OneDb({ workspaceDir: dir });
  calendars = open();
  fake.answer = () => false; fake.asked = [];
  await calendars.runDue();
  expect([records().length, new Set(titles()).size, fake.count("calendar-multiget")]).toEqual([120, 120, 2]);
  fake.put("new.ics", calendar(ics("new", "new")));
  let off: Promise<unknown> | undefined;
  fake.answer = (key) => { if (key.startsWith("calendar-multiget")) off = calendars.setEnabled(account.id, false); return false; };
  await again(account.id);
  await off;
  expect([records().length, calendars.list()[0]!.enabled]).toEqual([120, false]);
});

it("subscribes to an address, which only the file with the secrets has, and leaves what a feed drops because it is over", async () => {
  fake.feed = calendar(ics("p", "Past", "", "DTSTART:20260220T010000Z"), ics("n", "Next"), ics("o", "Other").replace("UID:o\r\n", ""));
  const { id, name } = await calendars.add({ kind: "ics", address: `${fake.url}/feed.ics?`, name: " " }, signal);
  await calendars.sync(id);
  expect([name, titles()]).toEqual(["Team", ["Next", "Other", "Past"]]);
  expect(readFileSync(join(dir, "solum.db-wal")).includes("feed.ics")).toBe(false);
  await expect(calendars.add({ kind: "ics", address: `${fake.url}/feed.ics?` }, signal)).rejects.toThrow("connected already");
  await again(id);
  fake.feed = calendar();
  await again(id);
  expect([titles(), trash().map(([title]) => title).sort()]).toEqual([["Past"], ["Next", "Other"]]);
  fake.feed = "<html>Sign in</html>";
  expect([(await again(id)).problem?.error, titles()]).toEqual(["What is at this address is not a calendar that Solum can read.", ["Past"]]);
});

it("connects a calendar of many years, with 20,000 events and 30 MB, of which 200 count", async () => {
  const words = `DESCRIPTION:${"Please read the plan before you come. ".repeat(40)}`, many = Array.from({ length: 20_000 }, (_, index) => {
    const start = new Date(index % 100 === 50 ? NOW + index * 60_000 : Date.UTC(2010, 0, 1) + index * 6 * 3_600_000).toISOString().replace(/[-:]|\.\d+/g, "");
    return ics(`u${index}`, `n${index}`, words, `DTSTART:${start}`);
  });
  fake.feed = calendar(...many, ics("row", "Every week", "", "DTSTART;TZID=Asia/Seoul:20150105T090000\r\nRRULE:FREQ=WEEKLY;COUNT=2000"), ics("row", "Moved", "RECURRENCE-ID;TZID=Asia/Seoul:20260302T090000", "DTSTART;TZID=Asia/Seoul:20260303T090000"));
  expect(fake.feed.length).toBeGreaterThan(30 * 1024 * 1024);
  const before = Date.now(), { id } = await calendars.add({ kind: "ics", address: `${fake.url}/feed.ics` }, signal);
  await calendars.sync(id);
  expect(Date.now() - before).toBeLessThan(20_000);
  const { problem, calendars: [one] } = calendars.get(id)!;
  expect([problem, one!.unread, records().filter(({ title }) => /^n\d+$/.test(title)).length, records().filter(({ title }) => title === "Moved").map(({ startAt }) => startAt)]).toEqual([undefined, 0, 200, ["2026-03-03T00:00:00.000Z"]]);
  expect(records().filter(({ title, startAt }) => title === "Every week" && startAt! >= "2026-02-20" && startAt! < "2026-03-20").map(({ startAt }) => startAt!.slice(0, 10))).toEqual(["2026-02-23", "2026-03-09", "2026-03-16"]);
});

it("reads the others of a feed when some are damaged, and names those, but none that the exclusion rules keep out", async () => {
  fake.feed = calendar(ics("a", "Fine"), ics("b", "Lesson"));
  const { id } = await calendars.add({ kind: "ics", address: `${fake.url}/feed.ics` }, signal);
  await calendars.sync(id);
  expect(calendars.get(id)!.calendars[0]).toMatchObject({ unread: 0, unreadNames: [] });
  fake.feed = calendar(ics("a", "Fine now"), ics("b", "Lesson", "a line without what it takes"), ics("c", "Your one-time code", "DTEND:x"), ics("d", "Odd zone", "", "DTSTART;TZID=My own zone:20260311T010000"), ...Array.from({ length: 6 }, (_, index) => ics(`x${index}`, `Broken ${index}`, "", "DTSTART:never")));
  const { problem, calendars: [one] } = await again(id);
  // What could not be read is not deleted.
  expect([problem, titles(), trash(), one!.unread]).toEqual([undefined, ["Fine now", "Lesson"], [], 9]);
  expect(one!.unreadNames).toEqual([{ title: "Lesson", date: "2026-03-10" }, { date: "2026-03-10" }, { title: "Broken 0" }, { title: "Broken 1" }, { title: "Broken 2" }]);
  fake.feed = calendar(ics("a", "Fine now"));
  expect([(await again(id)).calendars[0]!.unreadNames, titles()]).toEqual([[], ["Fine now"]]);
});

it("says what is wrong with a feed, each in words of its own, and keeps what was read before", async () => {
  fake.feed = calendar(ics("a", "Stays"));
  const { id } = await calendars.add({ kind: "ics", address: `${fake.url}/feed.ics` }, signal);
  await calendars.sync(id);
  const said = async () => { const { problem, lastOk } = await again(id, 400); return [problem?.errorText, lastOk !== undefined, titles()]; }, kept = [true, ["Stays"]];
  fake.feed = calendar(...Array.from({ length: 5001 }, (_, index) => ics(`u${index}`, "Many")));
  expect(await said()).toEqual([{ key: "This calendar has more than {count} events that repeat, are still to come, or were in the last three months. Solum cannot take in so many.", params: { count: 5000 } }, ...kept]);
  fake.feed = calendar(ics("a", "Changed"), ics("b", "New")).slice(0, -30);
  expect(await said()).toEqual([{ key: "The file of this calendar stops in the middle, so Solum has not used it." }, ...kept]);
  fake.answer = (_key, _body, res) => !!res.writeHead(200, { "Content-Length": String(101 * 1024 * 1024) }).write("BEGIN:VCALENDAR\r\n");
  expect(await said()).toEqual([{ key: "The file of this calendar is larger than {size} MB. Solum does not read more.", params: { size: 100 } }, ...kept]);
  fake.answer = (_key, _body, res) => !!res.end("<html>\n<form>Sign in</form>");
  expect(await said()).toEqual([{ key: "What is at this address is not a calendar that Solum can read." }, ...kept]);
  fake.answer = () => false;
  fake.feed = calendar(ics("a", "Stays"));
  expect(await said()).toEqual([undefined, ...kept]);
});

it("goes on with a workspace of an earlier version, which has no names of events that could not be read", async () => {
  db.sqlite.exec("ALTER TABLE calendar_files DROP COLUMN unread_names");
  calendars = open();
  fake.put("a.ics", calendar(ics("a", "Fine"), ics("d", "No date", "", "DTSTART:20260230T010000Z")));
  expect(calendars.get(await connect())!.calendars[0]).toMatchObject({ unread: 1, unreadNames: [{ title: "No date" }] });
});

const listen = async (display: string) => { const one = new FakeServer(); one.display = display; await new Promise<void>((resolve) => { one.server.listen(0, "127.0.0.1", resolve); }); return one; };
const stop = async (one: FakeServer) => { one.server.closeAllConnections(); await new Promise((resolve) => { one.server.close(resolve); }); };

it("keeps one appointment that two calendars have as one record named after both, while either calendar still has it", async () => {
  const home = await listen("Home");
  try {
    fake.put("a.ics", calendar(ics("shared", "Dentist")));
    home.put("x.ics", calendar(ics("shared", "Dentist")));
    const work = await connect();
    const atHome = await calendars.add({ kind: "caldav", address: home.url, username: "ann", password: PASSWORD }, signal);
    await calendars.choose(atHome.id, atHome.calendars[0]!.id, true);
    await calendars.sync(atHome.id);
    const [one] = records();
    expect(records()).toMatchObject([{ id: one!.id, title: "Dentist", properties: { calendar: "Home, Work & more", calendarEvent: "shared" } }]);
    // Both read again: still one record, and it does not flip between the two names.
    await again(atHome.id); await again(work);
    expect(records().map(({ id, properties }) => [id, properties.calendar])).toEqual([[one!.id, "Home, Work & more"]]);
    // Gone from one calendar, it stays under the name of the one that still has it.
    fake.drop("a.ics");
    await again(work);
    expect([records().map(({ id, properties }) => [id, properties.calendar]), trash()]).toEqual([[[one!.id, "Home"]], []]);
    // Gone from both, it goes to the trash, and comes back as the same record when a calendar has it again.
    home.drop("x.ics");
    await again(atHome.id);
    expect([records(), trash()]).toEqual([[], [["Dentist", "calendar"]]]);
    home.put("x.ics", calendar(ics("shared", "Dentist")));
    await again(atHome.id);
    expect(records().map(({ id, properties }) => [id, properties.calendar])).toEqual([[one!.id, "Home"]]);
    expect(trash()).toEqual([]);
  } finally { await stop(home); }
});

it("keeps appointments of different UIDs apart, though they have the same title and time in two calendars", async () => {
  const home = await listen("Home");
  try {
    fake.put("a.ics", calendar(ics("one", "Call")));
    home.put("b.ics", calendar(ics("two", "Call")));
    await connect();
    const atHome = await calendars.add({ kind: "caldav", address: home.url, username: "ann", password: PASSWORD }, signal);
    await calendars.choose(atHome.id, atHome.calendars[0]!.id, true);
    await calendars.sync(atHome.id);
    expect(records().map(({ title, properties }) => [title, properties.calendar, properties.calendarEvent]).sort()).toEqual([["Call", "Home", "two"], ["Call", "Work & more", "one"]]);
  } finally { await stop(home); }
});

it("keeps each time of a repeating appointment that two calendars have as one record, and only trashes a time that neither has", async () => {
  const home = await listen("Home");
  try {
    const series = (more = "") => ics("s", "Standup", `RRULE:FREQ=WEEKLY;COUNT=3${more}`, "DTSTART;TZID=Asia/Seoul:20260302T090000");
    fake.put("s.ics", calendar(series()));
    home.put("s.ics", calendar(series()));
    const work = await connect();
    const atHome = await calendars.add({ kind: "caldav", address: home.url, username: "ann", password: PASSWORD }, signal);
    await calendars.choose(atHome.id, atHome.calendars[0]!.id, true);
    await calendars.sync(atHome.id);
    const ids = records().map((one) => one.id), days = records().map(({ startAt }) => startAt!.slice(0, 10));
    expect([days, records().map(({ properties }) => properties.calendar)]).toEqual([["2026-03-02", "2026-03-09", "2026-03-16"], ["Home, Work & more", "Home, Work & more", "Home, Work & more"]]);
    // One time is taken out of the first calendar: the other calendar still has it, so that time stays.
    fake.put("s.ics", calendar(series("\r\nEXDATE;TZID=Asia/Seoul:20260309T090000")));
    await again(work);
    expect(records().map(({ id, startAt, properties }) => [id, startAt!.slice(0, 10), properties.calendar])).toEqual([[ids[0], "2026-03-02", "Home, Work & more"], [ids[1], "2026-03-09", "Home"], [ids[2], "2026-03-16", "Home, Work & more"]]);
    // The second calendar loses the whole row: the time neither has goes to the trash; the other two stay.
    home.drop("s.ics");
    await again(atHome.id);
    expect([records().map(({ id, properties }) => [id, properties.calendar]), trash()]).toEqual([[[ids[0], "Work & more"], [ids[2], "Work & more"]], [["Standup", "calendar"]]]);
  } finally { await stop(home); }
});

it("keeps a record another calendar still has when an account is removed, and names only that calendar", async () => {
  const home = await listen("Home");
  try {
    fake.put("a.ics", calendar(ics("shared", "Dentist")));
    home.put("x.ics", calendar(ics("shared", "Dentist")));
    const work = await connect();
    const atHome = await calendars.add({ kind: "caldav", address: home.url, username: "ann", password: PASSWORD }, signal);
    await calendars.choose(atHome.id, atHome.calendars[0]!.id, true);
    await calendars.sync(atHome.id);
    const [one] = records();
    await calendars.remove(work, false);
    expect([records().map(({ id, properties }) => [id, properties.calendar]), trash()]).toEqual([[[one!.id, "Home"]], []]);
    await calendars.remove(atHome.id, false);
    expect([records(), trash()]).toEqual([[], [["Dentist", "desktop_ui"]]]);
  } finally { await stop(home); }
});

it("keeps the records of a calendar that is removed or puts them into the trash, and knows kept ones when it comes again", async () => {
  fake.put("a.ics", calendar(ics("a", "One")));
  await calendars.remove(await connect(), true);
  expect([calendars.list(), titles(), readdirSync(join(dir, "credentials-calendar"))]).toEqual([[], ["One"], []]);
  const record = records()[0]!.id;
  fake.put("a.ics", calendar(ics("a", "One, later")));
  const id = await connect();
  expect(records().map((one) => [one.id, one.title])).toEqual([[record, "One, later"]]);
  await calendars.remove(id, false);
  expect([records(), trash()]).toEqual([[], [["One, later", "desktop_ui"]]]);
});

it("tells of a calendar's events only when the user says so, and never of one that they have declined", async () => {
  const at = (minutes: number) => `DTSTART:${new Date(now + minutes * 60_000).toISOString().replace(/[-:]|\.\d+/g, "")}`, told = () => new DueReminders(db).look(new Date(now)).notices.flatMap(({ records: found }) => found.map(({ title }) => title)).sort();
  // The names of a server and of a guest are the same without regard to large letters.
  const guest = (state: string) => `ATTENDEE;PARTSTAT=${state}:MAILTO:Ann`;
  fake.put("a.ics", calendar(ics("a", "Team", guest("ACCEPTED"), at(600)))); fake.put("b.ics", calendar(ics("b", "Not me", guest("DECLINED"), at(600)))); fake.put("c.ics", calendar(ics("c", "Off", "STATUS:CANCELLED", at(600))));
  const id = await connect(), place = calendars.get(id)!.calendars[0]!;
  expect([place.tells, records().map(({ title, properties }) => [title, properties.answer]).sort()]).toEqual([false, [["Not me", "declined"], ["Team", undefined]]]);
  expect(calendars.changeTells(id, "none", true)).toBe(null);
  expect(told()).toEqual([]);
  now += 60_000;
  expect(calendars.changeTells(id, place.id, true)!.calendars[0]!.tells).toBe(true);
  // The records were written by the clock of this computer, so this only looks at what is told, not at when.
  db.sqlite.prepare("UPDATE records SET created_at = ?").run(new Date(NOW).toISOString()); db.sqlite.prepare("UPDATE record_changes SET at = ?").run(new Date(NOW).toISOString());
  now += 590 * 60_000;
  expect(told()).toEqual(["Team"]);
  // A calendar that is not read any more is not told, and does not begin again by itself.
  await calendars.choose(id, place.id, false);
  expect([calendars.get(id)!.calendars[0]!.tells, calendars.changeTells(id, place.id, true)]).toEqual([false, null]);
  await calendars.choose(id, place.id, true);
  expect(calendars.changeTells(id, place.id, true)!.calendars[0]!.tells).toBe(true);
  await calendars.remove(id, true);
  expect(db.sqlite.prepare("SELECT id FROM due_sources").all()).toEqual([{ id: "solum" }]);
});

it("asks for the password again when it is not on this computer", async () => {
  const id = await connect();
  for (const name of readdirSync(join(dir, "credentials-calendar"))) rmSync(join(dir, "credentials-calendar", name));
  expect((await again(id)).problem).toMatchObject({ signIn: true, error: expect.stringContaining("Enter it again") });
});

it("sends the password only where the user has sent it", async () => {
  const add = (address: string, lookup = async () => [] as { name: string; port: number; priority: number }[]) => new Calendars(db, () => DEFAULT_EXCLUSION_RULES, { lookup }).add({ kind: "caldav", address, username: "ann", password: PASSWORD }, signal);
  let heard = 0;
  const other = http.createServer((_, res) => { heard++; res.end(); });
  await new Promise<void>((resolve) => { other.listen(0, "127.0.0.1", resolve); });
  const there = `http://127.0.0.1:${(other.address() as { port: number }).port}`;
  try {
    fake.answer = (_key, _body, res) => !!res.writeHead(307, { Location: `${there}/dav/` }).end();
    await expect(add(fake.url)).rejects.toThrow("Your password goes only to an address that you wrote");
    // The same for a place that is named in an answer.
    fake.answer = (key, _, res) => key.includes("/dav/") && !!res.writeHead(207).end(`<multistatus xmlns="DAV:"><response><href>/dav/</href><propstat><prop><current-user-principal><href>${there}/p/</href></current-user-principal></prop><status>HTTP/1.1 200 OK</status></propstat></response></multistatus>`);
    await expect(add(fake.url)).rejects.toThrow("Your password goes only to an address that you wrote");
    // An entry in the DNS that leads out of the domain. Nothing is there under this name, so nobody is asked.
    await expect(add("ann@calendar.invalid", async () => [{ name: "evil.example", port: 443, priority: 1 }])).rejects.toThrow("sends Solum on to evil.example");
    expect(heard).toBe(0);
  } finally { other.close(); }
  const at = (text: string) => new URL(text);
  expect([sameHouse(at("https://caldav.icloud.com"), at("https://p34-caldav.icloud.com:443/1/")), sameHouse(at("https://caldav.icloud.com"), at("https://icloud.com.evil.example")), sameHouse(at("https://a.example"), at("https://b.a.example")), sameHouse(at("https://a.example"), at("http://a.example"))]).toEqual([true, false, false, false]);
  expect(() => nextAddress("https://127.0.0.1/x.ics", at("https://a.example/x.ics"), at("https://a.example/x.ics"), false)).toThrow("private network");
  for (const address of ["http://example.com/a.ics", "https://ann:pw@example.com/a.ics", "file:///etc/passwd", ""]) await expect(calendars.add({ kind: "ics", address }, signal)).rejects.toThrow(TypeError);
  expect(calendars.list()).toEqual([]);
});
