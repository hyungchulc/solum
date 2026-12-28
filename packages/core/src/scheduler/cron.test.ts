import { afterEach, describe, expect, it } from "vitest";
import { nextSlot, parseCron, previousSlot } from "./cron.js";

const zone = process.env.TZ;
afterEach(() => {
  if (zone === undefined) delete process.env.TZ;
  else process.env.TZ = zone;
});

const local = (date: Date | null) => date && [date.getFullYear(), date.getMonth() + 1, date.getDate(), date.getHours(), date.getMinutes()];
const now = new Date(2030, 0, 10, 12, 0, 30); // A Thursday.

describe("cron schedules", () => {
  it.each([
    ["0 8 * * *", [2030, 1, 10, 8, 0], [2030, 1, 11, 8, 0]],
    ["0 12 * * *", [2030, 1, 10, 12, 0], [2030, 1, 11, 12, 0]],
    ["*/15 * * * *", [2030, 1, 10, 12, 0], [2030, 1, 10, 12, 15]],
    ["5/20 9-11,13 * * *", [2030, 1, 10, 11, 45], [2030, 1, 10, 13, 5]],
    ["30 9 * * 1-5", [2030, 1, 10, 9, 30], [2030, 1, 11, 9, 30]],
    ["0 0 * * 7", [2030, 1, 6, 0, 0], [2030, 1, 13, 0, 0]],
    ["0 0 1 */3 *", [2030, 1, 1, 0, 0], [2030, 4, 1, 0, 0]],
    ["0 0 29 2 *", [2028, 2, 29, 0, 0], [2032, 2, 29, 0, 0]],
    // Both day fields given: either one is enough.
    ["0 0 15 * 1", [2030, 1, 7, 0, 0], [2030, 1, 14, 0, 0]],
  ])("finds the times around now for %s", (schedule, previous, next) => {
    expect(local(previousSlot(schedule, now))).toEqual(previous);
    expect(local(nextSlot(schedule, now))).toEqual(next);
  });

  it("returns null for a date that never comes", () => {
    expect(nextSlot("0 0 30 2 *", now)).toBeNull();
    expect(previousSlot("0 0 30 2 *", now)).toBeNull();
  });

  it.each(["", "* * * *", "* * * * * *", "60 * * * *", "* 24 * * *", "* * 0 * *", "* * * 13 *", "* * * * 8", "*/0 * * * *",
    "5-1 * * * *", "a * * * *", "1, * * * *", "-1 * * * *", "@daily"])("rejects %j", (schedule) => {
    expect(() => parseCron(schedule)).toThrow(TypeError);
  });

  it("runs once on nights when the clock changes", () => {
    process.env.TZ = "America/New_York";
    // 2:30 does not exist on March 10, 2030, and 1:30 comes twice on November 3.
    const spring = nextSlot("30 2 * * *", new Date("2030-03-10T05:00:00Z"));
    expect(spring?.toISOString()).toBe("2030-03-10T07:30:00.000Z");
    expect(nextSlot("30 2 * * *", spring!)?.toISOString()).toBe("2030-03-11T06:30:00.000Z");
    const fall = nextSlot("30 1 * * *", new Date("2030-11-03T04:00:00Z"));
    expect(fall?.toISOString()).toBe("2030-11-03T05:30:00.000Z");
    expect(nextSlot("30 1 * * *", fall!)?.toISOString()).toBe("2030-11-04T06:30:00.000Z");
  });

  it("follows a chosen zone with the same results as a machine in it", () => {
    const starts = ["2030-03-10T05:00:00Z", "2030-03-31T00:30:00Z", "2030-04-06T14:00:00Z", "2030-10-05T14:00:00Z", "2030-11-03T04:00:00Z", "2030-12-31T23:59:59Z"];
    for (const timeZone of ["America/New_York", "Asia/Seoul", "Europe/London", "Australia/Lord_Howe", "Asia/Kathmandu", "Pacific/Kiritimati"]) {
      for (const schedule of ["30 2 * * *", "30 1 * * *", "0 0 1 * *", "*/20 * * * 0"]) {
        for (const start of starts.map((text) => new Date(text))) {
          process.env.TZ = timeZone;
          const there = [previousSlot(schedule, start), nextSlot(schedule, start)];
          process.env.TZ = "America/Los_Angeles";
          expect([previousSlot(schedule, start, timeZone), nextSlot(schedule, start, timeZone)], `${timeZone} ${schedule}`).toEqual(there);
        }
      }
    }
  });

  it("reads times in the machine's zone", () => {
    process.env.TZ = "Asia/Seoul";
    expect(nextSlot("0 2 * * *", new Date("2030-01-10T00:00:00Z"))?.toISOString()).toBe("2030-01-10T17:00:00.000Z");
  });
});
