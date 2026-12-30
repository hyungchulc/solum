import type { DatabaseSync } from "node:sqlite";
import type { OneDb } from "../db/oneDb.js";
import { withoutSecrets } from "../security/permissions.js";
import { cliCapabilityFingerprint, normalizeProbeCapabilities, type CliProbeStatus } from "./cliPermissionProbe.js";
import {
  acceptBypassTerms, buildCliBypassAuditRecord, bypassCapabilityFingerprint, checkBypassConsent,
  CLI_BYPASS_AUDIT_OUTCOMES, CLI_BYPASS_TERMS_VERSION, cliPermissionMapping, CLI_PERMISSION_CLIS, CLI_PERMISSION_PRESETS, DEFAULT_CLI_PERMISSION_PRESET,
  isCliPermissionCli, isUnattendedPath, normalizeCliPermissionPreset, resolveCliPermission,
  type BypassConsentStatus, type CliBypassAuditInput, type CliBypassAuditOutcome, type CliBypassAuditRecord, type CliBypassConsent,
  type CliBypassConsentCheck, type CliPermissionCapabilities, type CliPermissionCli, type CliPermissionPath, type CliPermissionPreset,
  type CliPermissionResolution,
} from "./cliPermissions.js";

/**
 * CLI permission presets, Bypass consent, the Bypass audit log and the last verified probe in One DB (#525, Slice 3/5 —
 * storage only).
 *
 * - `cli_permission_presets` holds the preset the user chose for one CLI: Manual, Auto or Bypass. A CLI without a row
 *   is Manual (fail-closed).
 * - `cli_bypass_consents` holds the user's explicit warning-dialog consent for Bypass: one CLI, one CLI version, one
 *   terms version and one exact Bypass plan (the capability fingerprint of Slice 1). Bypass runs only while that row
 *   matches the installed CLI as it is now. A changed CLI version, a changed Bypass plan or older terms marks the
 *   consent invalidated here, and an invalidated consent never counts again — even if the CLI goes back to the old
 *   version. The user is asked again.
 * - `cli_bypass_audit` is the structured log of every Bypass invocation: only the whitelisted fields of
 *   `buildCliBypassAuditRecord` are stored (CLI, version, args, cwd, path, times, outcome, exit code). No prompt,
 *   message, note or token is ever kept, and anything that looks like a key in `cwd` or an argument is masked.
 *   `listAudit` pages it by the stable row id (newest first, optional CLI filter) and `pruneAudit` drops old rows
 *   within safe clamps (90 days and 10,000 rows by default) without touching presets, consents or probe snapshots.
 * - `cli_permission_probes` is the append-only history of verified capability probes: one row per readable probe
 *   with its CLI, version, capability fingerprint and time (never raw output, stderr or environment). The newest
 *   row of each CLI is the last snapshot: re-probing compares against it (a changed version or capability set
 *   invalidates a stored Auto preset or Bypass consent and lowers that CLI to Manual, Slice 5). `listProbes` reads
 *   the history newest first and `pruneProbes` drops old rows within safe clamps (90 days and 10,000 rows by
 *   default) while always keeping the newest row of each CLI, so the next re-probe still compares against it
 *   (Slice 7).
 *
 * Nothing here starts a CLI. `CliStart` asks this store at each start, and a choice that is taken back here also ends what
 * runs with it (`raisedRun`). A yes, a preset and the log belong
 * to this device: the three tables are never synced and stay out of an export, and a restore drops every consent and
 * puts every CLI back to Manual (`clearRestoredCliPermissions`).
 */

const PRESET_SQL = CLI_PERMISSION_PRESETS.map((preset) => `'${preset}'`).join(", ");
const OUTCOME_SQL = CLI_BYPASS_AUDIT_OUTCOMES.map((outcome) => `'${outcome}'`).join(", ");
const INVALIDATION_SQL = "'version_changed', 'capability_changed', 'terms_changed'";

const PROBE_HISTORY_COLUMNS = `(
  id INTEGER PRIMARY KEY,
  cli TEXT NOT NULL,
  cli_version TEXT NOT NULL,
  capability_fingerprint TEXT NOT NULL,
  probed_at TEXT NOT NULL
)`;

const TABLE = `
CREATE TABLE IF NOT EXISTS cli_permission_presets (
  cli TEXT PRIMARY KEY,
  preset TEXT NOT NULL CHECK (preset IN (${PRESET_SQL})),
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS cli_bypass_consents (
  cli TEXT PRIMARY KEY,
  cli_version TEXT NOT NULL,
  terms_version INTEGER NOT NULL,
  capability_fingerprint TEXT NOT NULL,
  accepted_at TEXT NOT NULL,
  revoked_at TEXT,
  invalidated_at TEXT,
  invalidated_reason TEXT CHECK (invalidated_reason IN (${INVALIDATION_SQL})),
  CHECK ((invalidated_at IS NULL) = (invalidated_reason IS NULL))
);
CREATE TABLE IF NOT EXISTS cli_bypass_audit (
  id INTEGER PRIMARY KEY,
  terms_version INTEGER NOT NULL,
  cli TEXT NOT NULL,
  cli_version TEXT NOT NULL,
  args TEXT NOT NULL,
  cwd TEXT NOT NULL,
  path TEXT NOT NULL CHECK (path = 'chat'),
  started_at TEXT NOT NULL,
  ended_at TEXT,
  duration_ms INTEGER,
  outcome TEXT NOT NULL CHECK (outcome IN (${OUTCOME_SQL})),
  exit_code INTEGER,
  recorded_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS cli_permission_probes ${PROBE_HISTORY_COLUMNS};`;

/** Why the store expired a stored consent by itself. Never chosen by the user: the user revokes. */
export type BypassInvalidationReason = Extract<BypassConsentStatus, "version_changed" | "capability_changed" | "terms_changed">;

