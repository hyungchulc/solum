import {
  CLI_PERMISSION_CLIS, CLI_PERMISSION_PROBES_LIMITS, connectionGrantStatus, connectorDefinition, isIncognito, listProbeHistory, normalizeCliPermissionPreset,
  readStoredDashboardLayout, readStoredSidebarLayout, workspaceKey,
  type ForestProposalCounts, type OneDb,
} from "@solum/core";
import type { SolumContext } from "./app.js";
import { connectionBrokerOf } from "./connectionGrants.js";
import { connectorsStatus } from "./connectors.js";
import { forestProposalsOf, summaryForestProposals } from "./forestProposals.js";
import { googleStatus } from "./googleStatus.js";
import { modelSuggestionSummary } from "./modelUpdateRoutes.js";

/**
 * The daemon's one light, read-only summary for the live landing dashboard (#519, Slice 2):
 * `GET /api/dashboard/summary`.
 *
 * The landing dashboard is meant to be alive: with one small request it can show what is waiting and what is set up
 * in this workspace, without loading any list. Every number is read now from the store that already owns it — the
 * Memory Forest proposal queue, the new-model suggestion summary (a free-metadata check that records nothing), the
 * connector and connection-grant stores, the CLI permission presets and the capability probe history, the workspace
 * layout rows, the task routing audit log and the team retrieval policy and role/group keys (#159, counts only).
 * Nothing is cached or copied and nothing is invented: a section that cannot be read now is
 * `{ available: false }` and every field it does answer is what the store itself says. The CLI permission section
 * reads its tables directly (never through `CliPermissionStore`), so this read installs or migrates no CLI schema.
 *
 * What the answer never carries, for any section: no page path, page text, proposal text, task title or body, model
 * prompt, token, secret or account name (not even the Google account address, its masked label, the Drive Picker API
 * key or a picked file's name or id), no record or agent name, no CLI command, CLI version, capability fingerprint,
 * raw probe output or environment, and no team policy rule (folder, tag, role or group
 * key) and no person's name, id or key. Only
 * counts, booleans, provider ids, a preset word and UTC timestamps go out. The answer is built section by section: a
 * store that throws (a missing table, a corrupt row) takes only its own section down to `{ available: false }` — the other
 * sections and the 200 still stand, and the error itself (message, SQL, path) never reaches the answer.
 *
 * A plain `GET` like every other read route: it changes nothing, starts no program and needs no `X-Solum-Request`
 * header. It sits behind the same local boundary as every `/api/...` route (local host and own origin, the workspace
 * key check, and the recovery-only gate).
 *
 * A read of this summary creates nothing either: a table this workspace does not have yet is read as the empty thing it
 * is — no proposals, no saved layout, no kept routing decision, nothing connected — instead of being created by a lazy
 * store on the way. The layout rows, the routing audit and the Memory Forest queue are read as stored, and while Solum
 * is incognito the forest is not reconciled into the queue. That is what lets Home mount this summary (#631) in an
 * incognito session, where nothing may be written or installed behind the person's back.
 */

const DAY_MS = 86_400_000;

/** A section that could not be read now. Nothing of the error is in it. */
export interface DashboardSectionUnavailable {
  available: false;
}

/** Memory Forest proposal queue counts (`summaryForestProposals`, #566 `counts()`): counts and a time only. */
export interface DashboardForestProposals extends ForestProposalCounts {
  available: true;
  /** Waiting proposals whose page changed since it was made; absent when the Memory Forest cannot be read now. */
  stale?: number;
}

/**
 * New-model notices (#527): the same non-recording count as `GET /api/models/suggestions/summary` — how many
 * suggestions wait for the user, by provider, and how many need the #302 terms consent first. The check reads free
 * provider metadata only and records nothing, so a dashboard that keeps asking cannot swallow a notice: the next
 * `GET /api/models/suggestions` of this workspace still announces what is new.
 */
