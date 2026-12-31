import { describe, expect, it } from "vitest";
import type { OneDbRecord } from "../types.js";
import { lookForExisting, newDetailsOf, sameSourceKey, sourceKeysOf, wordsOf } from "./recordDuplicates.js";

const record = (id: string, more: Partial<OneDbRecord> = {}): OneDbRecord => ({
  id, type: "task", title: id, body: "", status: "todo", priority: "medium", tags: [], properties: {},
  provenance: "user_direct", attachments: [], createdAt: "2027-01-01T00:00:00.000Z", updatedAt: "2027-01-01T00:00:00.000Z",
  ...more,
});

describe("source keys", () => {
  it("knows the same calendar event in two calendars by its UID and day, not the calendar's name", () => {
    const work = record("w", { type: "event", properties: { calendar: "Work", calendarEvent: "uid-1 2027-01-20" }, startAt: "2027-01-20" });
    const personal = record("p", { type: "event", properties: { calendar: "Personal", calendarEvent: "uid-1 2027-01-20" }, startAt: "2027-01-20" });
    const anotherDay = record("d", { type: "event", properties: { calendar: "Work", calendarEvent: "uid-1 2027-02-20" }, startAt: "2027-02-20" });
    expect(sourceKeysOf(work)).toEqual(["calendar-event:uid-1 2027-01-20"]);
    expect(sameSourceKey(work, personal)).toBe("calendar-event:uid-1 2027-01-20");
    expect(sameSourceKey(work, anotherDay)).toBeUndefined();
  });

  it("reads the calendar task, plugin and admission keys, and nothing from an example", () => {
    expect(sourceKeysOf(record("a", { properties: { calendarTask: "task-uid" } }))).toEqual(["calendar-task:task-uid"]);
    expect(sourceKeysOf(record("b", { properties: { plugin: "weather", pluginKey: "seoul-2027-01-20" } })))
      .toEqual(["plugin:weather:seoul-2027-01-20"]);
    expect(sourceKeysOf(record("c", { properties: { pluginKey: "alone" } }))).toEqual([]);
    expect(sourceKeysOf(record("d", { properties: { taskAdmissionId: "run-1" } }))).toEqual(["task-admission:run-1"]);
    expect(sourceKeysOf(record("device-7", { properties: { device: "iPhone" } }))).toEqual(["device:device-7"]);
    expect(sourceKeysOf(record("e", { properties: { demo: true, calendarEvent: "uid-1 2027-01-20" } }))).toEqual([]);
    expect(sameSourceKey({ title: "", type: "task" }, record("e", { properties: { demo: true, calendarEvent: "uid-1 2027-01-20" } }))).toBeUndefined();
  });

  it("matches the same record id", () => {
    expect(sameSourceKey({ id: "same", type: "task", title: "a" }, record("same", { title: "b" }))).toBe("id:same");
  });

  it("compares words without Korean particles and stop words", () => {
    expect([...wordsOf("Remind me to renew the passport")].sort()).toEqual(["passport", "renew"]);
    expect([...wordsOf("여권을 갱신하기")]).toContain("여권");
    expect(wordsOf("the a of")).toEqual(new Set());
  });

  it("keeps both forms of a Korean word that ends like a particle, so 휴가, 회의 and 사과 find themselves", () => {
    // Without the ending, 휴가 became 휴 and 회의 became 회, so "휴가" and "휴가를" did not meet.
    for (const [bare, withParticle, common] of [
      ["휴가 신청", "휴가를 냈는지 확인", "휴가"],
      ["회의 잡기", "회의를 잡았는지 확인", "회의"],
      ["사과 사기", "사과를 샀는지 확인", "사과"],
    ] as const) {
      expect(wordsOf(bare.split(" ")[0]!)).toContain(common);
      expect(wordsOf(withParticle.split(" ")[0]!)).toContain(common);
      const existing = record("r", { title: withParticle });
      const found = lookForExisting({ type: "task", title: bare }, [existing], { now: new Date("2027-02-01T12:00:00.000Z") });
      expect(found.candidates.map(({ recordId }) => recordId)).toEqual(["r"]);
      expect(found.candidates[0]!.matchedWords).toContain(common);
      expect(found.candidates[0]!.reasons).toContain("title-words");
    }
  });
});