/** Why a re-probe lowered a stored Auto preset or Bypass consent to Manual. */
export type CliProbeInvalidationReason =
  | "version_changed" | "capability_changed" | "terms_changed" | "capability_unverified" | "bypass_consent_required"
  | "missing" | "probe_failed";

/** The last probe of one CLI the store compared against. No raw output is kept, only the version and the fingerprint. */
export interface CliProbeSnapshot {
  cli: CliPermissionCli;
  cliVersion: string;
  capabilityFingerprint: string;
  probedAt: string;
}

export interface CliProbeApplyInput {
  cli: string;
  /** What the probe measured: `ok` only when the CLI ran and its version was read. */
  status: CliProbeStatus;
  /** The parsed capabilities of the probe; ignored unless `status` is `ok` with a readable version. */
  capabilities?: CliPermissionCapabilities | null;
}

/** The outcome of one re-probe for the API: what was measured and whether a stored Auto/Bypass choice fell to Manual. */
export interface CliProbeApplyResult {
  cli: CliPermissionCli;
  status: CliProbeStatus;
  version: string | null;
  capabilities: { flags: string[]; accepts: string[] };
  invalidated: boolean;
  previousMode: CliPermissionPreset;
  currentMode: CliPermissionPreset;
  reason?: CliProbeInvalidationReason;
}

/** The stored Bypass consent of one CLI, in whatever state it is. */
export interface BypassConsentRecord extends CliBypassConsent {
  /** Set when the user revoked Bypass or chose another preset. A revoked consent never counts. */
  revokedAt?: string;
  /** Set when the store found the installed CLI version, the Bypass plan or the terms different from the consent. */
  invalidatedAt?: string;
  invalidatedReason?: BypassInvalidationReason;
}

export interface AcceptBypassInput {
  cli: string;
  /** The CLI version the warning dialog named. */
  cliVersion: string;
  /** `bypassCapabilityFingerprint(cli, cliVersion, mapping.args)` for the plan the dialog showed. */
  capabilityFingerprint: string;
  /** The terms version the warning dialog showed. Must equal `CLI_BYPASS_TERMS_VERSION`. */
  termsVersion: number;
  /** True only for the user's explicit affirmative in the warning dialog. */
  affirmative: boolean;
  now?: Date;
}

/** One CLI's stored choice, for the Settings screen. `updatedAt` is null while nothing was chosen (Manual). */
export interface CliPermissionPresetEntry {
  cli: CliPermissionCli;
  preset: CliPermissionPreset;
  updatedAt: string | null;
}

export interface CliPermissionResolveInput {
  /** CLI id: claude | codex | grok | agy | opencode. */
  cli: string;
  /** Where the invocation comes from. Only "chat" can carry Auto or Bypass; anything else runs Manual. */
  path?: CliPermissionPath | string | null;
  /** What the installed CLI was verified to accept (`parseCliCapabilities`). */
  capabilities?: CliPermissionCapabilities | null;
  now?: Date;
}

/** A row of the local Bypass audit log, with its row number and when the row was written. */
export interface CliBypassAuditEntry extends CliBypassAuditRecord {
  id: number;
  recordedAt: string;
}

export const CLI_BYPASS_AUDIT_LIMITS = { default: 50, max: 500 } as const;

/**
 * Safe bounds for pruning the Bypass audit log. Each bound is clamped into its range, so a call can never delete rows
 * younger than a day or cut the kept history below the newest 100 rows.
 */
export const CLI_BYPASS_AUDIT_PRUNE_LIMITS = {
  maxAgeDays: { default: 90, min: 1, max: 36_500 },
  maxRows: { default: 10_000, min: 100, max: 1_000_000 },
} as const;

export const CLI_PERMISSION_PROBES_LIMITS = { default: 50, max: 500 } as const;

/**
 * Safe bounds for pruning the probe history. Each bound is clamped into its range, and the newest row of each CLI is
 * never deleted even when that bound would match it, so the last snapshot the next re-probe compares against stays.
 */
export const CLI_PERMISSION_PROBES_PRUNE_LIMITS = {
  maxAgeDays: { default: 90, min: 1, max: 36_500 },
  maxRows: { default: 10_000, min: 100, max: 1_000_000 },
} as const;

const DAY_MS = 86_400_000;

export interface CliBypassAuditListOptions {
  /** Newest first. Defaults to 50 and is bounded to 1..500. */
  limit?: number;
  /** Only the rows of this CLI. */
  cli?: string;
  /**
   * Page cursor: only rows with a smaller row id than this are returned. Pass the `nextBefore` of the previous page.
   * Rows are ordered by the stable row id, so an invocation recorded meanwhile does not shift older pages.
   */
  before?: number;
}

/** One page of Bypass audit rows, newest first. */
export interface CliBypassAuditPage {
  entries: CliBypassAuditEntry[];
  /** The id to pass as `before` for the next, older page. Absent on the last page. */
  nextBefore?: number;
}

export interface CliBypassAuditPruneOptions {
  /** Delete rows recorded more than this many days before `now`. Defaults to 90; clamped to 1..36,500. */
  maxAgeDays?: number;
  /** Keep at most the newest this many rows and delete the rest. Defaults to 10,000; clamped to 100..1,000,000. */
  maxRows?: number;
  /** Defaults to the store's clock. */
  now?: Date | string;
}

export interface CliBypassAuditPruneResult {
  /** How many audit rows were deleted. */
  deleted: number;
}

/** One row of the probe history: the last verified probe fields plus its row number. Never raw output or environment. */
export interface CliProbeHistoryEntry extends CliProbeSnapshot {
  id: number;
}

export interface CliProbeListOptions {
  /** Newest first. Defaults to 50 and is bounded to 1..500. */
  limit?: number;
  /** Only the probe rows of this CLI. */
  cli?: string;
}

export interface CliProbePruneOptions {
  /** Delete probe rows recorded more than this many days before `now`. Defaults to 90; clamped to 1..36,500. */
  maxAgeDays?: number;
  /** Keep at most the newest this many rows and delete the rest. Defaults to 10,000; clamped to 100..1,000,000. */
  maxRows?: number;
  /** Defaults to the store's clock. */
  now?: Date | string;
}

