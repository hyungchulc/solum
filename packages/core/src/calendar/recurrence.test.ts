import { describe, expect, it } from "vitest";
import { parseIcs } from "./ics.js";
import { knownZone, momentOf, occurrencesOf } from "./recurrence.js";
import { readXml } from "./xml.js";

const WINDOW = { from: Date.UTC(2026, 0, 1), to: Date.UTC(2026, 11, 31) };
const events = (...blocks: string[]) => parseIcs(`BEGIN:VCALENDAR\r\nVERSION:2.0\r\n${blocks.map((lines) => `BEGIN:VEVENT\r\nUID:a\r\nSUMMARY:x\r\n${lines.split("|").join("\r\n")}\r\nEND:VEVENT\r\n`).join("")}END:VCALENDAR`).events;
const of = (...blocks: string[]) => occurrencesOf(events(...blocks), WINDOW, "Asia/Seoul");
const starts = (...blocks: string[]) => of(...blocks).found.map(({ startAt }) => startAt.replace(":00.000Z", "Z"));

describe("events that repeat", () => {
  it.each([
    ["DTSTART;VALUE=DATE:20260105|RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,FR;COUNT=4", ["2026-01-05", "2026-01-09", "2026-01-19", "2026-01-23"]],
    ["DTSTART;VALUE=DATE:20260131|RRULE:FREQ=MONTHLY;COUNT=3", ["2026-01-31", "2026-03-31", "2026-05-31"]],
    ["DTSTART;VALUE=DATE:20260113|RRULE:FREQ=MONTHLY;BYDAY=2TU;UNTIL=20260331", ["2026-01-13", "2026-02-10", "2026-03-10"]],
    ["DTSTART;VALUE=DATE:20260130|RRULE:FREQ=MONTHLY;BYDAY=-1FR;COUNT=3", ["2026-01-30", "2026-02-27", "2026-03-27"]],
    ["DTSTART;VALUE=DATE:20260130|RRULE:FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1;COUNT=3", ["2026-01-30", "2026-02-27", "2026-03-31"]],
    ["DTSTART;VALUE=DATE:20260131|RRULE:FREQ=MONTHLY;BYMONTHDAY=-1;COUNT=2", ["2026-01-31", "2026-02-28"]],
    ["DTSTART;VALUE=DATE:20240229|RRULE:FREQ=YEARLY", []],
    ["DTSTART;VALUE=DATE:19901126|RRULE:FREQ=YEARLY;BYMONTH=11;BYDAY=4TH", ["2026-11-26"]],
    ["DTSTART;VALUE=DATE:20260105|RRULE:FREQ=WEEKLY;INTERVAL=2;WKST=SU;BYDAY=MO,SU;COUNT=4", ["2026-01-05", "2026-01-18", "2026-01-19", "2026-02-01"]],
    ["DTSTART;VALUE=DATE:20260105|RDATE;VALUE=DATE:20260107,20260301|EXDATE;VALUE=DATE:20260107", ["2026-01-05", "2026-03-01"]],
  ])("%s", (lines, days) => {
    expect(starts(lines)).toEqual(days);
  });

  it("keeps the time on the wall when the clocks change, and finds a way through the hour that is missing or comes twice", () => {
    expect(starts("DTSTART;TZID=America/New_York:20260301T090000|DTEND;TZID=America/New_York:20260301T100000|RRULE:FREQ=WEEKLY;COUNT=3")).toEqual(["2026-03-01T14:00Z", "2026-03-08T13:00Z", "2026-03-15T13:00Z"]);
    expect(new Date(momentOf(Date.UTC(2026, 2, 8, 2, 30), "America/New_York")).toISOString()).toBe("2026-03-08T07:30:00.000Z");
    expect(new Date(momentOf(Date.UTC(2026, 10, 1, 1, 30), "America/New_York")).toISOString()).toBe("2026-11-01T05:30:00.000Z");
    // Without a zone it is the time of this computer.
    expect(of("DTSTART:20260301T090000|DURATION:PT90M").found[0]).toMatchObject({ day: "", startAt: "2026-03-01T00:00:00.000Z", endAt: "2026-03-01T01:30:00.000Z", zone: "Asia/Seoul" });
    // The last moment of a rule is in UTC, and the occurrence of that evening is still in it.
    expect(starts("DTSTART;TZID=America/New_York:20260102T200000|RRULE:FREQ=DAILY;UNTIL=20260104T010000Z")).toEqual(["2026-01-03T01:00Z", "2026-01-04T01:00Z"]);
  });

  it("moves and cancels single ones, and stores the last day of one that takes several", () => {
    const series = "DTSTART;TZID=Europe/Berlin:20260601T090000|RRULE:FREQ=DAILY;COUNT=4|EXDATE:20260602T070000Z";
    expect(of(series, "RECURRENCE-ID;TZID=Europe/Berlin:20260603T090000|DTSTART;TZID=Europe/Berlin:20260610T150000", "RECURRENCE-ID:20260604T070000Z|DTSTART:20260604T070000Z|STATUS:CANCELLED").found.map(({ day, startAt }) => [day, startAt]))
      .toEqual([["2026-06-01", "2026-06-01T07:00:00.000Z"], ["2026-06-03", "2026-06-10T13:00:00.000Z"]]);
    expect(of("DTSTART;VALUE=DATE:20260601|DTEND;VALUE=DATE:20260604").found[0]).toMatchObject({ startAt: "2026-06-01", endAt: "2026-06-03" });
    expect(of("DTSTART;VALUE=DATE:20260601|DTEND;VALUE=DATE:20260602").found[0]).not.toHaveProperty("endAt");
  });

  it("guesses nothing that it does not know, and has an end for a rule without one", () => {
    for (const lines of ["DTSTART:20260601T090000Z|RRULE:FREQ=HOURLY", "DTSTART:20260601T090000Z|RRULE:FREQ=DAILY;BYHOUR=9,15", "DTSTART:20260601T090000Z|RRULE:FREQ=YEARLY;BYWEEKNO=20", "DTSTART:20260601T090000Z|RDATE;VALUE=PERIOD:20260602T090000Z/PT1H"]) {
      const { found, unclear } = of(lines);
      expect([lines, unclear, found.map(({ startAt }) => startAt)]).toEqual([lines, true, ["2026-06-01T09:00:00.000Z"]]);
    }
    expect(of("DTSTART;TZID=Somewhere/Else:20260601T090000")).toEqual({ found: [], unclear: true });
    expect([knownZone("Tokyo Standard Time"), knownZone("/example.org/20050126_1/Europe/Berlin"), knownZone("My Zone")]).toEqual(["Asia/Tokyo", "Europe/Berlin", undefined]);
    const { found } = of("DTSTART;VALUE=DATE:19700101|RRULE:FREQ=DAILY");
    expect([found.length, found[0]!.startAt, found.at(-1)!.startAt]).toEqual([365, "2025-12-31", "2026-12-30"]);
  });
});

