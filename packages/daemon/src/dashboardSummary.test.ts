import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import {
  bypassCapabilityFingerprint, CLI_BYPASS_TERMS_VERSION, CLI_PERMISSION_CLIS, CLI_PERMISSION_MAP, CliPermissionStore, ConnectorStore,
  createDefaultDashboardLayout, createDefaultSidebarLayout, ForestProposals, MODEL_UPDATES_FILE, Team,
  type CliPresetMapping, type ModelUpdateSuggestion, type RetrievalAccessPolicy,
} from "@solum/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createSolumContext, createSolumServer, type SolumContext } from "./app.js";
import type { DashboardSummary } from "./dashboardSummary.js";

/**
 * The landing dashboard summary of #519 Slice 2: `GET /api/dashboard/summary` reads every section from the store
 * that owns it, in one plain read-only GET. Each section is isolated from the others, and the answer never carries a
 * path, a text, a title, a body, a token, a secret or an account name.
 */

const PROPOSAL_SECRET = "the heron keeps the vault code 4411";
const PROPOSAL_PATH = "02-ltm/projects/secret-plan-9931.md";
const TASK_TITLE_SECRET = "Wire the Stripe key sk_live_TITLE_SECRET_91";
const TASK_BODY_SECRET = "token=ghp_BODY_SECRET_91 and private notes";
const ACCOUNT_SECRET = "owner-secret-7731@example.com";
const AGENT_NAME_SECRET = "Pickle Secret Agent 5512";
const GMAIL_READ_SCOPE = "https://www.googleapis.com/auth/gmail.readonly";
const DOCS_READ_SCOPE = "https://www.googleapis.com/auth/documents.readonly";
const SHEETS_READ_SCOPE = "https://www.googleapis.com/auth/spreadsheets.readonly";
const DRIVE_FILE_SCOPE = "https://www.googleapis.com/auth/drive.file";
const PICKER_APP_ID = "123456789012";
const PICKER_API_KEY = "AIzaSyFake-Picker-Key_1234567890-abcde";
const PICKED_FILE_SECRET_ID = "file-SECRET-id-519";
const PICKED_FILE_SECRET_NAME = "Salary-2026-secret.pdf";
const TEAM_PERSON_A = "Jinwoo Secret Person 7712";
const TEAM_PERSON_B = "Minji Secret Person 7713";
const TEAM_POLICY_ID_A = "policy-secret-id-9911";
const TEAM_POLICY_ID_B = "policy-secret-id-9912";
const TEAM_ROLE_SECRET = "ceo_secret_role_77";
const TEAM_GROUP_SECRET = "board_secret_group_88";
const TEAM_FOLDER_SECRET = "02-ltm/secret-board-folder-9913";
const TEAM_TAG_SECRET = "secret-tag-9914";
const DAY_MS = 86_400_000;

interface Tag { name: string; digest: string; context: number }

let workspaceDir: string;
let ctx: SolumContext;
let server: http.Server;
let ollama: http.Server;
let tags: Tag[] = [];
let savedPath: string | undefined;
let savedHost: string | undefined;

function sendJson(res: http.ServerResponse, value: unknown) {
  res.setHeader("Content-Type", "application/json");
  res.end(JSON.stringify(value));
}

/** A tiny Ollama that lists `tags` — free metadata only, as the model check reads it. */
function startOllama(): Promise<http.Server> {
  const fake = http.createServer((req, res) => {
    const { pathname } = new URL(req.url ?? "/", "http://127.0.0.1");
    if (pathname === "/api/tags") {
      return sendJson(res, { models: tags.map((tag) => ({ name: tag.name, model: tag.name, size: 1000, digest: tag.digest, details: { family: "llama", parameter_size: "8B", quantization_level: "Q4_K_M" }, modified_at: "2026-12-29T00:00:00.000Z" })) });
    }
    if (pathname === "/api/version") return sendJson(res, { version: "0.9.0" });
    if (pathname === "/api/ps") return sendJson(res, { models: [] });
    if (pathname === "/api/show") {
      let raw = "";
      req.on("data", (chunk) => { raw += chunk; });
      req.on("end", () => {
        const asked = JSON.parse(raw || "{}") as { model?: string; name?: string };
        const tag = tags.find((one) => one.name === (asked.model ?? asked.name));
        sendJson(res, { model_info: { "general.architecture": "llama", "llama.context_length": tag?.context ?? 4096 }, capabilities: ["completion"] });
      });
      return;
    }
    res.statusCode = 404;
    res.end();
  });
  return new Promise((resolve) => fake.listen(0, "127.0.0.1", () => resolve(fake)));
}

beforeEach(async () => {
  workspaceDir = await mkdtemp(path.join(os.tmpdir(), "solum-dashboard-summary-"));
  savedPath = process.env.PATH;
  savedHost = process.env.OLLAMA_HOST;
  // No CLI program on PATH, and one fake Ollama on this computer: the model check reads the same on every run.
  process.env.PATH = path.join(workspaceDir, "empty-bin");
  await mkdir(process.env.PATH);
  tags = [{ name: "qwen3:32b", digest: "sha256:qwen3-a", context: 8192 }];
  ollama = await startOllama();
  process.env.OLLAMA_HOST = `127.0.0.1:${(ollama.address() as { port: number }).port}`;
  ctx = await createSolumContext({ workspaceDir, port: 0 });
  server = createSolumServer(ctx);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
});

afterEach(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  ollama.closeAllConnections();
  await new Promise((resolve) => ollama.close(resolve));
  ctx.db.close();
  if (savedPath === undefined) delete process.env.PATH; else process.env.PATH = savedPath;
  if (savedHost === undefined) delete process.env.OLLAMA_HOST; else process.env.OLLAMA_HOST = savedHost;
  await rm(workspaceDir, { recursive: true, force: true });
});