export interface CliProbePruneResult {
  /** How many probe history rows were deleted. Always leaves each CLI's newest row. */
  deleted: number;
}

function clampedPruneValue(value: unknown, range: { default: number; min: number; max: number }): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return range.default;
  return Math.min(range.max, Math.max(range.min, Math.floor(value)));
}

type Row = Record<string, unknown>;

/** What runs now with more than Manual, by workspace and program. */
const raisedRuns = new WeakMap<OneDb, Map<string, Set<AbortController>>>();

/** A program was started with more than Manual. It is ended with `stop` as soon as that is taken back. Call the answer when it is over. */
export function raisedRun(db: OneDb, cli: string, stop: AbortController): () => void {
  const all = raisedRuns.get(db) ?? raisedRuns.set(db, new Map()).get(db)!, runs = all.get(cli) ?? all.set(cli, new Set()).get(cli)!;
  runs.add(stop);
  return () => { runs.delete(stop); };
}
const endRaisedRuns = (db: OneDb, cli: string) => { for (const stop of raisedRuns.get(db)?.get(cli) ?? []) stop.abort(); };

const CONTROL_CHARS = /[\u0000-\u001f\u007f]/g;

function cleanCli(value: unknown): CliPermissionCli {
  if (!isCliPermissionCli(value)) throw new TypeError(`The CLI must be one of: ${CLI_PERMISSION_CLIS.join(", ")}.`);
  return value;
}

function cleanPreset(value: unknown): CliPermissionPreset {
  if (typeof value !== "string" || !(CLI_PERMISSION_PRESETS as readonly string[]).includes(value)) {
    throw new TypeError(`The preset must be one of: ${CLI_PERMISSION_PRESETS.join(", ")}.`);
  }
  return value as CliPermissionPreset;
}

function isoOf(at: unknown): string {
  const ms = at instanceof Date ? at.getTime() : NaN;
  if (!Number.isFinite(ms)) throw new RangeError("The time must be a valid date.");
  return new Date(ms).toISOString();
}

/** The version as the capability check reads it: text, without control characters, clipped to 80. */
function probeVersion(value: unknown): string {
  return typeof value === "string" ? value.replace(CONTROL_CHARS, " ").trim().slice(0, 80) : "";
}

function consentFromRow(row: Row): BypassConsentRecord {
  return {
    cli: row.cli as string,
    cliVersion: row.cli_version as string,
    termsVersion: Number(row.terms_version),
    capabilityFingerprint: row.capability_fingerprint as string,
    acceptedAt: row.accepted_at as string,
    ...(row.revoked_at !== null && row.revoked_at !== undefined && { revokedAt: row.revoked_at as string }),
    ...(row.invalidated_at !== null && row.invalidated_at !== undefined && {
      invalidatedAt: row.invalidated_at as string,
      invalidatedReason: row.invalidated_reason as BypassInvalidationReason,
    }),
  };
}

function probeFromRow(row: Row): CliProbeHistoryEntry {
  return {
    id: Number(row.id),
    cli: row.cli as CliPermissionCli,
    cliVersion: row.cli_version as string,
    capabilityFingerprint: row.capability_fingerprint as string,
    probedAt: row.probed_at as string,
  };
}

function auditFromRow(row: Row): CliBypassAuditEntry {
  let args: string[] = [];
  try {
    const stored: unknown = JSON.parse(row.args as string);
    if (Array.isArray(stored)) args = stored.filter((arg): arg is string => typeof arg === "string");
  } catch {
    args = [];
  }
  return {
    id: Number(row.id),
    recordedAt: row.recorded_at as string,
    kind: "cli_permission_bypass",
    termsVersion: Number(row.terms_version) as typeof CLI_BYPASS_TERMS_VERSION,
    cli: row.cli as string,
    cliVersion: row.cli_version as string,
    preset: "bypass",
    args,
    cwd: row.cwd as string,
    path: "chat",
    startedAt: row.started_at as string,
    endedAt: (row.ended_at ?? null) as string | null,
    durationMs: row.duration_ms === null || row.duration_ms === undefined ? null : Number(row.duration_ms),
    outcome: row.outcome as CliBypassAuditOutcome,
    exitCode: row.exit_code === null || row.exit_code === undefined ? null : Number(row.exit_code),
  };
}

/**
 * Remembers the CLI permission preset of each CLI, the user's Bypass consent and the Bypass audit log, all in One DB.
 * Every check reads the database again, so a revoke or an expired consent takes effect on the next resolve.
 */
export class CliPermissionStore {
  constructor(private readonly db: OneDb, private readonly now: () => Date = () => new Date()) {
    // The schema decision and the probe-history migration are one atomic step (BEGIN IMMEDIATE).
    db.transaction(() => {
      db.sqlite.exec(TABLE);
      migrateProbeHistoryTable(db.sqlite);
    });
  }

  /** The preset stored for one CLI. Manual when nothing was stored or the stored value is not a preset. */
  getPreset(cli: string): CliPermissionPreset {
    const id = cleanCli(cli);
    const row = this.db.sqlite.prepare("SELECT preset FROM cli_permission_presets WHERE cli = ?").get(id);
    return row ? normalizeCliPermissionPreset(row.preset) : DEFAULT_CLI_PERMISSION_PRESET;
  }

  /** Every CLI with its stored preset, in the order of `CLI_PERMISSION_CLIS`. */
  listPresets(): CliPermissionPresetEntry[] {
    return listCliPresets(this.db);
  }

