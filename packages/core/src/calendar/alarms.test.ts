import { expect, it } from "vitest";
import { alarmList, alarmsIn, alarmText, moveAlarms, setAlarms } from "./alarms.js";
import { FeedReader } from "./feed.js";
import { parseIcs } from "./ics.js";

const alarm = (...lines: string[]) => ["BEGIN:VALARM", ...lines, "END:VALARM"], rings = (trigger: string, action = "DISPLAY") => alarm(`ACTION:${action}`, trigger);
const file = (...lines: string[]) => ["BEGIN:VCALENDAR", "VERSION:2.0", "BEGIN:VEVENT", "UID:a", "SUMMARY:x", "DTSTART:20260310T090000Z", "DTEND:20260310T100000Z", ...lines, "END:VEVENT", "END:VCALENDAR", ""].join("\r\n");
const at = Date.UTC(2026, 2, 10, 9), of = (...lines: string[]) => alarmText(parseIcs(file(...lines)).events[0]!.alarms, { date: at, start: at, end: at + 3_600_000 });

it("reads the alarms that ring at a time, in minutes before the date, the last one first", () => {
  expect(of(...rings("TRIGGER:-PT1H30M"), ...rings("TRIGGER;RELATED=END:-PT15M", "AUDIO"), ...rings("TRIGGER:-P1DT2H"), ...rings("TRIGGER;VALUE=DATE-TIME:20260310T085500Z"), ...rings("TRIGGER:PT0S"), ...rings("TRIGGER:-PT5M"))).toBe("-45, 0, 5, 90, 1560");
  // A mail, one that is off, one of a place, the date that stands for none, one that is damaged, and none at all.
  expect(of(...rings("TRIGGER:-PT5M", "EMAIL"), ...rings("TRIGGER:-PT5M", "NONE"), ...alarm("ACTION:DISPLAY", "TRIGGER:-PT5M", "X-APPLE-PROXIMITY:DEPART"), ...rings("TRIGGER;VALUE=DATE-TIME:19760401T005545Z"), ...rings("TRIGGER:soon"), ...alarm("ACTION:DISPLAY"))).toBeNull();
  expect(of()).toBeNull();
  expect([alarmsIn("-45, 0, 90"), alarmsIn("90,5"), alarmsIn("at noon"), alarmsIn(5), alarmsIn(undefined)]).toEqual([[-45, 0, 90], [], [], [], []]);
});

it("reads them in a subscription as well, where a damaged alarm costs nothing but itself", () => {
  const text = file(...rings("TRIGGER:-PT10M"), "BEGIN:VALARM", "ACTION:DISPLAY", "TRIGGER", "END:VALARM"), reader = new FeedReader(0);
  reader.write(Buffer.from(text));
  expect(reader.end()).toMatchObject({ skippedEvents: 0, events: [{ uid: "a", alarms: [{ after: -600_000, of: "start" }] }] });
});

it("moves one at a moment along with the date, and no other line", () => {
  const text = file(...rings("TRIGGER;VALUE=DATE-TIME:20260310T084500Z"), ...rings("TRIGGER:-PT5M"), ...rings("TRIGGER;VALUE=DATE-TIME:19760401T005545Z"));
  expect(moveAlarms(text, "VEVENT", at, 86_400_000).split("\n").filter((line) => !text.includes(line))).toEqual(["TRIGGER;VALUE=DATE-TIME:20260311T084500Z"]);
  expect([moveAlarms(text, "VEVENT", at, 0), moveAlarms(text, "VTODO", at, 5).includes("20260310T084500Z")]).toEqual([text, true]);
});

it("sets other alarms in place of those that Solum shows, and leaves every line of the rest", () => {
  const mail = rings("TRIGGER:-PT5M", "EMAIL"), sound = alarm("ACTION:AUDIO", "ATTACH;VALUE=URI:Basso", "TRIGGER:-PT1H", "X-WR-ALARMUID:k"), text = file("LOCATION:Main", ...sound, ...mail, ...rings("TRIGGER;RELATED=END:-PT15M"));
  const set = (wanted: number[], from = text) => setAlarms(from, "VEVENT", wanted, "Asia/Seoul"), triggers = (from: string) => from.split("\r\n").filter((line) => line.startsWith("TRIGGER"));
  expect(set([10, 0, 60]).split("\r\n")).toEqual(file("LOCATION:Main", ...sound, ...mail, ...alarm("ACTION:DISPLAY", "DESCRIPTION:x", "TRIGGER:-PT10M"), ...alarm("ACTION:DISPLAY", "DESCRIPTION:x", "TRIGGER:PT0S")).split("\r\n"));
  expect(set([])).toBe(file("LOCATION:Main", ...mail));
  expect([triggers(set([1440, -540])), set([60, -45])]).toEqual([["TRIGGER:-PT5M", "TRIGGER:-PT1440M", "TRIGGER:PT540M"], text]);
  // A whole day begins at midnight here. The fixed moment of a row is about its first time only, so it is not shown and stays.
  const row = file("RRULE:FREQ=DAILY", ...rings("TRIGGER;VALUE=DATE-TIME:20260310T084500Z"), ...rings("TRIGGER:-PT5M")).replace("DTSTART:20260310T090000Z", "DTSTART;VALUE=DATE:20260310").replace(/DTEND.*\r\n/, "");
  expect(triggers(set([900], row))).toEqual(["TRIGGER;VALUE=DATE-TIME:20260310T084500Z", "TRIGGER:-PT900M"]);
  // A task counts from when it is due, also with a start before that.
  const task = file("DUE:20260310T120000Z", ...rings("TRIGGER:-PT5M")).replaceAll("VEVENT", "VTODO").replace(/DTEND.*\r\n/, "");
  expect(triggers(setAlarms(task, "VTODO", [185, 30], "Asia/Seoul"))).toEqual(["TRIGGER:-PT5M", "TRIGGER;RELATED=END:-PT30M"]);
  expect([alarmList("60, 10, 10"), alarmList("soon")]).toEqual(["10, 60", ""]);
});
