import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { OneDb } from "@solum/core";
import { plannedChange } from "./homeChanges.js";

let dir: string, db: OneDb;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "solum-home-zone-")); db = new OneDb({ workspaceDir: dir }); });
afterEach(() => { db.close(); vi.unstubAllEnvs(); rmSync(dir, { recursive: true, force: true }); });

const event = (when: string, until?: string) => {
  const change = plannedChange(db, "Dentist 2027-01-07 14:00", JSON.stringify({ tool: "create_event", title: "Dentist", when, ...(until && { until }) }));
  return "refused" in change ? change.refused : change.made === "create" ? { startAt: change.record.startAt, endAt: change.record.endAt } : change;
};

it("reads a local time the model writes in the zone the computer is in now, in winter and in summer", () => {
  vi.stubEnv("TZ", "Asia/Seoul");
  expect(event("2027-01-07T14:00", "2027-01-07T15:00")).toEqual({ startAt: "2027-01-07T05:00:00.000Z", endAt: "2027-01-07T06:00:00.000Z" });
  vi.stubEnv("TZ", "Europe/Berlin");
  expect(event("2027-01-07T14:00", "2027-01-07T15:00")).toEqual({ startAt: "2027-01-07T13:00:00.000Z", endAt: "2027-01-07T14:00:00.000Z" });
  expect(event("2027-07-07T14:00", "2027-07-07T15:00")).toEqual({ startAt: "2027-07-07T12:00:00.000Z", endAt: "2027-07-07T13:00:00.000Z" });
  vi.stubEnv("TZ", "UTC");
  // Without an end that was said, it takes an hour.
  expect(event("2027-01-07T14:00")).toEqual({ startAt: "2027-01-07T14:00:00.000Z", endAt: "2027-01-07T15:00:00.000Z" });
  vi.stubEnv("TZ", "Asia/Seoul");
  expect(event("2027-01-07T23:00", "2027-01-07T01:00")).toEqual({ startAt: "2027-01-07T14:00:00.000Z", endAt: "2027-01-07T16:00:00.000Z" });
});

it("keeps a zone that a time carries, and a day without a time as that day", () => {
  vi.stubEnv("TZ", "Asia/Seoul");
  expect(event("2027-01-07T14:00+01:00", "2027-01-07T15:00+01:00")).toEqual({ startAt: "2027-01-07T13:00:00.000Z", endAt: "2027-01-07T14:00:00.000Z" });
  expect(event("2027-01-07T14:00Z")).toEqual({ startAt: "2027-01-07T14:00:00.000Z", endAt: "2027-01-07T15:00:00.000Z" });
  expect(plannedChange(db, "Dentist", JSON.stringify({ tool: "create_task", title: "Dentist", when: "2027-01-07" }))).toMatchObject({ made: "create", record: { dueAt: "2027-01-07" } });
  expect(event("2027-02-30T14:00")).toBe("unclear");
  expect(event("2027-01-07T24:00")).toBe("unclear");
});

/** A time given for a named place (#902): the model writes the wall time there and the place's IANA zone in "zone". */
const named = (when: string, zone: string | undefined, until?: string, askedZone?: string) => {
  const change = plannedChange(db, "Dentist 2027-01-07 14:00", JSON.stringify({ tool: "create_event", title: "Dentist", when, ...(until && { until }), ...(zone !== undefined && { zone }) }), askedZone);
  return "refused" in change ? change.refused : change.made === "create" ? { startAt: change.record.startAt, endAt: change.record.endAt, ...(change.zoneFallback && { zoneFallback: change.zoneFallback }) } : change;
};