export interface DashboardModelSuggestions {
  available: true;
  /** Settings → Models: "Tell me about new models". */
  enabled: boolean;
  /** Waiting suggestions, one per suggestion id. */
  pending: number;
  /** Waiting suggestions by provider id. Providers with none are left out. */
  byProvider: Record<string, number>;
  /** How many waiting suggestions learn/train and so need the #302 terms consent before use. */
  requiresConsent: number;
  /** True when the check only recorded the models that were already there (the first check of a workspace). */
  baseline: boolean;
  /** When this check ran (UTC ISO 8601). */
  checkedAt: string;
  /** How many providers the user asked not to be told about. */
  mutedProviders: number;
}

/**
 * Google Workspace status counts (#521, the same read as `GET /api/connectors/google/status`, #600): counts and
 * booleans only — never the account address or its masked label, a token, the Picker API key, or a picked file's
 * name, id or body.
 */
export interface DashboardGoogleConnections {
  /** The Google account holds a sign-in Google accepted (`authenticated` or `connected`). */
  connected: boolean;
  /** Built Google services whose read scope is granted and usable now. */
  readGrantedCount: number;
  /** Google services this build can read (the ten built services of the catalog; Chat is listed but not built). */
  totalBuiltServices: number;
  /** Services that need the user again: `needs_reauth` or `error`. */
  attentionCount: number;
  /** Both the Drive Picker app ID and its API key are stored (the key itself is never in this answer). */
  pickerConfigured: boolean;
  /** How many files were picked in the Drive Picker — the count only. */
  pickedCount: number;
}

/** Connected services and active connection grants (#521). Counts only: no account name, address or token. */
export interface DashboardConnections {
  available: true;
  /** Services of a connector that are signed in (`connected` or `authenticated`). */
  connectedServices: number;
  /** Connection grants an agent may use right now (enabled, not expired, not revoked, same workspace). */
  activeGrants: number;
  /** The Google Workspace counts, isolated on their own: `{ available: false }` when Google status cannot be read now. */
  google: ({ available: true } & DashboardGoogleConnections) | DashboardSectionUnavailable;
}

/**
 * CLI permission presets (#525) in one line: how many CLIs of `CLI_PERMISSION_CLIS` are on each preset, plus the
 * capability probe history summary (#525 Slice 7). Never a CLI command, CLI version, capability fingerprint, raw
 * probe output or environment.
 */
export interface DashboardCliPermissions {
  available: true;
  manual: number;
  auto: number;
  bypass: number;
  /** Probe history rows (`cli_permission_probes`, with an orphan snapshot merged); 0 when there is no table. */
  probesCount: number;
  /** The newest `probed_at` of the probe history (UTC ISO 8601); null when nothing was ever probed. */
  lastProbedAt: string | null;
}

/** Whether the sidebar and dashboard layouts were saved for this workspace (#518, #519), and when. */
export interface DashboardLayouts {
  available: true;
  sidebar: { usedDefault: boolean; updatedAt: string | null };
  dashboard: { usedDefault: boolean; updatedAt: string | null };
}

/** Task routing audit log (#517): kept decisions as counts, newest decision time. No record id, title or body. */
export interface DashboardTaskRouting {
  available: true;
  audit: { total: number; last24h: number; last7d: number; lastDecidedAt: string | null };
}

/**
 * Team retrieval policy and per-person role/group keys (#159, the same store as `GET /api/team/rbac`): counts and
 * booleans only — never a policy's rules (folder, tag, role or group names), a policy id, a person's name or id, or a
 * role or group key. A personal workspace has no team tables and answers every count zero.
 */
export interface DashboardTeamRbac {
  available: true;
  /** This workspace has a team (its `team_people` table exists); false in a personal workspace. */
  teamEnabled: boolean;
  /** A stored retrieval policy is switched on now. */
  hasActivePolicy: boolean;
  /** Every stored policy, active or switched off. */
  policyCount: number;
  /** People with stored role and group keys (a damaged row that cannot be read back is left out). */
  membershipCount: number;
}

/** The whole `GET /api/dashboard/summary` answer. */
export interface DashboardSummary {
  generatedAt: string;
  forestProposals: DashboardForestProposals | DashboardSectionUnavailable;
  modelSuggestions: DashboardModelSuggestions | DashboardSectionUnavailable;
  connections: DashboardConnections | DashboardSectionUnavailable;
  cliPermissions: DashboardCliPermissions | DashboardSectionUnavailable;
  layouts: DashboardLayouts | DashboardSectionUnavailable;
  taskRouting: DashboardTaskRouting | DashboardSectionUnavailable;
  teamRbac: DashboardTeamRbac | DashboardSectionUnavailable;
}