  /**
   * Stores Manual or Auto for one CLI. Choosing Bypass is refused here: Bypass is selected only by `acceptBypass`,
   * together with the warning dialog's explicit consent. Leaving Bypass revokes the stored consent in the same step,
   * so Bypass is asked about again the next time.
   */
  setPreset(cli: string, preset: CliPermissionPreset, now: Date = this.now()): CliPermissionPreset {
    const id = cleanCli(cli);
    const choice = cleanPreset(preset);
    if (choice === "bypass") {
      throw new Error("Bypass is chosen only together with the warning dialog's explicit consent: call acceptBypass().");
    }
    const at = isoOf(now);
    this.db.transaction(() => {
      this.db.sqlite.prepare(`INSERT INTO cli_permission_presets (cli, preset, updated_at) VALUES (?, ?, ?)
        ON CONFLICT(cli) DO UPDATE SET preset = excluded.preset, updated_at = excluded.updated_at`).run(id, choice, at);
      this.db.sqlite.prepare("UPDATE cli_bypass_consents SET revoked_at = ? WHERE cli = ? AND revoked_at IS NULL").run(at, id);
    });
    // What was started with Bypass or Auto does not outlive that choice.
    endRaisedRuns(this.db, id);
    return choice;
  }

  /**
   * Records the user's explicit Bypass consent for the CLI version and Bypass plan the warning dialog showed, and
   * selects Bypass for that CLI in the same transaction. Returns null — and changes nothing — when the user did not
   * affirm, the dialog's terms are not current, the CLI has no Bypass mapping (OpenCode), or the fingerprint is not
   * the Bypass plan of that CLI version. A new consent replaces any earlier one.
   */
  acceptBypass(input: AcceptBypassInput): BypassConsentRecord | null {
    const cli = cleanCli(input.cli);
    const mapping = cliPermissionMapping(cli, "bypass");
    if (!mapping || !mapping.supported) return null;
    const consent = acceptBypassTerms({ ...input, cli, now: input.now ?? this.now() });
    if (!consent) return null;
    // The dialog has to have shown the plan of this very CLI version: a stale or other plan cannot become consent.
    if (consent.capabilityFingerprint !== bypassCapabilityFingerprint(cli, consent.cliVersion, mapping.args)) return null;
    return this.db.transaction(() => {
      this.db.sqlite.prepare(`INSERT INTO cli_bypass_consents
        (cli, cli_version, terms_version, capability_fingerprint, accepted_at, revoked_at, invalidated_at, invalidated_reason)
        VALUES (?, ?, ?, ?, ?, NULL, NULL, NULL)
        ON CONFLICT(cli) DO UPDATE SET cli_version = excluded.cli_version, terms_version = excluded.terms_version,
          capability_fingerprint = excluded.capability_fingerprint, accepted_at = excluded.accepted_at,
          revoked_at = NULL, invalidated_at = NULL, invalidated_reason = NULL`)
        .run(cli, consent.cliVersion, consent.termsVersion, consent.capabilityFingerprint, consent.acceptedAt);
      this.db.sqlite.prepare(`INSERT INTO cli_permission_presets (cli, preset, updated_at) VALUES (?, 'bypass', ?)
        ON CONFLICT(cli) DO UPDATE SET preset = 'bypass', updated_at = excluded.updated_at`).run(cli, consent.acceptedAt);
      return this.getConsent(cli)!;
    });
  }

  /** The stored Bypass consent of one CLI, in whatever state it is (valid, revoked or invalidated). */
  getConsent(cli: string): BypassConsentRecord | undefined {
    const id = cleanCli(cli);
    const row = this.db.sqlite.prepare("SELECT * FROM cli_bypass_consents WHERE cli = ?").get(id);
    return row ? consentFromRow(row as Row) : undefined;
  }

  /** Every stored consent, newest acceptance first. */
  listConsents(): BypassConsentRecord[] {
    return (this.db.sqlite.prepare("SELECT * FROM cli_bypass_consents ORDER BY accepted_at DESC, rowid DESC").all() as Row[]).map(consentFromRow);
  }

  /**
   * Checks the stored consent of one CLI against what is installed now. Missing, revoked and already invalidated
   * consents never count. When the installed CLI version, the Bypass plan (fingerprint) or the terms the consent was
   * given for differ from the current ones, the consent is marked invalidated here and never becomes usable again.
   * An unknown installed version cannot be checked and stays `invalid` without changing the stored consent.
   */
  bypassConsentStatus(cli: string, capabilities?: CliPermissionCapabilities | null, now: Date = this.now()): CliBypassConsentCheck {
    const id = cleanCli(cli);
    const record = this.getConsent(id);
    if (!record) return { ok: false, status: "missing" };
    if (record.revokedAt) return { ok: false, status: "revoked" };
    if (record.invalidatedAt) return { ok: false, status: record.invalidatedReason ?? "invalid" };
    const mapping = cliPermissionMapping(id, "bypass");
    const installed = probeVersion(capabilities?.version);
    if (!mapping || !mapping.supported || installed === "") return { ok: false, status: "invalid" };
    const check = checkBypassConsent(record, {
      cli: id, cliVersion: installed, capabilityFingerprint: bypassCapabilityFingerprint(id, installed, mapping.args),
    });
    if (check.ok) return check;
    if (check.status === "version_changed" || check.status === "capability_changed" || check.status === "terms_changed") {
      this.invalidateConsent(id, check.status, now);
    }
    return check;
  }

  /** Revokes the CLI's Bypass consent and puts the CLI back on Manual, in one transaction. True when anything changed. */
  revokeBypass(cli: string, now: Date = this.now()): boolean {
    const id = cleanCli(cli);
    const at = isoOf(now);
    const changed = this.db.transaction(() => {
      const revoked = Number(this.db.sqlite.prepare("UPDATE cli_bypass_consents SET revoked_at = ? WHERE cli = ? AND revoked_at IS NULL").run(at, id).changes) > 0;
      const lowered = this.getPreset(id) === "bypass";
      if (lowered) this.db.sqlite.prepare("UPDATE cli_permission_presets SET preset = 'manual', updated_at = ? WHERE cli = ?").run(at, id);
      return revoked || lowered;
    });
    if (changed) endRaisedRuns(this.db, id);
    return changed;
  }

