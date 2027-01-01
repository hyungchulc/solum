import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import type { OneDb } from "../db/oneDb.js";
import { CAPTURE_CONSENT_KEY } from "../capture/captureConsent.js";
import { isPausedForSpace } from "../db/diskSpace.js";
import { INCOGNITO_KEY, isIncognito } from "../incognito/session.js";
import { checkSecureField, evaluateIngestFilter } from "../security/ingestFilter.js";
import { removeSecrets } from "../security/scrubSecrets.js";
import { getSettings, settingsToExclusionRules } from "../settings/settings.js";
import type { OneDbRecord, SolumSettings } from "../types.js";

export interface NativeCaptureApp { name: string; bundleId: string }

/** Metadata from the trusted native screen owner, not reconstructed from OCR or accepted from REST/MCP. */
export interface NativeCaptureContext {
  activeApp: NativeCaptureApp;
  /** The title of the window in focus on the display in use. Empty for a window without a title. */
  windowTitle: string;
  windowIdentity: string;
  displayId: number;
  /** The apps whose windows remain in the picture of the display, after Solum, Notification Center and excluded apps are cut out. */
  visibleApps: NativeCaptureApp[];
  visibleNotificationApps: NativeCaptureApp[];
  /** The titles of the windows that remain in the picture. */
  visibleWindowTitles: string[];
  hasCompleteSourceInventory: boolean;
  /**
   * Whether secure event input was on, or a password field had the focus, at any moment up to now. When the system does not say, it is
   * true: anything but false counts as a password field.
   */
  secureFieldActive: boolean;
}

export interface NativeCaptureSample {
  context: NativeCaptureContext;
  text: string;
  /** Acquisition time as UTC ISO 8601 with milliseconds, not the time OCR completed. */
  capturedAt: string;
  /** The same window as JPEG. */
  picture?: Buffer;
}

/** With the session, so that a ticket from before one is worth nothing in it, and one from before its end nothing after it. */
const POLICY_KEYS = [
  INCOGNITO_KEY, CAPTURE_CONSENT_KEY,
  "connections.repriseCaptureEnabled", "connections.captureIntervalSec", "workspace.generation", "privacy.excludeApps",
  "privacy.excludeNotificationApps", "privacy.excludeNotificationKeywords", "privacy.skipSecureFields", "privacy.scrubCaptures",
].map(key => `'${key}'`).join(",");
const BUMP = "UPDATE native_capture_policy SET generation = generation + 1 WHERE singleton = 1";
const SCHEMA = `
CREATE TABLE IF NOT EXISTS native_capture_policy (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  generation INTEGER NOT NULL
);
INSERT OR IGNORE INTO native_capture_policy VALUES (1, 0);
-- Made again each time, because an earlier version knew fewer settings.
DROP TRIGGER IF EXISTS native_capture_policy_insert;
DROP TRIGGER IF EXISTS native_capture_policy_update;
DROP TRIGGER IF EXISTS native_capture_policy_delete;
CREATE TRIGGER native_capture_policy_insert AFTER INSERT ON settings
WHEN new.key IN (${POLICY_KEYS}) BEGIN ${BUMP}; END;
CREATE TRIGGER native_capture_policy_update AFTER UPDATE ON settings
WHEN (new.key IN (${POLICY_KEYS}) OR old.key IN (${POLICY_KEYS}))
  AND (old.key <> new.key OR old.value <> new.value) BEGIN ${BUMP}; END;
CREATE TRIGGER native_capture_policy_delete AFTER DELETE ON settings
WHEN old.key IN (${POLICY_KEYS}) BEGIN ${BUMP}; END;
`;

// Allow cold Vision startup but never persist results from an indefinitely stuck capture.
const TICKET_MS = 5 * 60_000;
const MAX_TEXT_BYTES = 1024 * 1024; // Combined persisted title and body.
const MAX_METADATA_BYTES = 64 * 1024;
export const MAX_CAPTURE_PICTURE_BYTES = 4 * 1024 * 1024;
const isPicture = (bytes: Buffer) => bytes.length > 3 && bytes.length <= MAX_CAPTURE_PICTURE_BYTES && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
/** How many attempts met a password field. Nothing is kept of when, where or what. */
export const SECURE_SKIPS_KEY = "capture.skippedSecureFields";
const isNonempty = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0;
const knownApp = (app: NativeCaptureApp) => !!app && isNonempty(app.name) && isNonempty(app.bundleId);

