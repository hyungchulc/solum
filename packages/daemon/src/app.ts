import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import {
  composeSystemHarness,
  BUILT_IN_MEMORY_IDS, MarkdownFolderMemoryPlugin, createMemoryBackendStarterTemplate, validateMemoryPluginManifest,
  buildUsageDashboardSnapshot, buildCompactUsageSummary, selectModelRoute, ModelExecutionError,
  SETTINGS_SECTIONS, validateSettingsPatch, evaluateIngestFilter, type SolumSettings,
  assertExecutionAllowed, detectAvailableModels, evaluateExecutionGate, generateAssistantReply,
  generateGrokBotMcpConfig, getDefaultAgentServices, getDefaultChannelAdapters, MemoryHub, migrateRepriseExport,
  OneDb, RepriseCaptureController, SchedulerEngine, TRUSTED_PROVENANCE_TAGS, UNTRUSTED_PROVENANCE_TAGS,
  type ExclusionRules, type ExecutionGateRequest, type MemorySystemKind, type ProtectedActionType,
  type UpdateRecordInput,
} from "@solum/core";
import { handleMcpRequest, mcpParseError } from "./mcp.js";
import {
  harnessFields, harnessTarget, harnessAgentId, harnessRollbackVersion,
  asObject, InputError, MEMORY_LAYERS, optBoolean, optCount, optDate, optEnum, optString, optStrings,
  parseWidgets, PRIORITIES, RECORD_STATUSES, RECORD_TYPES, reqEnum, reqString, WRITE_MODES, RETRIEVAL_MODES, retrievalLimit, type Input,
} from "./validate.js";

export interface SolumContext {
  workspaceDir: string;
  db: OneDb;
  memoryHub: MemoryHub;
  scheduler: SchedulerEngine;
  repriseCapture: RepriseCaptureController;
  port: number;
  mcpEndpointUrl: string;
  detectModels: typeof detectAvailableModels;
  generateReply: typeof generateAssistantReply;
}

const VERSION = "0.1.0";
const DEFAULT_PORT = 47821;
const MAX_BODY_BYTES = 100 * 1024 * 1024;
const ATTACHMENT_EXCERPT_BYTES = 2000;
const UI_ACTOR = "desktop_ui";

const MEMORY_KINDS: readonly MemorySystemKind[] = ["memory-forest", "llm-wiki"];
const ATTACHMENT_KINDS = ["file", "image", "folder"] as const;
const PROTECTED_ACTIONS: readonly ProtectedActionType[] = [
  "send_message", "send_email", "http_post", "shell_exec", "delete_record", "memory_commit_upper", "vm_command",
  "agent_service_call",
];
const PROVENANCE_TAGS = [...TRUSTED_PROVENANCE_TAGS, ...UNTRUSTED_PROVENANCE_TAGS];

const ACTIVE_MEMORY_KEY = "memory.active";
const MEMORY_DIRS_KEY = "memory.connectedDirs";
const REPRISE_ENABLED_KEY = "reprise.enabled";

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);
const APP_ORIGINS = new Set(["tauri://localhost", "http://tauri.localhost", "https://tauri.localhost"]);

class HttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

const endpointUrl = (port: number) => `http://127.0.0.1:${port}/mcp`;

export async function createSolumContext(
  options: { workspaceDir?: string; port?: number } = {},
): Promise<SolumContext> {
  const workspaceDir = path.resolve(
    options.workspaceDir || process.env.SOLUM_WORKSPACE_DIR || path.join(os.homedir(), ".solum"),
  );
  await mkdir(workspaceDir, { recursive: true });
  const port = options.port ?? (Number(process.env.SOLUM_PORT) || DEFAULT_PORT);
  const db = new OneDb({ workspaceDir });
  try {
    db.seedDemoDataIfEmpty();
    const memoryHub = await openMemory(db, workspaceDir);
    const scheduler = new SchedulerEngine(workspaceDir);
    await scheduler.init();
    const repriseCapture = new RepriseCaptureController({
      getRules: () => db.getExclusionRules(),
      config: { enabled: db.getSettings().connections.repriseCaptureEnabled, intervalSeconds: db.getSettings().connections.captureIntervalSec },
    });
    return { workspaceDir, db, memoryHub, scheduler, repriseCapture, port, mcpEndpointUrl: endpointUrl(port), detectModels: detectAvailableModels, generateReply: generateAssistantReply };
  } catch (error) {
    db.close();
    throw error;
  }
}