  /**
   * Resolves one invocation with the stored preset and consent: `resolveCliPermission` with what this store holds.
   * A stored consent that no longer matches the installed CLI is expired here (and reported in `bypassConsent`), and
   * the result is Manual until the user consents again. An unknown CLI, an unattended path, an unverified capability
   * probe or a missing consent all stay Manual.
   */
  resolve(input: CliPermissionResolveInput): CliPermissionResolution {
    const cli = typeof input.cli === "string" ? input.cli : String(input.cli ?? "");
    if (!isCliPermissionCli(cli)) return resolveCliPermission({ cli, preset: null, path: input.path, capabilities: input.capabilities });
    const preset = this.getPreset(cli);
    // An unattended path always runs Manual: it never reads or expires the stored Bypass consent, so a background job
    // or another unattended caller cannot revoke the user's consent or change a preset.
    if (preset !== "bypass" || isUnattendedPath(input.path)) {
      return resolveCliPermission({ cli, preset, path: input.path, capabilities: input.capabilities });
    }
    // Check the stored consent against the installed CLI first, so a version, plan or terms change expires it here.
    const check = this.bypassConsentStatus(cli, input.capabilities, input.now);
    const consent = check.ok ? this.getConsent(cli) ?? null : null;
    const resolution = resolveCliPermission({ cli, preset, path: input.path, capabilities: input.capabilities, consent });
    if (resolution.ok && resolution.downgradeReason === "bypass_consent_required" && !check.ok) {
      return { ...resolution, bypassConsent: check };
    }
    return resolution;
  }

