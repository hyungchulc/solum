import http from "node:http";
import type { AddressInfo } from "node:net";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { afterEach, describe, expect, it } from "vitest";
import { ContentLines, FEED_LIMITS, FeedReader, IcsFeed } from "./feed.js";
import { parseIcs } from "./ics.js";
import { ask } from "./provider.js";
import { isOver, occurrencesOf } from "./recurrence.js";

const DAY = 86_400_000, NOW = Date.UTC(2026, 2, 1, 3), FROM = NOW - 90 * DAY, WINDOW = { from: FROM, to: NOW + 180 * DAY };
const event = (uid: string, ...lines: string[]) => ["BEGIN:VEVENT", `UID:${uid}`, `SUMMARY:${uid}`, ...lines, "END:VEVENT"];
const calendar = (...events: string[][]) => ["BEGIN:VCALENDAR", "VERSION:2.0", "X-WR-CALNAME:Team", ...events.flat(), "END:VCALENDAR", ""].join("\r\n");
const read = (text: string | Uint8Array, size = 1000, limits = FEED_LIMITS) => {
  const bytes = Buffer.from(text), reader = new FeedReader(FROM, limits);
  for (let at = 0; at < bytes.length; at += size) reader.write(bytes.subarray(at, at + size));
  return reader.end();
};
const SOON = "DTSTART:20260310T010000Z", uids = (feed: { events: { uid?: string }[] }) => feed.events.map(({ uid }) => uid);
/** The days of a row, as they come out of what was kept of it. */
const days = (text: string, uid = "row") => occurrencesOf(read(text).events.filter((one) => one.uid === uid), WINDOW, "Asia/Seoul").found.map(({ startAt, event: { summary } }) => `${startAt} ${summary}`).sort();

describe("lines that come in pieces", () => {
  it("are the same wherever the pieces end, with every kind of line end, and with letters of many bytes", () => {
    const text = calendar(event("a", "DTSTART;TZID=Asia/", " Seoul:20260310T100000", "DESCRIPTION:회의 준비 — 첫 줄\\n두 번", "\t째 줄 🗓️ 그리고 \t빈칸 ", "  끝", "LOCATION:서울"), event("b", SOON));
    const whole = parseIcs(text).events;
    expect(whole[0]).toMatchObject({ description: "회의 준비 — 첫 줄\n두 번째 줄 🗓️ 그리고 \t빈칸  끝", location: "서울", start: { timeZone: "Asia/Seoul" } });
    for (const form of [text, text.replaceAll("\r\n", "\n"), text.replaceAll("\r\n", "\r"), `\ufeff${text}`]) for (const size of [1, 2, 3, 7, 64, 100_000]) expect(read(form, size)).toEqual({ name: "Team", events: whole, skippedEvents: 0, skipped: [] });
  });

  it("hold no more of one line than they may", () => {
    const lines: [number, boolean][] = [], reader = new ContentLines(10, (line, cut) => lines.push([line.length, cut]));
    for (let index = 0; index < 1000; index++) reader.write("x".repeat(100));
    reader.write("\n "); reader.write("more\nshort\n0123456789\n");
    reader.end();
    expect(lines).toEqual([[10, true], [5, false], [10, false]]);
  });
});

