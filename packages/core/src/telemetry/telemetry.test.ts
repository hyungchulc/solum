import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { OneDb } from "../db/oneDb.js";
import { workspaceKey } from "../db/workspaceKey.js";
import { errorPlace, isoTime } from "../recovery/recovery.js";
import { noteError } from "../recovery/errorLog.js";
import { getSettings, updateSettings } from "../settings/settings.js";
import {
  buildTelemetryPayload, chooseTelemetry, clearTelemetryCrashes, clearTelemetryHistory, harvestLocalCrashes, normalizeTelemetryMeta,
  readTelemetryConsent, readTelemetryCrashes, readTelemetryHistory, readTelemetryInstall, recordTelemetrySend, resetTelemetryInstallId,
  TELEMETRY_CONSENT_KEY, TELEMETRY_SCHEMA, TELEMETRY_SCHEMA_VERSION, TELEMETRY_TERMS_VERSION, TelemetryError, telemetryDir,
  telemetryGate, telemetryPreview, utcDay, validateTelemetryPayload, type TelemetryMeta,
} from "./index.js";

let base: string, workspaceDir: string, db: OneDb;
const META: TelemetryMeta = normalizeTelemetryMeta({ version: "0.1.0", channel: "stable", platform: "darwin", release: "25.2.0", arch: "arm64", language: "ko", locale: "ko-KR" });
const NOW = new Date("2026-12-31T10:20:30.000Z");
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

beforeEach(() => {
  // A fake home folder with a name and an email-looking user in the path, so a leak would show.
  base = mkdtempSync(join(tmpdir(), "solum-telemetry-"));
  workspaceDir = join(base, "Users", "Ada Example", "solum");
  mkdirSync(workspaceDir, { recursive: true });
  db = new OneDb({ workspaceDir });
});

afterEach(() => {
  try { db.close(); } catch { /* closed by the test */ }
  rmSync(base, { recursive: true, force: true });
});

const optIn = (extra: { crash?: boolean } = {}, now = NOW) =>
  chooseTelemetry(db, { share: true, crash: extra.crash === true, termsVersion: TELEMETRY_TERMS_VERSION }, now);
const previewAt = (now = NOW) => telemetryPreview({ db, meta: META, now });
const installText = () => readFileSync(join(telemetryDir(workspaceDir), "install.json"), "utf8");

describe("telemetry consent gate", () => {
  it("is off by default: no consent, no payload, no preview payload, and nothing written", () => {
    expect(telemetryGate(db)).toEqual({ allowed: false, share: false, crash: false, reason: "off" });
    expect(readTelemetryConsent(db)).toBeNull();
    expect(existsSync(telemetryDir(workspaceDir))).toBe(false);
    const preview = previewAt();
    expect(preview).toMatchObject({ allowed: false, transport: "none", next: null, last: null, history: [], consent: { share: false, crash: false, termsVersion: null, since: null } });
    expect(preview.schema.fields.map(({ name }) => name)).toEqual([...TELEMETRY_SCHEMA.fields.map(({ name }) => name)]);
    expect(preview.gate.reason).toBe("off");
    expect(existsSync(telemetryDir(workspaceDir))).toBe(false);
    // Even with a hand-made install record, no consent means no payload object.
    const install = { installId: "3f2a1b4c-5d6e-4f70-8a9b-0c1d2e3f4a5b", firstSeenDay: "2026-12-30", createdAt: "2026-12-30T01:02:03.000Z" };
    expect(buildTelemetryPayload({ consent: null, meta: META, install, now: NOW })).toBeNull();
    expect(buildTelemetryPayload({ consent: { share: false, crash: false, termsVersion: 1, workspace: "a".repeat(32), since: NOW.toISOString() }, meta: META, install, now: NOW })).toBeNull();
    expect(buildTelemetryPayload({ consent: { share: true, crash: true, termsVersion: 99, workspace: "a".repeat(32), since: NOW.toISOString() }, meta: META, install, now: NOW })).toBeNull();
    expect(buildTelemetryPayload({ consent: readTelemetryConsent(db), meta: META, install, now: NOW })).toBeNull();
  });

  it("needs an explicit opt-in to the current field list; the switch alone is not a yes", () => {
    // The existing Settings switch can be flipped without the consent record: still no payload.
    updateSettings(db, { privacy: { telemetryShare: true, telemetryAsked: true } });
    expect(telemetryGate(db)).toMatchObject({ allowed: false, reason: "not-consented" });
    expect(previewAt()).toMatchObject({ allowed: false, next: null, last: null, history: [] });
    updateSettings(db, { privacy: { telemetryShare: false } });

    expect(() => chooseTelemetry(db, { share: true, crash: false })).toThrow(/termsVersion/);
    expect(() => chooseTelemetry(db, { share: true, crash: false, termsVersion: 2 })).toThrow(/termsVersion/);
    expect(() => chooseTelemetry(db, { share: "yes" as unknown as boolean, termsVersion: 1 })).toThrow(TelemetryError);
    expect(() => chooseTelemetry(db, { share: true, crash: "no" as unknown as boolean, termsVersion: 1 })).toThrow(/crash/);
    expect(() => chooseTelemetry(db, { share: true, crash: false, termsVersion: 1, extra: true } as never)).toThrow(/Unknown telemetry choice field/);
    // A refused yes stores nothing at all.
    expect(getSettings(db).privacy.telemetryShare).toBe(false);
    expect(readTelemetryConsent(db)).toBeNull();
    expect(existsSync(telemetryDir(workspaceDir))).toBe(false);
    expect(previewAt()).toMatchObject({ allowed: false, next: null });
  });
});

