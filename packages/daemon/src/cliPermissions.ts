import {
  assertExecutionAllowed, bypassCapabilityFingerprint, workspaceKey, cliPermissionMapping, CLI_BYPASS_AUDIT_LIMITS,
  CLI_BYPASS_AUDIT_PRUNE_LIMITS, CLI_BYPASS_TERMS_VERSION, CLI_PERMISSION_CLIS, CLI_PERMISSION_PROBES_LIMITS,
  CLI_PERMISSION_PROBES_PRUNE_LIMITS, CliPermissionStore, cliPresetOffers, isCliPermissionCli, listProbeHistory, probeCliCapabilities,
  type BypassConsentRecord, type BypassInvalidationReason, type CliBypassAuditEntry, type CliPermissionCli,
  type CliPermissionPreset, type CliProbeHistoryEntry, type CliProbeOutcome, type CliPresetOffer, type CliProbeRunner, type CliProbeStatus,
  type OneDb,
} from "@solum/core";
import type { SolumContext } from "./app.js";
import { notePermissions } from "./permissions.js";
import { HttpError, refuse } from "./refuse.js";
import { InputError, optCount, optString, reqString, type Input } from "./validate.js";

/**
 * The daemon's part of the CLI permission presets (#525, Slice 4–7): the app lists each CLI's preset, its Bypass consent
 * and the recent Bypass audit rows, chooses Manual or Auto, records the warning dialog's explicit Bypass consent,
 * revokes Bypass, reads and prunes the audit log, and reads and prunes the probe history. The store and every rule are `CliPermissionStore` (Slice 3),
 * `resolveCliPermission` (Slice 1) and the capability probe (Slice 2); this module only reads and changes them for the user.
 *
 * Nothing here sends a request to a CLI: `CliStart` of the core reads the choice at each start. Auto and Bypass are given only by
 * the authenticated app of this workspace, and only after the installed CLI was measured again and lists what they need. Bypass is
 * never chosen through the preset route: it needs the exact CLI version and Bypass-plan fingerprint the warning dialog showed, the
 * current terms version and the user's explicit affirmative. Every change is audited as a `user_direct` `settings_change`
 * with fixed words — no request body, prompt, token or secret is ever written to the audit log.
 */

const UI_ACTOR = "desktop_ui";
const CONTROL_CHARS = /[\x00-\x1f\x7f]/;
/** The version shape `parseCliVersion` reads from a CLI's `--version` (the probe's capture group). */
const CLI_VERSION = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/;
/** How many recent Bypass audit rows `GET /api/cli-permissions` carries as its summary. */
export const CLI_PERMISSION_AUDIT_SUMMARY = 5;

interface CliCall {
  ctx: SolumContext;
  params: string[];
  query: Input;
  body: Input;
  /** The request has the `X-Solum-Request: 1` header of `startsPrograms`. */
  asked: boolean;
  /** Aborts when the client goes away. */
  signal?: AbortSignal;
  workspaceSeen?: string;
  /** The managed, exact-workspace owner proof that Tasks and recovery need. */
  taskAuthorized?: boolean;
}

/** One store per workspace database. The store keeps no cache: every check reads the row as it is now. */
const stores = new WeakMap<OneDb, CliPermissionStore>();
export function cliPermissionsOf(db: OneDb): CliPermissionStore {
  let store = stores.get(db);
  if (!store) { store = new CliPermissionStore(db); stores.set(db, store); }
  return store;
}

/** The stored Bypass consent of one CLI in the state it is in. Validity against the installed CLI is checked by `resolve`. */
export type CliBypassConsentState = "missing" | "active" | "revoked" | BypassInvalidationReason;

export interface CliPermissionEntry {
  cli: CliPermissionCli;
  /** The chosen preset: manual (default), auto, or bypass while a Bypass consent counts. */
  preset: CliPermissionPreset;
  /** When the preset was last chosen; null while nothing was chosen (Manual by default). */
  updatedAt: string | null;
  /** Whether this CLI documents a Bypass mode. OpenCode does not. */
  bypassSupported: boolean;
  /** Why Bypass is not available for this CLI (OpenCode only). */
  bypassReason?: string;
  /** The stored consent in whatever state it is; null when the user never consented. Holds no secret. */
  consent: BypassConsentRecord | null;
  consentStatus: CliBypassConsentState;
  /** The current Bypass terms version the warning dialog must show. */
  termsVersion: number;
}

