import { statSync } from "node:fs";
import type { OneDb } from "../db/oneDb.js";
import { workspaceKey } from "../db/workspaceKey.js";
import { getSettings, putSettings } from "../settings/settings.js";

/** The user's yes to recording the screen: this workspace, on this disk. No export, sync or restore takes it along. */
export const CAPTURE_CONSENT_KEY = "capture.consent";
const SWITCH = "connections.repriseCaptureEnabled";
/** What the yes is a yes to. A yes from before the whole display was recorded is a yes to the window in front only. */
export const CAPTURE_SCOPE = "display";

interface Consent {
  /** Another one after a restore, and for a copy in another folder. */
  workspace: string;
  /** The folder as the disk knows it. On another computer, or copied back from a backup of the whole disk, it is another one. */
  folder: string;
  since: string;
  paused: boolean;
  /** `display` since the whole display in use is recorded (#955). Older notes have none: they named one window. */
  scope?: string;
}
export interface CaptureChoice {
  on: boolean;
  paused: boolean;
  /** Since when it is on. */
  since?: string;
}

/** Why nothing is recorded although it is switched on. */
export type CaptureWait = "starting" | "preparing" | "permission" | "incognito" | "disk" | "helper" | "scope";
export interface CaptureStatus {
  /** Only the Mac app has the part that looks at the screen. */
  supported: boolean;
  state: "off" | "paused" | "waiting" | "recording";
  why?: CaptureWait;
  /** What macOS said last. Unknown until somebody has asked. */
  permission: "allowed" | "missing" | "unknown";
  /** Since when it is switched on. */
  since?: string;
  /** The last capture that was stored since Solum started. */
  last?: string;
}

/**
 * The switch among the settings can also be set by a restore, an older version or the settings route. Off ends the yes in the same
 * step, whoever sets it, and on is no yes: that is only given where the user has read what it means.
 */
const SCHEMA = (["INSERT", "UPDATE", "DELETE"] as const).map((event) => {
  const row = event === "DELETE" ? "old" : "new";
  return `CREATE TRIGGER IF NOT EXISTS capture_consent_${event.toLowerCase()} AFTER ${event} ON settings
WHEN ${row}.key = '${SWITCH}'${event === "DELETE" ? "" : " AND new.value <> 'true'"} BEGIN DELETE FROM settings WHERE key = '${CAPTURE_CONSENT_KEY}'; END;`;
}).join("\n");

/** The folder of the workspace as the disk knows it. */
export const diskFolderOf = ({ workspaceDir }: OneDb) => String(statSync(workspaceDir, { bigint: true }).ino);

/** Read right before each picture and again in the step that stores it. */
export function captureChoice(db: OneDb): CaptureChoice {
  const consent = db.getSetting<Partial<Consent>>(CAPTURE_CONSENT_KEY), off = { on: false, paused: false };
  if (!consent || !getSettings(db).connections.repriseCaptureEnabled) return off;
  if (consent.workspace !== workspaceKey(db) || consent.folder !== diskFolderOf(db) || typeof consent.since !== "string") return off;
  // A yes to the window in front is no yes to the whole display: it is asked once more, in one line.
  if (consent.scope !== CAPTURE_SCOPE) return off;
  return { on: true, paused: consent.paused !== false, since: consent.since };
}
/** The switch is on and a yes of this workspace and folder is there, but from when one window was recorded. */
export function awaitingCaptureScope(db: OneDb): boolean {
  if (!getSettings(db).connections.repriseCaptureEnabled) return false;
  const consent = db.getSetting<Partial<Consent>>(CAPTURE_CONSENT_KEY);
  return !!consent && consent.workspace === workspaceKey(db) && consent.folder === diskFolderOf(db) &&
    typeof consent.since === "string" && consent.scope !== CAPTURE_SCOPE;
}
export const mayCapture = (db: OneDb): boolean => {
  const { on, paused } = captureChoice(db);
  return on && !paused;
};

/** On or off by the user. A second yes changes nothing, also not a pause. A yes from before the whole display was recorded is replaced once, and a pause stays. */
export function chooseCapture(db: OneDb, on: boolean, now = new Date()): CaptureChoice {
  db.transaction(() => {
    if (!on) { putSettings(db, { connections: { repriseCaptureEnabled: false } }); return; }
    if (captureChoice(db).on) return;
    const before = db.getSetting<Partial<Consent>>(CAPTURE_CONSENT_KEY);
    const keptPause = !!before && before.workspace === workspaceKey(db) && before.folder === diskFolderOf(db) && before.paused === true;
    db.sqlite.exec(SCHEMA);
    putSettings(db, { connections: { repriseCaptureEnabled: true } });
    const consent: Consent = { workspace: workspaceKey(db), folder: diskFolderOf(db), since: now.toISOString(), paused: keptPause, scope: CAPTURE_SCOPE };
    db.setSetting(CAPTURE_CONSENT_KEY, consent);
  });
  return captureChoice(db);
}

/** Pauses or goes on. It switches nothing on that is off. A pause stays over a restart. */
export function pauseCapture(db: OneDb, paused: boolean): CaptureChoice {
  db.transaction(() => {
    if (captureChoice(db).on) db.setSetting(CAPTURE_CONSENT_KEY, { ...db.getSetting<Consent>(CAPTURE_CONSENT_KEY)!, paused });
  });
  return captureChoice(db);
}