describe("what is over", () => {
  it("is passed over and does not count, also when there is much more of it than may be kept", () => {
    const old = Array.from({ length: 200 }, (_, index) => event(`old${index}`, `DTSTART:20${String(10 + (index % 15))}0310T010000Z`)), limits = { ...FEED_LIMITS, events: 3 };
    const feed = read(calendar(...old, event("a", SOON), event("far", "DTSTART:20310101T000000Z"), event("gone", "DTSTART:20150105T010000Z", "RRULE:FREQ=WEEKLY;UNTIL=20160105T010000Z"), event("counted", "DTSTART:20150105T010000Z", "RRULE:FREQ=WEEKLY;COUNT=20")), 1000, limits);
    expect([uids(feed), feed.skippedEvents]).toEqual([["a", "far"], 0]);
    expect(() => read(calendar(...["a", "b", "c", "d"].map((uid) => event(uid, SOON))), 1000, limits)).toThrow("This calendar has more than 3 events that repeat, are still to come, or were in the last three months.");
    expect(() => read(calendar(event("a", SOON, `DESCRIPTION:${"x".repeat(600)}`), event("b", SOON, `DESCRIPTION:${"x".repeat(600)}`)), 1000, { ...FEED_LIMITS, letters: 1000 })).toThrow("have more text than Solum can take in");
  });

  it("is said only of an event that can have nothing in the window", () => {
    const over = (...lines: string[]) => isOver(parseIcs(calendar(event("x", ...lines))).events[0]!, FROM);
    // From 1 December 2025 on, with a day to spare for zones.
    expect([over("DTSTART:20251128T010000Z"), over("DTSTART:20251130T230000Z"), over("DTSTART:20251101T010000Z", "DTEND:20260101T010000Z"), over("DTSTART:20251101T010000Z", "DURATION:P60D"), over("DTSTART;VALUE=DATE:20251128")]).toEqual([true, false, false, false, true]);
    const row = (rule: string, start = "20150131T010000Z") => over(`DTSTART:${start}`, `RRULE:${rule}`);
    expect(["FREQ=YEARLY", "FREQ=DAILY;UNTIL=20260101", "FREQ=WEEKLY;COUNT=600", "FREQ=MONTHLY;BYMONTHDAY=31;COUNT=80", "FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=29;COUNT=4", "FREQ=HOURLY", "FREQ=YEARLY;INTERVAL=4;COUNT=4"].map((rule) => row(rule))).toEqual(Array(7).fill(false));
    expect(["FREQ=DAILY;UNTIL=20200101", "FREQ=WEEKLY;COUNT=60", "FREQ=HOURLY;UNTIL=20160101T000000Z", "FREQ=MONTHLY;COUNT=5"].map((rule) => row(rule))).toEqual(Array(4).fill(true));
    const old = "DTSTART:20150105T010000Z";
    expect([over(old, "RDATE:20160105T010000Z"), over(old, "RDATE:20160105T010000Z,20260310T010000Z"), over(old, "RDATE;VALUE=PERIOD:20160105T010000Z/PT1H"), over(old, "RRULE:FREQ=WEEKLY;UNTIL=20160101", "RDATE:20260310T010000Z")]).toEqual([true, false, false, false]);
    expect([over(old, "RECURRENCE-ID:20150105T000000Z"), over(old, "RECURRENCE-ID:20260310T010000Z"), over(old, "RECURRENCE-ID;RANGE=THISANDFUTURE:20150105T000000Z")]).toEqual([true, false, false]);
  });

  it("never leaves out a day that is in the window, whatever the rule", () => {
    // A made-up row of numbers, the same each time.
    let seed = 7;
    const pick = <T>(list: readonly T[]) => { seed = (seed * 1103515245 + 12345) % 2147483648; return list[Math.floor((seed / 2147483648) * list.length)]!; };
    let over = 0;
    for (let index = 0; index < 1500; index++) {
      const freq = pick(["DAILY", "WEEKLY", "MONTHLY", "YEARLY"]), end = pick(["", `;COUNT=${pick([1, 2, 5, 12, 40, 130, 600])}`, `;UNTIL=20${pick([16, 20, 25, 26])}${pick(["0101", "1130", "1201T000000Z"])}`]);
      const by = pick(["", "", freq === "WEEKLY" ? ";BYDAY=MO,FR" : freq === "DAILY" ? ";BYMONTH=2" : freq === "MONTHLY" ? pick([";BYDAY=5MO", ";BYMONTHDAY=31", ";BYDAY=-1FR"]) : pick([";BYMONTH=2;BYMONTHDAY=29", ";BYDAY=53MO"])]);
      const lines = [`DTSTART;TZID=${pick(["Asia/Seoul", "Pacific/Kiritimati", "Pacific/Pago_Pago"])}:20${pick(["15", "20", "24", "25"])}${pick(["0131", "0301", "0529", "1031", "1130"])}T${pick(["000000", "120000", "233000"])}`, `RRULE:FREQ=${freq};INTERVAL=${pick([1, 1, 2, 3, 4])}${by}${end}`, ...pick([[], ["DURATION:P3D"], ["DURATION:P45D"]])];
      const [one] = parseIcs(calendar(event("x", ...lines))).events, said = isOver(one!, FROM);
      over += Number(said);
      if (said) expect([lines, occurrencesOf([one!], { from: FROM, to: NOW + 4000 * DAY }, "UTC").found.length]).toEqual([lines, 0]);
    }
    expect(over).toBeGreaterThan(200);
  });
});