async function openMemory(db: OneDb, workspaceDir: string): Promise<MemoryHub> {
  const active = db.getSettings().memory.activeSystem;
  const hub = new MemoryHub(workspaceDir, active);
  await hub.init();
  for (const manifest of db.listMemoryBackends()) {
    try {
      await requireDirectory(manifest.rootDir);
      await hub.registerCustomBackend(manifest);
    } catch (error) {
      // Keep unavailable folders visible in health reporting; never recreate an unmounted store.
      hub.registerAdapter(new MarkdownFolderMemoryPlugin(manifest));
      console.error(`Memory backend ${manifest.id} unavailable: ${(error as Error).message}`);
    }
  }
  const dirs = db.getSetting<Partial<Record<MemorySystemKind, string>>>(MEMORY_DIRS_KEY) ?? {};
  for (const kind of MEMORY_KINDS) {
    const dir = dirs[kind];
    if (!dir) continue;
    try {
      // Connecting creates missing folders, which would hide an unmounted drive behind an empty store.
      await requireDirectory(dir);
      await hub.connectExisting(kind, dir);
    } catch (error) {
      console.error(`Using the built-in ${kind} folder: ${(error as Error).message}`);
    }
  }
  try { await hub.switchSystem(active); }
  catch {
    await hub.switchSystem("memory-forest");
    db.updateSettings({ memory: { activeSystem: "memory-forest" } });
  }
  return hub;
}

async function requireDirectory(dir: string) {
  if (!path.isAbsolute(dir)) throw new InputError("dirPath must be an absolute path.");
  const info = await stat(dir).catch(() => null);
  if (!info?.isDirectory()) throw new InputError(`Not a folder: ${dir}`);
}

interface RouteCall {
  ctx: SolumContext;
  params: string[];
  query: Input;
  body: Input;
}

type Handler = (call: RouteCall) => unknown;
type Route = { method: string; pattern: RegExp; handler: Handler };

function route(method: string, template: string, handler: Handler): Route {
  return { method, pattern: new RegExp(`^${template.replace(/:\w+/g, "([^/]+)")}$`), handler };
}

function found<T>(value: T | null | undefined, label: string): T {
  if (value === null || value === undefined) throw new HttpError(404, `${label} not found.`);
  return value;
}

function authorizeUserAction(ctx: SolumContext, action: ProtectedActionType, target: string) {
  assertExecutionAllowed(
    { action, target, provenance: "user_direct", actor: UI_ACTOR },
    (d) => ctx.db.recordAudit({ ...d, actor: UI_ACTOR }),
  );
}

const listDashboards = ({ db }: SolumContext) => {
  const dashboards = db.listDashboards();
  return { dashboards, evaluated: dashboards.map(({ id }) => db.evaluateDashboard(id)!) };
};

const memoryStatus = async ({ memoryHub }: SolumContext) => {
  const backends = await memoryHub.listBackends();
  return { active: memoryHub.activeKind, backends, statuses: backends.map(backend => backend.status),
    proposals: backends.find(backend => backend.id === memoryHub.activeKind)?.health.status === "error"
      ? [] : await memoryHub.listProposals() };
};

const schedulerStatus = async ({ scheduler }: SolumContext) => ({
  jobs: await scheduler.listJobs(),
  runs: await scheduler.listRuns(50),
  overlaps: await scheduler.detectOverlaps(),
});

const securityStatus = ({ db }: SolumContext) => ({
  exclusionRules: db.getExclusionRules(),
  audit: db.listAudit({ limit: 100 }),
});

async function bootstrap({ ctx }: RouteCall) {
  const { dashboards, evaluated } = listDashboards(ctx);
  const [models, memory, schedule] = await Promise.all([
    ctx.detectModels(), memoryStatus(ctx), schedulerStatus(ctx),
  ]);
  const settings = ctx.db.getSettings();
  return {
    workspaceDir: ctx.workspaceDir,
    harness: ctx.db.getSystemHarness(),
    settings,
    models,
    usageSummary: buildCompactUsageSummary(buildUsageDashboardSnapshot({ db: ctx.db, settings, providers: models }), settings),
    records: ctx.db.listRecords(),
    dashboards,
    evaluatedDashboards: evaluated,
    activeMemorySystem: memory.active,
    memoryStatuses: memory.statuses,
    memoryBackends: memory.backends,
    memoryProposals: memory.proposals,
    ...schedule,
    channels: getDefaultChannelAdapters(),
    agentServices: getDefaultAgentServices(ctx.mcpEndpointUrl),
    grokBotMcpConfig: generateGrokBotMcpConfig(ctx.mcpEndpointUrl),
    repriseStatus: ctx.repriseCapture.status(),
    ...securityStatus(ctx),
  };
}

function recordFields(body: Input) {
  return {
    body: optString(body, "body"),
    status: optEnum(body, "status", RECORD_STATUSES),
    priority: optEnum(body, "priority", PRIORITIES),
    tags: optStrings(body, "tags"),
    properties: body.properties === undefined ? undefined : asObject(body.properties, "properties"),
  };
}

function createRecord({ ctx, body }: RouteCall) {
  return {
    record: ctx.db.createRecord({
      ...recordFields(body),
      type: reqEnum(body, "type", RECORD_TYPES),
      title: reqString(body, "title"),
      dueAt: optDate(body, "dueAt"),
      startAt: optDate(body, "startAt"),
      endAt: optDate(body, "endAt"),
      provenance: "user_direct",
    }),
  };
}

