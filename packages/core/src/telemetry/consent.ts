import type { OneDb } from "../db/oneDb.js";
import { keyOf, workspaceKey } from "../db/workspaceKey.js";
import { isoTime } from "../recovery/recovery.js";
import { getSettings, putSettings } from "../settings/settings.js";
import { TelemetryError, TELEMETRY_TERMS_VERSION } from "./schema.js";
import {
  clearTelemetryCrashes, ensureTelemetryInstall, harvestLocalCrashes, purgeTelemetryFiles, replaceTelemetryInstall, type TelemetryInstall,
} from "./store.js";

// Consent for telemetry (#170, Slice 1). OFF by default, twice:
//
// - the existing Settings switch `privacy.telemetryShare` stays false until the user turns it on;
// - `telemetry.consent` is the explicit yes to the exact published field list (terms version), given in this workspace.
//   A database trigger deletes it the moment the switch is set to anything but true, whoever set it (the settings
//   route, a reset, a restore), so the switch alone is never a yes.
//
// `privacy.telemetryCollectionAuthorized` stays in `STAGED_SETTINGS` and is still refused: this build has no
// transport, so nothing collected could be sent. That lock stays until a sender (#134) lands together with the public
// field list and retention policy. The gate here protects the local preview and queue only.
//
// Nothing in this module opens a connection or sends anything.

/** The explicit opt-in record, stored in the settings table as Solum's own key (not a user setting). */
export const TELEMETRY_CONSENT_KEY = "telemetry.consent";
/** The switch the user sees in Settings; it reflects the same yes. */
export const TELEMETRY_SWITCH = "privacy.telemetryShare";

export interface TelemetryConsent {
  /** The user explicitly opted in. A stored record with `false` is not a consent. */
  share: boolean;
  /** Scrubbed crash summaries are shared too; only together with `share`. */
  crash: boolean;
  /** The published field-list version the user agreed to; another version asks again. */
  termsVersion: number;
  /** The workspace this yes was given in; a copy in another folder does not count. */
  workspace: string;
  /** When the user gave this yes. */
  since: string;
}

export type TelemetryOffReason = "off" | "not-consented" | "terms-changed" | "other-workspace" | "no-install-id" | "invalid-meta";

export interface TelemetryGate {
  /** True only with the switch on, a valid explicit consent to the current field list, in this workspace. */
  allowed: boolean;
  share: boolean;
  crash: boolean;
  reason?: TelemetryOffReason;
}

export type TelemetryReader = Pick<OneDb, "sqlite" | "getSetting" | "workspaceDir">;

const CONSENT_KEYS = ["share", "crash", "termsVersion", "workspace", "since"] as const;
const WORKSPACE_KEY_TEXT = /^[0-9a-f]{32}$/;

function parseConsent(value: unknown): TelemetryConsent | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record);
  if (keys.length !== CONSENT_KEYS.length || keys.some((key) => !(CONSENT_KEYS as readonly string[]).includes(key))) return null;
  const { share, crash, termsVersion, workspace, since } = record;
  if (share !== true || typeof crash !== "boolean") return null;
  if (typeof termsVersion !== "number" || !Number.isSafeInteger(termsVersion) || termsVersion < 1) return null;
  if (typeof workspace !== "string" || !WORKSPACE_KEY_TEXT.test(workspace)) return null;
  const at = isoTime(since);
  if (!at) return null;
  return { share, crash, termsVersion, workspace, since: at };
}

/** The stored consent, or null when there is none or it is damaged. Never throws for a damaged row. */
export function readTelemetryConsent(db: Pick<OneDb, "getSetting">): TelemetryConsent | null {
  try {
    return parseConsent(db.getSetting(TELEMETRY_CONSENT_KEY));
  } catch {
    return null;
  }
}

/** The generation this workspace has now, read without creating it (a read must not write). */
function readGeneration(db: Pick<OneDb, "getSetting">): string | null {
  try {
    const generation = db.getSetting("workspace.generation");
    return typeof generation === "string" && generation.length > 0 && generation.length <= 100 ? generation : null;
  } catch {
    return null;
  }
}

/**
 * Whether a payload may be built at all. Off unless the user turned the switch on AND gave the explicit consent to
 * the current terms version in this very workspace. Explanations are fixed words, never user data.
 */
export function telemetryGate(db: TelemetryReader): TelemetryGate {
  const off = (reason: TelemetryOffReason): TelemetryGate => ({ allowed: false, share: false, crash: false, reason });
  let switchOn: boolean;
  try {
    switchOn = getSettings(db).privacy.telemetryShare === true;
  } catch {
    switchOn = false;
  }
  if (!switchOn) return off("off");
  const consent = readTelemetryConsent(db);
  if (!consent) return off("not-consented");
  if (consent.termsVersion !== TELEMETRY_TERMS_VERSION) return off("terms-changed");
  const generation = readGeneration(db);
  if (!generation || consent.workspace !== keyOf(db, generation)) return off("other-workspace");
  return { allowed: true, share: true, crash: consent.crash === true };
}