describe("telemetry opt-in and payload preview", () => {
  it("stores a random install ID only on opt-in and previews the exact allowlisted payload", () => {
    expect(optIn()).toMatchObject({ allowed: true, share: true, crash: false });
    expect(getSettings(db).privacy).toMatchObject({ telemetryShare: true, telemetryAsked: true, telemetryCollectionAuthorized: false });
    const consent = readTelemetryConsent(db)!;
    expect(consent).toMatchObject({ share: true, crash: false, termsVersion: TELEMETRY_TERMS_VERSION, since: NOW.toISOString() });
    expect(consent.workspace).toMatch(/^[0-9a-f]{32}$/);
    expect(consent.workspace).toBe(workspaceKey(db));

    const install = readTelemetryInstall(workspaceDir)!;
    expect(install.installId).toMatch(UUID_V4);
    expect(install).toEqual({ installId: install.installId, firstSeenDay: "2026-12-31", createdAt: "2026-12-31T10:20:30.000Z" });
    // The install ID is random: not a hash of the workspace, the folder or anything the user has.
    expect(install.installId).not.toBe(createHash("sha256").update(workspaceDir).digest("hex").slice(0, 36));
    expect(install.installId).not.toBe(workspaceKey(db));
    // Nothing in the local file names the user or the folder. The install ID is random hex, so "ada" can fall inside it by chance;
    // check every other part of the file, and the whole file for the folder itself.
    expect(installText().replace(install.installId, "")).not.toMatch(/Ada|Users|solum-telemetry|example/i);
    expect(installText()).not.toContain(workspaceDir);
    if (process.platform !== "win32") expect(statSync(join(telemetryDir(workspaceDir), "install.json")).mode & 0o777).toBe(0o600);

    const preview = previewAt();
    expect(preview).toMatchObject({ allowed: true, transport: "none", last: null, history: [] });
    expect(preview.next).toEqual({
      schema: TELEMETRY_SCHEMA_VERSION, installId: install.installId, version: "0.1.0", channel: "stable", platform: "macos",
      osVersion: "25.2.0", arch: "arm64", language: "ko", locale: "ko-KR", firstSeenDay: "2026-12-31", lastSeenDay: "2026-12-31", crashes: [],
    });
    const json = JSON.stringify(preview.next);
    expect(json.replace(install.installId, "")).not.toMatch(/Ada|Users|example|solum-telemetry/);
    expect(Object.keys(preview.next!)).toEqual(preview.schema.fields.map(({ name }) => name));
    expect(validateTelemetryPayload(preview.next)).toEqual(preview.next);
    expect(telemetryGate(db)).toMatchObject({ allowed: true, share: true, crash: false });

    // The day is rounded: the next day moves lastSeenDay, not firstSeenDay.
    const next = previewAt(new Date("2027-01-02T23:59:59.000Z")).next!;
    expect([next.firstSeenDay, next.lastSeenDay]).toEqual(["2026-12-31", "2027-01-02"]);
    // A preview writes nothing.
    expect(readTelemetryHistory(workspaceDir)).toEqual([]);
    expect(readTelemetryCrashes(workspaceDir)).toEqual([]);
  });

  it("gives two workspaces different install IDs, and a fresh opt-in a fresh one", () => {
    const other = join(base, "Users", "Ada Example", "other");
    const db2 = new OneDb({ workspaceDir: other });
    try {
      optIn();
      chooseTelemetry(db2, { share: true, crash: false, termsVersion: TELEMETRY_TERMS_VERSION }, NOW);
      const first = readTelemetryInstall(workspaceDir)!, second = readTelemetryInstall(other)!;
      expect(first.installId).not.toBe(second.installId);
      // Turning off and on again gives a new random ID, not the old one.
      chooseTelemetry(db, { share: false }, NOW);
      optIn({}, new Date("2027-01-01T00:00:00.000Z"));
      expect(readTelemetryInstall(workspaceDir)!.installId).not.toBe(first.installId);
      expect(readTelemetryInstall(workspaceDir)!.firstSeenDay).toBe("2027-01-01");
    } finally {
      db2.close();
    }
  });

  it("turns off when the Settings switch goes off, whoever sets it, and the trigger drops the consent row", () => {
    optIn();
    expect(readTelemetryConsent(db)).not.toBeNull();
    updateSettings(db, { privacy: { telemetryShare: false } });
    expect(db.getSetting(TELEMETRY_CONSENT_KEY)).toBeNull();
    expect(telemetryGate(db)).toMatchObject({ allowed: false, reason: "off" });
    expect(previewAt()).toMatchObject({ allowed: false, next: null, last: null, history: [] });
    // Switching it back on is still not a consent.
    updateSettings(db, { privacy: { telemetryShare: true } });
    expect(telemetryGate(db)).toMatchObject({ allowed: false, reason: "not-consented" });
    expect(previewAt().next).toBeNull();
  });

  it("refuses a consent for another terms version or another workspace, and ignores a damaged record", () => {
    optIn();
    const consent = readTelemetryConsent(db)!;
    db.setSetting(TELEMETRY_CONSENT_KEY, { ...consent, termsVersion: 99 });
    expect(telemetryGate(db)).toMatchObject({ allowed: false, reason: "terms-changed" });
    expect(previewAt().next).toBeNull();
    db.setSetting(TELEMETRY_CONSENT_KEY, { ...consent, workspace: "b".repeat(32) });
    expect(telemetryGate(db)).toMatchObject({ allowed: false, reason: "other-workspace" });
    expect(previewAt().next).toBeNull();
    for (const damaged of ["text", 42, [], { ...consent, share: false }, { ...consent, crash: "yes" }, { ...consent, since: "yesterday" }, { ...consent, extra: 1 }, true]) {
      db.setSetting(TELEMETRY_CONSENT_KEY, damaged);
      expect(readTelemetryConsent(db), JSON.stringify(damaged)).toBeNull();
      expect(telemetryGate(db)).toMatchObject({ allowed: false, reason: "not-consented" });
    }
  });
});