/** Runs one section and keeps its failure inside it: the answer says only that the section is not available now. */
async function isolated<T extends object>(load: () => T | Promise<T>): Promise<({ available: true } & T) | DashboardSectionUnavailable> {
  try {
    const value = await load();
    return { available: true, ...value };
  } catch (error) {
    // The server's own log gets the reason; the answer, the permission log and the audit carry nothing of it.
    console.error(`Solum dashboard summary: a section could not be read now: ${error instanceof Error ? error.message : "unknown error"}`);
    return { available: false };
  }
}

/** The same summary the proposal route gives: counts, the last decision time and (when the forest is reachable) stale count. */
function forestProposalSection(ctx: SolumContext) {
  // The table is only there once the queue has been used: a workspace without it has nothing proposed, and this read
  // creates nothing (which is what lets it run while Solum is incognito).
  if (!hasTable(ctx.db, "forest_proposals")) {
    const stale = ctx.memoryHub.unavailableDir("memory-forest") ? undefined : 0;
    return { pending: 0, approved: 0, rejected: 0, ...(stale !== undefined && { stale }) } as ForestProposalCounts & { stale?: number };
  }
  // In incognito the queue is counted as it is stored; the forest itself is not reconciled into it (a read may not write).
  if (isIncognito(ctx.db)) return forestProposalsOf(ctx.db).counts();
  return summaryForestProposals({ ctx });
}

async function modelSuggestionSection(ctx: SolumContext, signal: AbortSignal): Promise<Omit<DashboardModelSuggestions, "available">> {
  const answer = await modelSuggestionSummary({ ctx, signal });
  return {
    enabled: answer.enabled, pending: answer.count, byProvider: answer.byProvider, requiresConsent: answer.requiresConsent,
    baseline: answer.baseline, checkedAt: answer.checkedAt, mutedProviders: answer.mutedProviders.length,
  };
}

function googleConnectionSection(ctx: SolumContext): DashboardGoogleConnections {
  const status = googleStatus({ ctx });
  const built = status.services.filter((service) => service.available.length > 0);
  return {
    connected: status.connected,
    readGrantedCount: built.filter((service) => service.grantedRead).length,
    totalBuiltServices: built.length,
    attentionCount: status.services.filter((service) => service.state === "needs_reauth" || service.state === "error").length,
    pickerConfigured: status.picker.configured,
    pickedCount: status.picker.pickedCount,
  };
}

/**
 * Whether a store of this workspace has its table at all. A lazy store creates its table when it is made, so a read asks
 * first and answers from the empty thing instead: a read may create nothing, which is what lets Home mount this summary
 * while Solum is incognito.
 */
function hasStoreTable(db: OneDb, ...names: string[]): boolean {
  return names.every((name) => hasTable(db, name));
}

/** Nothing connected yet: the counts a fresh workspace has, with the built Google services counted from the catalog. */
function emptyConnections(): Omit<DashboardConnections, "available"> {
  return { connectedServices: 0, activeGrants: 0, google: emptyGoogleConnection() };
}

function emptyGoogleConnection(): { available: true } & DashboardGoogleConnections {
  const built = connectorDefinition("google")?.services.filter((service) => service.available.length > 0).length ?? 0;
  return { available: true, connected: false, readGrantedCount: 0, totalBuiltServices: built, attentionCount: 0, pickerConfigured: false, pickedCount: 0 };
}