export interface CliPermissionStatus {
  clis: CliPermissionEntry[];
  /** The Bypass audit log in one line: how many rows there are and the most recent ones, newest first. */
  audit: { total: number; recent: CliBypassAuditEntry[] };
}

export interface CliBypassAuditAnswer {
  entries: CliBypassAuditEntry[];
  /** The limit that was applied after clamping to `CLI_BYPASS_AUDIT_LIMITS`. */
  limit: number;
  /** The id to pass as `before` for the next, older page. Absent on the last page. */
  nextBefore?: number;
}

/** Every change here is the user's own, so it goes into the audit log before it is made. Fixed words only. */
function authorize(ctx: SolumContext, target: string) {
  assertExecutionAllowed(
    { action: "settings_change", target, provenance: "user_direct", actor: UI_ACTOR },
    (decision) => ctx.db.recordAudit({ ...decision, actor: UI_ACTOR }),
  );
}

function cliOf(value: string): CliPermissionCli {
  if (!isCliPermissionCli(value)) throw new InputError(`The CLI must be one of: ${CLI_PERMISSION_CLIS.join(", ")}.`);
  return value;
}

/** A one-line field of the dialog: no control characters, trimmed, bounded like the store's own text. */
function cleanField(value: string, field: string, max: number): string {
  if (CONTROL_CHARS.test(value)) throw new InputError(`${field} must not contain control characters.`);
  const text = value.trim();
  if (text.length > max) throw new InputError(`${field} must be at most ${max} characters.`);
  return text;
}

function consentState(record: BypassConsentRecord | undefined): CliBypassConsentState {
  if (!record) return "missing";
  if (record.revokedAt) return "revoked";
  if (record.invalidatedAt) return record.invalidatedReason ?? "version_changed";
  if (record.termsVersion !== CLI_BYPASS_TERMS_VERSION) return "terms_changed";
  return "active";
}

/** Every CLI's preset, consent state and terms version, plus the Bypass audit summary. Starts nothing. */
export function cliPermissionStatus(ctx: SolumContext): CliPermissionStatus {
  const store = cliPermissionsOf(ctx.db);
  const consents = new Map(store.listConsents().map((record) => [record.cli, record]));
  const clis = store.listPresets().map(({ cli, preset, updatedAt }): CliPermissionEntry => {
    const mapping = cliPermissionMapping(cli, "bypass"), consent = consents.get(cli);
    return {
      cli,
      preset,
      updatedAt,
      bypassSupported: Boolean(mapping?.supported),
      ...(mapping && !mapping.supported ? { bypassReason: mapping.reason } : {}),
      consent: consent ?? null,
      consentStatus: consentState(consent),
      termsVersion: CLI_BYPASS_TERMS_VERSION,
    };
  });
  const total = Number((ctx.db.sqlite.prepare("SELECT COUNT(*) AS count FROM cli_bypass_audit").get() as { count: number }).count);
  return { clis, audit: { total, recent: store.listBypassAudit({ limit: CLI_PERMISSION_AUDIT_SUMMARY }) } };
}

/** A page cursor: the row id of the last entry of the page before, as whole digits. */
function beforeOf(query: Input): number | undefined {
  const raw = query.before;
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== "string" || !/^\d{1,15}$/.test(raw)) throw new InputError("before must be a whole number.");
  const value = Number(raw);
  if (!Number.isSafeInteger(value)) throw new InputError("before must be a whole number.");
  return value;
}

/**
 * One page of the Bypass audit rows, newest first. `limit` is clamped to 1–500 (default 50); `cli` filters to one CLI;
 * `before` is the `nextBefore` of the page before and the response carries `nextBefore` only when an older page
 * exists. A row recorded while paging gets a higher id and never shifts an older page. A bad `limit`, `before` or
 * `cli` is 400. Each entry is the whitelisted audit record only: no prompt, message, note, token or environment, and
 * key-shaped text in `cwd` or an argument stays masked.
 */