async function call(method: string, route: string, body?: unknown, headers: Record<string, string> = {}) {
  const response = await fetch(`http://127.0.0.1:${ctx.port}${route}`, {
    method, headers: { "Content-Type": "application/json", ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, data: text ? JSON.parse(text) as any : undefined };
}

async function ok(method: string, route: string, body?: unknown, headers: Record<string, string> = {}) {
  const { status, data } = await call(method, route, body, headers);
  expect(status, JSON.stringify(data)).toBe(200);
  return data;
}

const workspace = () => ({ "X-Solum-Workspace": ctx.workspaceKey });
const asked = () => ({ ...workspace(), "X-Solum-Request": "1" });
const storeFile = () => path.join(workspaceDir, MODEL_UPDATES_FILE);
const summary = async (): Promise<DashboardSummary> => await ok("GET", "/api/dashboard/summary");

/** A first check records the tags there now as the baseline: nothing is announced for them. */
async function recordModelBaseline() {
  const first = await ok("GET", "/api/models/suggestions", undefined, workspace());
  expect(first).toMatchObject({ baseline: true, stored: true, suggestions: [] });
}

/** Three Memory Forest proposals in the queue: one waiting, one approved and one rejected. */
function seedForestProposals() {
  const store = new ForestProposals(ctx.db);
  const base = {
    agentId: "pickle", agentName: AGENT_NAME_SECRET, path: PROPOSAL_PATH, layer: "ltm" as const, mode: "append" as const,
    content: `# Proposal\n\n${PROPOSAL_SECRET}\n`, authorModel: "a model", evidenceRefs: [], baseRevision: "rev-1",
    createdAt: new Date().toISOString(),
  };
  store.enqueue({ ...base, id: "p-pending" });
  store.enqueue({ ...base, id: "p-approved" });
  store.claim("p-approved", "approved", "desktop_ui", "2026-12-30T00:10:00.000Z");
  store.enqueue({ ...base, id: "p-rejected" });
  store.claim("p-rejected", "rejected", "desktop_ui", "2026-12-30T00:20:00.000Z");
}

/** Gmail connected and Calendar signed in (authenticated), with the account address the answer must never carry. */
function seedGoogleBinding(scopes: readonly string[]) {
  const directory = path.join(workspaceDir, "credentials-connectors");
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  writeFileSync(path.join(directory, "google-account-subject"), "synthetic-subject", { mode: 0o600 });
  writeFileSync(path.join(directory, "google-tokens"), JSON.stringify({ subject: "synthetic-subject", access: "synthetic-access", scopes, expiresAt: Date.now()+3_600_000 }), { mode: 0o600 });
}

function seedConnections() {
  seedGoogleBinding([GMAIL_READ_SCOPE, "https://www.googleapis.com/auth/calendar.events.readonly", "https://www.googleapis.com/auth/calendar.calendarlist.readonly"]);
  const store = new ConnectorStore(ctx.db);
  store.markConfigured("google");
  store.markServiceRequested("google", "gmail");
  store.markAuthenticated("google", { serviceId: "gmail", scopes: [GMAIL_READ_SCOPE], capabilities: ["read"], account: ACCOUNT_SECRET });
  store.markConnected("google", "gmail");
  store.markServiceRequested("google", "calendar");
  store.markAuthenticated("google", {
    serviceId: "calendar",
    scopes: ["https://www.googleapis.com/auth/calendar.events.readonly", "https://www.googleapis.com/auth/calendar.calendarlist.readonly"],
    capabilities: ["read"],
  });
}

/**
 * Google in mixed states: Gmail connected, Drive signed in and Sheets errored (all read-granted), Docs needs reauth,
 * Calendar signed in without its second read scope. The account address seeded on Gmail must never reach the answer.
 */
function seedGoogleMixedStates() {
  seedGoogleBinding([GMAIL_READ_SCOPE, DRIVE_FILE_SCOPE, DOCS_READ_SCOPE, SHEETS_READ_SCOPE, "https://www.googleapis.com/auth/calendar.events.readonly"]);
  const store = new ConnectorStore(ctx.db);
  store.markConfigured("google");
  store.markServiceRequested("google", "gmail");
  store.markAuthenticated("google", { serviceId: "gmail", scopes: [GMAIL_READ_SCOPE], capabilities: ["read"], account: ACCOUNT_SECRET });
  store.markConnected("google", "gmail");
  store.markServiceRequested("google", "drive");
  store.markAuthenticated("google", { serviceId: "drive", scopes: [DRIVE_FILE_SCOPE], capabilities: ["read"] });
  store.markServiceRequested("google", "docs");
  store.markAuthenticated("google", { serviceId: "docs", scopes: [DOCS_READ_SCOPE], capabilities: ["read"] });
  store.markNeedsReauth("google", "Docs reading was revoked at Google.", "docs");
  store.markServiceRequested("google", "sheets");
  store.markAuthenticated("google", { serviceId: "sheets", scopes: [SHEETS_READ_SCOPE], capabilities: ["read"] });
  store.markError("google", "Google did not answer for Sheets.", "sheets");
  store.markServiceRequested("google", "calendar");
  store.markAuthenticated("google", { serviceId: "calendar", scopes: ["https://www.googleapis.com/auth/calendar.events.readonly"], capabilities: ["read"] });
}

function bypassArgsOf(cli: "claude" | "codex"): readonly string[] {
  const mapping = CLI_PERMISSION_MAP[cli].bypass;
  if (!mapping.supported) throw new Error(`${cli} has no Bypass mapping`);
  return (mapping as Extract<CliPresetMapping, { supported: true }>).args;
}

/** A company retrieval policy whose roles, groups, folders and tags are all secrets the answer must never carry. */
const teamPolicy: RetrievalAccessPolicy = {
  roleHierarchy: ["guest", "member", TEAM_ROLE_SECRET],
  allow: [
    { allowedRoles: [TEAM_ROLE_SECRET] },
    { allowedGroups: [TEAM_GROUP_SECRET], folders: [TEAM_FOLDER_SECRET], tags: [TEAM_TAG_SECRET] },
  ],
};

/** The team tables of this workspace (none in a personal workspace). */
function teamTables(): string[] {
  return (ctx.db.sqlite.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name LIKE 'team_%' ORDER BY name").all() as { name: string }[]).map((row) => row.name);
}

/** The team schema as it stands: every team table's SQL and the `team_log` columns. */
function teamSchema(): unknown {
  return {
    tables: ctx.db.sqlite.prepare("SELECT name, sql FROM sqlite_schema WHERE type = 'table' AND name LIKE 'team_%' ORDER BY name").all(),
    logColumns: ctx.db.sqlite.prepare("SELECT name FROM pragma_table_info('team_log') ORDER BY cid").all(),
  };
}

/** A task whose title and body are secrets, and one routing decision of it kept in the audit log. */
async function seedTaskRouting() {
  ctx.db.createRecord({ id: "t-routing", type: "task", title: TASK_TITLE_SECRET, body: TASK_BODY_SECRET, provenance: "user_direct" });
  const routed = await ok("PUT", "/api/tasks/t-routing/routing", { target: "local" });
  return routed.audit.at as string;
}

/** The keys each section may carry, and no other: nothing beyond counts, booleans, provider ids and times. */
function expectOnlyKnownKeys(value: DashboardSummary) {
  expect(Object.keys(value).sort()).toEqual([
    "cliPermissions", "connections", "forestProposals", "generatedAt", "layouts", "modelSuggestions", "taskRouting", "teamRbac",
  ]);
  expect(Object.keys(value.forestProposals).sort()).toEqual(
    ["approved", "available", "lastDecidedAt", "pending", "rejected", "stale"].filter((key) => key in value.forestProposals).sort(),
  );
  expect(Object.keys(value.modelSuggestions).sort()).toEqual([
    "available", "baseline", "byProvider", "checkedAt", "enabled", "mutedProviders", "pending", "requiresConsent",
  ]);
  expect(Object.keys(value.connections).sort()).toEqual(["activeGrants", "available", "connectedServices", "google"]);
  expect(Object.keys((value.connections as { google: object }).google).sort()).toEqual([
    "attentionCount", "available", "connected", "pickedCount", "pickerConfigured", "readGrantedCount", "totalBuiltServices",
  ]);
  expect(Object.keys(value.cliPermissions).sort()).toEqual(["auto", "available", "bypass", "lastProbedAt", "manual", "probesCount"]);
  expect(Object.keys(value.layouts).sort()).toEqual(["available", "dashboard", "sidebar"]);
  expect(Object.keys(value.taskRouting).sort()).toEqual(["audit", "available"]);
  expect(Object.keys(value.teamRbac).sort()).toEqual(
    ["available", "hasActivePolicy", "membershipCount", "policyCount", "teamEnabled"].filter((key) => key in value.teamRbac).sort(),
  );
}

describe("the landing dashboard summary (#519 Slice 2)", () => {
  it("starts every section on its honest empty value, with one plain GET and no header to ask", async () => {
    const answer = await summary();
    expect(Number.isNaN(Date.parse(answer.generatedAt))).toBe(false);
    expect(answer.generatedAt).toMatch(/Z$/);
    expect(answer.forestProposals).toEqual({ available: true, pending: 0, approved: 0, rejected: 0, stale: 0 });
    expect(answer.forestProposals).not.toHaveProperty("lastDecidedAt");
    // The first check only records the models already there as its baseline: nothing is new yet.
    expect(answer.modelSuggestions).toMatchObject({
      available: true, enabled: true, pending: 0, byProvider: {}, requiresConsent: 0, baseline: true, mutedProviders: 0,
    });
    expect(Number.isNaN(Date.parse((answer.modelSuggestions as { checkedAt: string }).checkedAt))).toBe(false);
    // The dashboard's check records nothing: the model store is not even created by it.
    expect(existsSync(storeFile())).toBe(false);
    expect(answer.connections).toEqual({
      available: true, connectedServices: 0, activeGrants: 0,
      google: { available: true, connected: false, readGrantedCount: 0, totalBuiltServices: 10, attentionCount: 0, pickerConfigured: false, pickedCount: 0 },
    });
    expect(answer.cliPermissions).toEqual({ available: true, manual: CLI_PERMISSION_CLIS.length, auto: 0, bypass: 0, probesCount: 0, lastProbedAt: null });
    expect(answer.layouts).toEqual({
      available: true,
      sidebar: { usedDefault: true, updatedAt: null },
      dashboard: { usedDefault: true, updatedAt: null },
    });
    expect(answer.taskRouting).toEqual({ available: true, audit: { total: 0, last24h: 0, last7d: 0, lastDecidedAt: null } });
    // No team in a personal workspace: every team RBAC count is zero and the read created no team table.
    expect(answer.teamRbac).toEqual({ available: true, teamEnabled: false, hasActivePolicy: false, policyCount: 0, membershipCount: 0 });
    expect(teamTables()).toEqual([]);
    expectOnlyKnownKeys(answer);
  });

  it("collects every section from its own store — counts only, with no path, text, title, body, account or agent name", async () => {
    await recordModelBaseline();
    // Two Ollama tags that appeared after the baseline, and one provider the user muted.
    tags.push({ name: "qwen4:72b", digest: "sha256:qwen4-a", context: 262144 }, { name: "qwen5:7b", digest: "sha256:qwen5-a", context: 4096 });
    await ok("POST", "/api/models/providers/opencode/mute", {}, workspace());
    seedForestProposals();
    seedConnections();
    await ok("POST", "/api/connection-grants", {
      agentId: "pickle", agentName: AGENT_NAME_SECRET, connectorId: "google", serviceId: "gmail", capabilities: ["read"], ttlMs: 3_600_000,
    }, asked());
    // A grant switched off does not count as active; one revoked does not either.
    const off = await ok("POST", "/api/connection-grants", { agentId: "muse", connectorId: "google", serviceId: "gmail", capabilities: ["read"], ttlMs: 3_600_000 }, asked());
    await ok("POST", `/api/connection-grants/${off.grant.id}/disable`, undefined, asked());
    const revoked = await ok("POST", "/api/connection-grants", { agentId: "other", connectorId: "google", serviceId: "gmail", capabilities: ["read"], ttlMs: 3_600_000 }, asked());
    await ok("POST", `/api/connection-grants/${revoked.grant.id}/revoke`, undefined, asked());
    // CLI presets: claude on Auto, codex on Bypass with the warning dialog's consent, the rest on Manual.
    new CliPermissionStore(ctx.db).setPreset("claude", "auto");
    new CliPermissionStore(ctx.db).acceptBypass({
      cli: "codex", cliVersion: "0.163.0", capabilityFingerprint: bypassCapabilityFingerprint("codex", "0.163.0", bypassArgsOf("codex")),
      termsVersion: CLI_BYPASS_TERMS_VERSION, affirmative: true,
    });
    // Both layouts saved once.
    const sidebar = await ok("PUT", "/api/layouts/sidebar", createDefaultSidebarLayout());
    const dashboard = await ok("PUT", "/api/layouts/dashboard", createDefaultDashboardLayout());
    const decidedAt = await seedTaskRouting();
    // One older routing decision, ten days ago: it counts in the total but not among the recent ones.
    ctx.db.sqlite.prepare(
      "INSERT INTO task_routing_audit (record_id, selected, defaulted, resolved, reason, detail, inputs, decided_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    ).run("t-old", JSON.stringify({ target: "auto" }), 1, "local", "cloud_unavailable", "No eligible cloud agent is available. Using the local executor.",
      JSON.stringify({ requiresLocal: false, localOnly: false, privateOnly: false, offline: false, localAvailable: true, cloudAvailable: false, quotaHeadroom: "unknown" }),
      new Date(Date.now() - 10 * DAY_MS).toISOString());

    const modelStoreBefore = await readFile(storeFile(), "utf8");
    const answer = await summary();
    expect(answer.forestProposals).toEqual({ available: true, pending: 1, approved: 1, rejected: 1, stale: 0, lastDecidedAt: "2026-12-30T00:20:00.000Z" });
    expect(answer.modelSuggestions).toMatchObject({
      available: true, enabled: true, pending: 2, byProvider: { ollama: 2 }, requiresConsent: 0, baseline: false, mutedProviders: 1,
    });
    expect(answer.connections).toEqual({
      available: true, connectedServices: 2, activeGrants: 1,
      google: { available: true, connected: true, readGrantedCount: 2, totalBuiltServices: 10, attentionCount: 0, pickerConfigured: false, pickedCount: 0 },
    });
    expect(answer.cliPermissions).toEqual({ available: true, manual: CLI_PERMISSION_CLIS.length - 2, auto: 1, bypass: 1, probesCount: 0, lastProbedAt: null });
    expect(answer.layouts).toEqual({
      available: true,
      sidebar: { usedDefault: false, updatedAt: sidebar.updatedAt },
      dashboard: { usedDefault: false, updatedAt: dashboard.updatedAt },
    });
    expect(answer.taskRouting).toEqual({ available: true, audit: { total: 2, last24h: 1, last7d: 1, lastDecidedAt: decidedAt } });
    expectOnlyKnownKeys(answer);
    // The summary's model check recorded nothing: the store is byte-identical, and the next real check still
    // announces the two new models (the dashboard asking did not swallow the notice).
    expect(await readFile(storeFile(), "utf8")).toBe(modelStoreBefore);
    const list = await ok("GET", "/api/models/suggestions", undefined, workspace()) as { suggestions: ModelUpdateSuggestion[] };
    expect(list.suggestions.map((suggestion) => suggestion.modelId).sort()).toEqual(["ollama/qwen4:72b", "ollama/qwen5:7b"]);
    // Once that check recorded them they stay pending until a decision: the summary follows the store without consuming.
    const pendingStore = await readFile(storeFile(), "utf8");
    expect((await summary()).modelSuggestions).toMatchObject({ pending: 2, byProvider: { ollama: 2 }, baseline: false });
    expect(await readFile(storeFile(), "utf8")).toBe(pendingStore);

    // Not a path, page text, proposal text, task title or body, account address or agent name anywhere in the answer.
    const text = JSON.stringify(answer) + JSON.stringify(await summary());
    for (const secret of [PROPOSAL_SECRET, PROPOSAL_PATH, "02-ltm", TASK_TITLE_SECRET, TASK_BODY_SECRET, "sk_live", "ghp_", ACCOUNT_SECRET, "owner-secret", AGENT_NAME_SECRET]) {
      expect(text, secret).not.toContain(secret);
    }
    // The read itself changed nothing: no audit entry and no permission log row was written for it.
    const auditBefore = ctx.db.listAudit({ limit: 1000 }).length;
    await summary();
    expect(ctx.db.listAudit({ limit: 1000 })).toHaveLength(auditBefore);
  });

  it("follows the stores as they change: new-model notices off, a grant expiring, a layout reset", async () => {
    await recordModelBaseline();
    tags.push({ name: "qwen4:72b", digest: "sha256:qwen4-a", context: 262144 });
    await ok("PATCH", "/api/settings", { models: { newModelNotices: false } });
    const granted = await ok("POST", "/api/connection-grants", { agentId: "pickle", connectorId: "google", serviceId: "gmail", capabilities: ["read"], ttlMs: 3_600_000 }, asked());
    await ok("PUT", "/api/layouts/dashboard", createDefaultDashboardLayout());

    const before = await summary();
    // With "Tell me about new models" off no provider is read and nothing is counted.
    expect(before.modelSuggestions).toMatchObject({ enabled: false, pending: 0, baseline: false });
    expect(before.connections).toMatchObject({ activeGrants: 1 });
    expect(before.layouts).toMatchObject({ dashboard: { usedDefault: false } });

    await ok("PATCH", "/api/settings", { models: { newModelNotices: true } });
    ctx.db.sqlite.prepare("UPDATE connection_grants SET expires_at = ? WHERE id = ?").run(new Date(Date.now() - 1_000).toISOString(), granted.grant.id);
    await ok("DELETE", "/api/layouts/dashboard");

    const after = await summary();
    expect(after.modelSuggestions).toMatchObject({ enabled: true, pending: 1, byProvider: { ollama: 1 }, baseline: false });
    expect(after.connections).toMatchObject({ activeGrants: 0 });
    expect(after.layouts).toEqual({
      available: true,
      sidebar: { usedDefault: true, updatedAt: null },
      dashboard: { usedDefault: true, updatedAt: null },
    });
  });

  it("counts the team RBAC store when a team exists — counts and booleans only, with no policy rule, person or key", async () => {
    const team = Team.setUp(ctx.db, ctx.memoryHub);
    const ceo = team.addPerson(TEAM_PERSON_A), member = team.addPerson(TEAM_PERSON_B);
    // Two stored policies; saving the second switches the first off, so one is active.
    team.saveRetrievalPolicy(TEAM_POLICY_ID_A, teamPolicy);
    team.saveRetrievalPolicy(TEAM_POLICY_ID_B, teamPolicy);
    team.setMemberships(ceo, { roles: [TEAM_ROLE_SECRET], groups: [TEAM_GROUP_SECRET] });
    team.setMemberships(member, { roles: ["member"], groups: [] });
    const schemaBefore = teamSchema();

    const answer = await summary();
    expect(answer.teamRbac).toEqual({ available: true, teamEnabled: true, hasActivePolicy: true, policyCount: 2, membershipCount: 2 });
    expectOnlyKnownKeys(answer);
    // No policy rule (folder, tag, role or group), policy id, person name or id, or role/group key in the whole answer.
    const text = JSON.stringify(answer);
    for (const secret of [
      TEAM_PERSON_A, TEAM_PERSON_B, ceo, member, TEAM_POLICY_ID_A, TEAM_POLICY_ID_B, TEAM_ROLE_SECRET, TEAM_GROUP_SECRET,
      TEAM_FOLDER_SECRET, "secret-board-folder", "/02-ltm", TEAM_TAG_SECRET, "roleHierarchy", "allowedGroups", "explicitDeny",
    ]) {
      expect(text, secret).not.toContain(secret);
    }
    // The summary changes nothing: the team schema is left as it was and no audit entry was written for it.
    expect(teamSchema()).toEqual(schemaBefore);
    const auditBefore = ctx.db.listAudit({ limit: 1000 }).length;
    await summary();
    expect(ctx.db.listAudit({ limit: 1000 })).toHaveLength(auditBefore);

    // Switch both stored policies off: none active now, both still stored. Removing one person's keys drops the count.
    team.setRetrievalPolicyActive(TEAM_POLICY_ID_B, false);
    team.clearMemberships(member);
    expect((await summary()).teamRbac).toEqual({ available: true, teamEnabled: true, hasActivePolicy: false, policyCount: 2, membershipCount: 1 });
  });

  it("reads a legacy team workspace without installing the #159 tables or touching its schema", async () => {
    // A team made before #159: team_people and the older team_log (no policy columns), no RBAC tables at all.
    ctx.db.sqlite.exec(`
      CREATE TABLE team_people (id TEXT PRIMARY KEY, name TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL);
      CREATE TABLE team_log (id TEXT PRIMARY KEY, at TEXT NOT NULL, person_id TEXT, channel TEXT NOT NULL, agent TEXT, held INTEGER NOT NULL DEFAULT 0, model TEXT, tools TEXT NOT NULL DEFAULT '[]');
    `);
    ctx.db.sqlite.prepare("INSERT INTO team_people VALUES (?, ?, 1, ?)").run("p-legacy", TEAM_PERSON_A, new Date().toISOString());
    // One read first, so the other sections' own lazy tables are already made before the schema is compared.
    await summary();
    const schemaBefore = teamSchema();
    const allSchemaBefore = ctx.db.sqlite.prepare("SELECT type, name, sql FROM sqlite_schema ORDER BY type, name").all();
    const auditBefore = ctx.db.listAudit({ limit: 1000 }).length;

    const answer = await summary();
    expect(answer.teamRbac).toEqual({ available: true, teamEnabled: true, hasActivePolicy: false, policyCount: 0, membershipCount: 0 });
    expectOnlyKnownKeys(answer);
    expect(JSON.stringify(answer)).not.toContain(TEAM_PERSON_A);

    // The read installed nothing: no team_rbac_* table, no team_log policy column, the very same schema, no audit row.
    expect(teamSchema()).toEqual(schemaBefore);
    expect(ctx.db.sqlite.prepare("SELECT type, name, sql FROM sqlite_schema ORDER BY type, name").all()).toEqual(allSchemaBefore);
    expect(teamTables().some((name) => name.startsWith("team_rbac"))).toBe(false);
    const logColumns = (ctx.db.sqlite.prepare("SELECT name FROM pragma_table_info('team_log')").all() as { name: string }[]).map((column) => column.name);
    expect(logColumns).not.toContain("policy_id");
    expect(logColumns).not.toContain("policy_revision");
    expect(ctx.db.listAudit({ limit: 1000 })).toHaveLength(auditBefore);
  });

  it("keeps a team RBAC store that cannot be read now to { available: false }, and the other sections still answer", async () => {
    const team = Team.setUp(ctx.db, ctx.memoryHub);
    const ceo = team.addPerson(TEAM_PERSON_A);
    team.saveRetrievalPolicy(TEAM_POLICY_ID_A, teamPolicy);
    team.setMemberships(ceo, { roles: [TEAM_ROLE_SECRET], groups: [] });
    expect((await summary()).teamRbac).toEqual({ available: true, teamEnabled: true, hasActivePolicy: true, policyCount: 1, membershipCount: 1 });

    // The policy table is replaced by one whose columns the read cannot query: only the team section falls.
    ctx.db.sqlite.exec("DROP TABLE team_rbac_policies");
    ctx.db.sqlite.exec("CREATE TABLE team_rbac_policies (id TEXT PRIMARY KEY)");
    const { status, data } = await call("GET", "/api/dashboard/summary");
    expect(status).toBe(200);
    expect(data.teamRbac).toEqual({ available: false });
    // The sections that do not depend on that store still answer.
    expect(data.forestProposals).toMatchObject({ available: true, pending: 0 });
    expect(data.modelSuggestions).toMatchObject({ available: true, pending: 0 });
    expect(data.connections).toMatchObject({ available: true });
    expect(data.cliPermissions).toMatchObject({ available: true });
    expect(data.layouts).toMatchObject({ available: true });
    expect(data.taskRouting).toMatchObject({ available: true });
    // Nothing of the failure (its message, SQL or a person) is in the answer.
    const text = JSON.stringify(data);
    expect(text).not.toMatch(/no such column|no such table|sqlite|SELECT|DROP/i);
    expect(text).not.toContain(TEAM_PERSON_A);
    expect(text).not.toContain(TEAM_ROLE_SECRET);
  });

  it("keeps a section whose store cannot be read now to { available: false }, and the others still answer", async () => {
    seedForestProposals();
    seedConnections();
    await ok("POST", "/api/connection-grants", { agentId: "pickle", connectorId: "google", serviceId: "gmail", capabilities: ["read"], ttlMs: 3_600_000 }, asked());
    await ok("PUT", "/api/layouts/sidebar", createDefaultSidebarLayout());
    await seedTaskRouting();

    const whole = await summary();
    expect(whole.forestProposals).toMatchObject({ available: true, pending: 1 });
    expect(whole.layouts).toMatchObject({ available: true, sidebar: { usedDefault: false } });

    // Two stores of this workspace are gone now: their tables were replaced by ones the read cannot query. A table that
    // was never there reads as the empty thing (the read installs none), so a store that cannot be read now has to be
    // broken rather than absent to fall on its own.
    ctx.db.sqlite.exec("DROP TABLE forest_proposals");
    ctx.db.sqlite.exec("CREATE TABLE forest_proposals (id TEXT PRIMARY KEY)");
    ctx.db.sqlite.exec("DROP TABLE workspace_layouts");
    ctx.db.sqlite.exec("CREATE TABLE workspace_layouts (key TEXT PRIMARY KEY)");
    const { status, data } = await call("GET", "/api/dashboard/summary");
    expect(status).toBe(200);
    expect(data.forestProposals).toEqual({ available: false });
    expect(data.layouts).toEqual({ available: false });
    // The sections that do not depend on those stores are untouched.
    expect(data.modelSuggestions).toMatchObject({ available: true, enabled: true, pending: 0, baseline: true });
    expect(data.connections).toEqual({
      available: true, connectedServices: 2, activeGrants: 1,
      google: { available: true, connected: true, readGrantedCount: 2, totalBuiltServices: 10, attentionCount: 0, pickerConfigured: false, pickedCount: 0 },
    });
    expect(data.cliPermissions).toEqual({ available: true, manual: CLI_PERMISSION_CLIS.length, auto: 0, bypass: 0, probesCount: 0, lastProbedAt: null });
    expect(data.taskRouting).toMatchObject({ available: true, audit: { total: 1, last24h: 1 } });
    // Nothing of the failure (its message, the SQL or a path) is in the answer.
    expect(JSON.stringify(data)).not.toMatch(/no such table|sqlite|SELECT|DROP/i);
  });

  it("isolates each of the other sections too when its own store disappears", async () => {
    seedConnections();
    await ok("POST", "/api/connection-grants", { agentId: "pickle", connectorId: "google", serviceId: "gmail", capabilities: ["read"], ttlMs: 3_600_000 }, asked());
    new CliPermissionStore(ctx.db).setPreset("claude", "auto");
    await seedTaskRouting();
    expect((await summary()).connections).toMatchObject({ available: true, activeGrants: 1 });

    ctx.db.sqlite.exec("DROP TABLE connection_grants");
    ctx.db.sqlite.exec("CREATE TABLE connection_grants (id TEXT PRIMARY KEY)");
    // The CLI preset table is replaced by one whose columns the read cannot query: only the cliPermissions section falls.
    ctx.db.sqlite.exec("DROP TABLE cli_permission_presets");
    ctx.db.sqlite.exec("CREATE TABLE cli_permission_presets (id TEXT PRIMARY KEY)");
    ctx.db.sqlite.exec("DROP TABLE task_routing_audit");
    ctx.db.sqlite.exec("CREATE TABLE task_routing_audit (id TEXT PRIMARY KEY)");
    const { status, data } = await call("GET", "/api/dashboard/summary");
    expect(status).toBe(200);
    expect(data.connections).toEqual({ available: false });
    expect(data.cliPermissions).toEqual({ available: false });
    expect(data.taskRouting).toEqual({ available: false });
    expect(data.forestProposals).toMatchObject({ available: true, pending: 0 });
    expect(data.modelSuggestions).toMatchObject({ available: true, enabled: true, pending: 0 });
    expect(data.layouts).toEqual({ available: true, sidebar: { usedDefault: true, updatedAt: null }, dashboard: { usedDefault: true, updatedAt: null } });
  });

  it("summarizes Google connections as counts only — mixed service states, Picker setup and picked count — and keeps a Google status failure inside connections.google", async () => {
    seedGoogleMixedStates();
    // Picker configured with the Cloud project number and API key; the answer never carries the key.
    expect(await ok("PUT", "/api/connectors/google/drive/picker-config", { appId: PICKER_APP_ID, apiKey: PICKER_API_KEY }, asked()))
      .toEqual({ configured: true, appId: PICKER_APP_ID });
    // Two files picked: only their count goes out — never an id, a name or a MIME type.
    await ok("POST", "/api/connectors/google/drive/picked", { fileId: PICKED_FILE_SECRET_ID, name: PICKED_FILE_SECRET_NAME, mimeType: "application/pdf" }, asked());
    await ok("POST", "/api/connectors/google/drive/picked", { fileId: "file-SECRET-id-519b", name: "Medical-Records.txt", mimeType: "text/plain" }, asked());

    const answer = await summary();
    expect(answer.connections).toEqual({
      available: true,
      // Gmail (connected), Drive (authenticated); Calendar lacks its second scope.
      connectedServices: 2,
      activeGrants: 0,
      google: {
        available: true,
        connected: true,
        // Gmail, Drive and Sheets (an error keeps the grant and the read usable); Calendar misses one read scope, Docs needs reauth.
        readGrantedCount: 3,
        totalBuiltServices: 10,
        // Calendar and Docs (needs_reauth), Sheets (error).
        attentionCount: 3,
        pickerConfigured: true,
        pickedCount: 2,
      },
    });
    expectOnlyKnownKeys(answer);

    // No account address (or masked label), token, API key or picked file id/name/MIME anywhere in the answer.
    const text = JSON.stringify(answer);
    for (const secret of [ACCOUNT_SECRET, "owner-secret", "o***@example.com", PICKER_APP_ID, PICKER_API_KEY, PICKED_FILE_SECRET_ID, PICKED_FILE_SECRET_NAME, "Medical-Records.txt", "application/pdf"]) {
      expect(text, secret).not.toContain(secret);
    }

    // The picked-file store disappears after the first read (its lazy table is dropped while the store is kept):
    // only the Google counts fall to { available: false }; the connection counts and the other sections still answer.
    ctx.db.sqlite.exec("DROP TABLE drive_picked_files");
    const { status, data } = await call("GET", "/api/dashboard/summary");
    expect(status).toBe(200);
    expect(data.connections).toEqual({ available: true, connectedServices: 2, activeGrants: 0, google: { available: false } });
    expect(data.forestProposals).toMatchObject({ available: true, pending: 0 });
    expect(data.layouts).toMatchObject({ available: true });
    expect(JSON.stringify(data)).not.toMatch(/no such table|sqlite|SELECT|DROP/i);
    expect(JSON.stringify(data)).not.toContain(PICKER_API_KEY);
  });

  it("summarizes the CLI probe history as 0 / null without creating or changing any CLI permission schema (#519, #525)", async () => {
    // The first read lets the other sections' own lazy tables settle; after that the summary changes no schema.
    const first = await summary();
    expect(first.cliPermissions).toEqual({
      available: true, manual: CLI_PERMISSION_CLIS.length, auto: 0, bypass: 0, probesCount: 0, lastProbedAt: null,
    });
    // No CLI permission table (not even cli_permission_probes) is installed by the dashboard read.
    const cliTables = () => (ctx.db.sqlite.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name LIKE 'cli_%' ORDER BY name").all() as { name: string }[]).map((row) => row.name);
    expect(cliTables()).toEqual([]);
    const schemaBefore = ctx.db.sqlite.prepare("SELECT type, name, sql FROM sqlite_schema ORDER BY type, name").all();
    const auditBefore = ctx.db.listAudit({ limit: 1000 }).length;
    expect((await summary()).cliPermissions).toEqual({
      available: true, manual: CLI_PERMISSION_CLIS.length, auto: 0, bypass: 0, probesCount: 0, lastProbedAt: null,
    });
    expect(ctx.db.sqlite.prepare("SELECT type, name, sql FROM sqlite_schema ORDER BY type, name").all()).toEqual(schemaBefore);
    expect(cliTables()).toEqual([]);
    expect(ctx.db.listAudit({ limit: 1000 })).toHaveLength(auditBefore);
  });

  it("counts the probe history rows and reports the newest probe time only — never a CLI version, fingerprint or output", async () => {
    const store = new CliPermissionStore(ctx.db);
    // Three readable probes: claude twice (two versions) and codex once. A missing CLI is not a probe row.
    store.applyProbe({ cli: "claude", status: "ok", capabilities: { version: "2.1.190", flags: ["--permission-mode"], accepts: ["auto"] } }, new Date("2026-12-30T01:00:00.000Z"));
    store.applyProbe({ cli: "codex", status: "ok", capabilities: { version: "0.163.0", flags: ["--approve-for-me"], accepts: ["auto"] } }, new Date("2026-12-30T02:00:00.000Z"));
    store.applyProbe({ cli: "claude", status: "ok", capabilities: { version: "2.1.197", flags: ["--permission-mode"], accepts: ["auto"] } }, new Date("2026-12-30T03:00:00.000Z"));
    store.applyProbe({ cli: "codex", status: "missing" }, new Date("2026-12-30T04:00:00.000Z"));
    store.setPreset("claude", "auto");

    const answer = await summary();
    expect(answer.cliPermissions).toEqual({
      available: true, manual: CLI_PERMISSION_CLIS.length - 1, auto: 1, bypass: 0, probesCount: 3, lastProbedAt: "2026-12-30T03:00:00.000Z",
    });
    expectOnlyKnownKeys(answer);
    // No CLI version, flag, command, capability fingerprint or raw probe output anywhere in the answer.
    const fingerprints = (ctx.db.sqlite.prepare("SELECT DISTINCT capability_fingerprint AS value FROM cli_permission_probes").all() as { value: string }[]).map((row) => row.value);
    expect(fingerprints.length).toBeGreaterThan(0);
    const text = JSON.stringify(answer);
    for (const secret of ["2.1.190", "2.1.197", "0.163.0", "--permission-mode", "--approve-for-me", ...fingerprints]) {
      expect(text, secret).not.toContain(secret);
    }
    // The read changed nothing: the same three rows and no audit entry.
    expect((ctx.db.sqlite.prepare("SELECT COUNT(*) AS count FROM cli_permission_probes").get() as { count: number }).count).toBe(3);
    const auditBefore = ctx.db.listAudit({ limit: 1000 }).length;
    await summary();
    expect(ctx.db.listAudit({ limit: 1000 })).toHaveLength(auditBefore);
  });

  it("reads a legacy pre-Slice-7 probe table and a damaged one fail-soft without migrating or changing the schema (#519, #525)", async () => {
    // Warm-up read so the other sections' own lazy tables exist before the schema is compared.
    await summary();
    // The pre-Slice-7 cli_permission_probes: one row per CLI keyed by cli, no id column and no index.
    ctx.db.sqlite.exec("CREATE TABLE cli_permission_probes (cli TEXT PRIMARY KEY, cli_version TEXT NOT NULL, capability_fingerprint TEXT NOT NULL, probed_at TEXT NOT NULL)");
    const insert = ctx.db.sqlite.prepare("INSERT INTO cli_permission_probes (cli, cli_version, capability_fingerprint, probed_at) VALUES (?, ?, ?, ?)");
    insert.run("claude", "2.1.190", "legacy-fingerprint-claude-9911", "2026-12-29T10:00:00.000Z");
    insert.run("codex", "0.160.0", "legacy-fingerprint-codex-9912", "2026-12-29T11:30:00.000Z");
    const schema = () => ctx.db.sqlite.prepare("SELECT type, name, sql FROM sqlite_schema ORDER BY type, name").all();
    const schemaBefore = schema();

    const answer = await summary();
    expect(answer.cliPermissions).toEqual({
      available: true, manual: CLI_PERMISSION_CLIS.length, auto: 0, bypass: 0, probesCount: 2, lastProbedAt: "2026-12-29T11:30:00.000Z",
    });
    // Read in place: the legacy table is still the legacy shape (no id column), no index or preset table was added.
    expect(schema()).toEqual(schemaBefore);
    const columns = (ctx.db.sqlite.prepare("SELECT name FROM pragma_table_info('cli_permission_probes') ORDER BY cid").all() as { name: string }[]).map((column) => column.name);
    expect(columns).toEqual(["cli", "cli_version", "capability_fingerprint", "probed_at"]);
    const text = JSON.stringify(answer);
    for (const secret of ["2.1.190", "0.160.0", "legacy-fingerprint-claude-9911", "legacy-fingerprint-codex-9912"]) expect(text, secret).not.toContain(secret);

    // A damaged probe table (the columns the read needs are missing): only the cliPermissions section falls.
    ctx.db.sqlite.exec("DROP TABLE cli_permission_probes; CREATE TABLE cli_permission_probes (id INTEGER PRIMARY KEY)");
    const { status, data } = await call("GET", "/api/dashboard/summary");
    expect(status).toBe(200);
    expect(data.cliPermissions).toEqual({ available: false });
    expect(data.forestProposals).toMatchObject({ available: true, pending: 0 });
    expect(data.connections).toMatchObject({ available: true });
    expect(data.layouts).toMatchObject({ available: true });
    expect(data.taskRouting).toMatchObject({ available: true });
    expect(JSON.stringify(data)).not.toMatch(/no such column|no such table|sqlite|SELECT|DROP/i);
  });

  it("sits behind the same GET boundary as every other read route: own origin, this workspace, not while recovering, GET only", async () => {
    expect((await call("GET", "/api/dashboard/summary", undefined, { Origin: "https://evil.example" })).status).toBe(403);
    expect((await call("GET", "/api/dashboard/summary", undefined, { "X-Solum-Workspace": "another-workspace" })).status).toBe(409);
    expect((await call("GET", "/api/dashboard/summary", undefined, { Origin: "tauri://localhost", ...workspace() })).status).toBe(200);
    expect((await call("POST", "/api/dashboard/summary", { anything: true })).status).toBe(405);
    expect((await call("PUT", "/api/dashboard/summary", {})).status).toBe(405);

    ctx.recoveryOnly = true;
    try {
      const recovering = await call("GET", "/api/dashboard/summary");
      expect(recovering.status).toBe(503);
      expect(JSON.stringify(recovering.data)).not.toContain("available");
    } finally {
      ctx.recoveryOnly = false;
    }
    expect((await call("GET", "/api/dashboard/summary")).status).toBe(200);
  });
});

describe("a summary of a workspace that never used these stores", () => {
  const tables = () => (ctx.db.sqlite.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' ORDER BY name").all() as { name: string }[]).map((row) => row.name);

  it("answers from what is there and installs nothing, so a read is safe while Solum is incognito", async () => {
    const before = tables();
    const answer = await summary();
    // Nothing saved, nothing proposed, nothing routed, nothing connected: the empty answer, not an error.
    expect(answer.layouts).toEqual({ available: true, sidebar: { usedDefault: true, updatedAt: null }, dashboard: { usedDefault: true, updatedAt: null } });
    expect(answer.forestProposals).toEqual({ available: true, pending: 0, approved: 0, rejected: 0, stale: 0 });
    expect(answer.taskRouting).toEqual({ available: true, audit: { total: 0, last24h: 0, last7d: 0, lastDecidedAt: null } });
    expect(answer.connections).toEqual({
      available: true, connectedServices: 0, activeGrants: 0,
      google: { available: true, connected: false, readGrantedCount: 0, totalBuiltServices: expect.any(Number), attentionCount: 0, pickerConfigured: false, pickedCount: 0 },
    });
    expect(tables()).toEqual(before);
    expect(existsSync(storeFile())).toBe(false);
    // The layout routes read the same way: the default, and no table behind it.
    expect(await ok("GET", "/api/layouts/sidebar")).toMatchObject({ usedDefault: true, updatedAt: null, layout: createDefaultSidebarLayout() });
    expect(await ok("GET", "/api/layouts/dashboard")).toMatchObject({ usedDefault: true, updatedAt: null, layout: createDefaultDashboardLayout() });
    expect(await ok("GET", "/api/layouts/sidebar/export")).toMatchObject({ format: "solum-layout", formatVersion: 1, kind: "sidebar" });
    expect(tables()).toEqual(before);
  });

  it("reads a saved layout and a kept routing decision, and still creates nothing", async () => {
    // A workspace that has them: the same read answers from the rows, without a store on the way.
    ctx.db.sqlite.exec("CREATE TABLE workspace_layouts (key TEXT PRIMARY KEY CHECK (key IN ('sidebar', 'dashboard')), layout TEXT NOT NULL, updated_at TEXT NOT NULL) WITHOUT ROWID");
    ctx.db.sqlite.prepare("INSERT INTO workspace_layouts (key, layout, updated_at) VALUES (?, ?, ?)")
      .run("sidebar", JSON.stringify(createDefaultSidebarLayout()), "2026-12-30T04:00:00.000Z");
    const before = tables();
    expect(await ok("GET", "/api/layouts/sidebar")).toMatchObject({ usedDefault: false, repaired: false, updatedAt: "2026-12-30T04:00:00.000Z" });
    expect((await summary()).layouts).toMatchObject({ available: true, sidebar: { usedDefault: false, updatedAt: "2026-12-30T04:00:00.000Z" }, dashboard: { usedDefault: true, updatedAt: null } });
    expect(tables()).toEqual(before);
  });
});