describe("what a finished record has new", () => {
  const done = record("old", { title: "Renew the passport", status: "done", dueAt: "2027-01-20", properties: { location: "Seoul" }, body: "Bring the old passport and photos" });

  it("is nothing when only the same thing comes again", () => {
    expect(newDetailsOf({ type: "task", title: "Renew the passport", dueAt: "2027-01-20", body: "bring the old passport" }, done)).toEqual([]);
    // A day without a time agrees with the same day that has a time.
    expect(newDetailsOf({ type: "task", title: "Renew the passport", dueAt: "2027-01-20" }, record("t", { status: "done", dueAt: "2027-01-20T15:00" }))).toEqual([]);
  });

  it("names another date, place or text", () => {
    expect(newDetailsOf({ type: "task", title: "Renew the passport", dueAt: "2027-02-20" }, done)).toEqual(["date"]);
    expect(newDetailsOf({ type: "task", title: "Renew the passport", properties: { location: "Busan" } }, done)).toEqual(["place"]);
    expect(newDetailsOf({ type: "task", title: "Renew the passport", body: "Also copy the ID page" }, done)).toEqual(["text"]);
  });
});

describe("looking for what is there before making a record", () => {
  const now = new Date("2027-02-01T12:00:00.000Z");

  it("finds the same wish twice in Home as a candidate, not as a source match", () => {
    const existing = record("t1", { title: "Renew the passport", dueAt: "2027-01-20", properties: { taskAdmissionId: "home-1" } });
    const incoming = { type: "task" as const, title: "Renew the passport", dueAt: "2027-01-20", properties: { taskAdmissionId: "home-2" } };
    const found = lookForExisting(incoming, [existing], { now });
    expect(found.sameSource).toEqual([]);
    expect(found.candidates).toHaveLength(1);
    expect(found.candidates[0]).toMatchObject({ recordId: "t1", reasons: expect.arrayContaining(["same-title", "same-day", "title-words"]) });
    expect(found.staysFinished).toEqual([]);
  });

  it("treats the same calendar event in two calendars as one record without a model", () => {
    const personal = record("p", { type: "event", title: "Dentist", startAt: "2027-01-20", properties: { calendar: "Personal", calendarEvent: "uid-1 2027-01-20" } });
    const work = { type: "event" as const, title: "Dentist", startAt: "2027-01-20", properties: { calendar: "Work", calendarEvent: "uid-1 2027-01-20" } };
    const found = lookForExisting(work, [personal], { now });
    expect(found.sameSource).toHaveLength(1);
    expect(found.sameSource[0]).toMatchObject({ recordId: "p", sourceKey: "calendar-event:uid-1 2027-01-20", reasons: expect.arrayContaining(["same-source"]) });
    expect(found.candidates).toEqual([]);
  });

  it("finds a record put down in other words through the words they share or their text", () => {
    const existing = record("t1", { title: "Renew passport", dueAt: "2027-01-20" });
    const found = lookForExisting({ type: "task", title: "Passport renewal", dueAt: "2027-01-20" }, [existing], { now });
    expect(found.candidates.map(({ recordId }) => recordId)).toEqual(["t1"]);
    expect(found.candidates[0]!.matchedWords).toContain("passport");

    const note = record("n1", { type: "note", title: "Quarterly pack", body: "Send the budget spreadsheet to finance" });
    const other = lookForExisting({ type: "note", title: "Finance report", body: "Please send the budget spreadsheet to finance by Friday" }, [note], { now });
    expect(other.candidates.map(({ recordId }) => recordId)).toEqual(["n1"]);
    expect(other.candidates[0]!.reasons).toContain("text-words");
  });

  it("keeps two that only sound alike two: one name, monthly dates, one day", () => {
    // Two people with one name.
    const alex = record("a", { title: "Call Alex" });
    const call = lookForExisting({ type: "task", title: "Call Alex" }, [alex], { now });
    expect(call.sameSource).toEqual([]);
    expect(call.candidates.map(({ recordId }) => recordId)).toEqual(["a"]);

    // January and February of a monthly task are too far apart to be near, even with the same words.
    const january = record("j", { title: "Pay the rent", dueAt: "2027-01-01" });
    const february = lookForExisting({ type: "task", title: "Pay the rent", dueAt: "2027-02-01" }, [january], { now });
    expect(february).toEqual({ sameSource: [], candidates: [], staysFinished: [] });

    // Two appointments on one day are candidates, never merged without a model.
    const morning = record("m", { type: "event", title: "Dentist", startAt: "2027-01-20T10:00" });
    const oneDay = lookForExisting({ type: "event", title: "Dentist", startAt: "2027-01-20T15:00" }, [morning], { now });
    expect(oneDay.sameSource).toEqual([]);
    expect(oneDay.candidates.map(({ recordId }) => recordId)).toEqual(["m"]);
  });

  it("keeps a finished record out of staysFinished when only the day or one word is in common", () => {
    // "Buy milk" was done on 20 January and a different task for that day comes in: it is a candidate, never "stays finished".
    const milk = record("milk", { title: "Buy milk", status: "done", dueAt: "2027-01-20", updatedAt: "2027-01-25T00:00:00.000Z" });
    const passport = lookForExisting({ type: "task", title: "Renew the passport", dueAt: "2027-01-20" }, [milk], { now });
    expect(passport.staysFinished).toEqual([]);
    expect(passport.candidates.map(({ recordId, newDetails }) => [recordId, newDetails])).toEqual([["milk", []]]);

    // "Call Bob" after a finished "Call Ana" shares one word only: it is a candidate too.
    const ana = record("ana", { title: "Call Ana", status: "done", updatedAt: "2027-01-25T00:00:00.000Z" });
    const bob = lookForExisting({ type: "task", title: "Call Bob" }, [ana], { now });
    expect(bob.staysFinished).toEqual([]);
    expect(bob.candidates.map(({ recordId, newDetails }) => [recordId, newDetails])).toEqual([["ana", []]]);
  });

  it("keeps a finished task finished when a plugin brings it again, unless something is new", () => {
    const done = record("d", { title: "Take vitamins", status: "done", updatedAt: "2027-01-25T00:00:00.000Z" });
    const again = lookForExisting({ type: "task", title: "Take vitamins", properties: { plugin: "health", pluginKey: "vitamins-1" } }, [done], { now });
    expect(again.sameSource).toEqual([]);
    expect(again.candidates).toEqual([]);
    expect(again.staysFinished.map(({ recordId }) => recordId)).toEqual(["d"]);
    expect(again.staysFinished[0]!.newDetails).toEqual([]);

    const withDate = lookForExisting({ type: "task", title: "Take vitamins", dueAt: "2027-02-05" }, [done], { now });
    expect(withDate.staysFinished).toEqual([]);
    expect(withDate.candidates.map(({ recordId, newDetails }) => [recordId, newDetails])).toEqual([["d", ["date"]]]);
  });

  it("does not look at a record finished long ago", () => {
    const old = record("o", { title: "Take vitamins", status: "done", updatedAt: "2026-11-01T00:00:00.000Z" });
    expect(lookForExisting({ type: "task", title: "Take vitamins" }, [old], { now })).toEqual({ sameSource: [], candidates: [], staysFinished: [] });
  });

  it("merges nothing and drops nothing with no model free", () => {
    const existing = Object.freeze(record("t1", { title: "Book flights", dueAt: "2027-01-20" }));
    const records = Object.freeze([existing]);
    const incoming = Object.freeze({ type: "task" as const, title: "Book flights", dueAt: "2027-01-20" });
    const found = lookForExisting(incoming, records, { now });
    expect(found.sameSource).toEqual([]);
    expect(found.candidates).toHaveLength(1);
    expect(existing.title).toBe("Book flights");
    expect(records).toHaveLength(1);
  });

  it("keeps only the same kind, and leaves out a record that is itself or an example", () => {
    const note = record("n", { type: "note", title: "Renew the passport" });
    expect(lookForExisting({ type: "task", title: "Renew the passport" }, [note], { now }).candidates).toEqual([]);
    const own = record("t", { title: "Renew the passport" });
    expect(lookForExisting({ type: "task", title: "Renew the passport", id: "t" }, [own], { now }).candidates).toEqual([]);
    expect(lookForExisting({ type: "task", title: "Renew the passport" }, [own], { now, exceptId: "t" }).candidates).toEqual([]);
    const example = record("e", { title: "Renew the passport", properties: { demo: true } });
    expect(lookForExisting({ type: "task", title: "Renew the passport" }, [example], { now }).candidates).toEqual([]);
  });

  it("puts the nearest first and keeps to the limit", () => {
    const exact = record("exact", { title: "Renew the passport", dueAt: "2027-01-20", updatedAt: "2027-01-19T00:00:00.000Z" });
    const rough = record("rough", { title: "Passport photos", dueAt: "2027-01-25", updatedAt: "2027-01-19T00:00:00.000Z" });
    const found = lookForExisting({ type: "task", title: "Renew the passport", dueAt: "2027-01-20" }, [rough, exact], { now, limit: 1 });
    expect(found.candidates.map(({ recordId }) => recordId)).toEqual(["exact"]);
    const both = lookForExisting({ type: "task", title: "Renew the passport", dueAt: "2027-01-20" }, [rough, exact], { now });
    expect(both.candidates.map(({ recordId }) => recordId)).toEqual(["exact", "rough"]);
  });
});