export function cliBypassAudit({ ctx, query }: CliCall): CliBypassAuditAnswer {
  const requested = optCount(query, "limit");
  const limit = Math.min(CLI_BYPASS_AUDIT_LIMITS.max, Math.max(1, requested ?? CLI_BYPASS_AUDIT_LIMITS.default));
  const wanted = optString(query, "cli");
  const cli = wanted === undefined ? undefined : cliOf(wanted.trim());
  const before = beforeOf(query);
  const page = cliPermissionsOf(ctx.db).listAudit({
    limit, ...(cli !== undefined && { cli }), ...(before !== undefined && { before }),
  });
  return { entries: page.entries, limit, ...(page.nextBefore !== undefined && { nextBefore: page.nextBefore }) };
}

const DEFAULT_PRUNE_AGE_DAYS = CLI_BYPASS_AUDIT_PRUNE_LIMITS.maxAgeDays.default;

/**
 * `POST /api/cli-permissions/audit/prune`: removes Bypass audit rows that are old or beyond the kept history.
 * `olderThanDays` defaults to 90 (clamped 1..36,500) and `maxRows` to 10,000 rows kept (clamped 100..1,000,000); an
 * omitted body uses both defaults. Only rows of `cli_bypass_audit` are deleted — presets, Bypass consents and probe
 * snapshots are never touched. The request must carry the `X-Solum-Request: 1` header of the user's app, and the
 * removal goes through the `delete_record` gate as the user's own (`user_direct`), audited with the bounds only.
 * Returns only the count deleted.
 */
export function pruneCliPermissionAudit({ ctx, body, asked }: CliCall) {
  if (!asked) throw new HttpError(403, "Pruning the CLI permission audit log needs the header X-Solum-Request: 1.");
  const olderThanDays = optCount(body, "olderThanDays");
  const maxRows = optCount(body, "maxRows");
  const days = olderThanDays === undefined ? DEFAULT_PRUNE_AGE_DAYS
    : Math.min(CLI_BYPASS_AUDIT_PRUNE_LIMITS.maxAgeDays.max, Math.max(CLI_BYPASS_AUDIT_PRUNE_LIMITS.maxAgeDays.min, Math.floor(olderThanDays)));
  const keep = maxRows === undefined ? CLI_BYPASS_AUDIT_PRUNE_LIMITS.maxRows.default
    : Math.min(CLI_BYPASS_AUDIT_PRUNE_LIMITS.maxRows.max, Math.max(CLI_BYPASS_AUDIT_PRUNE_LIMITS.maxRows.min, Math.floor(maxRows)));
  assertExecutionAllowed(
    { action: "delete_record", target: `CLI permission audit rows recorded more than ${days} days ago, or beyond the newest ${keep} rows`, provenance: "user_direct", actor: UI_ACTOR },
    (decision) => ctx.db.recordAudit({ ...decision, actor: UI_ACTOR }),
  );
  return cliPermissionsOf(ctx.db).pruneAudit({
    ...(olderThanDays !== undefined && { maxAgeDays: olderThanDays }),
    ...(maxRows !== undefined && { maxRows }),
  });
}

export interface CliProbeHistoryAnswer {
  entries: CliProbeHistoryEntry[];
  /** The limit that was applied after clamping to `CLI_PERMISSION_PROBES_LIMITS`. */
  limit: number;
}

/**
 * `GET /api/cli-permissions/probes`: the probe history, newest first. Read-only and not audited: no CLI is started,
 * nothing is written and no preset, consent or snapshot changes — it reads the table directly (`listProbeHistory`) and
 * never opens the store, so the first read of a legacy workspace does not create or migrate a schema either. `limit`
 * is clamped to 1–500 (default 50) and `cli` filters to one CLI; a bad `limit` or `cli` is 400. Each entry carries only
 * the CLI, CLI version, capability fingerprint and time (plus its row id) — raw stdout/stderr, the child environment
 * and any token are never stored, so they can never appear here.
 */
export function cliProbeHistory({ ctx, query }: CliCall): CliProbeHistoryAnswer {
  const requested = optCount(query, "limit");
  const limit = Math.min(CLI_PERMISSION_PROBES_LIMITS.max, Math.max(1, requested ?? CLI_PERMISSION_PROBES_LIMITS.default));
  const wanted = optString(query, "cli");
  const cli = wanted === undefined ? undefined : cliOf(wanted.trim());
  const entries = listProbeHistory(ctx.db, { limit, ...(cli !== undefined && { cli }) });
  return { entries, limit };
}

