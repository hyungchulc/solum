import { cpSync, mkdtempSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { OneDb } from "../db/oneDb.js";
import { GENERATION_KEY } from "../db/workspaceKey.js";
import { getSettings, resetSettings, updateSettings } from "../settings/settings.js";
import { awaitingCaptureScope, CAPTURE_CONSENT_KEY, captureChoice, chooseCapture, mayCapture, pauseCapture } from "./captureConsent.js";

const OFF = { on: false, paused: false }, AT = new Date("2030-01-02T03:04:05.000Z"), ON = { on: true, paused: false, since: AT.toISOString() };
let root: string, dir: string, db: OneDb;
beforeEach(() => { root = mkdtempSync(join(tmpdir(), "solum-consent-")); dir = join(root, "workspace"); db = new OneDb({ workspaceDir: dir }); });
afterEach(() => { db.close(); rmSync(root, { recursive: true, force: true }); });
const set = (repriseCaptureEnabled: boolean, on = db) => updateSettings(on, { connections: { repriseCaptureEnabled } });

it("is off until the user says yes, whatever the setting was before", () => {
  expect(captureChoice(db)).toEqual(OFF);
  // Such as from the switch that did nothing yet.
  set(true);
  expect([captureChoice(db), mayCapture(db)]).toEqual([OFF, false]);
  expect([chooseCapture(db, true, AT), mayCapture(db)]).toEqual([ON, true]);
  expect(chooseCapture(db, false)).toEqual(OFF);
  expect(getSettings(db).connections.repriseCaptureEnabled).toBe(false);
});

it("pauses over a restart, and neither a pause nor going on switches anything on", () => {
  expect([pauseCapture(db, false), pauseCapture(db, true)]).toEqual([OFF, OFF]);
  chooseCapture(db, true, AT);
  expect(pauseCapture(db, true)).toEqual({ ...ON, paused: true });
  // Pressed twice, it is still the choice of before.
  expect(chooseCapture(db, true)).toEqual({ ...ON, paused: true });
  db.close(); db = new OneDb({ workspaceDir: dir });
  expect([captureChoice(db), mayCapture(db)]).toEqual([{ ...ON, paused: true }, false]);
  expect(pauseCapture(db, false)).toEqual(ON);
});

it("ends with the setting, also when another program sets it or everything goes back to the defaults, and does not come back with it", () => {
  const other = new OneDb({ workspaceDir: dir });
  try {
    chooseCapture(db, true, AT);
    set(false, other); set(true, other);
    expect([captureChoice(db), db.getSetting(CAPTURE_CONSENT_KEY)]).toEqual([OFF, null]);
    chooseCapture(db, true, AT);
    set(true, other); expect(captureChoice(db)).toEqual(ON);
    resetSettings(other); set(true, other);
    expect(captureChoice(db)).toEqual(OFF);
  } finally { other.close(); }
});

it("counts for this workspace on this disk only", () => {
  chooseCapture(db, true, AT);
  db.setSetting(GENERATION_KEY, "after-a-restore");
  expect(captureChoice(db)).toEqual(OFF);
  chooseCapture(db, true, AT); db.close();
  // A copy that took the place of the workspace, as on another computer with the same name of the user.
  const copy = join(root, "copy"); cpSync(dir, copy, { recursive: true });
  renameSync(dir, join(root, "old")); renameSync(copy, dir);
  db = new OneDb({ workspaceDir: dir });
  expect(captureChoice(db)).toEqual(OFF);
  db.close(); rmSync(dir, { recursive: true }); renameSync(join(root, "old"), dir);
  db = new OneDb({ workspaceDir: dir });
  expect(captureChoice(db)).toEqual(ON);
});

it("takes a damaged note for no yes", () => {
  chooseCapture(db, true, AT);
  const note = db.getSetting<object>(CAPTURE_CONSENT_KEY)!;
  for (const broken of [null, {}, "yes", { ...note, since: 5 }, { ...note, folder: 1 }]) { db.setSetting(CAPTURE_CONSENT_KEY, broken); expect(captureChoice(db)).toEqual(OFF); }
  // Without a clear no, it is paused.
  db.setSetting(CAPTURE_CONSENT_KEY, { ...note, paused: undefined }); expect(captureChoice(db)).toEqual({ ...ON, paused: true });
});

it("asks once more for a yes from when one window was recorded, and the new yes names the whole display", () => {
  chooseCapture(db, true, AT);
  const note = db.getSetting<Record<string, unknown>>(CAPTURE_CONSENT_KEY)!;
  expect(note.scope).toBe("display");
  // What an older version wrote: a yes to the window in front only.
  const { scope: _scope, ...older } = note;
  db.setSetting(CAPTURE_CONSENT_KEY, older);
  expect([captureChoice(db), mayCapture(db), awaitingCaptureScope(db)]).toEqual([OFF, false, true]);
  // A pause before the answer stays paused after it.
  db.setSetting(CAPTURE_CONSENT_KEY, { ...older, paused: true });
  expect(awaitingCaptureScope(db)).toBe(true);
  expect(chooseCapture(db, true, new Date("2030-01-02T03:05:00.000Z"))).toEqual({ on: true, paused: true, since: "2030-01-02T03:05:00.000Z" });
  expect([captureChoice(db).on, awaitingCaptureScope(db)]).toEqual([true, false]);
  // A switch that is off asks nothing, and neither does no yes at all.
  db.setSetting(CAPTURE_CONSENT_KEY, older); set(false);
  expect(awaitingCaptureScope(db)).toBe(false);
  db.setSetting(CAPTURE_CONSENT_KEY, null); set(true);
  expect(awaitingCaptureScope(db)).toBe(false);
});
