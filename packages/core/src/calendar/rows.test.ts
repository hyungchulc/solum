import { describe, expect, it } from "vitest";
import { parseIcs } from "./ics.js";
import { occurrencesOf } from "./recurrence.js";
import { asNewer, changeFile, guestsIn, openFile, sameFile, type RowPatch, type RowScope } from "./rows.js";

const NOW = Date.UTC(2026, 0, 2), HERE = "Asia/Seoul", BERLIN = "DTSTART;TZID=Europe/Berlin:20260309T090000|DTEND;TZID=Europe/Berlin:20260309T100000";
const file = (...events: string[]) => ["BEGIN:VCALENDAR", "VERSION:2.0", ...events.flatMap((lines) => ["BEGIN:VEVENT", "UID:a", "SUMMARY:Standup", ...lines.split("|"), "END:VEVENT"]), "END:VCALENDAR", ""].join("\r\n");
const open = (text: string) => openFile(parseIcs(text), text)!;
const change = (text: string, op: "edit" | "delete", scope: RowScope, day: string, patch: RowPatch = {}) => changeFile(open(text), { op, scope, day, patch }, NOW, HERE, "new");
const done = (...given: Parameters<typeof change>) => { const result = change(...given); if (typeof result === "string") throw new Error(result); return result; };
const lines = (text = "") => text.replace(/\r\n /g, "").split("\r\n").filter((line) => line && !/^(LAST-MODIFIED|DTSTAMP|CREATED|VERSION|BEGIN:VCAL|END:VCAL)/.test(line));
/** Day, start and title of each one, the way that Solum reads the file. */
const dates = (text = "", to = Date.UTC(2026, 4, 1)) => occurrencesOf(parseIcs(text).events, { from: 0, to }, HERE).found.map(({ day, startAt, event }) => `${day} ${startAt.slice(5, 16)} ${event.summary}`).sort();
const alarm = "X-OTHER;A=\"b:c\":kept|BEGIN:VALARM|ACTION:DISPLAY|TRIGGER:-PT10M|DESCRIPTION:Soon|END:VALARM";

it("changes one time of a row beside it, and leaves everything else in the file as it was", () => {
  const text = file(`${BERLIN}|RRULE:FREQ=WEEKLY;COUNT=4|EXDATE;TZID=Europe/Berlin:20260330T090000|SEQUENCE:2|${alarm}`), made = done(text, "edit", "one", "2026-03-16", { title: "Late; standup", when: "2026-03-16T10:00:00.000Z/2026-03-16T10:30:00.000Z" });
  expect(lines(made.text)).toEqual([...lines(text).map((line) => line), "BEGIN:VEVENT", "UID:a", "SUMMARY:Late\\; standup", "DTSTART;TZID=Europe/Berlin:20260316T110000", "DTEND;TZID=Europe/Berlin:20260316T113000", "SEQUENCE:3", ...alarm.split("|").slice(0, 1),
    "RECURRENCE-ID;TZID=Europe/Berlin:20260316T090000", ...alarm.split("|").slice(1), "END:VEVENT"]);
  // Once more: the same one is changed, and not a second one made.
  const again = done(made.text!, "edit", "one", "2026-03-16", { location: "Room 2" });
  expect([lines(again.text).filter((line) => line.startsWith("RECURRENCE-ID")).length, dates(again.text)]).toEqual([1, ["2026-03-09 03-09T08:00 Standup", "2026-03-16 03-16T10:00 Late; standup", "2026-03-23 03-23T08:00 Standup"]]);
  expect(change(made.text!, "edit", "one", "2026-03-16", { title: "Late; standup" })).toBe("same");
  expect([change(text, "edit", "one", "2026-03-30", { title: "x" }), change(text, "edit", "one", "", { title: "x" })]).toEqual(["gone", "gone"]);
});

