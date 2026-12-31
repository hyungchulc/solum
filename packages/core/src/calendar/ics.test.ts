import { describe, expect, it } from "vitest";
import { IcsParseError, parseIcs } from "./ics.js";

const calendar = (lines: string[], crlf = "\r\n") =>
  ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Example//EN", ...lines, "END:VCALENDAR"].join(crlf);

describe("ICS calendar feed parser", () => {
  it("knows which guests have said no", () => {
    const event = (...lines: string[]) => parseIcs(calendar(["BEGIN:VEVENT", "UID:a", "DTSTART:20261229T090000Z", ...lines, "END:VEVENT"])).events[0]!;
    expect(event("ATTENDEE;PARTSTAT=declined:MAILTO:Bob@Example.com", "ATTENDEE;PARTSTAT=ACCEPTED:mailto:ann@example.com", "ATTENDEE;PARTSTAT=DECLINED:mailto:cy@example.com").declinedBy).toEqual(["bob@example.com", "cy@example.com"]);
    expect(event("ATTENDEE:mailto:ann@example.com").declinedBy).toBeUndefined();
  });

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
    expect(() => parseIcs("")).toThrow(/BEGIN:VCALENDAR/);
    expect(() => parseIcs("x".repeat(5 * 1024 * 1024 + 1))).toThrow(/larger than 5 MB/);
    const many = ["BEGIN:VCALENDAR", ...Array.from({ length: 5001 }, (_, i) => `BEGIN:VEVENT\nUID:e${i}\nDTSTART:20261229T090000Z\nSUMMARY:E${i}\nEND:VEVENT`), "END:VCALENDAR"].join("\r\n");
    expect(() => parseIcs(many)).toThrow(/more than 5000 events/);
  });

  it("skips impossible calendar dates and inconsistent VALUE, TZID or DURATION values", () => {
    const ics = calendar([
      "BEGIN:VEVENT", "UID:feb30", "DTSTART:20260230T090000Z", "SUMMARY:Impossible", "END:VEVENT",
      "BEGIN:VEVENT", "UID:feb29-nonleap", "DTSTART;VALUE=DATE:20260229", "SUMMARY:Not a leap year", "END:VEVENT",
      "BEGIN:VEVENT", "UID:feb29-leap", "DTSTART;VALUE=DATE:20240229", "SUMMARY:Leap day", "END:VEVENT",
      "BEGIN:VEVENT", "UID:date-with-time", "DTSTART;VALUE=DATE:20260101T090000Z", "SUMMARY:Bad", "END:VEVENT",
      "BEGIN:VEVENT", "UID:tzid-on-date", "DTSTART;VALUE=DATE;TZID=Europe/Stockholm:20260101", "SUMMARY:Bad", "END:VEVENT",
      "BEGIN:VEVENT", "UID:tzid-with-z", "DTSTART;TZID=Europe/Stockholm:20260101T090000Z", "SUMMARY:Bad", "END:VEVENT",
      "BEGIN:VEVENT", "UID:unknown-value", "DTSTART;VALUE=PERIOD:20260101T090000Z", "SUMMARY:Bad", "END:VEVENT",
      "BEGIN:VEVENT", "UID:empty-tzid", "DTSTART;TZID=:20260101T090000", "SUMMARY:Bad", "END:VEVENT",
      `BEGIN:VEVENT`, "UID:long-tzid", `DTSTART;TZID=${'Z'.repeat(201)}:20260101T090000`, "SUMMARY:Bad", "END:VEVENT",
      "BEGIN:VEVENT", "UID:bad-duration", "DTSTART:20260101T090000Z", "DURATION:1H", "SUMMARY:Bad", "END:VEVENT",
      "BEGIN:VEVENT", "UID:negative-duration", "DTSTART:20260101T090000Z", "DURATION:-PT1H", "SUMMARY:Bad", "END:VEVENT",
      "BEGIN:VEVENT", "UID:empty-duration", "DTSTART:20260101T090000Z", "DURATION:P", "SUMMARY:Bad", "END:VEVENT",
      "BEGIN:VEVENT", "UID:empty-time-duration", "DTSTART:20260101T090000Z", "DURATION:PT", "SUMMARY:Bad", "END:VEVENT",
      "BEGIN:VEVENT", "UID:zero-day-duration", "DTSTART:20260101T090000Z", "DURATION:P0D", "SUMMARY:Bad", "END:VEVENT",
      "BEGIN:VEVENT", "UID:zero-second-duration", "DTSTART:20260101T090000Z", "DURATION:PT0S", "SUMMARY:Bad", "END:VEVENT",
      "BEGIN:VEVENT", "UID:dangling-t-duration", "DTSTART:20260101T090000Z", "DURATION:P1DT", "SUMMARY:Bad", "END:VEVENT",
    ]);
    const parsed = parseIcs(ics);
    expect(parsed.skippedEvents).toBe(15);
    expect(parsed.events.map((event) => event.uid)).toEqual(["feb29-leap"]);
  });

  it("rejects malformed, bare or duplicated parameters on event properties", () => {
    const ics = calendar([
      "BEGIN:VEVENT", "UID:dup-param", "DTSTART;VALUE=DATE;VALUE=DATE-TIME:20260101", "SUMMARY:Bad", "END:VEVENT",
      "BEGIN:VEVENT", "UID:bare-param", "DTSTART;VALUE:20260101T090000Z", "SUMMARY:Bad", "END:VEVENT",
      "BEGIN:VEVENT", "UID:empty-param", "DTSTART;TZID=:20260101T090000", "SUMMARY:Bad", "END:VEVENT",
      "BEGIN:VEVENT", "UID:dup-summary-param", "DTSTART:20260101T090000Z", "SUMMARY;LANGUAGE=en;LANGUAGE=fr:Hi", "END:VEVENT",
      "BEGIN:VEVENT", "UID:good", "DTSTART;TZID=Europe/Stockholm:20260101T090000", "SUMMARY;LANGUAGE=en:Hi", "END:VEVENT",
    ]);
    const parsed = parseIcs(ics);
    expect(parsed.skippedEvents).toBe(4);
    expect(parsed.events.map((event) => event.uid)).toEqual(["good"]);
  });

  it("skips duplicate single properties, DTEND with DURATION, an end before the start and kind mismatches", () => {
    const ics = calendar([
      "BEGIN:VEVENT", "UID:dup-start", "DTSTART:20261229T090000Z", "DTSTART:20261229T100000Z", "SUMMARY:Two starts", "END:VEVENT",
      "BEGIN:VEVENT", "UID:dup-summary", "DTSTART:20261229T090000Z", "SUMMARY:One", "SUMMARY:Two", "END:VEVENT",
      "BEGIN:VEVENT", "UID:both", "DTSTART:20261229T090000Z", "DTEND:20261229T100000Z", "DURATION:PT1H", "SUMMARY:Both", "END:VEVENT",
      "BEGIN:VEVENT", "UID:backwards", "DTSTART:20261229T100000Z", "DTEND:20261229T090000Z", "SUMMARY:Backwards", "END:VEVENT",
      "BEGIN:VEVENT", "UID:mixed-kind", "DTSTART:20261229T090000Z", "DTEND;VALUE=DATE:20261230", "SUMMARY:Mixed", "END:VEVENT",
      "BEGIN:VEVENT", "UID:equal-end", "DTSTART:20261229T090000Z", "DTEND:20261229T090000Z", "SUMMARY:Equal end", "END:VEVENT",
      "BEGIN:VEVENT", "UID:all-day-hour-duration", "DTSTART;VALUE=DATE:20261229", "DURATION:PT1H", "SUMMARY:All day with hours", "END:VEVENT",
      "BEGIN:VEVENT", "UID:all-day-day-duration", "DTSTART;VALUE=DATE:20261229", "DURATION:P1D", "SUMMARY:All day", "END:VEVENT",
      "BEGIN:VEVENT", "UID:good", "DTSTART:20261229T090000Z", "DTEND:20261229T100000Z", "SUMMARY:Good", "END:VEVENT",
    ]);
    const parsed = parseIcs(ics);
    expect(parsed.skippedEvents).toBe(7);
    expect(parsed.events.map((event) => event.uid)).toEqual(["all-day-day-duration", "good"]);
  });

  it("skips an event with a malformed or mismatched RECURRENCE-ID or an invalid SEQUENCE instead of losing its identity", () => {
    const ics = calendar([
      "BEGIN:VEVENT", "UID:master", "DTSTART:20261201T090000Z", "RRULE:FREQ=WEEKLY", "SUMMARY:Master", "END:VEVENT",
      "BEGIN:VEVENT", "UID:master", "RECURRENCE-ID:not-a-date", "DTSTART:20261229T090000Z", "SUMMARY:Bad override", "END:VEVENT",
      "BEGIN:VEVENT", "UID:master", "RECURRENCE-ID;VALUE=DATE:20261229", "DTSTART:20261229T090000Z", "SUMMARY:Wrong kind", "END:VEVENT",
      "BEGIN:VEVENT", "UID:neg", "DTSTART:20261229T090000Z", "SEQUENCE:-1", "SUMMARY:Negative", "END:VEVENT",
      "BEGIN:VEVENT", "UID:huge", "DTSTART:20261229T090000Z", "SEQUENCE:999999999999", "SUMMARY:Too big", "END:VEVENT",
      "BEGIN:VEVENT", "UID:zero", "DTSTART:20261229T090000Z", "SEQUENCE:0", "SUMMARY:Zero", "END:VEVENT",
    ]);
    const parsed = parseIcs(ics);
    expect(parsed.skippedEvents).toBe(4);
    expect(parsed.events.map((event) => event.uid)).toEqual(["master", "zero"]);
    expect(parsed.events[1]!.sequence).toBe(0);
  });

  it("keeps UID whitespace and case as part of the identity instead of trimming distinct IDs together", () => {
    const ics = calendar([
      "BEGIN:VEVENT", "UID:a", "DTSTART:20261229T090000Z", "END:VEVENT",
      "BEGIN:VEVENT", "UID: a", "DTSTART:20261229T090000Z", "END:VEVENT",
      "BEGIN:VEVENT", "UID:A", "DTSTART:20261229T090000Z", "END:VEVENT",
      "BEGIN:VEVENT", "UID:   ", "DTSTART:20261229T090000Z", "END:VEVENT",
    ]);
    const parsed = parseIcs(ics);
    expect(parsed.skippedEvents).toBe(1);
    expect(parsed.events.map((event) => event.uid)).toEqual(["a", " a", "A"]);
  });

  it("rejects an override without a UID and preserves or rejects the RECURRENCE-ID RANGE", () => {
    const ics = calendar([
      "BEGIN:VEVENT", "UID:weekly", "DTSTART:20261201T090000Z", "RRULE:FREQ=WEEKLY", "SUMMARY:Weekly", "END:VEVENT",
      "BEGIN:VEVENT", "DTSTART:20261229T090000Z", "RECURRENCE-ID:20261229T090000Z", "SUMMARY:No uid", "END:VEVENT",
      "BEGIN:VEVENT", "UID:weekly", "DTSTART:20261229T100000Z", "RECURRENCE-ID;RANGE=THISANDFUTURE:20261229T090000Z", "SUMMARY:Moved from now on", "END:VEVENT",
      "BEGIN:VEVENT", "UID:weekly", "DTSTART:20261229T110000Z", "RECURRENCE-ID;RANGE=BOGUS:20261229T090000Z", "SUMMARY:Bad range", "END:VEVENT",
    ]);
    const parsed = parseIcs(ics);
    expect(parsed.skippedEvents).toBe(2);
    expect(parsed.events.map((event) => event.uid)).toEqual(["weekly", "weekly"]);
    expect(parsed.events[1]!.recurrenceRange).toBe("THISANDFUTURE");
    expect(parsed.events[1]!.recurrenceId).toEqual({ value: "2026-12-29T09:00:00", kind: "date-time", utc: true });
  });

  it("keeps a long RRULE whole (never truncated) and refuses an overlimit or malformed one", () => {
    const longRule = "FREQ=YEARLY;BYMONTH=" + "1,2,3,4,5,6,7,8,9,10,11,12;BYDAY=" + "MO,TU,WE,TH,FR,SA,SU,".repeat(80) + "SU";
    expect(longRule.length).toBeGreaterThan(1000);
    const ics = calendar([
      "BEGIN:VEVENT", "UID:long-rule", "DTSTART:20260101T090000Z", `RRULE:${longRule}`, "SUMMARY:Long rule", "END:VEVENT",
      "BEGIN:VEVENT", "UID:too-long-rule", "DTSTART:20260101T090000Z", `RRULE:FREQ=DAILY;X=${'a'.repeat(4100)}`, "SUMMARY:Over limit", "END:VEVENT",
      "BEGIN:VEVENT", "UID:no-freq", "DTSTART:20260101T090000Z", "RRULE:COUNT=5", "SUMMARY:No FREQ", "END:VEVENT",
    ]);
    const parsed = parseIcs(ics);
    expect(parsed.skippedEvents).toBe(2);
    expect(parsed.events.map((event) => event.uid)).toEqual(["long-rule"]);
    expect(parsed.events[0]!.recurrence).toBe(longRule);
  });

  it("rejects an overlong UID instead of shortening it into a collision, and keeps long distinct UIDs whole", () => {
    const long = "u".repeat(999);
    const ics = calendar([
      "BEGIN:VEVENT", `UID:${'x'.repeat(1001)}`, "DTSTART:20261229T090000Z", "END:VEVENT",
      "BEGIN:VEVENT", `UID:${long}a`, "DTSTART:20261229T090000Z", "END:VEVENT",
      "BEGIN:VEVENT", `UID:${long}b`, "DTSTART:20261229T090000Z", "END:VEVENT",
    ]);
    const parsed = parseIcs(ics);
    expect(parsed.skippedEvents).toBe(1);
    expect(parsed.events.map((event) => event.uid)).toEqual([`${long}a`, `${long}b`]);
    expect(parsed.events[0]!.uid!.length).toBe(1000);
    expect(parsed.events[0]!.uid).not.toBe(parsed.events[1]!.uid);
  });

  it("throws for broken calendar structure instead of emitting events or letting nested starts slip past the cap", () => {
    const wrap = (body: string) => `BEGIN:VCALENDAR\r\n${body}\r\nEND:VCALENDAR`;
    expect(() => parseIcs("BEGIN:VEVENT\r\nDTSTART:20261229T090000Z\r\nEND:VEVENT")).toThrow(/outside VCALENDAR|directly inside/);
    expect(() => parseIcs(wrap("BEGIN:VEVENT\r\nDTSTART:20261229T090000Z\r\nBEGIN:VEVENT\r\nDTSTART:20261229T100000Z\r\nEND:VEVENT\r\nEND:VEVENT"))).toThrow(IcsParseError);
    expect(() => parseIcs(wrap("BEGIN:VALARM\r\nACTION:DISPLAY\r\nEND:VALARM"))).toThrow(/VALARM must be inside/);
    expect(() => parseIcs("BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nDTSTART:20261229T090000Z\r\nSUMMARY:No end")).toThrow(/Missing END:VEVENT/);
    expect(() => parseIcs(wrap("BEGIN:VEVENT\r\nDTSTART:20261229T090000Z\r\nSUMMARY:No end"))).toThrow(/does not match/);
    expect(() => parseIcs(wrap("BEGIN:VEVENT\r\nDTSTART:20261229T090000Z\r\nEND:VALARM"))).toThrow(/does not match/);
    expect(() => parseIcs("END:VCALENDAR")).toThrow(/no matching BEGIN/);
    expect(parseIcs(wrap("X-CUSTOM:ignored")).events).toEqual([]);
    expect(() => parseIcs("SUMMARY:Outside")).toThrow(/outside a component/);
    expect(() => parseIcs("BEGIN:VCALENDAR\r\nBEGIN:VCALENDAR\r\nEND:VCALENDAR\r\nEND:VCALENDAR")).toThrow(/exactly one VCALENDAR/);
    expect(() => parseIcs("BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nBEGIN:VTIMEZONE\r\nEND:VTIMEZONE\r\nEND:VEVENT\r\nEND:VCALENDAR"))
      .toThrow(/not allowed inside a VEVENT/);
    expect(() => parseIcs("BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nDTSTART:20261229T090000Z\r\nno colon line\r\nEND:VEVENT\r\nEND:VCALENDAR"))
      .toThrow(/name:value/);
    // Other calendar components (VTIMEZONE) are ignored without error; a VTODO is parsed as a task (#144).
    const parsed = parseIcs(wrap("BEGIN:VTIMEZONE\r\nTZID:Europe/Stockholm\r\nBEGIN:STANDARD\r\nDTSTART:19701025T030000\r\nEND:STANDARD\r\nEND:VTIMEZONE\r\nBEGIN:VTODO\r\nSUMMARY:Task\r\nEND:VTODO"));
    expect(parsed.events).toEqual([]);
    expect(parsed.skippedEvents).toBe(0);
    expect(parsed.todos).toHaveLength(1);
    expect(parsed.todos[0]).toMatchObject({ summary: "Task" });
    expect(parsed.skippedTodos).toBe(0);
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

describe("ICS VTODO task parsing (#144)", () => {
  it("parses a task with dates, completion, status, priority, recurrence and a nested alarm", () => {
    const ics = calendar([
      "BEGIN:VTODO",
      "UID:task-1@example.com",
      "DTSTAMP:20261228T120000Z",
      "DTSTART:20261229T090000Z",
      "DUE:20261230T170000Z",
      "SUMMARY:Send the invoice",
      "DESCRIPTION:Line one\\nLine two\\, with comma",
      "URL:https://tasks.example.com/1",
      "STATUS:IN-PROCESS",
      "PRIORITY:1",
      "PERCENT-COMPLETE:40",
      "SEQUENCE:3",
      "RRULE:FREQ=WEEKLY;INTERVAL=2",
      "BEGIN:VALARM",
      "ACTION:DISPLAY",
      "DESCRIPTION:Alarm text must not replace the task description",
      "TRIGGER:-PT15M",
      "END:VALARM",
      "END:VTODO",
    ]);
    const parsed = parseIcs(ics);
    expect(parsed.skippedTodos).toBe(0);
    expect(parsed.todos).toHaveLength(1);
    expect(parsed.todos[0]).toEqual({
      uid: "task-1@example.com",
      summary: "Send the invoice",
      description: "Line one\nLine two, with comma",
      url: "https://tasks.example.com/1",
      start: { value: "2026-12-29T09:00:00", kind: "date-time", utc: true },
      due: { value: "2026-12-30T17:00:00", kind: "date-time", utc: true },
      status: "IN-PROCESS",
      priority: 1,
      percentComplete: 40,
      recurrence: "FREQ=WEEKLY;INTERVAL=2",
      sequence: 3,
      alarms: [{ after: -15 * 60_000, of: "start" }],
    });
  });

  it("keeps tasks without dates, date-only deadlines, COMPLETED and DURATION with a zone", () => {
    const ics = calendar([
      "BEGIN:VTODO",
      "UID:inbox-1",
      "SUMMARY:No dates",
      "END:VTODO",
      "BEGIN:VTODO",
      "UID:all-day",
      "DUE;VALUE=DATE:20270101",
      "SUMMARY:New Year cleanup",
      "STATUS:NEEDS-ACTION",
      "PRIORITY:9",
      "PERCENT-COMPLETE:100",
      "COMPLETED:20261229T090000Z",
      "END:VTODO",
      "BEGIN:VTODO",
      "UID:duration",
      "DTSTART;TZID=Europe/Stockholm:20261229T120000",
      "DURATION:PT1H",
      "SUMMARY:Timed task",
      "END:VTODO",
    ]);
    const parsed = parseIcs(ics);
    expect(parsed.skippedTodos).toBe(0);
    expect(parsed.todos).toHaveLength(3);
    const [inbox, allDay, timed] = parsed.todos;
    expect(inbox).toEqual({ uid: "inbox-1", summary: "No dates" });
    expect(allDay).toMatchObject({
      uid: "all-day",
      summary: "New Year cleanup",
      due: { value: "2027-01-01", kind: "date", utc: false },
      completed: { value: "2026-12-29T09:00:00", kind: "date-time", utc: true },
      status: "NEEDS-ACTION",
      priority: 9,
      percentComplete: 100,
    });
    expect(timed).toMatchObject({
      uid: "duration",
      summary: "Timed task",
      start: { value: "2026-12-29T12:00:00", kind: "date-time", utc: false, timeZone: "Europe/Stockholm" },
      duration: "PT1H",
    });
  });

  it("takes a task that is due when it begins, as Reminders of Apple writes it, and says when it was changed last", () => {
    const parsed = parseIcs(calendar(["BEGIN:VTODO", "UID:a", "DTSTART;TZID=Europe/Berlin:20261229T090000", "DUE;TZID=Europe/Berlin:20261229T090000", "LAST-MODIFIED:20261228T120000Z", "END:VTODO",
      "BEGIN:VTODO", "UID:b", "LAST-MODIFIED:yesterday", "END:VTODO"]));
    expect([parsed.skippedTodos, parsed.todos.map(({ due, modified }) => [due?.value, modified?.value])]).toEqual([0, [["2026-12-29T09:00:00", "2026-12-28T12:00:00"], [undefined, undefined]]]);
  });

  it("skips malformed tasks and counts them while keeping valid events and tasks", () => {
    const ics = calendar([
      "BEGIN:VEVENT",
      "UID:ok-event",
      "DTSTART:20261229T090000Z",
      "SUMMARY:Standup",
      "END:VEVENT",
      "BEGIN:VTODO",
      "UID:ok-task",
      "SUMMARY:Valid task",
      "END:VTODO",
      "BEGIN:VTODO",
      "UID:bad-date",
      "DUE:20260231T120000Z",
      "SUMMARY:Impossible date",
      "END:VTODO",
      "BEGIN:VTODO",
      "UID:due-and-duration",
      "DTSTART:20261229T090000Z",
      "DUE:20261230T090000Z",
      "DURATION:PT1H",
      "END:VTODO",
      "BEGIN:VTODO",
      "UID:duration-no-start",
      "DURATION:PT1H",
      "END:VTODO",
      "BEGIN:VTODO",
      "UID:due-before-start",
      "DTSTART:20261229T090000Z",
      "DUE:20261228T090000Z",
      "END:VTODO",
      "BEGIN:VTODO",
      "UID:due-other-value-type",
      "DTSTART;VALUE=DATE:20261229",
      "DUE:20261230T170000Z",
      "END:VTODO",
      "BEGIN:VTODO",
      "UID:completed-date-only",
      "COMPLETED;VALUE=DATE:20261229",
      "END:VTODO",
      "BEGIN:VTODO",
      "UID:completed-with-tzid",
      "COMPLETED;TZID=Europe/Stockholm:20261229T090000",
      "END:VTODO",
      "BEGIN:VTODO",
      "UID:completed-not-utc",
      "COMPLETED:20261229T090000",
      "END:VTODO",
      "BEGIN:VTODO",
      "UID:bad-status",
      "STATUS:BOGUS",
      "END:VTODO",
      "BEGIN:VTODO",
      "UID:bad-priority",
      "PRIORITY:10",
      "SUMMARY:High",
      "END:VTODO",
      "BEGIN:VTODO",
      "UID:bad-percent",
      "PERCENT-COMPLETE:101",
      "END:VTODO",
      "BEGIN:VTODO",
      "UID:bad-percent-value-type",
      "PERCENT-COMPLETE;VALUE=TEXT:50",
      "END:VTODO",
      "BEGIN:VTODO",
      "UID:dup-summary",
      "SUMMARY:A",
      "SUMMARY:B",
      "END:VTODO",
      "BEGIN:VTODO",
      "UID:bad-rrule-shape",
      "RRULE:FREQ=NOPE;COUNT=0;BYDAY=BOGUS",
      "END:VTODO",
      "BEGIN:VTODO",
      "UID:bad-sequence",
      "SEQUENCE:99999999999",
      "END:VTODO",
      "BEGIN:VTODO",
      "UID:control-character",
      "SUMMARY:Bell\u0001rings",
      "END:VTODO",
      "BEGIN:VTODO",
      "RECURRENCE-ID:20261229T090000Z",
      "SUMMARY:Override without UID",
      "END:VTODO",
      "BEGIN:VTODO",
      "UID:override-kind-mismatch",
      "DTSTART:20261229T090000Z",
      "RECURRENCE-ID;VALUE=DATE:20261229",
      "SUMMARY:Mismatched override",
      "END:VTODO",
      "BEGIN:VTODO",
      "UID:floating-start-utc-due",
      "DTSTART:20261229T090000",
      "DUE:20261230T170000Z",
      "END:VTODO",
      "BEGIN:VTODO",
      "UID:duplicate-count",
      "RRULE:FREQ=DAILY;COUNT=2;COUNT=3",
      "END:VTODO",
      "BEGIN:VTODO",
      "UID:count-and-until",
      "RRULE:FREQ=DAILY;COUNT=2;UNTIL=20261231T090000Z",
      "END:VTODO",
      "BEGIN:VTODO",
      "UID:impossible-until",
      "RRULE:FREQ=DAILY;UNTIL=20270230T999999Z",
      "END:VTODO",
      "BEGIN:VTODO",
      "UID:control-in-parameter",
      "DTSTART;TZID=Europe/Stock\u0001holm:20261229T090000",
      "SUMMARY:Parameter control",
      "END:VTODO",
    ]);
    const parsed = parseIcs(ics);
    expect(parsed.events.map((event) => event.uid)).toEqual(["ok-event"]);
    expect(parsed.todos.map((todo) => todo.uid)).toEqual(["ok-task"]);
    expect(parsed.skippedEvents).toBe(0);
    expect(parsed.skippedTodos).toBe(23);
  });

  it("keeps a recurring task override with its RECURRENCE-ID and RANGE", () => {
    const ics = calendar([
      "BEGIN:VTODO",
      "UID:weekly-report",
      "DTSTART:20261201T090000Z",
      "RRULE:FREQ=WEEKLY;BYDAY=TU;COUNT=10",
      "SUMMARY:Weekly report",
      "END:VTODO",
      "BEGIN:VTODO",
      "UID:weekly-report",
      "RECURRENCE-ID;RANGE=THISANDFUTURE:20261229T090000Z",
      "DTSTART:20261229T100000Z",
      "DUE:20261230T170000Z",
      "SUMMARY:Weekly report (moved)",
      "STATUS:NEEDS-ACTION",
      "END:VTODO",
    ]);
    const parsed = parseIcs(ics);
    expect(parsed.skippedTodos).toBe(0);
    expect(parsed.todos).toHaveLength(2);
    expect(parsed.todos[0]!.recurrence).toBe("FREQ=WEEKLY;BYDAY=TU;COUNT=10");
    expect(parsed.todos[1]).toMatchObject({
      uid: "weekly-report",
      summary: "Weekly report (moved)",
      recurrenceId: { value: "2026-12-29T09:00:00", kind: "date-time", utc: true },
      recurrenceRange: "THISANDFUTURE",
      status: "NEEDS-ACTION",
    });
  });


  it("rejects structural mistakes around VTODO", () => {
    const wrap = (body: string) => `BEGIN:VCALENDAR\r\n${body}\r\nEND:VCALENDAR`;
    expect(() => parseIcs("BEGIN:VTODO\r\nSUMMARY:Outside\r\nEND:VTODO")).toThrow(/directly inside VCALENDAR/);
    expect(() => parseIcs(wrap("BEGIN:VEVENT\r\nDTSTART:20261229T090000Z\r\nBEGIN:VTODO\r\nSUMMARY:Nested\r\nEND:VTODO\r\nEND:VEVENT")))
      .toThrow(/VTODO must be directly inside VCALENDAR/);
    expect(() => parseIcs(wrap("BEGIN:VTODO\r\nSUMMARY:Outer\r\nBEGIN:VEVENT\r\nDTSTART:20261229T090000Z\r\nEND:VEVENT\r\nEND:VTODO")))
      .toThrow(/VEVENT must be directly inside VCALENDAR/);
    expect(() => parseIcs(wrap("BEGIN:VTODO\r\nSUMMARY:Outer\r\nBEGIN:VTODO\r\nSUMMARY:Inner\r\nEND:VTODO\r\nEND:VTODO")))
      .toThrow(/directly inside VCALENDAR|nested/);
    expect(() => parseIcs(wrap("BEGIN:VTODO\r\nBEGIN:VTIMEZONE\r\nTZID:Europe/Stockholm\r\nEND:VTIMEZONE\r\nEND:VTODO")))
      .toThrow(/not allowed inside a VTODO/);
    expect(() => parseIcs("BEGIN:VCALENDAR\r\nBEGIN:VTODO\r\nSUMMARY:No end")).toThrow(/Missing END:VTODO/);
    expect(() => parseIcs(wrap("BEGIN:VTODO\r\nSUMMARY:No end"))).toThrow(/does not match/);
  });

  it("counts task starts against the 5000 task cap", () => {
    const many = ["BEGIN:VCALENDAR", ...Array.from({ length: 5001 }, (_, i) => `BEGIN:VTODO\r\nUID:t${i}\r\nEND:VTODO`), "END:VCALENDAR"].join("\r\n");
    expect(() => parseIcs(many)).toThrow(/more than 5000 tasks/);
  });
});