function updateRecord({ ctx, params, body }: RouteCall) {
  const date = (key: string) => (body[key] === null ? null : optDate(body, key));
  const patch: UpdateRecordInput = {
    ...recordFields(body),
    type: optEnum(body, "type", RECORD_TYPES),
    title: body.title === undefined ? undefined : reqString(body, "title"),
    dueAt: date("dueAt"),
    startAt: date("startAt"),
    endAt: date("endAt"),
  };
  return { record: found(ctx.db.updateRecord(params[0]!, patch), "Record") };
}

function deleteRecord({ ctx, params }: RouteCall) {
  const id = params[0]!;
  found(ctx.db.getRecord(id), "Record");
  authorizeUserAction(ctx, "delete_record", id);
  return { deleted: ctx.db.deleteRecord(id) };
}

function decodeBase64(value: unknown): Buffer {
  if (typeof value !== "string") throw new InputError("contentBase64 must be a string.");
  const data = value.replace(/^data:[^,]{0,300};base64,/, "").replace(/\s+/g, "");
  // Buffer.from skips invalid characters, which would silently store a corrupt file.
  if (/[^A-Za-z0-9+/=]/.test(data) || data.replace(/={1,2}$/, "").includes("=") || data.length % 4 === 1) {
    throw new InputError("contentBase64 is not valid base64.");
  }
  return Buffer.from(data, "base64");
}

function upload({ ctx, body }: RouteCall) {
  const recordId = optString(body, "recordId");
  if (recordId !== undefined) found(ctx.db.getRecord(recordId), "Record");
  return {
    attachment: ctx.db.addAttachment({
      name: reqString(body, "name"),
      mimeType: optString(body, "mimeType"),
      kind: optEnum(body, "kind", ATTACHMENT_KINDS),
      bytes: decodeBase64(body.contentBase64),
      recordId,
    }),
  };
}

function createDashboard({ ctx, body }: RouteCall) {
  const dashboard = ctx.db.createDashboard({
    title: reqString(body, "title"),
    description: optString(body, "description"),
    prompt: optString(body, "prompt"),
    widgets: parseWidgets(body.widgets),
  });
  return { dashboard, evaluated: ctx.db.evaluateDashboard(dashboard.id) };
}

async function attachmentSnippets(ctx: SolumContext, ids: string[]): Promise<string[]> {
  if (!ids.length) return [];
  const attachments = new Map(ctx.db.listAttachments().map((item) => [item.id, item]));
  return Promise.all(ids.map(async (id) => {
    const item = found(attachments.get(id), "Attachment");
    const label = `Attached ${item.kind}: ${item.name}`;
    if (!/^text\/|json|xml|yaml/.test(item.mimeType)) return label;
    const bytes = await readFile(path.join(ctx.workspaceDir, item.relativePath));
    const excerpt = bytes.subarray(0, ATTACHMENT_EXCERPT_BYTES).toString("utf8").trim();
    return excerpt ? `${label}\n${excerpt}` : label;
  }));
}