async function connectionSection(ctx: SolumContext): Promise<Omit<DashboardConnections, "available">> {
  // Each part is read only when the tables it reads are there: the connector account, the connection grants (with the
  // permission log the broker audits into) and the picked files. Nothing missing is created on the way.
  if (!hasStoreTable(ctx.db, "connector_accounts", "connector_services")) return emptyConnections();
  const { connectors } = connectorsStatus({ ctx });
  const connectedServices = connectors.flatMap((connector) => connector.services)
    .filter((service) => service.state === "connected" || service.state === "authenticated").length;
  const now = new Date(), workspace = workspaceKey(ctx.db);
  const activeGrants = hasStoreTable(ctx.db, "connection_grants", "permission_grants")
    ? connectionBrokerOf(ctx.db).grants.list().filter((grant) => connectionGrantStatus(grant, now, workspace) === "active").length
    : 0;
  // Google status has its own stores (connector account, Picker config, picked files): its failure leaves the
  // connection counts above standing and takes only the Google counts to { available: false }.
  const google = hasStoreTable(ctx.db, "drive_picked_files")
    ? await isolated(() => googleConnectionSection(ctx))
    : { available: false as const };
  return { connectedServices, activeGrants, google };
}

/** Whether `name` is a table in this database (an index, view or trigger of that name is not it). */
function hasTable(db: OneDb, name: string): boolean {
  return db.sqlite.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?").get(name) !== undefined;
}

/**
 * The CLI capability probe history summary (#525 Slice 7): how many probe rows exist and the newest probe time —
 * counts and a time only, never a CLI version, capability fingerprint, command, raw probe output or environment.
 *
 * Pure read: `listProbeHistory` (#606) is the same reader as `GET /api/cli-permissions/probes` and never opens
 * `CliPermissionStore` (whose constructor creates the CLI permission tables and migrates a pre-Slice-7 probe table),
 * so this summary creates, migrates and writes nothing. No table is `0` / `null`; a legacy one-row-per-CLI table or
 * an interrupted migration's snapshot orphan is read in place without migrating it. A damaged table throws and
 * `isolated()` takes only the cliPermissions section to `{ available: false }`.
 */
function cliProbeSummary(db: OneDb): { probesCount: number; lastProbedAt: string | null } {
  const main = hasTable(db, "cli_permission_probes");
  const orphan = hasTable(db, "cli_permission_probes_snapshot");
  if (!main && !orphan) return { probesCount: 0, lastProbedAt: null };
  // Reads a legacy table (implicit rowid as id) and merges an orphan snapshot; bounded to the newest 500 rows.
  const entries = listProbeHistory(db, { limit: CLI_PERMISSION_PROBES_LIMITS.max });
  let lastProbedAt: string | null = null;
  for (const entry of entries) {
    if (typeof entry.probedAt === "string" && (lastProbedAt === null || entry.probedAt > lastProbedAt)) lastProbedAt = entry.probedAt;
  }
  // With an orphan snapshot the merged view is bounded to the newest rows; its count is the bounded count.
  if (orphan) return { probesCount: entries.length, lastProbedAt };
  // No orphan: the table is the whole history — its exact row count and newest time, still read-only.
  const row = db.sqlite.prepare("SELECT COUNT(*) AS count, MAX(probed_at) AS last FROM cli_permission_probes").get() as { count: number; last: string | null };
  return { probesCount: Number(row.count), lastProbedAt: typeof row.last === "string" ? row.last : lastProbedAt };
}

function cliPermissionSection(ctx: SolumContext): Omit<DashboardCliPermissions, "available"> {
  const sqlite = ctx.db.sqlite;
  const counts = { manual: 0, auto: 0, bypass: 0 };
  // Read the stored preset rows directly instead of through `CliPermissionStore`: its constructor runs the CLI
  // permission DDL and the probe-history migration, and this summary is a read that writes nothing. A workspace
  // without the table has no stored choice yet, so every CLI stays on the fail-closed default Manual.
  const stored = new Map<string, string>();
  if (hasTable(ctx.db, "cli_permission_presets")) {
    const rows = sqlite.prepare("SELECT cli, preset FROM cli_permission_presets").all() as { cli: string; preset: string }[];
    for (const row of rows) stored.set(row.cli, row.preset);
  }
  for (const cli of CLI_PERMISSION_CLIS) counts[normalizeCliPermissionPreset(stored.get(cli))] += 1;
  return { ...counts, ...cliProbeSummary(ctx.db) };
}

function layoutSection(ctx: SolumContext): Omit<DashboardLayouts, "available"> {
  // Read as stored, without the store: a workspace that never saved a layout has the default one, and reading
  // creates neither the row nor the `workspace_layouts` table.
  const sidebar = readStoredSidebarLayout(ctx.db), dashboard = readStoredDashboardLayout(ctx.db);
  return {
    sidebar: { usedDefault: sidebar.usedDefault, updatedAt: sidebar.updatedAt },
    dashboard: { usedDefault: dashboard.usedDefault, updatedAt: dashboard.updatedAt },
  };
}