/** A complete inventory and unchanged source identity are required at both ends of the native handoff. */
function fingerprint(context: NativeCaptureContext): string | null {
  if (!context || context.hasCompleteSourceInventory !== true || !knownApp(context.activeApp) ||
      typeof context.windowTitle !== "string" || !isNonempty(context.windowIdentity) ||
      !Number.isSafeInteger(context.displayId) || context.displayId <= 0 ||
      !Array.isArray(context.visibleApps) || !Array.isArray(context.visibleNotificationApps) ||
      !Array.isArray(context.visibleWindowTitles) || !context.visibleWindowTitles.every(isNonempty)) return null;
  const apps = [...context.visibleApps, ...context.visibleNotificationApps];
  if (!apps.every(knownApp)) return null;
  const pair = (app: NativeCaptureApp) => [app.name, app.bundleId];
  const value = JSON.stringify([pair(context.activeApp), context.windowTitle, context.windowIdentity, context.displayId,
    context.visibleApps.map(pair), context.visibleNotificationApps.map(pair), context.visibleWindowTitles]);
  return Buffer.byteLength(value, "utf8") <= MAX_METADATA_BYTES ? value : null;
}

function allows(context: NativeCaptureContext, settings: SolumSettings, text?: string): boolean {
  if (!settings.connections.repriseCaptureEnabled || !fingerprint(context)) return false;
  const rules = settingsToExclusionRules(settings);
  const apps = [context.activeApp, ...context.visibleApps, ...context.visibleNotificationApps];
  if (apps.some(app => app.bundleId.toLowerCase() === "dev.solum.app" ||
      !evaluateIngestFilter({ kind: "capture", appName: app.name, bundleId: app.bundleId }, rules).allowed)) return false;
  if (context.visibleNotificationApps.some(app =>
      !evaluateIngestFilter({ kind: "notification", appName: app.name, bundleId: app.bundleId }, rules).allowed)) return false;
  // Websites and document windows can carry an excluded app name even with known browser/app metadata.
  if ([context.windowTitle, ...context.visibleWindowTitles].some(title =>
      !evaluateIngestFilter({ kind: "capture", title }, rules).allowed)) return false;
  // OCR can contain a notification even if the source is a window. Reject all text from that capture, not just a substring.
  return [context.windowTitle, ...context.visibleWindowTitles, text].every(value =>
    evaluateIngestFilter({ kind: "notification", body: value }, rules).allowed);
}

interface PendingCapture {
  ticket: string;
  generation: number;
  fingerprint: string;
  startedAt: number;
  startedMonotonic: number;
}

/**
 * Internal persistence boundary. The native owner must preflight the OS permission and policy
 * before reading pixels and recheck identity and permission after capture/OCR. This is the final DB check,
 * not a capture backend, a permission requester or an authority offered to external callers.
 *
 * Nothing of a rejected capture, no memory page and no model call comes from this class. This instance and its tickets stay with the
 * local capture owner.
 */
export class NativeCaptureWriter {
  private armed = false;
  private pending: PendingCapture | null = null;

  constructor(private readonly db: OneDb, private readonly ownerCanCapture: () => boolean) {
    // Install before a ticket can be issued. A second DB connection can pause/resume or change/revert the rules
    // without us polling; the settings triggers invalidate outstanding tickets atomically.
    db.transaction(() => db.sqlite.exec(SCHEMA));
  }

  private permission(): boolean {
    try { return this.ownerCanCapture() === true; } catch { return false; }
  }

  /** Before anything else is looked at, so that a capture of a password field leaves only a number. */
  private meetsSecureField(context: NativeCaptureContext, settings: SolumSettings): boolean {
    const { allowed } = checkSecureField(context.secureFieldActive, settings.privacy.skipSecureFields);
    if (!allowed) this.db.setSetting(SECURE_SKIPS_KEY, Number(this.db.getSetting(SECURE_SKIPS_KEY) ?? 0) + 1);
    return !allowed;
  }

  private generation(): number {
    return Number(this.db.sqlite.prepare("SELECT generation FROM native_capture_policy WHERE singleton = 1").get()!.generation);
  }

  /** Private native owner snapshot only. The trigger generation defeats
   * change/revert races even if the effective privacy JSON is identical. */
  policyGeneration(): number { return this.generation(); }

  /** Explicit process-local opt-in as well as the persisted setting. Arming never starts capture. */
  arm(): boolean {
    this.pause();
    this.armed = this.permission() && getSettings(this.db).connections.repriseCaptureEnabled;
    return this.armed;
  }

  pause(): void {
    this.armed = false;
    this.pending = null;
  }

  /** A native attempt which skipped or failed must release its ticket without writing anything. */
  cancel(ticket: string): void {
    if (this.pending?.ticket === ticket) this.pending = null;
  }

