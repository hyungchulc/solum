import { statSync } from "node:fs";
import path from "node:path";
import {
  API_VENDOR_IDS, APPLE_MODEL, apiChoice, ApiKeys, buildPrivacySummary, encryptionId, getSettings, homeLooks, McpServers, ollamaPlace, programIn, UsageLog, WORKSPACE_DATABASE_FILES, workspaceFilesystem,
  type ModelProviderInfo, type PrivacySummary, type PrivacySummaryInput, type WorkspaceFilesystem,
} from "@solum/core";
import type { SolumContext } from "./app.js";

const DAY_MS = 86_400_000;

/**
 * Whether what is written there stays on this computer. A disk that can be unplugged or that is shared is as local for the system as
 * the one that it starts from, so only a folder on the same disk as the workspace counts, and only when that one is here itself.
 */
export function backupPlace(folder: string, workspaceDir: string, classify: (path: string) => WorkspaceFilesystem = workspaceFilesystem): "this-computer" | "elsewhere" | "unknown" {
  const { kind } = classify(folder);
  if (kind === "network" || kind === "synced") return "elsewhere";
  try {
    return kind === "local" && classify(workspaceDir).kind === "local" && statSync(folder).dev === statSync(workspaceDir).dev ? "this-computer" : "unknown";
  } catch {
    return "unknown";
  }
}

function databaseBytes(workspaceDir: string): number {
  return WORKSPACE_DATABASE_FILES.reduce((sum, name) => sum + (statSync(path.join(workspaceDir, name), { throwIfNoEntry: false })?.size ?? 0), 0);
}

function counts({ db: { sqlite } }: SolumContext): Omit<PrivacySummaryInput["counts"], "memoryPages"> {
  const count = (rows: string) => Number(sqlite.prepare(`SELECT COUNT(*) AS n FROM ${rows}`).get()!.n);
  return {
    records: count("records"), chats: count("conversations"), chatMessages: count("conversation_turns"), captures: count("moments"),
    meetings: count("records WHERE type = 'event' AND json_extract(properties, '$.kind') = 'meeting'"), attachments: count("attachments"), trash: count("trash"),
  };
}

/** The summary of how things are at this moment. `memoryPages` is left out when the memory in use does not say how many it has. */
export function privacyOverview(ctx: SolumContext, { version, models, memoryPages, now = new Date() }: {
  version: string; models: readonly ModelProviderInfo[]; memoryPages?: number; now?: Date;
}): PrivacySummary {
  const { db, workspaceDir, inboxServer } = ctx, settings = getSettings(db), { backupDir } = settings.advanced;
  const lately = new UsageLog(db).totals(new Date(now.getTime() - 30 * DAY_MS), now), usedOf = (is: (model: string) => boolean) => lately.reduce((sum, { model, calls }) => is(model) ? sum + calls : sum, 0);
  // Each account and each model of a program goes to the same company.
  const clis = models.filter(({ kind }) => kind === "cli"), programs = [...new Set(clis.map(({ id }) => programIn(id)))].map((id) => ({
    id, available: clis.some((model) => model.available && programIn(model.id) === id), usedLast30Days: usedOf((model) => programIn(model) === id),
  }));
  const servers = new McpServers(db).list().filter(({ enabled }) => enabled), tools = servers.flatMap((server) => server.tools);
  const door = inboxServer.status();
  const keys = new ApiKeys(db).list();
  const withKeys = API_VENDOR_IDS.map((vendor) => ({
    id: vendor, available: keys.some((key) => key.vendor === vendor && key.ready && key.chosen.length > 0), usedLast30Days: usedOf((model) => apiChoice(model)?.vendor === vendor),
  }));
  return buildPrivacySummary({
    appVersion: version, generatedAt: now.toISOString(), settings,
    // Nothing encrypts the database yet. Who can read the file is only known where the system has such rights.
    database: { bytes: databaseBytes(workspaceDir), encrypted: false, filePermissionsPrivate: db.rights === "private" },
    counts: { ...counts(ctx), memoryPages },
    backups: { encrypted: encryptionId(db) !== null, folder: backupDir ? backupPlace(backupDir, workspaceDir) : "unknown" },
    models: { providers: [...programs, ...withKeys], ollama: ollamaPlace(models), apple: models.some(({ id, available }) => id === APPLE_MODEL && available) },
    mcp: { servers: {
      enabled: servers.length, programs: servers.filter(({ command }) => command).length, remoteAddresses: servers.filter(({ url }) => url).length,
      toolsAsk: tools.filter(({ mode }) => mode === "ask").length, toolsFree: tools.filter(({ mode }) => mode === "free").length,
    } },
    // While the agents are switched off in the settings, each request to the inbox is refused.
    sync: { on: ctx.sync.status().on },
    inbox: { open: door.enabled && !door.agentsOff },
    homeLooks: homeLooks(db).size,
    messengers: db.sqlite.prepare("SELECT DISTINCT channel FROM channel_connections WHERE enabled = 1").all().map(({ channel }) => ({ id: String(channel), enabled: true })),
  });
}
