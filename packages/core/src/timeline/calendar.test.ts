import { describe, expect, it } from "vitest";
import {
  dayKey, dayStartOf, daysInMonth, firstWeekdayOf, hourContains, hourOf, hoursOfDay, isFutureDay, minuteOf, minutesInHour, monthOf,
  recordedDayStarts, recordedHourStarts, sameDay, selectDay, selectHour, shiftDay, shiftMonth, weekdayOf,
} from "./calendar.js";

const HOUR = 3_600_000;
const at = (iso: string) => Date.parse(iso);
const wall = (zone: string, time: number) => new Intl.DateTimeFormat("en-CA", {
  timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
}).format(time);

describe("the calendar month grid", () => {
  it("gives six weeks from the first weekday before or on the first of the month", () => {
    const seoul = "Asia/Seoul";
    // 2027-01-01 is a Friday.
    const sunday = daysInMonth(at("2027-01-01T00:00:00+09:00"), seoul, 0);
    expect(sunday).toHaveLength(42);
    expect(dayKey(sunday[0]!, seoul)).toBe("2026-12-27");
    expect(weekdayOf(sunday[0]!, seoul)).toBe(0);
    expect(sunday.map((day) => dayKey(day, seoul)).indexOf("2027-01-01")).toBe(5);
    expect(dayKey(sunday[41]!, seoul)).toBe("2027-02-06");
    // A language that starts the week on Monday begins the grid one day later.
    const monday = daysInMonth(at("2027-01-01T00:00:00+09:00"), seoul, 1);
    expect(dayKey(monday[0]!, seoul)).toBe("2026-12-28");
    expect(weekdayOf(monday[0]!, seoul)).toBe(1);
    expect(monday.every((day) => day === dayStartOf(day, seoul))).toBe(true);
    // Every day is a local midnight, also across a clock change.
    const march = daysInMonth(at("2026-03-15T12:00:00-04:00"), "America/New_York", 0);
    expect(march.every((day) => wall("America/New_York", day).endsWith("00:00"))).toBe(true);
  });

  it("finds a month's start, moves by months and by days across year and month ends", () => {
    const seoul = "Asia/Seoul";
    expect(dayKey(monthOf(at("2027-01-31T23:59:00+09:00"), seoul), seoul)).toBe("2027-01-01");
    expect(monthOf(at("2027-01-31T23:59:00+09:00"), seoul)).toBe(at("2027-01-01T00:00:00+09:00"));
    expect(dayKey(shiftMonth(at("2027-01-01T00:00:00+09:00"), -1, seoul), seoul)).toBe("2026-12-01");
    expect(dayKey(shiftMonth(at("2027-01-01T00:00:00+09:00"), 1, seoul), seoul)).toBe("2027-02-01");
    expect(dayKey(shiftMonth(at("2026-12-01T00:00:00+09:00"), 13, seoul), seoul)).toBe("2028-01-01");
    expect(dayKey(shiftDay(at("2027-01-31T18:30:00+09:00"), 1, seoul), seoul)).toBe("2027-02-01");
    expect(dayKey(shiftDay(at("2027-01-01T00:10:00+09:00"), -1, seoul), seoul)).toBe("2026-12-31");
    expect(dayStartOf(at("2027-03-01T05:00:00+09:00"), seoul)).toBe(at("2027-03-01T00:00:00+09:00"));
  });

  it("starts weeks on the day a language does", () => {
    expect(firstWeekdayOf("en-US")).toBe(0);
    expect(firstWeekdayOf("ko-KR")).toBe(0);
    expect(firstWeekdayOf("ja-JP")).toBe(0);
    expect(firstWeekdayOf("de-DE")).toBe(1);
    expect(firstWeekdayOf("sv-SE")).toBe(1);
  });
});