const DEFAULT_PROBE_PRUNE_AGE_DAYS = CLI_PERMISSION_PROBES_PRUNE_LIMITS.maxAgeDays.default;

/**
 * `POST /api/cli-permissions/probes/prune`: removes probe history rows that are old or beyond the kept history. The
 * newest row of each CLI is always kept, because it is the snapshot the next re-probe compares against.
 * `olderThanDays` defaults to 90 (clamped 1..36,500) and `maxRows` to 10,000 rows kept (clamped 100..1,000,000); an
 * omitted body uses both defaults. Only rows of `cli_permission_probes` are deleted — presets, Bypass consents and the
 * Bypass audit log are never touched. The request must carry the `X-Solum-Request: 1` header of the user's app, and
 * the removal goes through the `delete_record` gate as the user's own (`user_direct`), audited with the bounds only.
 * Returns only the count deleted.
 */
export function pruneCliPermissionProbes({ ctx, body, asked }: CliCall) {
  if (!asked) throw new HttpError(403, "Pruning the CLI permission probe history needs the header X-Solum-Request: 1.");
  const olderThanDays = optCount(body, "olderThanDays");
  const maxRows = optCount(body, "maxRows");
  const days = olderThanDays === undefined ? DEFAULT_PROBE_PRUNE_AGE_DAYS
    : Math.min(CLI_PERMISSION_PROBES_PRUNE_LIMITS.maxAgeDays.max, Math.max(CLI_PERMISSION_PROBES_PRUNE_LIMITS.maxAgeDays.min, Math.floor(olderThanDays)));
  const keep = maxRows === undefined ? CLI_PERMISSION_PROBES_PRUNE_LIMITS.maxRows.default
    : Math.min(CLI_PERMISSION_PROBES_PRUNE_LIMITS.maxRows.max, Math.max(CLI_PERMISSION_PROBES_PRUNE_LIMITS.maxRows.min, Math.floor(maxRows)));
  assertExecutionAllowed(
    { action: "delete_record", target: `CLI permission probe history rows recorded more than ${days} days ago, or beyond the newest ${keep} rows (keeping each CLI's latest)`, provenance: "user_direct", actor: UI_ACTOR },
    (decision) => ctx.db.recordAudit({ ...decision, actor: UI_ACTOR }),
  );
  return cliPermissionsOf(ctx.db).pruneProbes({
    ...(olderThanDays !== undefined && { maxAgeDays: olderThanDays }),
    ...(maxRows !== undefined && { maxRows }),
  });
}

/**
 * Before a CLI may do more: only for the app itself, because a program that this lets run commands could otherwise give itself the
 * rest. The CLI is measured again now, and what its help does not list is refused. When the choice has changed meanwhile, such as in
 * another window, that stays.
 */
async function measureForMore(call: CliCall, cli: CliPermissionCli, preset: "auto" | "bypass"): Promise<CliPresetOffer & { version: string }> {
  if (call.taskAuthorized !== true) throw refuse(403, "Only the Solum app itself can allow this. Nothing was changed.");
  const store = cliPermissionsOf(call.ctx.db), stored = () => JSON.stringify([store.getPreset(cli), store.getConsent(cli) ?? null]), before = stored(), mode = store.getPreset(cli);
  const [result] = (await probeCliPermissions({ ...call, body: { agentId: cli } })).results;
  // The look itself ends a choice for an older version. That is no change by somebody else.
  if (result!.invalidated ? result!.previousMode !== mode : stored() !== before) throw refuse(409, "This choice or the installed program has changed since you saw it, so nothing was changed. Check the program again.");
  const offer = result!.offers[preset], { problem } = offer;
  if (!offer.can || result!.version === null) throw problem ? refuse(400, problem.key as Parameters<typeof refuse>[1], problem.params) : new InputError(`${cli} has no ${preset} permission mode.`);
  return { ...offer, version: result!.version };
}

/**
 * Chooses Manual or Auto for one CLI. Bypass is refused here with 400: it is chosen only by `acceptCliBypass`
 * together with the warning dialog's explicit consent. Choosing another preset also revokes a stored consent, so
 * Bypass is asked about again the next time.
 */
