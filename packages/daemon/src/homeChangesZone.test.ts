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