describe("the hours of a local day", () => {
  it("has 24 hours that cover the day without a break", () => {
    const seoul = "Asia/Seoul";
    const day = at("2027-01-02T15:40:00+09:00");
    const hours = hoursOfDay(day, seoul);
    expect(hours).toHaveLength(24);
    expect(hours[0]!.start).toBe(at("2027-01-02T00:00:00+09:00"));
    expect(hours[23]!.end).toBe(at("2027-01-03T00:00:00+09:00"));
    expect(wall(seoul, hours[9]!.start)).toBe("2027-01-02, 09:00");
    expect(hours.every((hour, index) => index === 0 || hour.start === hours[index - 1]!.end)).toBe(true);
    expect(hours.every((hour) => hour.end - hour.start === HOUR)).toBe(true);
    expect(hours[9]).toEqual({ start: at("2027-01-02T09:00:00+09:00"), end: at("2027-01-02T10:00:00+09:00") });
    expect(hourContains(hours[9]!, at("2027-01-02T09:59:59+09:00"))).toBe(true);
    expect(hourContains(hours[9]!, at("2027-01-02T10:00:00+09:00"))).toBe(false);
    expect(hourOf(at("2027-01-02T09:30:00+09:00"), seoul)?.start).toBe(at("2027-01-02T09:00:00+09:00"));
  });

  it("leaves out the hour a clock skips in spring and keeps both that repeat in autumn", () => {
    const zone = "America/New_York";
    const spring = hoursOfDay(at("2026-03-08T12:00:00-04:00"), zone);
    expect(spring).toHaveLength(23);
    expect(spring.map((hour) => wall(zone, hour.start).slice(-5))).not.toContain("02:00");
    expect(spring[1]!.start).toBe(at("2026-03-08T01:00:00-05:00"));
    expect(spring[2]!.start).toBe(at("2026-03-08T03:00:00-04:00"));
    expect(spring.at(-1)!.end).toBe(at("2026-03-09T00:00:00-04:00"));
    const autumn = hoursOfDay(at("2026-11-01T12:00:00-05:00"), zone);
    expect(autumn).toHaveLength(25);
    const oneFour = autumn.filter((hour) => wall(zone, hour.start).slice(-5) === "01:00");
    expect(oneFour).toHaveLength(2);
    expect(oneFour.map((hour) => hour.start)).toEqual([at("2026-11-01T01:00:00-04:00"), at("2026-11-01T01:00:00-05:00")]);
    expect(oneFour.every((hour) => hour.end - hour.start === HOUR)).toBe(true);
    expect(autumn.at(-1)!.end).toBe(at("2026-11-02T00:00:00-05:00"));
  });

  it("handles a clock that moves by half an hour", () => {
    const zone = "Australia/Lord_Howe";
    // 2026-10-04: clocks go from 02:00 to 02:30.
    const day = hoursOfDay(at("2026-10-04T12:00:00+11:00"), zone);
    expect(day.at(-1)!.end).toBe(at("2026-10-05T00:00:00+11:00"));
    expect(day.every((hour, index) => index === 0 || hour.start === day[index - 1]!.end)).toBe(true);
    expect(day.reduce((sum, hour) => sum + (hour.end - hour.start), 0)).toBe(23.5 * HOUR);
    // The hour that holds the jump follows the clock onto the half hour, and still lists the minutes that exist.
    const jumped = day.find((hour) => hour.start <= at("2026-10-04T02:30:00+11:00") && at("2026-10-04T02:30:00+11:00") < hour.end)!;
    expect(jumped.start).toBe(at("2026-10-04T01:00:00+10:30"));
    expect(jumped.end).toBe(at("2026-10-04T03:00:00+11:00"));
    const minutes = minutesInHour(jumped, zone);
    expect(minutes).toHaveLength(60);
    expect(minutes[0]).toBe(0);
    expect(minutes.at(-1)).toBe(59);
    expect(selectHour(jumped, 59, zone)).toBe(at("2026-10-04T01:59:00+10:30"));
    // The hour after it starts on the hour again, as every later hour does.
    expect(day.every((hour) => minuteOf(hour.start, zone) === 0)).toBe(true);
  });

  it("lists the minutes of an hour and takes the nearest one that exists", () => {
    const seoul = "Asia/Seoul";
    const hour = hoursOfDay(at("2027-01-02T09:00:00+09:00"), seoul)[9]!;
    expect(minutesInHour(hour, seoul)).toHaveLength(60);
    expect(minuteOf(selectHour(hour, 37, seoul), seoul)).toBe(37);
    expect(selectHour(hour, 6, seoul)).toBe(at("2027-01-02T09:06:00+09:00"));
    expect(selectHour(hour, 59, seoul)).toBe(at("2027-01-02T09:59:00+09:00"));
    expect(selectHour(hour, 0, seoul)).toBe(at("2027-01-02T09:00:00+09:00"));
  });
});

