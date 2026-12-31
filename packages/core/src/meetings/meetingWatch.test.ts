import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { OneDb } from "../db/oneDb.js";
import { updateSettings } from "../settings/settings.js";
import { AGAIN_MS, BEGIN_MS, CALL_APPS, callAppOf, END_MS } from "./callApps.js";
import { allowedCallApps, chooseMeetings, MEETING_WATCH_KEY, meetingChoice, MeetingSigns } from "./meetingWatch.js";

const OFF = { notice: false, own: [], others: false };
let root: string, db: OneDb;
beforeEach(() => { root = mkdtempSync(join(tmpdir(), "solum-meeting-watch-")); db = new OneDb({ workspaceDir: root }); });
afterEach(() => { db.close(); rmSync(root, { recursive: true, force: true }); });

describe("what the user wants", () => {
  it("is nothing at first, and each yes is for one thing", () => {
    expect(meetingChoice(db)).toEqual(OFF);
    expect(() => chooseMeetings(db, { app: "zoom", own: true })).toThrow("Switch on the notice of a call first.");
    expect(chooseMeetings(db, { others: true })).toEqual({ ...OFF, others: true });
    expect(chooseMeetings(db, { notice: true })).toEqual({ notice: true, own: [], others: true });
    expect(chooseMeetings(db, { app: "zoom", own: true }).own).toEqual(["zoom"]);
    // A browser uses the microphone for other things too.
    for (const app of ["chrome", "safari", ""]) expect(() => chooseMeetings(db, { app, own: true })).toThrow("Solum cannot record calls of this app by itself.");
  });
  it("forgets which apps begin by themselves when the notice is switched off", () => {
    chooseMeetings(db, { notice: true }); chooseMeetings(db, { app: "zoom", own: true }); chooseMeetings(db, { notice: false });
    expect([meetingChoice(db), db.getSetting(MEETING_WATCH_KEY)]).toEqual([OFF, null]);
    expect(chooseMeetings(db, { notice: true })).toEqual({ ...OFF, notice: true });
  });
  it("counts for this workspace on this disk only, and takes a broken note for a no", () => {
    chooseMeetings(db, { notice: true }); chooseMeetings(db, { app: "zoom", own: true });
    const kept = db.getSetting<object>(MEETING_WATCH_KEY)!;
    for (const broken of [null, "yes", {}, { ...kept, folder: "1" }, { ...kept, workspace: "other" }, { ...kept, notice: "true" }]) { db.setSetting(MEETING_WATCH_KEY, broken); expect(meetingChoice(db)).toEqual(OFF); }
    db.setSetting(MEETING_WATCH_KEY, { ...kept, own: ["zoom", "chrome", 5] }); expect(meetingChoice(db).own).toEqual(["zoom"]);
    db.setSetting(MEETING_WATCH_KEY, kept); db.setSetting("workspace.generation", "after-a-restore"); expect(meetingChoice(db)).toEqual(OFF);
  });
  it("leaves out an app that is excluded, by its name or by the name of its program", () => {
    const names = () => allowedCallApps(db).map(({ id }) => id);
    expect(names()).toEqual(CALL_APPS.map(({ id }) => id));
    updateSettings(db, { privacy: { excludeApps: ["Zoom", "com.google.Chrome"] } });
    expect([names().includes("zoom"), names().includes("chrome"), names().includes("teams")]).toEqual([false, false, true]);
  });
  it("leaves out an app that is excluded by the name that macOS shows for any of its programs", () => {
    const shown = new Map([["us.zoom.xos", "zoom.us"], ["com.kakao.KakaoTalkMac", "카카오톡"], ["com.webex.meetingmanager", "Cisco Webex Meetings"]]);
    const without = (...excludeApps: string[]) => { updateSettings(db, { privacy: { excludeApps } }); const left = allowedCallApps(db, shown).map(({ id }) => id); return CALL_APPS.map(({ id }) => id).filter((id) => !left.includes(id)); };
    expect(without("zoom.us")).toEqual(["zoom"]); expect(without("카카오톡", "Cisco Webex Meetings")).toEqual(["webex", "kakaotalk"]);
    // The name that Solum has and the one of the program count as before.
    expect(without("KakaoTalk")).toEqual(["kakaotalk"]); expect(without("us.zoom.xos")).toEqual(["zoom"]); expect(without("Signal")).toEqual([]);
  });
});

it("knows a call app by its program and its helpers", () => {
  expect(["us.zoom.xos", "com.google.Chrome.helper.Renderer", "COM.MICROSOFT.TEAMS2.modulehost", "com.hnc.Discord.helper"].map((name) => callAppOf(name)?.id)).toEqual(["zoom", "chrome", "teams", "discord"]);
  expect(["us.zoom", "us.zoom.xosx", "com.apple.WebKit.GPU", "dev.solum.app", ""].map(callAppOf)).toEqual(Array(5).fill(undefined));
});

