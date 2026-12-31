import {
  TELEMETRY_MAX_CRASHES, TELEMETRY_SCHEMA, TELEMETRY_SCHEMA_VERSION, TELEMETRY_TERMS_VERSION,
  utcDay, validateTelemetryCrash, validateTelemetryMeta, validateTelemetryPayload,
  type TelemetryCrashSummary, type TelemetryMeta, type TelemetryPayload,
} from "./schema.js";
import { readTelemetryConsent, telemetryGate, type TelemetryConsent, type TelemetryGate, type TelemetryReader } from "./consent.js";
import {
  readTelemetryCrashes, readTelemetryHistory, readTelemetryInstall, validateTelemetryInstall,
  type TelemetryHistoryEntry, type TelemetryInstall,
} from "./store.js";

// The allowlisted payload builder and the read-only preview of #170, Slice 1. No sender exists: `next` is what a
// sender would carry, `last` and `history` are what actually left (empty until a transport calls
// `recordTelemetrySend`). Without an explicit opt-in in force the builder returns null — there is no "preview" of a
// payload object to mistake for something ready to send; only the schema and field list are shown.

export interface TelemetryBuildInput {
  consent: TelemetryConsent | null | undefined;
  meta: TelemetryMeta;
  install: TelemetryInstall | null | undefined;
  crashes?: readonly TelemetryCrashSummary[];
  now?: Date;
}

/**
 * The exact allowlisted payload for the next check, or `null`.
 *
 * Returns null — never a partial or unscrubbed object — when there is no explicit opt-in in force (`share: true` and
 * the current terms version), no install ID, or when the meta or a crash summary fails the schema, allowlist or
 * forbidden-field checks. Times are rounded to the UTC day. Crash summaries are carried only when crash sharing is
 * part of the consent; otherwise the list is empty.
 */
export function buildTelemetryPayload(input: TelemetryBuildInput): TelemetryPayload | null {
  if (!input || typeof input !== "object") return null;
  const consent = input.consent;
  if (!consent || consent.share !== true) return null;
  if (consent.termsVersion !== TELEMETRY_TERMS_VERSION) return null;
  if (!input.install) return null;
  let meta: TelemetryMeta;
  let install: TelemetryInstall;
  try {
    meta = validateTelemetryMeta(input.meta);
    install = validateTelemetryInstall(input.install);
  } catch {
    return null;
  }
  const now = input.now ?? new Date();
  const today = utcDay(now);
  const firstSeenDay = install.firstSeenDay;
  const lastSeenDay = today >= firstSeenDay ? today : firstSeenDay;
  let crashes: TelemetryCrashSummary[] = [];
  if (consent.crash === true) {
    try {
      crashes = (input.crashes ?? []).slice(0, TELEMETRY_MAX_CRASHES).map((item) => validateTelemetryCrash(item));
    } catch {
      return null;
    }
  }
  try {
    return validateTelemetryPayload({
      schema: TELEMETRY_SCHEMA_VERSION,
      installId: install.installId,
      version: meta.version,
      channel: meta.channel,
      platform: meta.platform,
      osVersion: meta.osVersion,
      arch: meta.arch,
      language: meta.language,
      locale: meta.locale,
      firstSeenDay,
      lastSeenDay,
      crashes,
    });
  } catch {
    return null;
  }
}

export interface TelemetryPreview {
  /** True only when the gate is open and a valid payload could be built. */
  allowed: boolean;
  gate: TelemetryGate;
  consent: { share: boolean; crash: boolean; termsVersion: number | null; since: string | null };
  /** The exact field list, what each field is, and what is never sent. */
  schema: typeof TELEMETRY_SCHEMA;
  /** The payload of the next check, as it would be, or null while sharing is off. */
  next: TelemetryPayload | null;
  /** The payload of the most recent recorded send, or null when nothing has been sent. */
  last: TelemetryPayload | null;
  /** What was sent, oldest first, with the time. Empty in this build: nothing is sent. */
  history: TelemetryHistoryEntry[];
  /** Nothing leaves this computer in this build. */
  transport: "none";
}

const NO_CONSENT = { share: false, crash: false, termsVersion: null, since: null } as const;

/**
 * Read-only preview for Settings → Privacy & data and for the local API: the gate, the field list, the exact next
 * payload (only while opted in), the last payload and the send history. It creates no file and writes nothing; when
 * sharing is off it reads nothing telemetry kept and returns empty values.
 */
export function telemetryPreview({ db, meta, now = new Date() }: { db: TelemetryReader; meta: TelemetryMeta; now?: Date }): TelemetryPreview {
  const gate = telemetryGate(db);
  const schema = TELEMETRY_SCHEMA;
  const offPreview = (off: TelemetryGate): TelemetryPreview => ({
    allowed: false, gate: off, consent: { ...NO_CONSENT }, schema, next: null, last: null, history: [], transport: "none",
  });
  if (!gate.allowed) return offPreview(gate);
  const consent = readTelemetryConsent(db);
  if (!consent) return offPreview({ allowed: false, share: false, crash: false, reason: "not-consented" });
  const install = readTelemetryInstall(db.workspaceDir);
  if (!install) return offPreview({ allowed: false, share: false, crash: false, reason: "no-install-id" });
  let normalized: TelemetryMeta;
  try {
    normalized = validateTelemetryMeta(meta);
  } catch {
    return offPreview({ allowed: false, share: false, crash: false, reason: "invalid-meta" });
  }
  const crashes = gate.crash ? readTelemetryCrashes(db.workspaceDir) : [];
  const next = buildTelemetryPayload({ consent, meta: normalized, install, crashes, now });
  if (!next) return offPreview({ allowed: false, share: false, crash: false, reason: "invalid-meta" });
  const history = readTelemetryHistory(db.workspaceDir);
  const last = history.length ? history[history.length - 1]!.payload : null;
  return {
    allowed: true, gate, consent: { share: true, crash: consent.crash, termsVersion: consent.termsVersion, since: consent.since },
    schema, next, last, history, transport: "none",
  };
}