export async function setCliPreset(call: CliCall) {
  const { ctx, params, body } = call;
  const cli = cliOf(params[0] ?? "");
  const raw = body.preset;
  if (raw === "bypass") {
    throw new InputError("Bypass permissions are chosen only through the warning dialog's explicit consent: POST /api/cli-permissions/:cli/accept-bypass.");
  }
  if (raw !== "manual" && raw !== "auto") {
    throw new InputError("preset must be \"manual\" or \"auto\". Bypass permissions are chosen only with accept-bypass.");
  }
  if (!cliPermissionMapping(cli, raw)?.supported) throw new InputError(`${cli} has no ${raw} permission mode.`);
  if (raw === "auto") await measureForMore(call, cli, raw);
  authorize(ctx, `set the CLI permission preset of ${cli} to ${raw}`);
  const preset = cliPermissionsOf(ctx.db).setPreset(cli, raw);
  notePermissions(ctx, "user");
  return { preset, ...cliPermissionStatus(ctx) };
}

/**
 * Records the warning dialog's explicit Bypass consent for one CLI: the exact CLI version and Bypass-plan fingerprint
 * the dialog showed, the current terms version and `affirmative: true`. OpenCode (no Bypass mode), a fingerprint that
 * is not the plan of the given CLI version, stale terms and anything but an explicit true are refused with 400 and
 * change nothing. On success Bypass is selected for that CLI in the same step.
 */
export async function acceptCliBypass(call: CliCall) {
  const { ctx, params, body } = call;
  const cli = cliOf(params[0] ?? "");
  const mapping = cliPermissionMapping(cli, "bypass");
  if (!mapping?.supported) {
    const why = mapping && !mapping.supported ? `: ${mapping.reason}` : "";
    throw new InputError(`${cli} has no Bypass permissions mode${why}`);
  }
  if (body.affirmative !== true) {
    throw new InputError("Bypass permissions need the warning dialog's explicit affirmative: affirmative must be true.");
  }
  const termsVersion = body.termsVersion;
  if (typeof termsVersion !== "number" || !Number.isSafeInteger(termsVersion)) {
    throw new InputError("termsVersion must be the whole-number terms version the warning dialog showed.");
  }
  if (termsVersion !== CLI_BYPASS_TERMS_VERSION) {
    throw new InputError(`The Bypass terms have changed: the current terms version is ${CLI_BYPASS_TERMS_VERSION}. Show the warning dialog again.`);
  }
  const cliVersion = cleanField(reqString(body, "cliVersion"), "cliVersion", 80);
  if (!CLI_VERSION.test(cliVersion)) throw new InputError("cliVersion must be the CLI version the capability probe read, such as 2.1.197.");
  const capabilityFingerprint = cleanField(reqString(body, "capabilityFingerprint"), "capabilityFingerprint", 80);
  if (capabilityFingerprint !== bypassCapabilityFingerprint(cli, cliVersion, mapping.args)) {
    throw new InputError(`The capability fingerprint is not the Bypass plan of ${cli} ${cliVersion}. Show the warning dialog for the installed CLI again.`);
  }
  const now = await measureForMore(call, cli, "bypass");
  if (now.version !== cliVersion || now.capabilityFingerprint !== capabilityFingerprint) {
    throw refuse(409, "This choice or the installed program has changed since you saw it, so nothing was changed. Check the program again.");
  }
  authorize(ctx, `give ${cli} ${cliVersion} Bypass permissions`);
  const consent = cliPermissionsOf(ctx.db).acceptBypass({ cli, cliVersion, capabilityFingerprint, termsVersion, affirmative: true });
  // Every rule was checked above; the store checks them again and must agree.
  if (!consent) throw new HttpError(409, "The Bypass consent was not recorded. Show the warning dialog again.");
  notePermissions(ctx, "user");
  return { consent, ...cliPermissionStatus(ctx) };
}

/** Revokes the CLI's Bypass consent and puts it back on Manual at once. Revoking with nothing to revoke changes nothing. */
export function revokeCliBypass({ ctx, params }: CliCall) {
  const cli = cliOf(params[0] ?? "");
  const store = cliPermissionsOf(ctx.db);
  const consent = store.getConsent(cli), preset = store.getPreset(cli);
  if ((!consent || consent.revokedAt) && preset !== "bypass") return { revoked: false, ...cliPermissionStatus(ctx) };
  authorize(ctx, `revoke the Bypass permissions of ${cli}`);
  const revoked = store.revokeBypass(cli);
  notePermissions(ctx, "user");
  return { revoked, ...cliPermissionStatus(ctx) };
}