describe("a row from 2015 that repeats every week", () => {
  const master = event("row", "DTSTART;TZID=Asia/Seoul:20150105T090000", "DTEND;TZID=Asia/Seoul:20150105T100000", "RRULE:FREQ=WEEKLY", "EXDATE;TZID=Asia/Seoul:20160104T090000,20260309T090000");
  const moved = event("row", "DTSTART;TZID=Asia/Seoul:20260317T150000", "RECURRENCE-ID;TZID=Asia/Seoul:20260316T090000").map((line) => line.replace("SUMMARY:row", "SUMMARY:moved"));
  const cancelled = event("row", "DTSTART;TZID=Asia/Seoul:20260323T090000", "RECURRENCE-ID:20260323T000000Z", "STATUS:CANCELLED");
  const old = event("row", "DTSTART;TZID=Asia/Seoul:20160112T090000", "RECURRENCE-ID;TZID=Asia/Seoul:20160111T090000").map((line) => line.replace("SUMMARY:row", "SUMMARY:old"));
  const zone = ["BEGIN:VTIMEZONE", "TZID:Asia/Seoul", "BEGIN:STANDARD", "DTSTART:19700101T000000", "TZOFFSETFROM:+0900", "TZOFFSETTO:+0900", "END:STANDARD", "END:VTIMEZONE"];

  it("is there this week, with its exceptions before or after it in the file, and its zone at the end", () => {
    const right = ["2026-03-02T00:00:00.000Z row", "2026-03-17T06:00:00.000Z moved", "2026-03-30T00:00:00.000Z row"];
    for (const order of [[master, moved, cancelled, old, zone], [old, moved, cancelled, zone, master], [zone, cancelled, master, old, moved]]) {
      const found = days(calendar(...order));
      expect(found.filter((day) => day.startsWith("2026-03"))).toEqual(right);
      expect(found).toEqual(occurrencesOf(parseIcs(calendar(...order)).events, WINDOW, "Asia/Seoul").found.map(({ startAt, event: { summary } }) => `${startAt} ${summary}`).sort());
      expect([found.length, found.some((day) => day.endsWith("old"))]).toEqual([36, false]);
    }
  });

  it("has a date that was moved into the window although the row itself has ended, told as before", () => {
    // By the server in UTC, and its day is the one in the zone of the row.
    const ended = master.map((line) => line.replace("FREQ=WEEKLY", "FREQ=WEEKLY;UNTIL=20251110T000000Z")), late = moved.map((line) => line.replace(/RECURRENCE-ID.*/, "RECURRENCE-ID:20251102T230000Z"));
    for (const order of [[ended, late], [late, ended]]) {
      const { events } = read(calendar(...order));
      expect(occurrencesOf(events, WINDOW, "UTC").found.map(({ day, startAt }) => [day, startAt])).toEqual([["2025-11-03", "2026-03-17T06:00:00.000Z"]]);
    }
  });
});