it("takes one time out, also one that was changed before, and the whole file with the last one", () => {
  const text = file(`${BERLIN}|RRULE:FREQ=WEEKLY;COUNT=2|EXDATE;TZID=Europe/Berlin:20260323T090000`, "RECURRENCE-ID;TZID=Europe/Berlin:20260316T090000|DTSTART;TZID=Europe/Berlin:20260317T090000"), made = done(text, "delete", "one", "2026-03-16");
  expect([dates(made.text), lines(made.text).filter((line) => /^(EXDATE|RECURR)/.test(line))]).toEqual([["2026-03-09 03-09T08:00 Standup"], ["EXDATE;TZID=Europe/Berlin:20260323T090000", "EXDATE;TZID=Europe/Berlin:20260316T090000"]]);
  expect(done(made.text!, "delete", "one", "2026-03-09").text).toBeUndefined();
  expect(lines(done(file("DTSTART;VALUE=DATE:20260309|RRULE:FREQ=DAILY"), "delete", "one", "2026-03-12").text)).toContain("EXDATE;VALUE=DATE:20260312");
});

it("changes a whole row over the change of the clocks, with what was taken out or moved in it", () => {
  const text = file(`${BERLIN}|RRULE:FREQ=WEEKLY;BYDAY=MO;UNTIL=20260427T070000Z|EXDATE;TZID=Europe/Berlin:20260323T090000`, "RECURRENCE-ID;TZID=Europe/Berlin:20260330T090000|DTSTART;TZID=Europe/Berlin:20260331T150000|DTEND;TZID=Europe/Berlin:20260331T160000",
    "RECURRENCE-ID:20260406T070000Z|DTSTART;TZID=Europe/Berlin:20260406T090000|DTEND;TZID=Europe/Berlin:20260406T100000|DESCRIPTION:own notes").replace(/SUMMARY:Standup(?=\r\nRECURRENCE-ID;)/, "SUMMARY:Special");
  // The one of 16 March is moved to Tuesday, 11:00 on the wall, and takes two hours.
  const made = done(text, "edit", "all", "2026-03-16", { title: "Sync", notes: "all", when: "2026-03-17T10:00:00.000Z/2026-03-17T12:00:00.000Z" });
  expect(dates(made.text)).toEqual(["2026-03-10 03-10T10:00 Sync", "2026-03-17 03-17T10:00 Sync", "2026-03-31 03-31T13:00 Special", "2026-04-07 04-07T09:00 Sync", "2026-04-14 04-14T09:00 Sync", "2026-04-21 04-21T09:00 Sync", "2026-04-28 04-28T09:00 Sync"]);
  expect(lines(made.text).filter((line) => /^(DTSTART|DTEND|RRULE|EXDATE|RECURR|DESC)/.test(line))).toEqual([
    "DTSTART;TZID=Europe/Berlin:20260310T110000", "DTEND;TZID=Europe/Berlin:20260310T130000", "RRULE:FREQ=WEEKLY;BYDAY=TU;UNTIL=20260428T090000Z", "DESCRIPTION:all", "EXDATE;TZID=Europe/Berlin:20260324T110000",
    "RECURRENCE-ID;TZID=Europe/Berlin:20260331T110000", "DTSTART;TZID=Europe/Berlin:20260331T150000", "DTEND;TZID=Europe/Berlin:20260331T160000", "DESCRIPTION:all",
    "RECURRENCE-ID;TZID=Europe/Berlin:20260407T110000", "DTSTART;TZID=Europe/Berlin:20260407T110000", "DTEND;TZID=Europe/Berlin:20260407T130000", "DESCRIPTION:own notes",
  ]);
  expect(made.moved("2026-03-16")).toEqual({ uid: "a", day: "2026-03-17" });
});