/** One CLI's re-probe outcome as the API answers it. No stdout, stderr, environment or token is in it. */
export interface CliProbeAnswerEntry {
  agentId: CliPermissionCli;
  status: CliProbeStatus;
  version: string | null;
  capabilities: { flags: string[]; accepts: string[] };
  invalidated: boolean;
  previousMode: CliPermissionPreset;
  currentMode: CliPermissionPreset;
  reason?: string;
  /** What can be chosen for this installed version, and why not. */
  offers: Record<"auto" | "bypass", CliPresetOffer>;
}

export interface CliProbeAnswer {
  results: CliProbeAnswerEntry[];
}

/**
 * Re-probes the installed CLI(s) with their own `--version` / `--help` and compares the fresh capabilities with what
 * the store last saw. `{ agentId }` measures one CLI; an empty body measures every CLI in `CLI_PERMISSION_CLIS`.
 * A changed CLI version or capability set invalidates a stored Auto preset or Bypass consent and lowers the CLI to
 * Manual; a CLI that no longer verifies its preset falls to Manual as well. A missing CLI, a timeout, a non-zero
 * exit or unreadable output verifies nothing and fails closed to Manual, answered as 200 with a structured
 * `status` (`missing` / `probe_failed`) instead of 500. The answer carries only the parsed version and
 * capabilities; the probe's raw output, stderr, environment and any token are never returned or written to a log.
 */
const probeRounds = new WeakMap<OneDb, Map<CliPermissionCli, number>>();

export async function probeCliPermissions({ ctx, body, signal, workspaceSeen }: CliCall): Promise<CliProbeAnswer> {
  const requested = body.agentId;
  let clis: CliPermissionCli[];
  if (requested === undefined || requested === null) clis = [...CLI_PERMISSION_CLIS];
  else if (typeof requested === "string" && isCliPermissionCli(requested.trim())) clis = [requested.trim() as CliPermissionCli];
  else throw new InputError(`agentId must be one of: ${CLI_PERMISSION_CLIS.join(", ")}.`);

  const db = ctx.db, workspace = workspaceKey(db);
  const scope = () => {
    signal?.throwIfAborted();
    if (ctx.db !== db || ctx.recoveryOnly || ctx.workspaceKey !== workspace || workspaceKey(db) !== workspace || (workspaceSeen !== undefined && workspaceSeen !== workspace))
      throw new HttpError(409, "Solum has another workspace open now, or a backup was restored in this one. Nothing was done. Refresh to see it.");
  };
  scope();
  let rounds = probeRounds.get(db);
  if (!rounds) { rounds = new Map(); probeRounds.set(db, rounds); }
  const observed = new Map(clis.map(cli => { const next=(rounds!.get(cli)??0)+1; rounds!.set(cli,next); return [cli,next] as const; }));
  const run: CliProbeRunner = ctx.cliProbe ?? ((cli) => probeCliCapabilities(cli, { place: ctx.cliPlace, ...(signal && { signal }) }));
  const failed = (cli: CliPermissionCli): CliProbeOutcome => ({ cli, status: "probe_failed", capabilities: { version: null, flags: [], accepts: [] } });
  const outcomes = await Promise.all(clis.map((cli) => Promise.resolve().then(() => run(cli)).catch(() => failed(cli))));
  scope();
  if (clis.some(cli => rounds!.get(cli) !== observed.get(cli))) throw new HttpError(409, "Another CLI capability check has superseded this one. Refresh to see it.");
  const store = cliPermissionsOf(db);
  const results = db.transaction(() => outcomes.map((outcome, index): CliProbeAnswerEntry => {
    const cli = clis[index]!;
    // A runner that answers for another CLI is not trusted for this one: fail closed.
    const measured = outcome && outcome.cli === cli ? outcome : failed(cli);
    const applied = store.applyProbe({ cli, status: measured.status, capabilities: measured.capabilities });
    return {
      agentId: applied.cli, status: applied.status, version: applied.version, capabilities: applied.capabilities,
      invalidated: applied.invalidated, previousMode: applied.previousMode, currentMode: applied.currentMode,
      ...(applied.reason && { reason: applied.reason }), offers: cliPresetOffers(cli, { version: applied.version, ...applied.capabilities }),
    };
  }));
  return { results };
}