  /**
   * Writes one structured Bypass audit row for an invocation that actually ran on the direct chat path. The record
   * is built by `buildCliBypassAuditRecord`, which copies only the whitelisted fields, so a prompt, message, note or
   * token beside them is dropped; `cwd` and the arguments additionally have anything key-shaped masked. An
   * unattended path, an unknown outcome, an unknown CLI or impossible times are refused and write nothing.
   */
  recordBypassAudit(input: CliBypassAuditInput, now: Date = this.now()): CliBypassAuditEntry {
    const record = buildCliBypassAuditRecord(input);
    const cli = cleanCli(record.cli);
    const at = isoOf(now);
    const args = JSON.stringify(record.args.map((arg) => withoutSecrets(arg)));
    const cwd = withoutSecrets(record.cwd);
    const inserted = this.db.sqlite.prepare(`INSERT INTO cli_bypass_audit
      (terms_version, cli, cli_version, args, cwd, path, started_at, ended_at, duration_ms, outcome, exit_code, recorded_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(record.termsVersion, cli, record.cliVersion, args, cwd, record.path, record.startedAt, record.endedAt, record.durationMs, record.outcome, record.exitCode, at);
    return { ...record, cli, args: JSON.parse(args) as string[], cwd, id: Number(inserted.lastInsertRowid), recordedAt: at };
  }

  /**
   * One page of the Bypass audit log, newest first. `limit` defaults to 50 and is bounded to 1..500; `cli` narrows the
   * list to one CLI; `before` returns only rows with a smaller row id than that cursor and `nextBefore` is present
   * when an older page exists. Fails on a bad cursor or an unknown CLI instead of guessing. Each entry carries only
   * the whitelisted audit fields (never a prompt, message, note, token or environment), and anything key-shaped in
   * `cwd` or an argument stays masked as recorded.
   */
  listAudit(options: CliBypassAuditListOptions = {}): CliBypassAuditPage {
    const raw = options.limit;
    const limit = typeof raw === "number" && Number.isFinite(raw)
      ? Math.min(CLI_BYPASS_AUDIT_LIMITS.max, Math.max(1, Math.floor(raw))) : CLI_BYPASS_AUDIT_LIMITS.default;
    const cli = options.cli === undefined ? undefined : cleanCli(options.cli);
    const before = options.before;
    if (before !== undefined && (typeof before !== "number" || !Number.isSafeInteger(before) || before < 0)) {
      throw new TypeError("The before cursor must be a non-negative whole number.");
    }
    const where: string[] = [], values: (string | number)[] = [];
    if (cli !== undefined) { where.push("cli = ?"); values.push(cli); }
    if (before !== undefined) { where.push("id < ?"); values.push(before); }
    const clause = where.length === 0 ? "" : `WHERE ${where.join(" AND ")}`;
    // One extra row says whether an older page exists without counting the rest of the table.
    const rows = this.db.sqlite.prepare(`SELECT * FROM cli_bypass_audit ${clause} ORDER BY id DESC LIMIT ?`)
      .all(...values, limit + 1) as Row[];
    const entries = rows.slice(0, limit).map(auditFromRow);
    return { entries, ...(rows.length > limit && { nextBefore: entries.at(-1)!.id }) };
  }

  /** The most recent Bypass audit rows, newest first (the first page of `listAudit`). */
  listBypassAudit(options: CliBypassAuditListOptions = {}): CliBypassAuditEntry[] {
    return this.listAudit(options).entries;
  }

  /**
   * Deletes Bypass audit rows recorded older than `maxAgeDays` and any beyond the newest `maxRows`; an omitted bound
   * uses its default (90 days, 10,000 rows). Both bounds are clamped to `CLI_BYPASS_AUDIT_PRUNE_LIMITS`, so a call
   * never removes the newest kept rows or recent invocations. Only rows of `cli_bypass_audit` are deleted: presets,
   * Bypass consents and probe snapshots are never read or touched. Returns how many rows were deleted.
   */
  pruneAudit(options: CliBypassAuditPruneOptions = {}): CliBypassAuditPruneResult {
    const given = options.now === undefined ? this.now() : options.now;
    const at = given instanceof Date ? given.getTime() : typeof given === "string" ? Date.parse(given) : NaN;
    if (!Number.isFinite(at)) throw new RangeError("now must be a valid time.");
    const ageDays = clampedPruneValue(options.maxAgeDays, CLI_BYPASS_AUDIT_PRUNE_LIMITS.maxAgeDays);
    const maxRows = clampedPruneValue(options.maxRows, CLI_BYPASS_AUDIT_PRUNE_LIMITS.maxRows);
    const cutoff = new Date(at - ageDays * DAY_MS).toISOString();
    const deleted = this.db.transaction(() => {
      const byAge = Number(this.db.sqlite.prepare("DELETE FROM cli_bypass_audit WHERE recorded_at < ?").run(cutoff).changes);
      // The oldest row among the newest maxRows; NULL when there are fewer rows, so nothing is deleted then.
      const byRows = Number(this.db.sqlite.prepare(
        "DELETE FROM cli_bypass_audit WHERE id < (SELECT id FROM cli_bypass_audit ORDER BY id DESC LIMIT 1 OFFSET ?)",
      ).run(maxRows - 1).changes);
      return byAge + byRows;
    });
    return { deleted };
  }

  /**
   * The probe history, newest first: one whitelisted row per readable probe (CLI, version, capability fingerprint,
   * time). `limit` defaults to 50 and is bounded to 1..500; `cli` narrows the list to one CLI and an unknown one is
   * refused. No raw stdout/stderr, environment or token is stored, so none can be returned.
   */
  listProbes(options: CliProbeListOptions = {}): CliProbeHistoryEntry[] {
    return listProbeHistory(this.db, options);
  }

  /**
   * Deletes probe history rows recorded older than `maxAgeDays` and any beyond the newest `maxRows`, while always
   * keeping the newest row of each CLI: that row is the snapshot the next re-probe compares against, so pruning
   * never breaks the version/capability recheck. An omitted bound uses its default (90 days, 10,000 rows) and both
   * are clamped to `CLI_PERMISSION_PROBES_PRUNE_LIMITS`. Only `cli_permission_probes` rows are deleted — presets,
   * Bypass consents and the Bypass audit log are never read or touched. Returns how many rows were deleted.
   */
  pruneProbes(options: CliProbePruneOptions = {}): CliProbePruneResult {
    const given = options.now === undefined ? this.now() : options.now;
    const at = given instanceof Date ? given.getTime() : typeof given === "string" ? Date.parse(given) : NaN;
    if (!Number.isFinite(at)) throw new RangeError("now must be a valid time.");
    const ageDays = clampedPruneValue(options.maxAgeDays, CLI_PERMISSION_PROBES_PRUNE_LIMITS.maxAgeDays);
    const maxRows = clampedPruneValue(options.maxRows, CLI_PERMISSION_PROBES_PRUNE_LIMITS.maxRows);
    const cutoff = new Date(at - ageDays * DAY_MS).toISOString();
    // The newest row of each CLI is the snapshot the next re-probe compares against: never prune it.
    const keepLatest = "id NOT IN (SELECT MAX(id) FROM cli_permission_probes GROUP BY cli)";
    const deleted = this.db.transaction(() => {
      const byAge = Number(this.db.sqlite.prepare(`DELETE FROM cli_permission_probes WHERE probed_at < ? AND ${keepLatest}`).run(cutoff).changes);
      // The oldest row among the newest maxRows; NULL when there are fewer rows, so nothing is deleted then.
      const byRows = Number(this.db.sqlite.prepare(
        `DELETE FROM cli_permission_probes WHERE id < (SELECT id FROM cli_permission_probes ORDER BY id DESC LIMIT 1 OFFSET ?) AND ${keepLatest}`,
      ).run(maxRows - 1).changes);
      return byAge + byRows;
    });
    return { deleted };
  }

  /**
   * Applies one fresh capability probe of a CLI and compares it with what the store last saw.
   *
   * - A probe the store cannot read — the CLI is `missing`, the probe failed, or no version was parsed — verifies
   *   nothing: a stored Auto preset or Bypass consent is lowered to Manual (fail-closed; the Bypass consent is
   *   revoked in the same step), while a CLI already on Manual stays Manual. No snapshot is recorded.
   * - A readable probe is compared with the last snapshot (`cli_permission_probes`) and, for Bypass, with the stored
   *   consent's own CLI version and Bypass-plan fingerprint. A changed version or capability set expires the consent
   *   (`version_changed` / `capability_changed`, never usable again) and lowers the preset to Manual. A probe that
   *   no longer verifies the chosen preset also lowers it to Manual (`capability_unverified` / `bypass_consent_required`).
   * - On every readable probe the snapshot is updated to the measured version and capability fingerprint.
   *
   * Returns what was measured and the preset before and after; `invalidated` is true only when the preset was lowered.
   */
  applyProbe(input: CliProbeApplyInput, now: Date = this.now()): CliProbeApplyResult {
    const cli = cleanCli(input.cli);
    const status: CliProbeStatus = input.status === "ok" || input.status === "missing" || input.status === "probe_failed"
      ? input.status : "probe_failed";
    const at = isoOf(now);
    const before = this.getPreset(cli);
    const capabilities = normalizeProbeCapabilities(input.capabilities);
    const unreadable = status !== "ok" || capabilities.version === null;
    if (unreadable) {
      const shown: CliProbeStatus = status === "ok" ? "probe_failed" : status;
      const empty = { flags: [] as string[], accepts: [] as string[] };
      if (before === "manual") {
        return { cli, status: shown, version: null, capabilities: empty, invalidated: false, previousMode: before, currentMode: before };
      }
      // Fail-closed: nothing about the installed CLI was verified, so Auto and Bypass cannot stay selected.
      this.db.transaction(() => {
        this.db.sqlite.prepare("UPDATE cli_permission_presets SET preset = 'manual', updated_at = ? WHERE cli = ?").run(at, cli);
        this.db.sqlite.prepare("UPDATE cli_bypass_consents SET revoked_at = ? WHERE cli = ? AND revoked_at IS NULL").run(at, cli);
      });
      endRaisedRuns(this.db, cli);
      return {
        cli, status: shown, version: null, capabilities: empty, invalidated: true, previousMode: before, currentMode: "manual",
        reason: shown === "missing" ? "missing" : "probe_failed",
      };
    }

    const version = capabilities.version;
    const fingerprint = cliCapabilityFingerprint(cli, capabilities);
    const previous = this.getProbeSnapshot(cli);
    let invalidated = false, reason: CliProbeInvalidationReason | undefined;
    if (before === "auto" || before === "bypass") {
      if (previous && previous.cliVersion !== version) { invalidated = true; reason = "version_changed"; }
      else if (previous && previous.capabilityFingerprint !== fingerprint) { invalidated = true; reason = "capability_changed"; }
      else if (before === "bypass") {
        // A stored consent carries its own CLI version and Bypass plan even before a snapshot was ever recorded.
        const consent = this.getConsent(cli), mapping = cliPermissionMapping(cli, "bypass");
        if (consent && !consent.revokedAt && !consent.invalidatedAt) {
          if (consent.cliVersion !== version) { invalidated = true; reason = "version_changed"; }
          else if (mapping?.supported && consent.capabilityFingerprint !== bypassCapabilityFingerprint(cli, version, mapping.args)) {
            invalidated = true; reason = "capability_changed";
          }
        }
      }
      if (!invalidated) {
        const resolved = this.resolve({ cli, path: "chat", capabilities, now });
        if (resolved.ok && resolved.effective !== before) {
          invalidated = true;
          const consentStatus = resolved.downgradeReason === "bypass_consent_required" ? resolved.bypassConsent?.status : undefined;
          reason = consentStatus === "version_changed" || consentStatus === "capability_changed" || consentStatus === "terms_changed"
            ? consentStatus : resolved.downgradeReason === "capability_unverified" ? "capability_unverified" : "bypass_consent_required";
        }
      }
    }
    this.db.transaction(() => {
      if (invalidated) {
        const expired = reason === "version_changed" || reason === "capability_changed" || reason === "terms_changed";
        if (before === "bypass" && expired) this.invalidateConsent(cli, reason as BypassInvalidationReason, now);
        this.db.sqlite.prepare("UPDATE cli_permission_presets SET preset = 'manual', updated_at = ? WHERE cli = ?").run(at, cli);
        if (before === "bypass" && !expired) {
          this.db.sqlite.prepare("UPDATE cli_bypass_consents SET revoked_at = ? WHERE cli = ? AND revoked_at IS NULL").run(at, cli);
        }
      }
      // Every readable probe appends a history row; the newest row of the CLI is the snapshot the next probe compares.
      this.db.sqlite.prepare("INSERT INTO cli_permission_probes (cli, cli_version, capability_fingerprint, probed_at) VALUES (?, ?, ?, ?)")
        .run(cli, version, fingerprint, at);
    });
    if (invalidated) endRaisedRuns(this.db, cli);
    return {
      cli, status: "ok", version, capabilities: { flags: capabilities.flags, accepts: capabilities.accepts },
      invalidated, previousMode: before, currentMode: invalidated ? "manual" : before, ...(reason && { reason }),
    };
  }

  /** The last probe snapshot of one CLI (the newest history row), or undefined when it was never probed. */
  getProbeSnapshot(cli: string): CliProbeSnapshot | undefined {
    const id = cleanCli(cli);
    const row = this.db.sqlite.prepare("SELECT * FROM cli_permission_probes WHERE cli = ? ORDER BY id DESC LIMIT 1").get(id) as Row | undefined;
    return row ? {
      cli: row.cli as CliPermissionCli, cliVersion: row.cli_version as string,
      capabilityFingerprint: row.capability_fingerprint as string, probedAt: row.probed_at as string,
    } : undefined;
  }

  private invalidateConsent(cli: string, reason: BypassInvalidationReason, at: Date): void {
    this.db.sqlite.prepare("UPDATE cli_bypass_consents SET invalidated_at = ?, invalidated_reason = ? WHERE cli = ? AND invalidated_at IS NULL")
      .run(isoOf(at), reason, cli);
  }
}

/** The stored choices, for whoever only looks: it makes no table and waits for no other writer. Without a table all are Manual. */
export function listCliPresets(db: Pick<OneDb, "sqlite">): CliPermissionPresetEntry[] {
  const rows = hasTable(db.sqlite, "cli_permission_presets") ? db.sqlite.prepare("SELECT cli, preset, updated_at FROM cli_permission_presets").all() as Row[] : [];
  const stored = new Map(rows.map((row) => [row.cli as string, row]));
  return CLI_PERMISSION_CLIS.map((cli) => {
    const row = stored.get(cli);
    return { cli, preset: row ? normalizeCliPermissionPreset(row.preset) : DEFAULT_CLI_PERMISSION_PRESET, updatedAt: row ? row.updated_at as string : null };
  });
}

const hasTable = (sqlite: DatabaseSync, name: string) => !!sqlite.prepare("SELECT 1 FROM sqlite_schema WHERE name = ?").get(name);

/**
 * Every probe row in insertion order, without writing: an orphan snapshot's rows that are not already present in the
 * main table first (orphan rowid order — they predate the main table), then every main table row in its own id order
 * (rowid for a legacy table), repeats included. An orphan row equal to a main row is dropped as the duplicate copy it
 * is; a main history that legitimately repeats a tuple (A → B → A) keeps all its rows. This is the exact order the
 * migration inserts, so the main history's own insertion order decides which row is latest even when the wall clock
 * moved backwards between the orphan and the main table.
 */
function probeHistoryRows(sqlite: DatabaseSync): Row[] {
  const mainColumns = hasTable(sqlite, "cli_permission_probes")
    ? sqlite.prepare("PRAGMA table_info(cli_permission_probes)").all() as Row[] : [];
  const orphan = hasTable(sqlite, "cli_permission_probes_snapshot");
  const keyOf = (row: Row) => JSON.stringify([row.cli, row.cli_version, row.capability_fingerprint, row.probed_at]);
  const mainRows: Row[] = [];
  if (mainColumns.length > 0) {
    const order = mainColumns.some((column) => column.name === "id") ? "id" : "rowid";
    mainRows.push(...sqlite.prepare(`SELECT cli, cli_version, capability_fingerprint, probed_at FROM cli_permission_probes ORDER BY ${order}`).all() as Row[]);
  }
  const mainKeys = new Set(mainRows.map(keyOf));
  const out: Row[] = [];
  if (orphan) {
    const seenOrphan = new Set<string>();
    for (const row of sqlite.prepare("SELECT cli, cli_version, capability_fingerprint, probed_at FROM cli_permission_probes_snapshot ORDER BY rowid").all() as Row[]) {
      const key = keyOf(row);
      if (mainKeys.has(key) || seenOrphan.has(key)) continue;
      seenOrphan.add(key); out.push(row);
    }
  }
  out.push(...mainRows);
  return out;
}

/**
 * Reads the probe history without creating, migrating or writing anything: safe for the first read of a workspace
 * whose `cli_permission_probes` is still the pre-Slice-7 one-row-per-CLI table (its implicit rowid is the id). No
 * table returns no rows. When an interrupted migration left a `cli_permission_probes_snapshot` orphan, the read shows
 * the merged order the next store open would recover (orphan rows first, then the main table's rows, deduplicated,
 * dense ids) even if the main table is empty — still without writing. The caller clamps `limit` to
 * `CLI_PERMISSION_PROBES_LIMITS` and an unknown `cli` throws.
 */
export function listProbeHistory(db: OneDb, options: CliProbeListOptions = {}): CliProbeHistoryEntry[] {
  const raw = options.limit;
  const limit = typeof raw === "number" && Number.isFinite(raw)
    ? Math.min(CLI_PERMISSION_PROBES_LIMITS.max, Math.max(1, Math.floor(raw))) : CLI_PERMISSION_PROBES_LIMITS.default;
  const cli = options.cli === undefined ? undefined : cleanCli(options.cli);
  const main = hasTable(db.sqlite, "cli_permission_probes");
  const orphan = hasTable(db.sqlite, "cli_permission_probes_snapshot");
  if (!main && !orphan) return [];
  if (!orphan) {
    const rows = (cli === undefined
      ? db.sqlite.prepare("SELECT rowid AS id, cli, cli_version, capability_fingerprint, probed_at FROM cli_permission_probes ORDER BY rowid DESC LIMIT ?").all(limit)
      : db.sqlite.prepare("SELECT rowid AS id, cli, cli_version, capability_fingerprint, probed_at FROM cli_permission_probes WHERE cli = ? ORDER BY rowid DESC LIMIT ?").all(cli, limit)) as Row[];
    return rows.map(probeFromRow);
  }
  const rows = probeHistoryRows(db.sqlite).map((row, index): CliProbeHistoryEntry => probeFromRow({ ...row, id: index + 1 }));
  const matching = cli === undefined ? rows : rows.filter((row) => row.cli === cli);
  return matching.slice().reverse().slice(0, limit);
}

/**
 * Brings `cli_permission_probes` to the Slice 7 append-only history in one transaction (the caller holds it):
 *
 * - A legacy pre-Slice 7 table (one row per CLI, `cli` as its key) is rebuilt as the history, its rows kept in
 *   insertion (rowid) order.
 * - An orphan `cli_permission_probes_snapshot` from an interrupted earlier migration is never ignored: its rows are
 *   merged with what the main table holds — orphan rows first, then the main table's rows in their id order,
 *   deduplicated — so the latest snapshot stays for the recheck even when the main table looks empty, and the main
 *   history's insertion order (not the wall clock) decides the latest row.
 * - All DDL and copies run under the caller's BEGIN IMMEDIATE, so a stop at any point rolls back to the legacy table
 *   (or the orphan) instead of leaving a half-migrated one.
 */
function migrateProbeHistoryTable(sqlite: DatabaseSync): void {
  const columns = sqlite.prepare("PRAGMA table_info(cli_permission_probes)").all() as Row[];
  const isHistory = columns.some((column) => column.name === "id");
  const orphan = hasTable(sqlite, "cli_permission_probes_snapshot");
  if (isHistory && !orphan) {
    sqlite.exec("CREATE INDEX IF NOT EXISTS cli_permission_probes_cli_id ON cli_permission_probes (cli, id)");
    return;
  }
  const rows = probeHistoryRows(sqlite);
  sqlite.exec("DROP TABLE IF EXISTS cli_permission_probes; DROP TABLE IF EXISTS cli_permission_probes_snapshot;");
  sqlite.exec(`CREATE TABLE cli_permission_probes ${PROBE_HISTORY_COLUMNS}`);
  const insert = sqlite.prepare("INSERT INTO cli_permission_probes (cli, cli_version, capability_fingerprint, probed_at) VALUES (?, ?, ?, ?)");
  for (const row of rows) {
    insert.run(row.cli as string, row.cli_version as string, row.capability_fingerprint as string, row.probed_at as string);
  }
  sqlite.exec("CREATE INDEX IF NOT EXISTS cli_permission_probes_cli_id ON cli_permission_probes (cli, id)");
}

/**
 * In a database that a restore has put in place: a Bypass consent counts only where it was given, and the warning
 * dialog named a CLI version of that time. Every consent of the backup goes and every CLI goes back to Manual, so
 * the user chooses again and no backup brings Bypass back by itself. The last probe snapshots go too, so the next
 * probe measures the installed CLI fresh instead of comparing with another computer's. The Bypass audit log stays: it
 * is the record of what ran, not a permission.
 */
export function clearRestoredCliPermissions(sqlite: DatabaseSync): void {
  if (hasTable(sqlite, "cli_bypass_consents")) sqlite.exec("DELETE FROM cli_bypass_consents");
  if (hasTable(sqlite, "cli_permission_presets")) sqlite.exec("DELETE FROM cli_permission_presets");
  if (hasTable(sqlite, "cli_permission_probes")) sqlite.exec("DELETE FROM cli_permission_probes");
}
