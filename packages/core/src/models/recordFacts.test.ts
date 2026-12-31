import { describe, expect, it } from "vitest";
import type { OneDbRecord } from "../types.js";
import { instantOfWall, localTimeText, recordFacts, zoneWithOffset } from "./recordFacts.js";

type Shown = Pick<OneDbRecord, "type" | "status" | "startAt" | "endAt" | "dueAt" | "createdAt" | "properties">;
const record = (more: Partial<Shown>): Shown => ({ type: "task", status: "todo", createdAt: "2026-12-30T20:00:00.000Z", properties: {}, ...more });
const facts = (more: Partial<Shown>, timeZone: string) => recordFacts(record(more), { timeZone });

describe("what a model is told of a record", () => {
  it("says which task is open, in progress, done or archived", () => {
    expect(facts({ status: "todo" }, "Europe/Berlin")).toContain("status: open");
    expect(facts({ status: "inbox" }, "Europe/Berlin")).toContain("status: open");
    expect(facts({ status: "in_progress" }, "Europe/Berlin")).toContain("status: in progress");
    expect(facts({ status: "done" }, "Europe/Berlin")).toContain("status: done");
    expect(facts({ status: "archived" }, "Europe/Berlin")).toContain("status: archived");
  });

  it("gives an event at 15:00 as 15:00 with its zone, in winter and in summer, and in whichever zone the computer is in now", () => {
    const winter = { type: "event" as const, startAt: "2027-01-05T14:00:00.000Z", endAt: "2027-01-05T15:00:00.000Z" };
    expect(facts(winter, "Europe/Berlin")).toBe("status: open, starts 2027-01-05 15:00 (Europe/Berlin, UTC+01:00), ends 2027-01-05 16:00 (Europe/Berlin, UTC+01:00)");
    const summer = { type: "event" as const, startAt: "2027-07-05T13:00:00.000Z", endAt: "2027-07-05T14:00:00.000Z" };
    expect(facts(summer, "Europe/Berlin")).toBe("status: open, starts 2027-07-05 15:00 (Europe/Berlin, UTC+02:00), ends 2027-07-05 16:00 (Europe/Berlin, UTC+02:00)");
    // The same moments after the computer has moved to Seoul.
    expect(facts(winter, "Asia/Seoul")).toContain("starts 2027-01-05 23:00 (Asia/Seoul, UTC+09:00)");
    expect(facts(summer, "Asia/Seoul")).toContain("starts 2027-07-05 22:00 (Asia/Seoul, UTC+09:00)");
  });

  it("keeps a task for a day without a time on that day, whatever the zone", () => {
    for (const timeZone of ["Europe/Berlin", "Asia/Seoul", "America/New_York"]) expect(facts({ dueAt: "2027-01-08" }, timeZone)).toBe("status: open, due 2027-01-08");
    expect(facts({ type: "event", startAt: "2027-01-05" }, "Asia/Seoul")).toBe("status: open, starts 2027-01-05");
  });

  it("tells start, due and saved on apart, and gives an event its end and its place", () => {
    const event = facts({ type: "event", status: "done", startAt: "2027-01-05T14:00:00.000Z", endAt: "2027-01-05T15:00:00.000Z", properties: { location: "Main Street 1" } }, "Europe/Berlin");
    expect(event).toBe("status: done, starts 2027-01-05 15:00 (Europe/Berlin, UTC+01:00), ends 2027-01-05 16:00 (Europe/Berlin, UTC+01:00), place: Main Street 1");
    const task = facts({ status: "todo", startAt: "2027-01-04T08:00:00.000Z", dueAt: "2027-01-08T14:00:00.000Z" }, "Europe/Berlin");
    expect(task).toBe("status: open, starts 2027-01-04 09:00 (Europe/Berlin, UTC+01:00), due 2027-01-08 15:00 (Europe/Berlin, UTC+01:00)");
    expect(task).not.toContain("saved on");
    // Saved on is the day on the computer's clock when it was saved.
    expect(facts({ type: "note", status: "inbox" }, "Europe/Berlin")).toBe("status: open, saved on 2026-12-30 (Europe/Berlin, UTC+01:00)");
    expect(facts({ type: "note", status: "inbox" }, "Asia/Seoul")).toBe("status: open, saved on 2026-12-31 (Asia/Seoul, UTC+09:00)");
  });

  it("marks a captured screen with when it was captured", () => {
    expect(facts({ type: "capture", startAt: "2027-01-05T14:00:00.000Z" }, "Europe/Berlin")).toBe("status: open, captured 2027-01-05 15:00 (Europe/Berlin, UTC+01:00)");
  });

  it("writes a stored time in a zone, and the zone with its offset", () => {
    expect(localTimeText("2027-01-05T14:00:00.000Z", "Europe/Berlin")).toBe("2027-01-05 15:00 (Europe/Berlin, UTC+01:00)");
    expect(localTimeText("2027-07-05T13:00:00.000Z", "Europe/Berlin")).toBe("2027-07-05 15:00 (Europe/Berlin, UTC+02:00)");
    expect(localTimeText("2027-01-05", "Asia/Seoul")).toBe("2027-01-05");
    expect(zoneWithOffset(Date.parse("2027-01-05T14:00:00.000Z"), "Europe/Berlin")).toBe("Europe/Berlin, UTC+01:00");
    expect(zoneWithOffset(Date.parse("2027-01-05T14:00:00.000Z"), "UTC")).toBe("UTC");
  });

  it("reads a wall time in a zone for the zone's own offset, also across a change of the clocks", () => {
    expect(new Date(instantOfWall(Date.UTC(2027, 0, 5, 15, 0), "Europe/Berlin")).toISOString()).toBe("2027-01-05T14:00:00.000Z");
    expect(new Date(instantOfWall(Date.UTC(2027, 6, 5, 15, 0), "Europe/Berlin")).toISOString()).toBe("2027-07-05T13:00:00.000Z");
    expect(new Date(instantOfWall(Date.UTC(2027, 0, 5, 15, 0), "Asia/Seoul")).toISOString()).toBe("2027-01-05T06:00:00.000Z");
    // 02:30 does not exist in Berlin on that day, so it is read as late after the change as it was meant.
    expect(new Date(instantOfWall(Date.UTC(2027, 2, 28, 2, 30), "Europe/Berlin")).toISOString()).toBe("2027-03-28T01:30:00.000Z");
  });
});