  /** Issue at most one short-lived ticket to the trusted owner, before image acquisition. */
  begin(context: NativeCaptureContext): string | null {
    if (this.pending && performance.now() - this.pending.startedMonotonic > TICKET_MS) this.pending = null;
    if (!this.armed || this.pending || !this.permission()) return null;
    const source = fingerprint(context);
    if (!source) return null;
    this.pending = this.db.transaction(() => {
      // First of all, so that not even a number is written.
      if (isIncognito(this.db) || isPausedForSpace(this.db)) return null;
      const settings = getSettings(this.db);
      if (this.meetsSecureField(context, settings) || !allows(context, settings)) return null;
      return { ticket: randomUUID(), generation: this.generation(), fingerprint: source,
        startedAt: Date.now(), startedMonotonic: performance.now() };
    });
    return this.pending?.ticket ?? null;
  }

  /** Last local authorization just before the trusted native child asks the OS for pixels. It never issues a new ticket. */
  revalidate(ticket: string, context: NativeCaptureContext): boolean {
    const pending = this.pending;
    if (!pending || pending.ticket !== ticket) return false;
    const current = this.armed && this.permission() &&
      performance.now() - pending.startedMonotonic <= TICKET_MS &&
      pending.fingerprint === fingerprint(context) && this.db.transaction(() => {
        const settings = getSettings(this.db);
        return !this.meetsSecureField(context, settings) && this.generation() === pending.generation &&
          this.permission() && allows(context, settings);
      });
    if (!current) this.cancel(ticket);
    return current;
  }

  /** Consume once, even on rejection. The final policy check and moment insert share SQLite's write lock. */
  commit(ticket: string, sample: NativeCaptureSample): OneDbRecord | null {
    const pending = this.pending;
    if (!pending || pending.ticket !== ticket) return null;
    this.pending = null;
    if (!this.armed || !sample || !this.permission() ||
        performance.now() - pending.startedMonotonic > TICKET_MS ||
        pending.fingerprint !== fingerprint(sample.context) ||
        typeof sample.text !== "string" || !isNonempty(sample.text) && !sample.picture || sample.picture && !isPicture(sample.picture) ||
        Buffer.byteLength(sample.text, "utf8") + Buffer.byteLength(sample.context.windowTitle, "utf8") > MAX_TEXT_BYTES) return null;
    const capturedAt = typeof sample.capturedAt === "string" ? Date.parse(sample.capturedAt) : NaN;
    if (!Number.isFinite(capturedAt) || sample.capturedAt !== new Date(capturedAt).toISOString() ||
        capturedAt < pending.startedAt || capturedAt > Date.now()) return null;

    /** The settings when it may be stored now. */
    const allowed = () => {
      if (isIncognito(this.db) || isPausedForSpace(this.db)) return null;
      const settings = getSettings(this.db);
      return this.meetsSecureField(sample.context, settings) || this.generation() !== pending.generation || !this.permission() ||
        !allows(sample.context, settings, sample.text) ? null : settings;
    };
    // Not a byte of the picture is on the disk before the rules have said yes. They are asked again in the step that lists it.
    if (sample.picture && !this.db.transaction(allowed)) return null;
    const file = sample.picture && this.db.storeFile({ name: "screen.jpg", mimeType: "image/jpeg", bytes: sample.picture, kind: "image" });
    let record: OneDbRecord | null = null;
    try {
      return record = this.db.transaction(() => {
        const settings = allowed();
        if (!settings) return null;
        const timestamp = new Date(capturedAt).toISOString();
        const clean = (text: string) => (settings.privacy.scrubCaptures ? removeSecrets(text) : { text, removed: 0 });
        // A window without a title is kept under the name of its app.
        const heading = sample.context.windowTitle.trim() ? sample.context.windowTitle : sample.context.activeApp.name;
        const title = clean(heading), body = clean(sample.text), secretsRemoved = title.removed + body.removed;
        // A capture is a moment, kept in its own store and never as a record of One DB (#957).
        const properties = { source: "solum-native-screen", appName: sample.context.activeApp.name,
          bundleId: sample.context.activeApp.bundleId, capturedAt: timestamp, ...(secretsRemoved && { secretsRemoved }) };
        const moment = this.db.moments.create({
          provenance: "ocr", title: title.text, body: body.text, at: timestamp,
          appName: sample.context.activeApp.name, bundleId: sample.context.activeApp.bundleId,
          source: "solum-native-screen", properties,
        });
        if (file) this.db.listFile(file, moment.id);
        return this.db.getRecord(moment.id);
      });
    } finally {
      if (file && !record) this.db.dropFile(file);
    }
  }
}