describe("the XML of a server", () => {
  it("reads names by their namespace, entities and CDATA", () => {
    expect(readXml(`<?xml version="1.0"?><!-- x --><a:m xmlns:a="DAV:"><b xmlns="urn:x" name="V&amp;">&lt;&#54620;<![CDATA[<&]]></b><a:c/></a:m>\n`)).toEqual({
      name: "DAV:|m", text: "", children: [{ name: "urn:x|b", text: "<한<&", children: [], attributes: { name: "V&" } }, { name: "DAV:|c", text: "", children: [] }],
    });
  });

  it.each([
    ["a document type", `<!DOCTYPE a [<!ENTITY x SYSTEM "file:///etc/passwd">]><a>&x;</a>`], ["an entity of its own", "<a>&x;</a>"], ["too deep", "<a>".repeat(60) + "</a>".repeat(60)], ["cut off", "<a><b></b>"],
    ["ends that are mixed up", "<a><b></a></b>"], ["two at the top", "<a/><b/>"], ["a prefix from nowhere", "<x:a/>"], ["no XML", "Sign in"], ["nothing", ""], ["a character that is none", "<a>&#x110000;</a>"],
  ])("refuses %s", (_, text) => {
    expect(() => readXml(text)).toThrow("The server's answer is damaged");
  });
});