async function chat({ ctx, body }: RouteCall) {
  const message = reqString(body, "message");
  const agentId = harnessAgentId(body);
  const harnessState = ctx.db.getSystemHarness();
  const attached = await attachmentSnippets(ctx, optStrings(body, "attachmentIds") ?? []);
  const hits = await ctx.memoryHub.search(message, { limit: 5 });
  const contextSnippets = [...attached, ...hits.map((hit) => hit.excerpt).filter(Boolean)];
  const records = ctx.db.listRecords();
  const total = (type: string) => records.filter((record) => record.type === type).length;
  const settings = ctx.db.getSettings();
  const providers = await ctx.detectModels();
  const snapshot = () => buildUsageDashboardSnapshot({ db: ctx.db, settings, providers });
  let routingDecision = selectModelRoute({ message, requestedModelId: optString(body, "modelId"), settings, providers, usageSnapshot: snapshot() });
  for (let attempt = 0; attempt <= providers.length; attempt++) {
    ctx.db.recordRoutingDecision(routingDecision);
    const started = Date.now();
    const providerId = routingDecision.selectedProvider;
    const systemHarness = composeSystemHarness({ state: harnessState, providerId, agentId });
    let result: Awaited<ReturnType<typeof generateAssistantReply>>;
    try {
      const candidate = routingDecision.candidates.find(p => p.providerId === providerId);
      if (candidate?.skippedReason) throw new ModelExecutionError(candidate.skippedReason, candidate.inCooldown || candidate.remainingPct <= 0);
      if (providerId !== "solum-local") authorizeUserAction(ctx, "shell_exec", providerId);
      result = await ctx.generateReply({
        message, modelId: providerId, cwd: ctx.workspaceDir, contextSnippets, systemHarness,
        recordStats: { total: records.length, tasks: total("task"), projects: total("project"), events: total("event") },
      });
    } catch (error) {
      const rateLimited = error instanceof ModelExecutionError && error.rateLimited;
      const errorNote = error instanceof ModelExecutionError ? error.message : `${providerId} execution failed.`;
      if (settings.usage.trackUsage) ctx.db.recordModelUsage({ providerId, modelName: providerId,
        taskCategory: routingDecision.taskCategory, inputTokens: 0, outputTokens: 0, costUsd: 0,
        provenance: "estimated", latencyMs: Date.now() - started, status: rateLimited ? "rate_limited" : "error", errorNote });
      if (rateLimited) {
        const existing = ctx.db.listProviderCooldowns().find(p => p.providerId === providerId);
        const until = Math.max(Date.now() + 60_000, existing ? Date.parse(existing.cooldownUntil) : 0);
        ctx.db.setProviderCooldown(providerId, new Date(until).toISOString(), errorNote);
      }
      const canFallback = routingDecision.routingMode === "auto" || (rateLimited && settings.models.autoFallbackOnRateLimit);
      if (!canFallback || providerId === "solum-local") throw new HttpError(rateLimited ? 429 : 502, errorNote);
      const provider = providers.find(p => p.id === providerId);
      if (provider && !rateLimited) provider.available = false;
      const previous = routingDecision;
      routingDecision = selectModelRoute({ message, requestedModelId: "auto", settings, providers, usageSnapshot: snapshot() });
      routingDecision.fallbackFrom = previous.fallbackFrom ?? providerId;
      routingDecision.reason = `${errorNote} ${routingDecision.reason}`;
      continue;
    }
    const { reply, modelUsed, generatedDashboard, metrics } = result;
    if (settings.usage.trackUsage) ctx.db.recordModelUsage({
      providerId: modelUsed, modelName: providers.find(p => p.id === modelUsed)?.model ?? modelUsed,
      taskCategory: routingDecision.taskCategory,
      ...(metrics ?? { inputTokens: Math.ceil((message.length + contextSnippets.join("\n").length) / 4), outputTokens: Math.ceil(reply.length / 4), costUsd: 0, provenance: "estimated" as const }),
      latencyMs: Date.now() - started, status: "ok",
    });
    const saved = generatedDashboard ? ctx.db.createDashboard(generatedDashboard) : undefined;
    return { reply, modelUsed, contextSnippets, routingDecision, harnessVersion: systemHarness.version,
      usageSummary: buildCompactUsageSummary(snapshot(), settings),
      ...(saved && { generatedDashboard: saved, evaluatedDashboard: ctx.db.evaluateDashboard(saved.id) }),
    };
  }
  throw new HttpError(503, "No eligible model could complete the request.");
}

function registeredMemoryKind(ctx: SolumContext, kind: string) {
  try { ctx.memoryHub.getAdapter(kind); }
  catch { throw new HttpError(404, `Unknown memory backend: ${kind}`); }
  return kind;
}

async function registerMemoryBackend({ ctx, body }: RouteCall) {
  const createStarter = optBoolean(body, "createStarter") ?? false;
  let manifest = validateMemoryPluginManifest({
    id: body.id, name: body.name, description: body.description ?? "", version: body.version ?? "1.0.0",
    rootDir: body.rootDir, templateKind: body.templateKind ?? "markdown-folder",
    ...(body.defaultLayer !== undefined && { defaultLayer: body.defaultLayer }),
    createdAt: body.createdAt ?? new Date().toISOString(),
  });
  if ((await ctx.memoryHub.listBackends()).some(backend => backend.id === manifest.id)) throw new HttpError(409, "Memory backend is already registered");
  if (!path.isAbsolute(manifest.rootDir)) throw new InputError("rootDir must be an absolute path.");
  if (createStarter) {
    manifest = (await createMemoryBackendStarterTemplate(manifest)).manifest;
  } else await requireDirectory(manifest.rootDir);
  const backend = await ctx.memoryHub.registerCustomBackend(manifest);
  try { ctx.db.saveMemoryBackend({ ...manifest, rootDir: backend.status.rootDir }); }
  catch (error) { ctx.memoryHub.unregisterCustomBackend(manifest.id); throw error; }
  return { backend, backends: await ctx.memoryHub.listBackends() };
}

async function removeMemoryBackend({ ctx, params }: RouteCall) {
  const id = registeredMemoryKind(ctx, params[0]!);
  if ((BUILT_IN_MEMORY_IDS as readonly string[]).includes(id)) throw new InputError("Cannot remove a built-in memory backend");
  if (ctx.memoryHub.activeKind === id) {
    await ctx.memoryHub.switchSystem("memory-forest");
    ctx.db.updateSettings({ memory: { activeSystem: "memory-forest" } });
  }
  ctx.memoryHub.unregisterCustomBackend(id);
  ctx.db.deleteMemoryBackend(id);
  return { deleted: true, active: ctx.memoryHub.activeKind, backends: await ctx.memoryHub.listBackends() };
}

async function switchMemory({ ctx, body }: RouteCall) {
  const kind = registeredMemoryKind(ctx, reqString(body, "kind"));
  const status = await ctx.memoryHub.switchSystem(kind);
  ctx.db.updateSettings({ memory: { activeSystem: kind } });
  return { active: kind, status };
}