it("reads a time named for Berlin, New York, Tokyo or Seoul on that place's clock, not the phone's or the computer's", () => {
  vi.stubEnv("TZ", "Europe/Berlin");
  try {
    // "15:00 Berlin time" from a phone in New York: 15:00 in Berlin, not 15:00 in New York (20:00Z).
    expect(named("2027-01-05T15:00", "Europe/Berlin", "2027-01-05T16:30", "America/New_York")).toEqual({ startAt: "2027-01-05T14:00:00.000Z", endAt: "2027-01-05T15:30:00.000Z" });
    expect(named("2027-07-05T15:00", "Europe/Berlin", undefined, "America/New_York")).toEqual({ startAt: "2027-07-05T13:00:00.000Z", endAt: "2027-07-05T14:00:00.000Z" });
    // "오후 3시 뉴욕 시간" on the computer in Berlin: 15:00 in New York is 20:00Z in winter and 19:00Z in summer.
    expect(named("2027-01-05T15:00", "America/New_York")).toEqual({ startAt: "2027-01-05T20:00:00.000Z", endAt: "2027-01-05T21:00:00.000Z" });
    expect(named("2027-07-05T15:00", "America/New_York")).toEqual({ startAt: "2027-07-05T19:00:00.000Z", endAt: "2027-07-05T20:00:00.000Z" });
    // Tokyo and Seoul have no daylight saving: 15:00 there is 06:00Z all year, whatever the phone's clock is.
    for (const zone of ["Asia/Tokyo", "Asia/Seoul"]) {
      expect(named("2027-01-05T15:00", zone, undefined, "America/New_York")).toMatchObject({ startAt: "2027-01-05T06:00:00.000Z" });
      expect(named("2027-07-05T15:00", zone, undefined, "America/New_York")).toMatchObject({ startAt: "2027-07-05T06:00:00.000Z" });
    }
    // A zone written in another case with spaces is the same zone.
    expect(named("2027-01-05T15:00", " europe/berlin ", undefined, "America/New_York")).toEqual({ startAt: "2027-01-05T14:00:00.000Z", endAt: "2027-01-05T15:00:00.000Z" });
    // A task with a time due is read on the named place's clock too.
    expect(plannedChange(db, "Dentist 2027-01-05 15:00 Tokyo time", JSON.stringify({ tool: "create_task", title: "Dentist", when: "2027-01-05T15:00", zone: "Asia/Tokyo" }), "America/New_York"))
      .toMatchObject({ made: "create", record: { dueAt: "2027-01-05T06:00:00.000Z" } });
  } finally { vi.unstubAllEnvs(); }
});

it("keeps a named place's clocks over the days the clocks change", () => {
  vi.stubEnv("TZ", "Asia/Seoul");
  try {
    // Berlin moves to summer time on 2027-03-28 at 02:00; New York on 2027-03-14 at 02:00.
    expect(named("2027-03-28T01:30", "Europe/Berlin")).toMatchObject({ startAt: "2027-03-28T00:30:00.000Z" });
    expect(named("2027-03-28T03:30", "Europe/Berlin")).toMatchObject({ startAt: "2027-03-28T01:30:00.000Z" });
    // A wall time that the clocks skip is read as late after the change as it was meant.
    expect(named("2027-03-28T02:30", "Europe/Berlin")).toMatchObject({ startAt: "2027-03-28T01:30:00.000Z" });
    expect(named("2027-03-14T01:30", "America/New_York")).toMatchObject({ startAt: "2027-03-14T06:30:00.000Z" });
    expect(named("2027-03-14T03:30", "America/New_York")).toMatchObject({ startAt: "2027-03-14T07:30:00.000Z" });
    expect(named("2027-03-14T02:30", "America/New_York")).toMatchObject({ startAt: "2027-03-14T07:30:00.000Z" });
    // The night of the return to winter time: a time that comes twice is its first.
    expect(named("2027-10-31T02:30", "Europe/Berlin")).toMatchObject({ startAt: "2027-10-31T00:30:00.000Z" });
    expect(named("2027-11-07T01:30", "America/New_York")).toMatchObject({ startAt: "2027-11-07T05:30:00.000Z" });
  } finally { vi.unstubAllEnvs(); }
});

it("keeps a day as that day, and a time's own offset, whatever zone is named", () => {
  expect(named("2027-01-20", "Asia/Tokyo")).toMatchObject({ startAt: "2027-01-20" });
  expect((named("2027-01-20", "Asia/Tokyo") as { endAt?: string }).endAt).toBeUndefined();
  expect(named("2027-01-05T15:00Z", "Europe/Berlin")).toMatchObject({ startAt: "2027-01-05T15:00:00.000Z" });
  expect(named("2027-01-05T15:00-05:00", "Asia/Tokyo")).toMatchObject({ startAt: "2027-01-05T20:00:00.000Z" });
});