describe("a damaged calendar", () => {
  it("loses only the event that is damaged, and says which one it was", () => {
    const feed = read(calendar(
      event("a", SOON), event("line", SOON, "this line has no colon"), event("date", "DTSTART:20260230T010000Z"), event("b", SOON, "BEGIN:VALARM", "and neither has this one, but it is about an alarm", "END:VALARM", "BEGIN:VLOCATION", "NAME:Hall", "END:VLOCATION"),
      event("end", SOON).slice(0, -1), event("c", SOON), event("alarm", SOON, "BEGIN:VALARM", "TRIGGER:-PT5M"), ["BEGIN:VTIMEZONE", "no colon"], event("d", SOON), ["END:VTIMEZONE", "END:VEVENT"],
      ["BEGIN:VTODO", "SUMMARY:x"], event("e", SOON), event("rule", SOON, `RRULE:FREQ=DAILY;X-A=${"1".repeat(FEED_LIMITS.line)}`), event("long", SOON, `DESCRIPTION:${"y".repeat(FEED_LIMITS.line * 2)}`), event("old", "DTSTART:20150310T010000Z", "DTEND:nonsense"), event("oldrow", "DTSTART:20150310T010000Z", "RRULE:nonsense"),
    ));
    expect(uids(feed)).toEqual(["a", "b", "c", "d", "e", "long"]);
    expect(feed.events.at(-1)!.description).toHaveLength(20_000);
    const date = "2026-03-10";
    expect([feed.skippedEvents, feed.skipped]).toEqual([7, [{ uid: "line", title: "line", date }, { uid: "date", title: "date" }, { uid: "end", title: "end", date }, { uid: "alarm", title: "alarm", date }, { uid: "" }, { uid: "rule", title: "rule", date }, { uid: "oldrow", title: "oldrow", date: "2015-03-10" }]]);
  });

  it("does not go by guests and files, however long they are", () => {
    const feed = read(calendar(event("a", ...Array.from({ length: 3000 }, (_, index) => `ATTENDEE;CN=;ROLE=REQ-PARTICIPANT:mailto:guest${index}@example.com`), `ATTACH;ENCODING=BASE64:${"A".repeat(2_000_000)}`, SOON)), 65_536);
    expect(feed.events).toEqual([{ uid: "a", summary: "a", start: { value: "2026-03-10T01:00:00", kind: "date-time", utc: true }, allDay: false }]);
  });

  it("notes only so many, and then takes nothing for deleted", () => {
    const { skippedEvents, skipped } = read(calendar(...Array.from({ length: 50 }, (_, index) => event(`x${index}`, "DTSTART:never"))), 1000, { ...FEED_LIMITS, skipped: 10 });
    expect([skippedEvents, skipped!.length, skipped!.at(-1)]).toEqual([50, 11, { uid: "" }]);
  });

  it("is refused when it stops in the middle, and when it is none", () => {
    for (const end of [1, 40, 90]) expect(() => read(calendar(event("a", SOON), event("b", SOON)).slice(0, -15 - end)), String(end)).toThrow("stops in the middle");
    // Two of them, one after the other, are as good as one.
    expect(uids(read(calendar(event("a", SOON)) + calendar(event("b", SOON))))).toEqual(["a", "b"]);
    for (const text of ["", "\r\n\r\n", "<!DOCTYPE html><html>BEGIN:VCALENDAR", "BEGIN:VEVENT\r\nEND:VEVENT", "END:VCALENDAR", "hello"]) expect(() => read(text), text).toThrow("not a calendar that Solum can read");
    // Said at the first line, so a page is not read to its end.
    expect(() => new FeedReader(FROM).write(Buffer.from("<html>\n<head>"))).toThrow("not a calendar");
  });
});

describe("a large calendar", () => {
  setFlagsFromString("--expose-gc");
  const gc = runInNewContext("gc") as () => void, used = () => { gc(); return process.memoryUsage().heapUsed / 1024 / 1024; };

  it("has 20,000 events of which 200 are kept, and takes no more memory the longer it is", () => {
    const reader = new FeedReader(FROM), words = "Some words that make it longer, 그리고 다른 말도. ".repeat(20), sizes: number[] = [], before = Date.now();
    reader.write(Buffer.from("BEGIN:VCALENDAR\r\n"));
    for (let index = 0; index < 20_000; index++) {
      const now = index % 100 === 50, start = new Date(now ? NOW + index * 60_000 : Date.UTC(2010, 0, 1) + index * 6 * 3_600_000).toISOString().replace(/[-:]|\.\d+/g, "");
      reader.write(Buffer.from(`${event(`u${index}`, `DTSTART:${start}`, `DESCRIPTION:${words}`).join("\r\n")}\r\n`));
      if (index === 5000 || index === 19_999) sizes.push(used());
    }
    reader.write(Buffer.from("END:VCALENDAR\r\n"));
    const feed = reader.end();
    expect([feed.events.length, feed.skippedEvents]).toEqual([200, 0]);
    // 150 more were kept in between, of 3 KB each.
    expect(sizes[1]! - sizes[0]!).toBeLessThan(3);
    expect(Date.now() - before).toBeLessThan(10_000);
  });

  it("does not keep the pieces that its events came in", () => {
    const reader = new FeedReader(FROM), filler = `X-A:${"z".repeat(60_000)}\r\n`;
    reader.write(Buffer.from("BEGIN:VCALENDAR\r\n"));
    const before = used();
    for (let index = 0; index < 500; index++) reader.write(Buffer.from(`${filler}${event(`a uid that is longer than a few letters ${index}`, SOON).join("\r\n")}\r\n`));
    // 30 MB have gone through.
    expect(used() - before).toBeLessThan(5);
  });
});