async function connectMemory({ ctx, body }: RouteCall) {
  const kind = registeredMemoryKind(ctx, reqString(body, "kind"));
  const dirPath = reqString(body, "dirPath");
  await requireDirectory(dirPath);
  const status = await ctx.memoryHub.connectExisting(kind, dirPath);
  const manifest = ctx.db.getMemoryBackend(kind);
  if (manifest) ctx.db.saveMemoryBackend({ ...manifest, rootDir: status.rootDir });
  else ctx.db.setSetting(MEMORY_DIRS_KEY, { ...ctx.db.getSetting<Input>(MEMORY_DIRS_KEY), [kind]: dirPath });
  ctx.db.updateSettings({ memory: { activeSystem: kind } });
  return { active: kind, status };
}

function migrateMemory({ ctx, body }: RouteCall) {
  const from = registeredMemoryKind(ctx, reqString(body, "from"));
  const to = registeredMemoryKind(ctx, reqString(body, "to"));
  if (from === to) throw new InputError("Choose a different destination memory system.");
  return ctx.memoryHub.migrate(from, to, UI_ACTOR);
}

async function proposeMemory({ ctx, body }: RouteCall) {
  return {
    proposal: await ctx.memoryHub.proposeWrite({
      path: reqString(body, "path"),
      layer: reqEnum(body, "layer", MEMORY_LAYERS),
      content: reqString(body, "content"),
      mode: optEnum(body, "mode", WRITE_MODES),
      baseRevision: (await ctx.memoryHub.status()).currentRevision,
      authorModel: optString(body, "authorModel") || "user",
      provenance: "user_direct",
      evidenceRefs: [],
    }),
  };
}

async function commitMemory({ ctx, body }: RouteCall) {
  const id = reqString(body, "proposalId");
  const proposal = found((await ctx.memoryHub.listProposals()).find((item) => item.id === id), "Proposal");
  authorizeUserAction(ctx, "memory_commit_upper", proposal.path);
  return ctx.memoryHub.commitWrite(id, UI_ACTOR, "user_direct");
}

async function runJob({ ctx, params }: RouteCall) {
  const id = params[0]!;
  found(await ctx.scheduler.getJob(id), "Job");
  const run = await ctx.scheduler.runJobNow(id, ctx.memoryHub);
  return { run, job: await ctx.scheduler.getJob(id) };
}

async function toggleJob({ ctx, params, body }: RouteCall) {
  found(await ctx.scheduler.getJob(params[0]!), "Job");
  return { job: await ctx.scheduler.toggleJob(params[0]!, optBoolean(body, "enabled")) };
}

function testGate({ ctx, body }: RouteCall) {
  const request: ExecutionGateRequest = {
    action: reqEnum(body, "action", PROTECTED_ACTIONS),
    target: reqString(body, "target"),
    provenance: reqEnum(body, "provenance", PROVENANCE_TAGS),
    actor: "gate_test",
    approvalId: optString(body, "approvalId"),
    approvedTarget: optString(body, "approvedTarget"),
    approvedAction: optEnum(body, "approvedAction", PROTECTED_ACTIONS),
  };
  const decision = evaluateExecutionGate(request);
  ctx.db.recordAudit({ ...decision, actor: request.actor, summary: "Gate test. Nothing was executed." });
  return { decision };
}

function toggleReprise({ ctx, body }: RouteCall) {
  const enabled = optBoolean(body, "enabled");
  if (enabled === undefined) throw new InputError("enabled is required.");
  const status = enabled ? ctx.repriseCapture.enable() : ctx.repriseCapture.disable();
  ctx.db.updateSettings({ connections: { repriseCaptureEnabled: enabled } });
  return { status };
}

async function migrateReprise({ ctx, body }: RouteCall) {
  const sample = optString(body, "sampleJsonl");
  const migrate = (sourcePath: string) =>
    migrateRepriseExport({
      sourcePath,
      db: ctx.db,
      rules: ctx.db.getExclusionRules(),
      onMemoryIndex: async ({ title, content, appName, capturedAt }) => {
        const heading = title.replace(/\s+/g, " ");
        // Imported as pages, because committing a proposal would record OCR text as trusted.
        await ctx.memoryHub.importEntries([{
          path: `05-daily/reprise/${capturedAt.replace(/[:.]/g, "-")}.md`,
          layer: "daily",
          title: heading,
          content: `# ${heading}\n\nReprise capture (ocr)${appName ? ` from ${appName}` : ""}, ${capturedAt}\n\n${content}\n`,
          updatedAt: capturedAt,
        }], "reprise_migration");
      },
    });

  if (sample === undefined) {
    const sourcePath = reqString(body, "sourcePath");
    if (!path.isAbsolute(sourcePath)) throw new InputError("sourcePath must be an absolute path.");
    return { report: await migrate(sourcePath) };
  }
  const tempFile = path.join(ctx.workspaceDir, `.reprise-sample-${crypto.randomUUID()}.jsonl`);
  try {
    await writeFile(tempFile, sample, { flag: "wx", mode: 0o600 });
    return { report: { ...(await migrate(tempFile)), sourcePath: "sampleJsonl" } };
  } finally {
    await rm(tempFile, { force: true });
  }
}