it("splits a row at one day, so what was before stays, and counts what is left", () => {
  const text = file(`${BERLIN}|RRULE:FREQ=WEEKLY;COUNT=6|EXDATE;TZID=Europe/Berlin:20260316T090000,20260406T090000|${alarm}`, "RECURRENCE-ID;TZID=Europe/Berlin:20260330T090000|DTSTART;TZID=Europe/Berlin:20260401T090000");
  const made = done(text, "edit", "following", "2026-03-23", { title: "New", when: "2026-03-23T12:00:00.000Z/2026-03-23T13:00:00.000Z" });
  expect([dates(made.text), dates(made.made!.text)]).toEqual([["2026-03-09 03-09T08:00 Standup"], ["2026-03-23 03-23T12:00 New", "2026-03-30 04-01T07:00 New", "2026-04-13 04-13T11:00 New"]]);
  expect(lines(made.text).filter((line) => /^(RRULE|EXDATE)/.test(line))).toEqual(["RRULE:FREQ=WEEKLY;UNTIL=20260323T075959Z", "EXDATE;TZID=Europe/Berlin:20260316T090000"]);
  expect(lines(made.made!.text).filter((line) => /^(UID|RRULE|EXDATE|X-OTHER|TRIGGER)/.test(line))).toEqual(["UID:new", "RRULE:FREQ=WEEKLY;COUNT=4", "X-OTHER;A=\"b:c\":kept", "EXDATE;TZID=Europe/Berlin:20260406T130000", "TRIGGER:-PT10M", "UID:new"]);
  expect([made.moved("2026-03-09"), made.moved("2026-03-30")]).toEqual([{ uid: "a", day: "2026-03-09" }, { uid: "new", day: "2026-03-30" }]);
  const ended = done(text, "delete", "following", "2026-03-23");
  expect([dates(ended.text), ended.made]).toEqual([["2026-03-09 03-09T08:00 Standup"], undefined]);
  // From the first one on, it is all of them.
  expect([done(text, "delete", "following", "2026-03-09").text, done(text, "edit", "following", "2026-03-09", { title: "All" }).made]).toEqual([undefined, undefined]);
  const days = done(file("DTSTART;VALUE=DATE:20260309|DTEND;VALUE=DATE:20260311|RRULE:FREQ=DAILY;INTERVAL=3;UNTIL=20260324"), "edit", "following", "2026-03-15", { when: "2026-03-16/2026-03-16" });
  expect([lines(days.text).filter((line) => /^RRULE/.test(line)), dates(days.made!.text)]).toEqual([["RRULE:FREQ=DAILY;INTERVAL=3;UNTIL=20260314"], ["2026-03-16 03-16 Standup", "2026-03-19 03-19 Standup", "2026-03-22 03-22 Standup", "2026-03-25 03-25 Standup"]]);
  expect(lines(done(file("DTSTART:20260309T090000|RRULE:FREQ=DAILY"), "edit", "following", "2026-03-12", { title: "x" }).text)).toContain("RRULE:FREQ=DAILY;UNTIL=20260312T085959");
});