describe("the signs of a call", () => {
  const ZOOM = "us.zoom.xos", CHROME = "com.google.Chrome.helper";
  let signs: MeetingSigns, now: number;
  beforeEach(() => { signs = new MeetingSigns(); now = 0; });
  /** Looks every three seconds, for as long. */
  const pass = (ms: number, ...using: string[]) => { for (const end = now + ms; now < end;) signs.look(using, now += 3000); return signs.call && [signs.call.app.id, signs.call.over]; };

  it("need the microphone for some seconds, and a short use is none", () => {
    expect(pass(9000, ZOOM)).toBeUndefined(); expect(pass(3000)).toBeUndefined(); expect(pass(9000, ZOOM)).toBeUndefined();
    expect(pass(6000, ZOOM)).toEqual(["zoom", false]);
  });
  it("end only after the app was gone for a while, and the next time is another call", () => {
    pass(15_000, ZOOM); const { id } = signs.call!;
    expect(pass(END_MS - 5000)).toEqual(["zoom", false]);
    expect(pass(3000, ZOOM)).toEqual(["zoom", false]);
    expect(pass(END_MS + 3000)).toEqual(["zoom", true]);
    expect([pass(15_000, ZOOM), signs.call!.id !== id, signs.call!.taken]).toEqual([["zoom", false], true, undefined]);
  });
  it("keep what was decided until the call is over", () => {
    pass(15_000, ZOOM); signs.take("no"); signs.take("asked");
    pass(60_000, ZOOM); expect(signs.call!.taken).toBe("no");
  });
  it("stay with the call that is there, and take an app before a browser", () => {
    pass(15_000, CHROME); expect(pass(30_000, CHROME, ZOOM)).toEqual(["chrome", false]);
    signs.forget(); now += 1;
    expect(pass(15_000, CHROME, ZOOM)).toEqual(["zoom", false]);
    // The browser goes on. That was never offered, so it is a call of its own.
    expect(pass(END_MS + 6000, CHROME)).toEqual(["chrome", false]);
  });
  it("leave it to the user when the call was there before Solum looked", () => {
    pass(15_000, ZOOM); expect([signs.call!.app.id, signs.mayBeOwn()]).toEqual(["zoom", false]);
    // Muted, and then the next one: probably it is still the same meeting.
    pass(60_000); pass(15_000, ZOOM); expect(signs.mayBeOwn()).toBe(false);
    // Another app is another matter, and so is this one after an hour without the microphone, or after the user has said yes to it.
    pass(END_MS + 3000); pass(15_000, CHROME); expect([signs.call!.app.id, signs.mayBeOwn()]).toEqual(["chrome", true]);
    pass(AGAIN_MS + 6000); pass(15_000, ZOOM); expect(signs.mayBeOwn()).toBe(true);
    signs.forget(); pass(15_000, ZOOM); expect(signs.mayBeOwn()).toBe(false); signs.take("asked"); pass(END_MS + 3000); pass(15_000, ZOOM);
    expect(signs.mayBeOwn()).toBe(true);
  });
  it("hold a no over the end of the use, and do not take the end of the call for one", () => {
    const next = () => { pass(END_MS + 3000); pass(15_000, ZOOM); return signs.mayBeOwn(); };
    signs.look([], now); pass(15_000, ZOOM); expect(signs.mayBeOwn()).toBe(true);
    signs.take("own"); expect(next()).toBe(true);
    // Its recording was ended while the call went on.
    signs.take("own"); signs.stopped(); expect([next(), next()]).toEqual([false, false]);
    signs.take("asked"); expect(next()).toBe(true); signs.take("no"); expect(next()).toBe(false);
    signs.take("asked"); pass(END_MS + 3000); signs.stopped(); pass(15_000, ZOOM); expect(signs.mayBeOwn()).toBe(true);
  });
  it("count nothing for the time in which nobody looked, such as sleep", () => {
    signs.look([ZOOM], now = 1000); signs.look([ZOOM], now += BEGIN_MS * 60);
    expect(signs.call).toBeUndefined();
    pass(15_000, ZOOM); const { id } = signs.call!;
    signs.look([ZOOM], now += 3600_000); expect([signs.call!.id === id, signs.call!.over]).toEqual([true, false]);
    signs.look([], now += 3600_000); expect(signs.call!.over).toBe(false);
    expect(pass(END_MS + 3000)).toEqual(["zoom", true]);
  });
});