describe("the way there", () => {
  let server: http.Server | undefined;
  afterEach(async () => { server?.closeAllConnections(); await new Promise((resolve) => { server?.close(resolve); }); });
  const at = async (answer: http.RequestListener, limits: Partial<typeof FEED_LIMITS> = {}) => {
    server = http.createServer(answer);
    await new Promise<void>((resolve) => { server!.listen(0, "127.0.0.1", resolve); });
    return new IcsFeed(new URL(`http://127.0.0.1:${(server.address() as AddressInfo).port}/a.ics`), () => FROM, { ...FEED_LIMITS, ...limits });
  };
  const never = new AbortController().signal;

  it("ends an answer without an end by its size and by its time, and says which", async () => {
    let sent = 0;
    const endless: http.RequestListener = (_, res) => { res.write("BEGIN:VCALENDAR\r\n"); const more = () => { while (!res.destroyed && res.write("X-A:more\r\n".repeat(1000))) sent += 10_000; if (!res.destroyed) res.once("drain", more); }; more(); };
    await expect((await at(endless, { bytes: 3 * 1024 * 1024 })).read(never)).rejects.toThrow("The file of this calendar is larger than 3 MB. Solum does not read more.");
    expect(sent).toBeLessThan(20 * 1024 * 1024);
    await new Promise((resolve) => { server!.closeAllConnections(); server!.close(resolve); });
    await expect((await at((_, res) => { res.writeHead(200, { "Content-Length": "4000000" }); res.write("BEGIN:VCALENDAR\r\n"); }, { bytes: 3 * 1024 * 1024 })).read(never)).rejects.toThrow("larger than 3 MB");
    await new Promise((resolve) => { server!.closeAllConnections(); server!.close(resolve); });
    // One letter at a time, for ever.
    await expect((await at((_, res) => { res.write("BEGIN:VCALENDAR\r\nX:"); const timer = setInterval(() => res.write("x"), 10); res.on("close", () => clearInterval(timer)); }, { withinMs: 300 })).read(never)).rejects.toThrow("did not arrive in full");
  });

  it("stops at a page that is no calendar, at a status that is none, and when it is told to", async () => {
    let closed = 0;
    const page: http.RequestListener = (_, res) => { res.on("close", () => closed++); res.write("<html>\n<head>Sign in"); };
    await expect((await at(page)).read(never)).rejects.toThrow("not a calendar that Solum can read");
    await expect.poll(() => closed).toBe(1);
    await new Promise((resolve) => { server!.closeAllConnections(); server!.close(resolve); });
    await expect((await at((_, res) => { res.writeHead(404); res.write(calendar(event("a", SOON))); })).read(never)).rejects.toMatchObject({ status: 404, message: expect.stringContaining("answered with the error 404") });
    await new Promise((resolve) => { server!.closeAllConnections(); server!.close(resolve); });
    const stop = new AbortController(), reading = (await at((_, res) => { res.write("BEGIN:VCALENDAR\r\n"); setTimeout(() => stop.abort(), 20); })).read(stop.signal);
    await expect(reading).rejects.toMatchObject({ name: "AbortError" });
    // Cut off by the network and not by the program there.
    await new Promise((resolve) => { server!.closeAllConnections(); server!.close(resolve); });
    await expect((await at((_, res) => { res.writeHead(200, { "Content-Length": "5000" }); res.write(calendar(event("a", SOON))); setTimeout(() => res.destroy(), 20); })).read(never)).rejects.toThrow("Could not reach");
  });

  it("does not follow a feed into the network of the user, and takes only the pieces of the last address", async () => {
    const feed = await at((req, res) => { if (req.url === "/a.ics") { res.writeHead(302, { Location: "/b.ics" }); res.end("BEGIN:VCALENDAR\r\nnot this"); } else res.end(calendar(event("b", SOON))); });
    expect(uids((await feed.read(never))!.feed)).toEqual(["b"]);
    // Somebody else's feed that leads here gets nothing, piece by piece either.
    const here = new URL(`http://127.0.0.1:${(server!.address() as AddressInfo).port}/b.ics`), pieces: Buffer[] = [];
    await expect(ask(here, new URL("https://calendar.example/a.ics"), { signal: never, secret: false, take: (piece) => pieces.push(piece) })).rejects.toThrow("private network");
    expect(pieces).toEqual([]);
  });
});