it("does not guess an unknown or ambiguous place: the question's clock is kept and the fallback is noted", () => {
  vi.stubEnv("TZ", "Europe/Berlin");
  try {
    // A place the model could not give one zone for ("?") or that is not an IANA zone falls back to the phone's clock.
    expect(named("2027-01-05T15:00", "?", undefined, "America/New_York")).toEqual({ startAt: "2027-01-05T20:00:00.000Z", endAt: "2027-01-05T21:00:00.000Z", zoneFallback: { asked: "?", used: "America/New_York" } });
    expect(named("2027-01-05T15:00", "Springfield", undefined, "America/New_York")).toEqual({ startAt: "2027-01-05T20:00:00.000Z", endAt: "2027-01-05T21:00:00.000Z", zoneFallback: { asked: "Springfield", used: "America/New_York" } });
    expect(named("2027-01-05T15:00", "CET or EST", undefined, "America/New_York")).toMatchObject({ zoneFallback: { asked: "CET or EST", used: "America/New_York" } });
    // Without a phone zone the computer's clock is the fallback, as it was before.
    expect(named("2027-01-05T15:00", "Berlin")).toEqual({ startAt: "2027-01-05T14:00:00.000Z", endAt: "2027-01-05T15:00:00.000Z", zoneFallback: { asked: "Berlin", used: "Europe/Berlin" } });
    // A day alone uses no clock, so an unknown zone changes nothing and isn't noted.
    expect(named("2027-01-20", "?")).toMatchObject({ startAt: "2027-01-20" });
    expect((named("2027-01-20", "?") as { zoneFallback?: unknown }).zoneFallback).toBeUndefined();
  } finally { vi.unstubAllEnvs(); }
});

it("moves a record by a named place's clock, and by the question's clock with a note when the place is unknown", () => {
  vi.stubEnv("TZ", "Europe/Berlin");
  try {
    const id = db.createRecord({ type: "event", title: "Call", status: "todo", startAt: "2027-01-05T14:00:00.000Z", endAt: "2027-01-05T15:00:00.000Z", provenance: "user_direct" }).id;
    const plan = (more: object, message = "Call 2027-01-06 16:00") => plannedChange(db, message, JSON.stringify({ tool: "change_record", title: "Call", ...more }), "Asia/Seoul");
    expect(plan({ when: "2027-01-06T16:00", until: "2027-01-06T17:00", zone: "America/New_York" }))
      .toMatchObject({ made: "edit", patch: { startAt: "2027-01-06T21:00:00.000Z", endAt: "2027-01-06T22:00:00.000Z" } });
    expect(plan({ when: "T16:00", zone: "America/New_York" }, "Call 16:00 New York time"))
      .toMatchObject({ made: "edit", patch: { startAt: "2027-01-05T21:00:00.000Z", endAt: "2027-01-05T22:00:00.000Z" } });
    expect(plan({ when: "2027-01-06T16:00", zone: "Nowhere" }))
      .toEqual({ made: "edit", recordId: id, seen: { startAt: "2027-01-05T14:00:00.000Z", endAt: "2027-01-05T15:00:00.000Z" }, patch: { startAt: "2027-01-06T07:00:00.000Z", endAt: "2027-01-06T08:00:00.000Z" }, zoneFallback: { asked: "Nowhere", used: "Asia/Seoul" } });
    // A status change alone has no time and notes nothing about a zone.
    expect(plan({ status: "done", zone: "Nowhere" })).toMatchObject({ made: "edit", patch: { status: "done" } });
    expect(plan({ status: "done", zone: "Nowhere" })).not.toHaveProperty("zoneFallback");
    expect(db.getRecord(id)!.startAt).toBe("2027-01-05T14:00:00.000Z");
  } finally { vi.unstubAllEnvs(); }
});