describe("telemetry local storage and revocation", () => {
  it("keeps crash summaries and the send history locally, shows them in the preview, and deletes all of it when turned off", () => {
    noteError(workspaceDir, { kind: "TypeError", code: "ERR_X", place: "core/src/foo.ts:12:3", version: "0.1.0" }, { now: new Date("2026-12-30T08:00:00.000Z"), times: 3 });
    optIn({ crash: true });
    const crashes = readTelemetryCrashes(workspaceDir);
    expect(crashes).toEqual([{ day: "2026-12-30", errorType: "TypeError", code: "ERR_X", where: "core/src/foo.ts:12:3", count: 3, fatal: false, version: "0.1.0" }]);
    const preview = previewAt();
    expect(preview.next!.crashes).toEqual(crashes);
    expect(telemetryGate(db)).toMatchObject({ allowed: true, share: true, crash: true });
    const installId = preview.next!.installId;

    // Crash sharing off again keeps the yes and the install ID, and drops the locally stored crash summaries.
    chooseTelemetry(db, { share: true, crash: false, termsVersion: TELEMETRY_TERMS_VERSION }, NOW);
    expect(existsSync(join(telemetryDir(workspaceDir), "crashes.jsonl"))).toBe(false);
    expect(previewAt().next).toMatchObject({ installId, crashes: [] });
    // On again brings the local crash log back as summaries, local only.
    chooseTelemetry(db, { share: true, crash: true, termsVersion: TELEMETRY_TERMS_VERSION }, NOW);
    expect(previewAt().next!.crashes).toEqual(crashes);
    expect(readTelemetryInstall(workspaceDir)!.installId).toBe(installId);

    // A payload that actually left is recorded locally (no transport calls this in this build).
    const sent = recordTelemetrySend(workspaceDir, previewAt().next, new Date("2026-12-31T11:00:00.000Z"));
    expect(sent.payload).toEqual(previewAt().next);
    expect(previewAt().last).toEqual(previewAt().next);
    expect(previewAt().history).toEqual([{ at: "2026-12-31T11:00:00.000Z", payload: previewAt().next }]);
    expect(() => recordTelemetrySend(workspaceDir, { ...previewAt().next, email: "ada@example.com" })).toThrow(TelemetryError);
    // A damaged history line is skipped, not shown.
    appendFileSync(join(telemetryDir(workspaceDir), "history.jsonl"), "not json\n");
    expect(readTelemetryHistory(workspaceDir)).toHaveLength(1);

    // Off deletes the install ID, the local crash summaries and the send history.
    const off = chooseTelemetry(db, { share: false }, new Date("2026-12-31T12:00:00.000Z"));
    expect(off).toMatchObject({ allowed: false, share: false, crash: false });
    expect(readTelemetryConsent(db)).toBeNull();
    expect(db.getSetting(TELEMETRY_CONSENT_KEY)).toBeNull();
    expect(getSettings(db).privacy.telemetryShare).toBe(false);
    expect(existsSync(telemetryDir(workspaceDir))).toBe(false);
    expect(readTelemetryInstall(workspaceDir)).toBeNull();
    expect(previewAt()).toMatchObject({ allowed: false, next: null, last: null, history: [] });
  });

  it("harvests the local crash log with scrubbed places only", () => {
    mkdirSync(join(workspaceDir, "recovery"), { recursive: true });
    const entry = {
      at: "2026-12-30T08:00:00.000Z", kind: "unclean_stop", pid: 42, startedAt: "2026-12-30T07:59:00.000Z", stoppedAt: "2026-12-30T07:59:30.000Z",
      reason: { kind: "RangeError", code: "ERR_OUT_OF_RANGE", place: "core/src/recovery/recovery.ts:10:2", version: "0.1.0" },
    };
    expect(errorPlace(entry.reason)).toEqual(entry.reason);
    writeFileSync(join(workspaceDir, "recovery", "crashes.jsonl"), JSON.stringify(entry) + "\n");
    writeFileSync(join(workspaceDir, "recovery", "errors.jsonl"), JSON.stringify({ at: "2026-12-31T00:00:00.000Z", kind: "Error", place: "node", version: "0.1.0", count: 5, fatal: true, from: "app" }) + "\n");
    expect(isoTime(entry.at)).toBe(entry.at);
    const harvested = harvestLocalCrashes(workspaceDir);
    expect(harvested).toEqual([
      { day: "2026-12-30", errorType: "RangeError", code: "ERR_OUT_OF_RANGE", where: "core/src/recovery/recovery.ts:10:2", count: 1, fatal: true, version: "0.1.0" },
      { day: "2026-12-31", errorType: "Error", where: "node", count: 5, fatal: true, version: "0.1.0" },
    ]);
    expect(JSON.stringify(readTelemetryCrashes(workspaceDir))).not.toMatch(/Users|Ada|Example/);
    // Harvesting again reads the same logs again: the same crashes stay as they are, never counted a second time.
    expect(harvestLocalCrashes(workspaceDir)).toEqual(harvested);
    expect(harvestLocalCrashes(workspaceDir)).toEqual(harvested);
    // And the same yes given three times counts each crash once, not once more for every yes (3 → 6 → 9 was the bug).
    optIn({ crash: true }); optIn({ crash: true }); optIn({ crash: true });
    expect(readTelemetryCrashes(workspaceDir)).toEqual(harvested);
    expect(previewAt().next!.crashes).toEqual(harvested);
    clearTelemetryCrashes(workspaceDir);
    expect(readTelemetryCrashes(workspaceDir)).toEqual([]);
    clearTelemetryHistory(workspaceDir);
    expect(readTelemetryHistory(workspaceDir)).toEqual([]);
  });

  it("resets the install ID only while consent is on", () => {
    expect(resetTelemetryInstallId(db, NOW)).toBeNull();
    expect(existsSync(telemetryDir(workspaceDir))).toBe(false);
    optIn();
    const before = readTelemetryInstall(workspaceDir)!;
    const consent = readTelemetryConsent(db)!;
    const reset = resetTelemetryInstallId(db, new Date("2027-01-05T09:00:00.000Z"));
    expect(reset).not.toBeNull();
    expect(reset!.installId).toMatch(UUID_V4);
    expect(reset!.installId).not.toBe(before.installId);
    expect(reset).toEqual({ installId: reset!.installId, firstSeenDay: "2027-01-05", createdAt: "2027-01-05T09:00:00.000Z" });
    expect(previewAt(new Date("2027-01-05T09:00:01.000Z")).next!.installId).toBe(reset!.installId);
    expect(readTelemetryConsent(db)).toEqual(consent);
    // Off: no ID, no file, nothing to reset.
    chooseTelemetry(db, { share: false }, NOW);
    expect(resetTelemetryInstallId(db, NOW)).toBeNull();
    expect(existsSync(telemetryDir(workspaceDir))).toBe(false);
  });

  it("rounds every stored day to UTC", () => {
    expect(utcDay(new Date("2026-12-31T23:59:59.999Z"))).toBe("2026-12-31");
    expect(utcDay(new Date("2027-01-01T00:00:00.000Z"))).toBe("2027-01-01");
  });
});
