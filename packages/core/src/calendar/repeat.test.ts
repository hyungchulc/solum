import { describe, expect, it } from "vitest";
import { atOfDue, comingUp, dueOfAt, hasMissed, movedSeries, nextOf, ownRule, planFrom, planOf, readRepeat, ruleOf, type RepeatPlan } from "./repeat.js";

const SEOUL = "Asia/Seoul", BERLIN = "Europe/Berlin", NEW_YORK = "America/New_York";
const at = (day: string, zone = SEOUL) => Date.parse(dueOfAt(`${day}T12:00`, zone));
/** The next dates of a series that is always done on its day. */
const dates = (plan: RepeatPlan, from: string, most = 4, zone = SEOUL) => comingUp({ rule: ruleOf(plan)!, at: from }, most, at(from.slice(0, 10), zone), zone);

describe("how a task repeats", () => {
  it.each<[string, RepeatPlan, string, string[]]>([
    ["each day", { unit: "day", every: 1 }, "2026-01-30", ["2026-01-31", "2026-02-01", "2026-02-02"]],
    ["every second Friday", { unit: "week", every: 2, days: [5] }, "2026-01-02", ["2026-01-16", "2026-01-30", "2026-02-13"]],
    ["on two days of a week", { unit: "week", every: 1, days: [4, 1] }, "2026-01-05", ["2026-01-08", "2026-01-12", "2026-01-15"]],
    ["on the 5th", { unit: "month", every: 1, on: { day: 5 } }, "2026-01-05", ["2026-02-05", "2026-03-05", "2026-04-05"]],
    ["on the last day", { unit: "month", every: 1, on: "last" }, "2026-01-31", ["2026-02-28", "2026-03-31", "2026-04-30"]],
    ["on the second Tuesday", { unit: "month", every: 1, on: { nth: 2, weekday: 2 } }, "2026-01-13", ["2026-02-10", "2026-03-10", "2026-04-14"]],
    ["on the last Friday of every third month", { unit: "month", every: 3, on: { nth: -1, weekday: 5 } }, "2026-01-30", ["2026-04-24", "2026-07-31", "2026-10-30"]],
    ["each year", { unit: "year", every: 1, month: 12, day: 31 }, "2026-12-31", ["2027-12-31", "2028-12-31", "2029-12-31"]],
  ])("comes %s", (_, plan, from, next) => {
    expect(dates(plan, from, 3)).toEqual(next);
    expect(planOf(ruleOf(plan)!, from)).toEqual({ ...plan, ...(plan.days && { days: [...plan.days].sort() }) });
  });

  it("falls on the last day of a month that is too short, and on 28 February in a year without a 29th", () => {
    expect(dates({ unit: "month", every: 1, on: { day: 31 } }, "2026-01-31")).toEqual(["2026-02-28", "2026-03-31", "2026-04-30", "2026-05-31"]);
    expect(dates({ unit: "month", every: 1, on: { day: 30 } }, "2027-12-30")).toEqual(["2028-01-30", "2028-02-29", "2028-03-30", "2028-04-30"]);
    expect(dates({ unit: "year", every: 1, month: 2, day: 29 }, "2024-02-29")).toEqual(["2025-02-28", "2026-02-28", "2027-02-28", "2028-02-29"]);
    // Another program reads the rule in the same way, because it is one of the standard.
    expect(ruleOf({ unit: "month", every: 1, on: { day: 31 } })).toBe("FREQ=MONTHLY;BYMONTHDAY=28,29,30,31;BYSETPOS=-1");
    // From a date in a short month, it still knows what it is about.
    expect(planOf("FREQ=MONTHLY;BYMONTHDAY=28,29,30,31;BYSETPOS=-1", "2026-02-28")).toMatchObject({ on: { day: 31 } });
  });

  it("keeps the time on the wall when the clocks change, and a day in every zone", () => {
    const weekly = { rule: "FREQ=WEEKLY;BYDAY=SU", at: "2026-03-22T02:30" };
    expect(comingUp(weekly, 2, at("2026-03-22", BERLIN), BERLIN)).toEqual(["2026-03-29T02:30", "2026-04-05T02:30"]);
    // The hour that is skipped is as late after the change as it was meant, and the week after it is the usual one again.
    expect(["2026-03-22", "2026-03-29", "2026-04-05"].map((day) => dueOfAt(`${day}T02:30`, BERLIN))).toEqual(["2026-03-22T01:30:00.000Z", "2026-03-29T01:30:00.000Z", "2026-04-05T00:30:00.000Z"]);
    // The one that comes twice in autumn is the first of them.
    expect([dueOfAt("2026-10-25T02:30", BERLIN), atOfDue("2026-10-25T01:30:00.000Z", BERLIN)]).toEqual(["2026-10-25T00:30:00.000Z", "2026-10-25T02:30"]);
    for (const zone of [SEOUL, BERLIN, NEW_YORK, "Pacific/Kiritimati"]) {
      expect([atOfDue("2026-01-05", zone), dueOfAt("2026-01-05", zone), dates({ unit: "day", every: 1 }, "2026-03-07", 2, zone)]).toEqual(["2026-01-05", "2026-01-05", ["2026-03-08", "2026-03-09"]]);
    }
  });

  it("gives one for all that were missed, and never one that has passed", () => {
    const rent = { rule: "FREQ=MONTHLY;BYMONTHDAY=5", at: "2026-01-05" };
    expect(nextOf(rent, at("2026-04-01"), SEOUL)?.at).toBe("2026-04-05");
    // What is due today counts as done with it. What is due later today does not.
    expect(nextOf(rent, at("2026-04-05"), SEOUL)?.at).toBe("2026-05-05");
    const pill = { rule: "FREQ=DAILY", at: "2026-01-05T20:00" };
    expect([nextOf(pill, at("2026-01-06"), SEOUL)?.at, nextOf(pill, Date.parse(dueOfAt("2026-01-06T20:00", SEOUL)), SEOUL)?.at]).toEqual(["2026-01-06T20:00", "2026-01-07T20:00"]);
    // Done before its day, the next one is the one after it.
    expect(nextOf(rent, at("2025-12-20"), SEOUL)?.at).toBe("2026-02-05");
    expect(["2026-02-05", "2026-02-06"].map((day) => hasMissed(rent, at(day), SEOUL))).toEqual([false, true]);
    expect(comingUp(rent, 2, at("2026-04-01"), SEOUL)).toEqual(["2026-04-05", "2026-05-05"]);
  });

  it("ends after a number, which counts the missed ones too, or with a day", () => {
    const three = { rule: "FREQ=MONTHLY;BYMONTHDAY=5;COUNT=3", at: "2026-01-05" };
    expect(nextOf(three, at("2026-01-05"), SEOUL)).toEqual({ at: "2026-02-05", rule: "FREQ=MONTHLY;BYMONTHDAY=5;COUNT=2" });
    expect(nextOf(three, at("2026-02-20"), SEOUL)).toEqual({ at: "2026-03-05", rule: "FREQ=MONTHLY;BYMONTHDAY=5;COUNT=1" });
    expect([nextOf(three, at("2026-03-20"), SEOUL), comingUp(three, 9, at("2026-01-05"), SEOUL)]).toEqual([undefined, ["2026-02-05", "2026-03-05"]]);
    expect(dates({ unit: "week", every: 1, days: [1], until: "2026-01-19" }, "2026-01-05")).toEqual(["2026-01-12", "2026-01-19"]);
  });

  it("can count from the day on which it was done", () => {
    const haircut = { rule: ruleOf({ unit: "week", every: 6 }, true)!, at: "2026-01-05", fromDone: true as const };
    expect(nextOf(haircut, at("2026-01-20"), SEOUL)).toEqual({ at: "2026-03-03", rule: "FREQ=WEEKLY;INTERVAL=6" });
    expect(nextOf(haircut, at("2026-01-02"), SEOUL)?.at).toBe("2026-02-13");
    expect(comingUp(haircut, 3, at("2026-01-05"), SEOUL)).toEqual(["2026-02-16", "2026-03-30", "2026-05-11"]);
    expect(nextOf({ rule: "FREQ=MONTHLY;COUNT=2", at: "2026-01-10T09:00", fromDone: true }, at("2026-01-31"), SEOUL)).toEqual({ at: "2026-02-28T09:00", rule: "FREQ=MONTHLY;COUNT=1" });
    expect([nextOf({ rule: "FREQ=DAILY;COUNT=1", at: "2026-01-10", fromDone: true }, at("2026-01-10"), SEOUL), nextOf({ rule: "FREQ=DAILY;INTERVAL=3;UNTIL=20260112", at: "2026-01-10", fromDone: true }, at("2026-01-10"), SEOUL)]).toEqual([undefined, undefined]);
    expect(hasMissed(haircut, at("2026-12-01"), SEOUL)).toBe(false);
  });

  it("moves the whole series with its date", () => {
    const moved = (rule: string, from: string, to: string) => movedSeries({ rule, at: from }, to)?.rule;
    expect(moved("FREQ=WEEKLY;BYDAY=MO,FR", "2026-01-09", "2026-01-10")).toBe("FREQ=WEEKLY;BYDAY=MO,SA");
    expect(moved("FREQ=MONTHLY;BYMONTHDAY=5;COUNT=4", "2026-01-05", "2026-01-07")).toBe("FREQ=MONTHLY;BYMONTHDAY=7;COUNT=4");
    expect(moved("FREQ=MONTHLY;BYDAY=2TU", "2026-01-13", "2026-01-21")).toBe("FREQ=MONTHLY;BYDAY=3WE");
    expect([moved("FREQ=MONTHLY;BYMONTHDAY=-1", "2026-01-31", "2026-02-28"), moved("FREQ=MONTHLY;BYMONTHDAY=-1", "2026-01-31", "2026-02-27")]).toEqual(["FREQ=MONTHLY;BYMONTHDAY=-1", "FREQ=MONTHLY;BYMONTHDAY=27"]);
    expect(moved("FREQ=YEARLY;BYMONTH=3;BYMONTHDAY=1", "2026-03-01", "2026-04-02")).toBe("FREQ=YEARLY;BYMONTH=4;BYMONTHDAY=2");
    // Only another time of the day.
    expect(movedSeries({ rule: "FREQ=WEEKLY;BYDAY=MO,FR", at: "2026-01-09T09:00" }, "2026-01-09T10:00")).toEqual({ at: "2026-01-09T10:00", rule: "FREQ=WEEKLY;BYDAY=MO,FR" });
    expect(moved("FREQ=DAILY;BYHOUR=9", "2026-01-05", "2026-01-06")).toBeUndefined();
  });

  it("puts a rule in the words of others into its own, and knows which ones it cannot say", () => {
    const own = (rule: string, from = "2026-01-31") => ownRule(rule, from);
    expect([own("FREQ=MONTHLY"), own("RRULE:FREQ=WEEKLY"), own("FREQ=YEARLY;WKST=MO"), own("FREQ=MONTHLY;BYDAY=+2TU", "2026-01-13"), own("FREQ=DAILY;UNTIL=20260301T000000")]).toEqual([
      "FREQ=MONTHLY;BYMONTHDAY=28,29,30,31;BYSETPOS=-1", "FREQ=WEEKLY;BYDAY=SA", "FREQ=YEARLY;BYMONTH=1;BYMONTHDAY=31", "FREQ=MONTHLY;BYDAY=2TU", "FREQ=DAILY;UNTIL=20260301",
    ]);
    for (const rule of ["", "FREQ=HOURLY", "FREQ=DAILY;BYHOUR=9", "FREQ=MONTHLY;BYDAY=MO,TU;BYSETPOS=-1", "FREQ=MONTHLY;BYMONTHDAY=1,15", "FREQ=YEARLY;BYMONTH=1,7", "FREQ=WEEKLY;INTERVAL=0", "FREQ=WEEKLY;BYDAY=2MO", "FREQ=WEEKLY;INTERVAL=2;WKST=SU",
      "FREQ=DAILY;COUNT=2;UNTIL=20260301", "FREQ=DAILY;UNTIL=20260301T000000Z", "FREQ=MONTHLY;BYMONTHDAY=32", "FREQ=MONTHLY;BYMONTHDAY=28,30;BYSETPOS=-1", "FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=30", "FREQ=DAILY;INTERVAL=1000"]) expect([rule, own(rule)]).toEqual([rule, undefined]);
    expect(ownRule("FREQ=WEEKLY;BYDAY=MO", "2026-01-05", true)).toBeUndefined();
    expect([ruleOf({ unit: "week", every: 1, days: [] }), ruleOf({ unit: "day", every: 1.5 }), ruleOf({ ...planFrom("month", "2026-01-31"), until: "2026-02-30" })]).toEqual([undefined, undefined, undefined]);
  });

  it("reads the field from a file only when it is one", () => {
    const whole = { rule: "FREQ=DAILY", at: "2026-01-05", series: "a", keep: { title: "Bins" }, closed: "2026-01-05T10:00:00.000Z", next: "b" };
    expect([readRepeat(whole), readRepeat({ ...whole, more: 1, keep: { title: 5 }, closed: "?" })]).toEqual([whole, { rule: "FREQ=DAILY", at: "2026-01-05", series: "a", next: "b" }]);
    for (const value of ["weekly", null, [], { rule: "FREQ=DAILY" }, { ...whole, at: "2026-02-30" }, { ...whole, at: "soon" }, { ...whole, rule: "DAILY" }]) expect(readRepeat(value)).toBeUndefined();
  });
});
