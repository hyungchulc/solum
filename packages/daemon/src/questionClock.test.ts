import { describe, expect, it } from "vitest";
import { changeNow, changeZone, knownTimeZone, phoneQuestionFacts, validTimeZone, wallClock, wallInstant, zoneFallbackNote, zoneLabel, zoneWithOffset } from "./questionClock.js";

describe("the clock of a question from a phone", () => {
  it("knows an IANA zone, and refuses what is not one", () => {
    for (const zone of ["America/New_York", "Europe/Berlin", "Asia/Seoul", "UTC", "Etc/GMT+5"]) expect(validTimeZone(zone)).toBe(true);
    for (const zone of ["", "Mars/Olympus", "+09:00", "UTC+09:00", "Europe/Berlin ", "9", "a/../b"]) expect(validTimeZone(zone)).toBe(false);
  });

  it("reads a wall time in a zone, in winter, in summer and over a change of the clocks", () => {
    expect(wallInstant("2027-01-05T15:00", "America/New_York")!.toISOString()).toBe("2027-01-05T20:00:00.000Z");
    expect(wallInstant("2027-07-05T15:00", "America/New_York")!.toISOString()).toBe("2027-07-05T19:00:00.000Z");
    expect(wallInstant("2027-01-05T15:00", "Europe/Berlin")!.toISOString()).toBe("2027-01-05T14:00:00.000Z");
    expect(wallInstant("2027-07-05T15:00", "Europe/Berlin")!.toISOString()).toBe("2027-07-05T13:00:00.000Z");
    expect(wallInstant("2027-01-05T15:00", "Asia/Seoul")!.toISOString()).toBe("2027-01-05T06:00:00.000Z");
    // A time that the clocks skip is read as late after the change as it was meant.
    expect(wallInstant("2027-03-28T02:30", "Europe/Berlin")!.toISOString()).toBe("2027-03-28T01:30:00.000Z");
    expect(wallInstant("2027-01-20", "America/New_York")!.toISOString()).toBe("2027-01-20T05:00:00.000Z");
    expect(wallInstant("2027-02-30T15:00", "America/New_York")).toBeUndefined();
    expect(wallInstant("2027-01-05T24:00", "America/New_York")).toBeUndefined();
  });

  it("writes the zone with its offset, and a name a person reads", () => {
    expect(zoneWithOffset(Date.parse("2027-01-05T20:00:00.000Z"), "America/New_York")).toBe("America/New_York, UTC-05:00");
    expect(zoneWithOffset(Date.parse("2027-07-05T19:00:00.000Z"), "America/New_York")).toBe("America/New_York, UTC-04:00");
    expect(zoneWithOffset(Date.parse("2027-01-05T14:00:00.000Z"), "Europe/Berlin")).toBe("Europe/Berlin, UTC+01:00");
    expect(zoneWithOffset(0, "UTC")).toBe("UTC");
    expect([zoneLabel("America/New_York"), zoneLabel("Europe/Berlin"), zoneLabel("UTC")]).toEqual(["New York", "Berlin", "UTC"]);
  });

  it("tells the model both clocks when the phone is in another zone, and counts today and tomorrow on the phone", () => {
    // 21:00 Monday in New York is 03:00 Tuesday on the computer in Berlin.
    const at = Date.parse("2027-01-05T02:00:00.000Z"), facts = phoneQuestionFacts("What is due today and tomorrow?", at, "America/New_York", "Europe/Berlin");
    expect(facts).toContain("Monday, 2027-01-04, 21:00 (America/New_York, UTC-05:00)");
    expect(facts).toContain("Tuesday, 2027-01-05, 03:00 (Europe/Berlin, UTC+01:00)");
    expect(facts).toContain('"today" is 2027-01-04');
    expect(facts).toContain('"tomorrow" is 2027-01-05');
    expect(facts).toContain('"21:00 in New York (03:00 at home)"');
    expect(wallClock(at, "America/New_York")).toMatchObject({ date: "2027-01-04", time: "21:00", weekday: "Monday" });
    expect(wallClock(at, "Europe/Berlin")).toMatchObject({ date: "2027-01-05", time: "03:00", weekday: "Tuesday" });
  });

  it("gives the change_record decision the phone's date, time and weekday", () => {
    expect(changeNow(Date.parse("2027-01-05T02:00:00.000Z"), "America/New_York")).toEqual({ now: "2027-01-04T21:00", weekday: "Monday" });
    expect(changeNow(Date.parse("2027-01-05T02:00:00.000Z"), "Europe/Berlin")).toEqual({ now: "2027-01-05T03:00", weekday: "Tuesday" });
  });
});

describe("a place named for a time (#902)", () => {
  it("reads one clear place as its IANA zone, in any spelling, and refuses everything else", () => {
    expect(knownTimeZone(" Europe/Berlin ")).toBe("Europe/Berlin");
    expect(knownTimeZone("europe/berlin")).toBe("Europe/Berlin");
    expect(knownTimeZone("America/New_York")).toBe("America/New_York");
    expect(knownTimeZone("Asia/Tokyo")).toBe("Asia/Tokyo");
    expect(knownTimeZone("Asia/Seoul")).toBe("Asia/Seoul");
    for (const value of ["Berlin", "New York", "뉴욕", "?", "Springfield", "CET or EST", "+01:00", "Europe/Berlin and Asia/Tokyo", "", "  ", 3, null, {}]) expect(knownTimeZone(value), String(value)).toBeUndefined();
  });

  it("keeps a place that is not one known zone as unknown, and never guesses one", () => {
    expect(changeZone(undefined)).toBeUndefined();
    expect(changeZone("")).toBeUndefined();
    expect(changeZone("Europe/Berlin")).toEqual({ zone: "Europe/Berlin" });
    expect(changeZone("?")).toEqual({ unknown: "?" });
    expect(changeZone(" Springfield ")).toEqual({ unknown: "Springfield" });
    expect(changeZone("America/New_York or Europe/Berlin")).toEqual({ unknown: "America/New_York or Europe/Berlin" });
    expect(changeZone("+01:00")).toEqual({ unknown: "+01:00" });
    expect(changeZone(7)).toEqual({ unknown: "7" });
    expect(changeZone("x".repeat(200))).toEqual({ unknown: "x".repeat(80) });
  });

  it("says no zone was guessed and on which clock the time went", () => {
    expect(zoneFallbackNote("?", "America/New_York")).toBe("No single time zone is known for the place named in the question, so none was guessed. The time was read on the clock of America/New_York instead.");
    expect(zoneFallbackNote("Springfield", "Europe/Berlin")).toContain('the place "Springfield"');
    expect(zoneFallbackNote("Springfield", "Europe/Berlin")).toContain("clock of Europe/Berlin");
  });

  it("tells the model that a named place is read on its own clock, and an unknown one on the phone's", () => {
    const facts = phoneQuestionFacts("15:00 Berlin time", Date.parse("2027-01-05T20:00:00.000Z"), "America/New_York", "Europe/Berlin");
    expect(facts).toContain('A time that the question gives for a named place ("15:00 Berlin time") is read on the clock of that place.');
    expect(facts).toContain("If that place is unknown or could mean more than one time zone, do not guess one: read the time on the phone's clock and say in the answer that it went by that clock.");
  });
});