describe("choosing a moment", () => {
  it("keeps the hour, minute and second on another day, and leaves the same day alone", () => {
    const seoul = "Asia/Seoul";
    const chosen = at("2027-01-02T09:15:40+09:00");
    expect(selectDay(at("2027-01-02T00:00:00+09:00"), chosen, seoul)).toBe(chosen);
    expect(selectDay(at("2027-01-05T00:00:00+09:00"), chosen, seoul)).toBe(at("2027-01-05T09:15:40+09:00"));
    expect(sameDay(at("2027-01-02T00:00:00+09:00"), chosen, seoul)).toBe(true);
    expect(sameDay(at("2027-01-03T00:00:00+09:00"), chosen, seoul)).toBe(false);
  });

  it("takes the first of a time that comes twice and moves on from one that is skipped", () => {
    const zone = "America/New_York";
    const before = at("2026-10-31T01:30:00-04:00");
    // 01:30 happens twice on 2026-11-01; the earlier, daylight one is chosen.
    expect(selectDay(at("2026-11-01T00:00:00-04:00"), before, zone)).toBe(at("2026-11-01T01:30:00-04:00"));
    const skipped = at("2026-03-07T02:30:00-05:00");
    // 02:30 does not happen on 2026-03-08; the time moves on to 03:30.
    expect(selectDay(at("2026-03-08T00:00:00-05:00"), skipped, zone)).toBe(at("2026-03-08T03:30:00-04:00"));
    // A usual day across the change keeps its clock time.
    expect(selectDay(at("2026-03-09T00:00:00-04:00"), skipped, zone)).toBe(at("2026-03-09T02:30:00-04:00"));
  });

  it("says which days are still to come", () => {
    const seoul = "Asia/Seoul";
    const now = at("2027-01-02T12:00:00+09:00");
    expect(isFutureDay(at("2027-01-02T00:00:00+09:00"), now, seoul)).toBe(false);
    expect(isFutureDay(at("2027-01-01T00:00:00+09:00"), now, seoul)).toBe(false);
    expect(isFutureDay(at("2027-01-03T00:00:00+09:00"), now, seoul)).toBe(true);
    // The same instant can be another day in another zone.
    expect(isFutureDay(at("2027-01-03T00:00:00+09:00"), at("2027-01-02T14:30:00Z"), "America/Los_Angeles")).toBe(false);
  });

  it("marks the days and hours that hold captures, also two hours with one clock time", () => {
    const zone = "America/New_York";
    const morning = at("2026-11-01T00:20:00-04:00"), first = at("2026-11-01T01:10:00-04:00"), second = at("2026-11-01T01:10:00-05:00");
    expect([...recordedDayStarts([morning, first, second], zone)]).toEqual([at("2026-11-01T00:00:00-04:00")]);
    expect([...recordedHourStarts([first], zone)]).toEqual([at("2026-11-01T01:00:00-04:00")]);
    expect([...recordedHourStarts([second], zone)]).toEqual([at("2026-11-01T01:00:00-05:00")]);
    expect([...recordedHourStarts([morning, first, second], zone)].sort()).toEqual([
      at("2026-11-01T00:00:00-04:00"), at("2026-11-01T01:00:00-04:00"), at("2026-11-01T01:00:00-05:00"),
    ]);
  });
});