// Share one application path for PATCH, PUT and reset. The gate itself remains structural.
async function applySettings(ctx: SolumContext, settings: SolumSettings, previous: SolumSettings) {
  const applied: string[] = [];
  if (settings.memory.activeSystem !== ctx.memoryHub.activeKind) {
    await ctx.memoryHub.setActiveSystem(settings.memory.activeSystem);
    applied.push("memory.activeSystem");
  }
  if (settings.connections.repriseCaptureEnabled !== ctx.repriseCapture.status().enabled) {
    if (settings.connections.repriseCaptureEnabled) ctx.repriseCapture.enable();
    else ctx.repriseCapture.disable();
    applied.push("connections.repriseCaptureEnabled");
  }
  if (settings.connections.captureIntervalSec !== ctx.repriseCapture.status().config.intervalSeconds) {
    ctx.repriseCapture.updateConfig({ intervalSeconds: settings.connections.captureIntervalSec });
    applied.push("connections.captureIntervalSec");
  }
  if (JSON.stringify(settings.privacy) !== JSON.stringify(previous.privacy)) applied.push("privacy");
  if (JSON.stringify(settings.memory.retrieval) !== JSON.stringify(previous.memory.retrieval)) applied.push("memory.retrieval");
  return { settings, applied };
}

// Settings and registry changes share a queue: a switch cannot race removal or reconnect.
const settingsQueues = new WeakMap<SolumContext, Promise<unknown>>();
function serializeContextMutation<T>(ctx: SolumContext, action: () => Promise<T>): Promise<T> {
  const work = (settingsQueues.get(ctx) ?? Promise.resolve()).catch(() => {}).then(action);
  settingsQueues.set(ctx, work);
  return work;
}
function updateSettings({ ctx, body }: RouteCall, reset = false) {
  const patch = reset ? undefined : validateSettingsPatch(body);
  const section = reset ? optEnum(body, "section", SETTINGS_SECTIONS) : undefined;
  if (reset && Object.keys(body).some(key => key !== "section")) throw new InputError("Unknown reset field.");
  return serializeContextMutation(ctx, async () => {
    if (patch?.memory?.activeSystem) registeredMemoryKind(ctx, patch.memory.activeSystem);
    const previous = ctx.db.getSettings();
    const settings = reset ? ctx.db.resetSettings(section) : ctx.db.updateSettings(patch!);
    try {
      const result = await applySettings(ctx, settings, previous);
      return reset ? { settings: result.settings } : result;
    } catch (error) {
      ctx.db.updateSettings(previous);
      await applySettings(ctx, previous, settings);
      throw error;
    }
  });
}