/**
 * Whoever sets the switch to anything but true ends the consent in the same step (the `captureConsent.ts` pattern).
 * A restore or a reset that takes the switch row away ends it too.
 */
const SCHEMA = (["INSERT", "UPDATE", "DELETE"] as const).map((event) => {
  const row = event === "DELETE" ? "old" : "new";
  return `CREATE TRIGGER IF NOT EXISTS telemetry_consent_${event.toLowerCase()} AFTER ${event} ON settings
WHEN ${row}.key = '${TELEMETRY_SWITCH}'${event === "DELETE" ? "" : ` AND ${row}.value <> 'true'`} BEGIN DELETE FROM settings WHERE key = '${TELEMETRY_CONSENT_KEY}'; END;`;
}).join("\n");

export interface TelemetryChoice {
  /** true turns the switch on and records the explicit yes; false turns everything off and removes the local data. */
  share: boolean;
  /** Whether scrubbed crash summaries are shared too. Only with `share`. */
  crash?: boolean;
  /** The field-list version the user saw; must be `TELEMETRY_TERMS_VERSION` for a yes. */
  termsVersion?: number;
}

/**
 * Saves the user's explicit opt-in or revokes it. Local only: nothing is sent.
 *
 * - On: the switch is stored, the consent record is written for this workspace and the current field list, a random
 *   install ID is made (on a fresh yes, after removing anything an earlier yes left), and — only when crash sharing
 *   is chosen — the existing local crash/error log is copied into the local crash summaries.
 * - Off: the switch goes off, the consent record is removed (the trigger does that too), and the install ID, crash
 *   summaries and send history are deleted from disk.
 *
 * Throws `TelemetryError` for a malformed choice or a missing or wrong terms version; nothing is stored then.
 */
export function chooseTelemetry(db: OneDb, choice: TelemetryChoice, now = new Date()): TelemetryGate {
  if (!choice || typeof choice !== "object" || Array.isArray(choice)) throw new TelemetryError("The telemetry choice must be an object.");
  for (const key of Object.keys(choice)) if (!["share", "crash", "termsVersion"].includes(key)) throw new TelemetryError(`Unknown telemetry choice field: ${key}.`);
  if (typeof choice.share !== "boolean") throw new TelemetryError("share must be true or false.");
  if (choice.crash !== undefined && typeof choice.crash !== "boolean") throw new TelemetryError("crash must be true or false.");
  if (choice.share) {
    if (choice.termsVersion !== TELEMETRY_TERMS_VERSION) {
      throw new TelemetryError(`termsVersion must be ${TELEMETRY_TERMS_VERSION}: consent is to that exact field list.`);
    }
    const crash = choice.crash === true;
    db.transaction(() => {
      // A yes given before (same terms, same workspace) keeps its install ID and the day it was first seen.
      const before = readTelemetryConsent(db);
      const generation = workspaceKey(db);
      const existing = before && before.termsVersion === TELEMETRY_TERMS_VERSION && before.workspace === generation ? before : null;
      putSettings(db, { privacy: { telemetryShare: true, telemetryAsked: true } });
      db.sqlite.exec(SCHEMA);
      if (!existing) {
        // A fresh opt-in starts clean: no leftover install ID, crash summaries or history from an earlier yes.
        purgeTelemetryFiles(db.workspaceDir);
        ensureTelemetryInstall(db.workspaceDir, now);
      }
      if (crash) harvestLocalCrashes(db.workspaceDir, now);
      else clearTelemetryCrashes(db.workspaceDir);
      const consent: TelemetryConsent = {
        share: true, crash, termsVersion: TELEMETRY_TERMS_VERSION, workspace: generation, since: existing?.since ?? now.toISOString(),
      };
      db.setSetting(TELEMETRY_CONSENT_KEY, consent);
    });
  } else {
    db.transaction(() => {
      putSettings(db, { privacy: { telemetryShare: false, telemetryAsked: true } });
      db.sqlite.prepare("DELETE FROM settings WHERE key = ?").run(TELEMETRY_CONSENT_KEY);
      purgeTelemetryFiles(db.workspaceDir);
    });
  }
  return telemetryGate(db);
}

/**
 * Gives the workspace a new random install ID (the old one is replaced, and the history already recorded stays).
 * Only while the consent gate is on; returns null and writes nothing when it is off.
 */
export function resetTelemetryInstallId(db: OneDb, now = new Date()): TelemetryInstall | null {
  if (!telemetryGate(db).allowed) return null;
  return replaceTelemetryInstall(db.workspaceDir, now);
}