describe("what a rule cannot follow is left as it is", () => {
  const row = (rule: string) => file(`${BERLIN}|RRULE:${rule}`), at = (when: string) => ({ when: `${when}:00.000Z/${when.replace(/T\d\d/, (hour) => `T${String(Number(hour.slice(1)) + 1).padStart(2, "0")}`)}:00.000Z` });
  it.each([
    // Two days a week: only one of them is meant.
    ["FREQ=WEEKLY;BYDAY=MO,WE", "2026-03-16", at("2026-03-17T08:00"), "cannot"], ["FREQ=MONTHLY;BYDAY=2MO", "2026-03-09", at("2026-03-10T08:00"), "cannot"],
    ["FREQ=MONTHLY;BYMONTHDAY=9", "2026-03-09", at("2026-03-30T07:00"), "cannot"], ["FREQ=DAILY;BYDAY=MO,TU,WE,TH,FR", "2026-03-10", at("2026-03-14T08:00"), "cannot"],
    ["FREQ=WEEKLY", "2026-03-16", { when: "2026-03-16" }, "cannot"], ["FREQ=DAILY", "2026-03-16", at("2026-09-16T08:00"), "cannot"],
    ["FREQ=WEEKLY;BYDAY=MO,WE", "2026-03-16", at("2026-03-16T09:00"), "RRULE:FREQ=WEEKLY;BYDAY=MO,WE"], ["FREQ=MONTHLY;BYMONTHDAY=9", "2026-03-09", at("2026-03-12T08:00"), "RRULE:FREQ=MONTHLY;BYMONTHDAY=12"],
    ["FREQ=YEARLY;BYMONTH=3;BYMONTHDAY=9", "2026-03-09", at("2026-03-12T08:00"), "RRULE:FREQ=YEARLY;BYMONTH=3;BYMONTHDAY=12"], ["FREQ=DAILY", "2026-03-16", at("2026-03-18T08:00"), "RRULE:FREQ=DAILY"],
  ])("%s %s", (rule, day, patch, expected) => {
    const made = change(row(rule), "edit", "all", day, patch);
    expect(typeof made === "string" ? made : lines(made.text).find((line) => line.startsWith("RRULE"))).toBe(expected);
  });
  it("such as a file that Solum does not understand in full", () => {
    for (const text of [file(`${BERLIN}|RRULE:FREQ=WEEKLY`).replace("VERSION:2.0", "VERSION:2.0\r\nMETHOD:REQUEST"), file(`${BERLIN}|RRULE:FREQ=WEEKLY`, "RECURRENCE-ID;RANGE=THISANDFUTURE;TZID=Europe/Berlin:20260316T090000|DTSTART:20260316T090000Z"), file("RECURRENCE-ID:20260316T090000Z|DTSTART:20260316T090000Z"),
      file(`${BERLIN}|RRULE:FREQ=WEEKLY|EXRULE:FREQ=MONTHLY`), file(`${BERLIN}|RRULE:FREQ=WEEKLY|STATUS:CANCELLED`)]) expect(open(text)).toBeUndefined();
    expect(change(file(`${BERLIN}|RRULE:FREQ=HOURLY`), "edit", "all", "2026-03-09", { title: "x" })).toBe("cannot");
    expect(change(file("DTSTART;TZID=Mars/Base:20260309T090000|RRULE:FREQ=DAILY"), "delete", "one", "2026-03-09")).toBe("cannot");
  });
});

it("changes an event with guests that does not repeat, names them, and numbers the change", () => {
  const text = file(`${BERLIN}|ORGANIZER;CN="Ann, the boss":mailto:ann@example.com|ATTENDEE;PARTSTAT=ACCEPTED;CN=Bo:mailto:Bo@example.com|ATTENDEE:mailto:ann@example.com`), made = done(text, "edit", "all", "", { title: "Moved", when: "2026-03-10T08:00:00.000Z/2026-03-10T09:00:00.000Z" });
  expect(open(text).guests).toEqual([{ address: "ann@example.com", name: "Ann, the boss", organizer: true }, { address: "Bo@example.com", name: "Bo" }]);
  expect(lines(made.text)).toEqual(lines(text).map((line) => line.replace("Standup", "Moved").replace(/20260309/, "20260310")).toSpliced(-1, 0, "SEQUENCE:1"));
  expect([done(text, "delete", "all", "").text, change(text, "edit", "all", "", { title: "Standup" }), guestsIn(file(BERLIN))]).toEqual([undefined, "same", []]);
});

it("takes an earlier text for a newer version, and sees when a server has only written it in another way", () => {
  const text = file(`${BERLIN}|RRULE:FREQ=WEEKLY|SEQUENCE:2`), later = text.replace("SEQUENCE:2", "SEQUENCE:7").replace("Standup", "x");
  expect(lines(asNewer(text, later, NOW))).toEqual(lines(text).map((line) => line.replace("SEQUENCE:2", "SEQUENCE:8")));
  expect([sameFile(text, asNewer(text, later, NOW)), sameFile(text, later), sameFile(text, "?")]).toEqual([true, false, false]);
});