const ROUTES: Route[] = [
  route("GET", "/api/harness", ({ ctx }) => ctx.db.getSystemHarness()),
  ...["PUT", "PATCH"].map(method => route(method, "/api/harness", ({ ctx, body }) => {
    const patch = harnessFields(body);
    authorizeUserAction(ctx, "agent_service_call", "system_harness");
    const current = ctx.db.getSystemHarness();
    return ctx.db.saveSystemHarness({ globalContent: current.globalContent, overlays: current.overlays, ...patch });
  })),
  route("POST", "/api/harness/rollback", ({ ctx, body }) => {
    const version = harnessRollbackVersion(body);
    authorizeUserAction(ctx, "agent_service_call", "system_harness.rollback");
    return ctx.db.rollbackSystemHarness(version);
  }),
  route("POST", "/api/harness/preview", ({ ctx, body }) => {
    const fields = harnessFields(body, true), target = harnessTarget(body);
    return composeSystemHarness({ state: { ...ctx.db.getSystemHarness(), ...fields }, ...target });
  }),
  route("GET", "/health", ({ ctx }) => ({ ok: true, workspaceDir: ctx.workspaceDir, version: VERSION })),
  route("GET", "/api/bootstrap", bootstrap),
  route("GET", "/api/settings", ({ ctx }) => ({ settings: ctx.db.getSettings() })),
  route("PATCH", "/api/settings", call => updateSettings(call)),
  route("PUT", "/api/settings", call => updateSettings(call)),
  route("POST", "/api/settings/reset", call => updateSettings(call, true)),
  route("POST", "/api/security/ingest-check", ({ ctx, body }) => ({
    result: evaluateIngestFilter({
      kind: reqEnum(body, "kind", ["capture", "notification", "file", "message"] as const),
      appName: optString(body, "appName"), bundleId: optString(body, "bundleId"),
      title: optString(body, "title"), body: optString(body, "body"),
    }, ctx.db.getExclusionRules()),
  })),
  route("GET", "/api/records", ({ ctx, query }) => ({
    records: ctx.db.listRecords({
      type: optEnum(query, "type", RECORD_TYPES),
      status: optEnum(query, "status", RECORD_STATUSES),
      tag: optString(query, "tag"),
      search: optString(query, "q"),
    }),
  })),
  route("POST", "/api/records", createRecord),
  route("PATCH", "/api/records/:id", updateRecord),
  route("DELETE", "/api/records/:id", deleteRecord),
  route("POST", "/api/upload", upload),
  route("GET", "/api/dashboards", ({ ctx }) => listDashboards(ctx)),
  route("POST", "/api/dashboards", createDashboard),
  route("GET", "/api/usage", async ({ ctx }) => buildUsageDashboardSnapshot({ db: ctx.db, settings: ctx.db.getSettings(), providers: await ctx.detectModels() })),
  route("POST", "/api/models/route", async ({ ctx, body }) => {
    const message = reqString(body, "message");
    const requestedModelId = optString(body, "modelId");
    const record = optBoolean(body, "record");
    const settings = ctx.db.getSettings(), providers = await ctx.detectModels();
    const decision = selectModelRoute({ message, requestedModelId, settings, providers,
      usageSnapshot: buildUsageDashboardSnapshot({ db: ctx.db, settings, providers }) });
    if (record) ctx.db.recordRoutingDecision(decision);
    return decision;
  }),
  route("POST", "/api/usage/cooldown", async ({ ctx, body }) => {
    const providerId = reqString(body, "providerId");
    const clear = optBoolean(body, "clear"), durationSec = optCount(body, "durationSec") ?? 60;
    const reason = optString(body, "reason") ?? "Rate-limit cooldown";
    if (durationSec > 86400) throw new InputError("durationSec must be at most 86400.");
    if (!(await ctx.detectModels()).some(p => p.id === providerId && p.id !== "solum-local")) throw new InputError("Unknown CLI provider.");
    authorizeUserAction(ctx, "agent_service_call", "usage.cooldown");
    if (clear || durationSec === 0) ctx.db.clearProviderCooldown(providerId);
    else ctx.db.setProviderCooldown(providerId, new Date(Date.now() + durationSec * 1000).toISOString(), reason);
    return { cooldowns: ctx.db.listProviderCooldowns() };
  }),
  route("POST", "/api/chat", chat),
  route("GET", "/api/memory/backends", async ({ ctx }) => ({ active: ctx.memoryHub.activeKind, backends: await ctx.memoryHub.listBackends() })),
  route("POST", "/api/memory/backends", call => serializeContextMutation(call.ctx, () => registerMemoryBackend(call))),
  route("DELETE", "/api/memory/backends/:id", call => serializeContextMutation(call.ctx, () => removeMemoryBackend(call))),
  route("GET", "/api/memory/status", ({ ctx }) => memoryStatus(ctx)),
  route("GET", "/api/memory/search", async ({ ctx, query }) => {
    const saved = ctx.db.getSettings().memory.retrieval;
    const topK = retrievalLimit(query, "topK"), limit = retrievalLimit(query, "limit");
    const rerank = optEnum(query, "rerank", ["true", "false"]);
    const retrieval = { ...saved,
      mode: optEnum(query, "mode", RETRIEVAL_MODES) ?? saved.mode,
      topK: topK ?? limit ?? saved.topK,
      rerank: rerank === undefined ? saved.rerank : rerank === "true",
    };
    const hits = await ctx.memoryHub.searchWithRetrieval(optString(query, "q") ?? "", retrieval, {
      layer: optEnum(query, "layer", MEMORY_LAYERS),
    });
    return { hits, retrieval };
  }),
  route("GET", "/api/memory/read", ({ ctx, query }) =>
    ctx.memoryHub.read(reqString(query, "path"), optCount(query, "lineStart"), optCount(query, "lineEnd"))),
  route("GET", "/api/memory/timeline", async ({ ctx, query }) => ({
    entries: await ctx.memoryHub.timeline({
      since: optDate(query, "since"),
      until: optDate(query, "until"),
      subject: optString(query, "subject"),
      limit: optCount(query, "limit"),
    }),
  })),
  route("POST", "/api/memory/switch", call => serializeContextMutation(call.ctx, () => switchMemory(call))),
  route("POST", "/api/memory/connect", call => serializeContextMutation(call.ctx, () => connectMemory(call))),
  route("POST", "/api/memory/migrate", call => serializeContextMutation(call.ctx, () => migrateMemory(call))),
  route("POST", "/api/memory/propose", proposeMemory),
  route("POST", "/api/memory/commit", commitMemory),
  route("GET", "/api/scheduler", ({ ctx }) => schedulerStatus(ctx)),
  route("POST", "/api/scheduler/:id/toggle", toggleJob),
  route("POST", "/api/scheduler/:id/run", runJob),
  route("GET", "/api/security", ({ ctx }) => securityStatus(ctx)),
  route("PUT", "/api/security/exclusions", ({ ctx, body }) => ({
    exclusionRules: ctx.db.setExclusionRules((body.exclusionRules ?? body) as unknown as ExclusionRules),
  })),
  route("POST", "/api/security/test-gate", testGate),
  route("POST", "/api/reprise/toggle", toggleReprise),
  route("POST", "/api/reprise/migrate", migrateReprise),
];