/** Task routing audit log (#517), read from its table only: a workspace without it has kept no decision. */
function taskRoutingSection(ctx: SolumContext): Omit<DashboardTaskRouting, "available"> {
  if (!hasTable(ctx.db, "task_routing_audit")) return { audit: { total: 0, last24h: 0, last7d: 0, lastDecidedAt: null } };
  const now = Date.now();
  const row = ctx.db.sqlite.prepare(
    "SELECT COUNT(*) AS total, MAX(decided_at) AS last, COALESCE(SUM(decided_at >= ?), 0) AS last24h, COALESCE(SUM(decided_at >= ?), 0) AS last7d FROM task_routing_audit",
  ).get(new Date(now - DAY_MS).toISOString(), new Date(now - 7 * DAY_MS).toISOString()) as { total: number; last: string | null; last24h: number; last7d: number };
  return {
    audit: { total: Number(row.total), last24h: Number(row.last24h), last7d: Number(row.last7d), lastDecidedAt: typeof row.last === "string" ? row.last : null },
  };
}

/** Whether stored text parses as a JSON array (what `Team.listMemberships()` reads back; the value itself is not kept). */
function isJsonArray(raw: string): boolean {
  try { return Array.isArray(JSON.parse(raw)); } catch { return false; }
}

/**
 * The team RBAC store read as a probe and counts only (#159), never through `Team.of`: that installs the team schema
 * (missing `team_*` tables and `team_log` columns) on an older team workspace, and this summary is a read that writes
 * nothing. A personal workspace has no `team_people` table, so nothing of a team is read or created there. A legacy
 * team without the #159 tables has no stored policy and no stored keys: its counts are zero, not an error.
 */
function teamRbacSection(ctx: SolumContext): Omit<DashboardTeamRbac, "available"> {
  const sqlite = ctx.db.sqlite;
  const hasTable = (name: string) => sqlite.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?").get(name) !== undefined;
  if (!hasTable("team_people")) return { teamEnabled: false, hasActivePolicy: false, policyCount: 0, membershipCount: 0 };
  let policyCount = 0, hasActivePolicy = false, membershipCount = 0;
  if (hasTable("team_rbac_policies")) {
    const row = sqlite.prepare("SELECT COUNT(*) AS total, COALESCE(SUM(active = 1), 0) AS active FROM team_rbac_policies").get() as { total: number; active: number };
    policyCount = Number(row.total);
    hasActivePolicy = Number(row.active) > 0;
  }
  if (hasTable("team_rbac_people")) {
    // The rows `Team.listMemberships()` reads back: those whose roles and groups are JSON arrays.
    const rows = sqlite.prepare("SELECT roles, groups FROM team_rbac_people").all() as { roles: string; groups: string }[];
    membershipCount = rows.filter((row) => isJsonArray(row.roles) && isJsonArray(row.groups)).length;
  }
  return { teamEnabled: true, hasActivePolicy, policyCount, membershipCount };
}

/**
 * `GET /api/dashboard/summary`: every section read now from its own store, each isolated from the others. A read:
 * nothing is written, started or audited.
 */
export async function dashboardSummary({ ctx, signal }: { ctx: SolumContext; signal: AbortSignal }): Promise<DashboardSummary> {
  const generatedAt = new Date().toISOString();
  const [forestProposals, modelSuggestions, connections, cliPermissions, layouts, taskRouting, teamRbac] = await Promise.all([
    isolated(() => forestProposalSection(ctx)),
    isolated(() => modelSuggestionSection(ctx, signal)),
    isolated(() => connectionSection(ctx)),
    isolated(() => cliPermissionSection(ctx)),
    isolated(() => layoutSection(ctx)),
    isolated(() => taskRoutingSection(ctx)),
    isolated(() => teamRbacSection(ctx)),
  ]);
  return { generatedAt, forestProposals, modelSuggestions, connections, cliPermissions, layouts, taskRouting, teamRbac };
}
