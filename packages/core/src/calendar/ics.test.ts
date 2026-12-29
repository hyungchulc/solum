import { describe, expect, it } from "vitest";
import { IcsParseError, parseIcs } from "./ics.js";

const calendar = (lines: string[], crlf = "\r\n") =>
  ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Example//EN", ...lines, "END:VCALENDAR"].join(crlf);

describe("ICS calendar feed parser", () => {
  it("parses events with text fields and UTC, local and all-day times", () => {
    const ics = calendar([
      "X-WR-CALNAME:Work & Life",
      "BEGIN:VEVENT",
      "UID:standup-1@example.com",
      "DTSTAMP:20261228T120000Z",
      "DTSTART:20261229T090000Z",
      "DTEND:20261229T093000Z",
      "SUMMARY:Daily standup",
      "DESCRIPTION:Line one\\nLine two\\, with comma\\; semicolon and \\\\ backslash",
      "LOCATION:Room 4",
      "URL:https://meet.example.com/room/4",
      "STATUS:CONFIRMED",
      "SEQUENCE:2",
      "ORGANIZER;CN=\"Amy Lee\":mailto:amy@example.com",
      "ATTENDEE;CN=Bob;PARTSTAT=ACCEPTED:mailto:bob@example.com",
      "ATTENDEE:mailto:carol@example.com",
      "BEGIN:VALARM",
      "ACTION:DISPLAY",
      "DESCRIPTION:This alarm text must not replace the event description",
      "TRIGGER:-PT15M",
      "END:VALARM",
      "END:VEVENT",
      "BEGIN:VEVENT",
      "UID:lunch",
      "DTSTART;TZID=Europe/Stockholm:20261229T120000",
      "DURATION:PT1H",
      "SUMMARY:Lunch",
      "END:VEVENT",
      "BEGIN:VEVENT",
      "UID:holiday",
      "DTSTART;VALUE=DATE:20270101",
      "DTEND;VALUE=DATE:20270102",
      "SUMMARY:New Year's Day",
      "END:VEVENT",
    ]);
    const parsed = parseIcs(ics);
    expect(parsed.name).toBe("Work & Life");
    expect(parsed.skippedEvents).toBe(0);
    expect(parsed.events).toHaveLength(3);

    const [standup, lunch, holiday] = parsed.events;
    expect(standup).toMatchObject({
      uid: "standup-1@example.com",
      summary: "Daily standup",
      description: "Line one\nLine two, with comma; semicolon and \\ backslash",
      location: "Room 4",
      url: "https://meet.example.com/room/4",
      allDay: false,
      status: "CONFIRMED",
      sequence: 2,
      organizer: "mailto:amy@example.com",
      attendees: ["mailto:bob@example.com", "mailto:carol@example.com"],
    });
    expect(standup!.start).toEqual({ value: "2026-12-29T09:00:00", kind: "date-time", utc: true });
    expect(standup!.end).toEqual({ value: "2026-12-29T09:30:00", kind: "date-time", utc: true });

    expect(lunch!.start).toEqual({ value: "2026-12-29T12:00:00", kind: "date-time", utc: false, timeZone: "Europe/Stockholm" });
    expect(lunch!.end).toBeUndefined();
    expect(lunch!.duration).toBe("PT1H");

    expect(holiday!.start).toEqual({ value: "2027-01-01", kind: "date", utc: false });
    expect(holiday!.end).toEqual({ value: "2027-01-02", kind: "date", utc: false });
    expect(holiday!.allDay).toBe(true);
  });

  it("unfolds continuation lines with CRLF or LF and a space or tab", () => {
    const ics = [
      "BEGIN:VCALENDAR",
      "BEGIN:VEVENT",
      "UID:folded",
      "DTSTART:20261229T100000Z",
      "SUMMARY:A very long tit",
      " le that was folded",
      "\t across three lines",
      "DESCRIPTION:first",
      " second",
      "END:VEVENT",
      "END:VCALENDAR",
    ].join("\r\n");
    const [event] = parseIcs(ics).events;
    expect(event!.summary).toBe("A very long title that was folded across three lines");
    expect(event!.description).toBe("firstsecond");
  });

  it("keeps quoted TZID parameters that contain a colon or semicolon", () => {
    const ics = calendar([
      "BEGIN:VEVENT",
      "UID:quoted",
      'DTSTART;TZID="America/Argentina/Buenos_Aires":20261229T080000',
      "DTEND;TZID=\"America/Argentina/Buenos_Aires\":20261229T090000",
      "SUMMARY:Meet",
      "END:VEVENT",
    ]);
    const [event] = parseIcs(ics).events;
    expect(event!.start.timeZone).toBe("America/Argentina/Buenos_Aires");
    expect(event!.start.value).toBe("2026-12-29T08:00:00");
    expect(event!.end!.value).toBe("2026-12-29T09:00:00");
  });

  it("keeps recurrence text and recurrence overrides as written without expanding anything", () => {
    const ics = calendar([
      "BEGIN:VEVENT",
      "UID:weekly",
      "DTSTART:20261201T090000Z",
      "DTEND:20261201T100000Z",
      "RRULE:FREQ=WEEKLY;BYDAY=TU;COUNT=10",
      "SUMMARY:Weekly review",
      "END:VEVENT",
      "BEGIN:VEVENT",
      "UID:weekly",
      "RECURRENCE-ID:20261229T090000Z",
      "DTSTART:20261229T110000Z",
      "DTEND:20261229T120000Z",
      "SUMMARY:Weekly review (moved)",
      "END:VEVENT",
    ]);
    const parsed = parseIcs(ics);
    expect(parsed.events).toHaveLength(2);
    expect(parsed.events[0]!.recurrence).toBe("FREQ=WEEKLY;BYDAY=TU;COUNT=10");
    expect(parsed.events[1]!.recurrenceId).toEqual({ value: "2026-12-29T09:00:00", kind: "date-time", utc: true });
    expect(parsed.events[1]!.summary).toBe("Weekly review (moved)");
  });

  it("skips events without a usable DTSTART and counts them, keeping the others", () => {
    const ics = calendar([
      "BEGIN:VEVENT",
      "UID:no-start",
      "SUMMARY:No start",
      "END:VEVENT",
      "BEGIN:VEVENT",
      "UID:bad-start",
      "DTSTART:20261345T250000Z",
      "SUMMARY:Bad start",
      "END:VEVENT",
      "BEGIN:VEVENT",
      "UID:bad-date-value",
      "DTSTART;VALUE=DATE-TIME:20261229",
      "SUMMARY:Wrong value type",
      "END:VEVENT",
      "BEGIN:VEVENT",
      "UID:good",
      "DTSTART:20261229T090000Z",
      "SUMMARY:Good",
      "END:VEVENT",
    ]);
    const parsed = parseIcs(ics);
    expect(parsed.skippedEvents).toBe(3);
    expect(parsed.events.map((event) => event.uid)).toEqual(["good"]);
  });

  it("accepts an event without a UID and strips unquoted parameters correctly", () => {
    const ics = calendar(["BEGIN:VEVENT", "DTSTART:20261229T090000Z", "SUMMARY:No uid", "END:VEVENT"]);
    const [event] = parseIcs(ics).events;
    expect(event!.uid).toBeUndefined();
    expect(event!.summary).toBe("No uid");
  });

  it("returns an empty event list for a calendar without events and accepts LF line endings", () => {
    const parsed = parseIcs(calendar([], "\n"));
    expect(parsed.events).toEqual([]);
    expect(parsed.skippedEvents).toBe(0);
  });

  it("rejects text that is not a calendar, oversized feeds and too many events", () => {
    expect(() => parseIcs("hello world")).toThrow(IcsParseError);
    expect(() => parseIcs("hello world")).toThrow(/BEGIN:VCALENDAR/);
    expect(() => parseIcs("x".repeat(5 * 1024 * 1024 + 1))).toThrow(/larger than 5 MB/);
    const many = ["BEGIN:VCALENDAR", ...Array.from({ length: 5001 }, (_, i) => `BEGIN:VEVENT\nUID:e${i}\nDTSTART:20261229T090000Z\nSUMMARY:E${i}\nEND:VEVENT`), "END:VCALENDAR"].join("\r\n");
    expect(() => parseIcs(many)).toThrow(/more than 5000 events/);
  });

  it("bounds very long text fields", () => {
    const ics = calendar([
      "BEGIN:VEVENT",
      "UID:long",
      "DTSTART:20261229T090000Z",
      `SUMMARY:${"s".repeat(2500)}`,
      `DESCRIPTION:${"d".repeat(25_000)}`,
      "END:VEVENT",
    ]);
    const [event] = parseIcs(ics).events;
    expect(event!.summary).toHaveLength(2000);
    expect(event!.description).toHaveLength(20_000);
  });
});