function isLocalOrigin(origin: string): boolean {
  if (APP_ORIGINS.has(origin)) return true;
  if (!URL.canParse(origin)) return false;
  const { protocol, hostname } = new URL(origin);
  return /^https?:$/.test(protocol) && LOCAL_HOSTS.has(hostname);
}

function isLocalHost(host: string | undefined): boolean {
  const url = `http://${host}`;
  return host !== undefined && URL.canParse(url) && LOCAL_HOSTS.has(new URL(url).hostname);
}

async function readBody(req: http.IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    // Keep draining past the limit so the client can receive the 413.
    if (size <= MAX_BODY_BYTES) chunks.push(chunk);
    else chunks.length = 0;
  }
  if (size > MAX_BODY_BYTES) throw new HttpError(413, "Request body is too large.");
  return Buffer.concat(chunks).toString("utf8");
}

function errorStatus(error: unknown): number {
  if (error instanceof HttpError) return error.status;
  if (error instanceof InputError || error instanceof TypeError || error instanceof RangeError) return 400;
  if (!(error instanceof Error)) return 500;
  if ((error as NodeJS.ErrnoException).code === "ENOENT") return 404;
  if ("code" in error || error instanceof SyntaxError) return 500;
  // Core reports expected failures as plain errors, so the message is the only signal.
  if (error.message.startsWith("Denied:")) return 403;
  if (/^(Stale|Page changed|No pending|Job is)/.test(error.message)) return 409;
  return 400;
}

function send(res: http.ServerResponse, status: number, body?: unknown) {
  if (body === undefined) {
    res.writeHead(status).end();
    return;
  }
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(JSON.stringify(body));
}

async function handleMcp(req: http.IncomingMessage, res: http.ServerResponse, ctx: SolumContext) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    throw new HttpError(405, "Use POST for MCP requests.");
  }
  const text = await readBody(req);
  let rpcBody: unknown;
  try {
    rpcBody = JSON.parse(text);
  } catch {
    send(res, 400, mcpParseError());
    return;
  }
  const response = await handleMcpRequest(rpcBody, ctx, "http");
  send(res, response === undefined ? 202 : 200, response);
}

async function handle(req: http.IncomingMessage, res: http.ServerResponse, ctx: SolumContext) {
  // REST calls carry the user's authority, so other websites and rebound DNS names must not reach them.
  const { origin } = req.headers;
  if (!isLocalHost(req.headers.host) || (origin !== undefined && !isLocalOrigin(origin))) {
    throw new HttpError(403, "Only local clients may use this server.");
  }
  res.setHeader("Vary", "Origin");
  if (origin !== undefined) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, PATCH, PUT, DELETE, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type, Accept, Mcp-Protocol-Version, Mcp-Session-Id");
  }
  if (req.method === "OPTIONS") {
    send(res, 204);
    return;
  }

  const target = `http://127.0.0.1${req.url}`;
  if (!URL.canParse(target)) throw new HttpError(400, "Invalid request URL.");
  const url = new URL(target);
  if (url.pathname === "/mcp") {
    await handleMcp(req, res, ctx);
    return;
  }

  const matches = ROUTES.filter(({ pattern }) => pattern.test(url.pathname));
  if (!matches.length) throw new HttpError(404, "Route not found.");
  const match = matches.find(({ method }) => method === req.method);
  if (!match) {
    res.setHeader("Allow", matches.map(({ method }) => method).join(", "));
    throw new HttpError(405, "Method not allowed.");
  }

  let params: string[];
  try {
    params = match.pattern.exec(url.pathname)!.slice(1).map(decodeURIComponent);
  } catch {
    throw new HttpError(400, "Invalid request URL.");
  }
  let body: Input = {};
  if (req.method !== "GET") {
    const text = await readBody(req);
    let parsed: unknown = {};
    try {
      if (text.trim()) parsed = JSON.parse(text);
    } catch {
      throw new HttpError(400, "Request body is not valid JSON.");
    }
    body = asObject(parsed, "Request body");
  }
  // Empty parameters mean "no filter", as sent by cleared form fields.
  const query = Object.fromEntries([...url.searchParams].filter(([, value]) => value !== ""));
  send(res, 200, await match.handler({ ctx, params, query, body }));
}

export function createSolumServer(ctx: SolumContext): http.Server {
  const server = http.createServer((req, res) => {
    handle(req, res, ctx).catch((error: unknown) => {
      if (res.headersSent || req.destroyed && !req.complete) {
        res.destroy();
        return;
      }
      const status = errorStatus(error);
      if (status === 500) console.error(error);
      const missingFile = (error as NodeJS.ErrnoException)?.code === "ENOENT";
      const message = status === 500 ? "Internal error." : missingFile ? "Not found." : (error as Error).message;
      send(res, status, { error: message });
    });
  });
  // Port 0 is resolved only once the server is listening.
  server.on("listening", () => {
    const address = server.address();
    if (address && typeof address === "object") {
      ctx.port = address.port;
      ctx.mcpEndpointUrl = endpointUrl(address.port);
    }
  });
  return server;
}
