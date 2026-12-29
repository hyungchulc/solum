import { createHash } from "node:crypto";
import path from "node:path";
import {
  assertExecutionAllowed, channelPermission, CONNECTED_DIRS_KEY, encryptionId, getDefaultChannelAdapters, getSettings, LOCAL_MODEL, McpServers, PermissionLog, PLUGIN_DIRS_KEY, SentLog, textOf, toolPermission, updateSettings,
  type ChannelId, type MemorySystemKind, type Permission, type PermissionActor, type PermissionList, type TakenBack,
} from "@solum/core";
import type { SolumContext } from "./app.js";
import { InputError, type Input } from "./validate.js";

const UI_ACTOR = "desktop_ui";
const MEMORY_NAMES: Record<string, string> = { "memory-forest": "Memory Forest", "llm-wiki": "LLM Wiki" };
type Found = Omit<Permission, "since" | "before" | "lastUsed"> & { /** Known without the record. */ since?: string; lastUsed?: string };

function tools({ db }: SolumContext): Found[] {
  return new McpServers(db).list().flatMap((server): Found[] => {
    const allowed = server.tools.filter(({ mode }) => mode !== "off");
    if (!server.enabled && !allowed.length) return [];
    return [{
      id: `mcp:${server.id}`, kind: "mcp-server", name: server.name, level: server.enabled ? "on" : "off", server: server.id, place: server.url ?? server.command?.join(" "),
      toolsOff: server.tools.length - allowed.length, ...(server.secrets.length && { secrets: server.secrets }), ...(!server.check.ok && { away: true }), tracked: true,
    }, ...allowed.map((tool): Found => ({
      id: toolPermission(server.id, tool.name), kind: "mcp-tool", name: `${server.name}: ${tool.name}`, level: tool.mode, server: server.id, tool: tool.name, digest: tool.digest,
      ...(tool.description && { description: tool.description }), readOnly: tool.readOnly, ...(tool.outside && { outside: tool.outside }), tracked: true,
    }))];
  });
}

function agents({ db, mcpEndpointUrl }: SolumContext): Found[] {
  const { connections, privacy } = getSettings(db);
  if (!connections.mcpServerEnabled) return [];
  return [
    { id: "agents", kind: "agents", name: "", level: "on", tracked: true },
    ...(privacy.gateStrictness === "strict" ? [] : [{ id: "agents-write", kind: "agents-write", name: "", level: "on", tracked: true } as const]),
    ...(connections.mcpHttpEnabled ? [{ id: "agents-http", kind: "agents-http", name: "", level: "on", place: mcpEndpointUrl, tracked: true } as const] : []),
  ];
}

function channels({ db, channels }: SolumContext): Found[] {
  return db.sqlite.prepare("SELECT channel, id, since FROM channel_connections WHERE enabled = 1 ORDER BY channel").all().map((row): Found => {
    const channel = row.channel as ChannelId, { chat, problem } = channels.status(channel);
    return {
      id: channelPermission(channel, row.id as string), kind: "channel", name: getDefaultChannelAdapters().find(({ id }) => id === channel)?.name ?? channel, level: "on",
      place: chat?.name, people: chat?.people, ...(problem && { away: true }), since: new Date(row.since as number).toISOString(), tracked: true,
    };
  });
}

/** With the folder, because another folder needs another yes. Not in plain, because the id goes into the record. */
const placeId = (kind: "folder" | "plugin", id: string, dir: string) => `${kind}:${id}:${createHash("sha256").update(dir).digest("hex").slice(0, 16)}`;
const dirs = ({ db }: SolumContext, key: string) => Object.entries(db.getSetting<Record<string, string>>(key) ?? {});

function memory(ctx: SolumContext): Found[] {
  const { memoryHub, forest } = ctx, { activeSystem } = getSettings(ctx.db).memory, info = forest.info();
  const place = (kind: MemorySystemKind, dir: string) => ({ place: dir, inUse: activeSystem === kind, ...(memoryHub.unavailableDir(kind) && { away: true as const }), tracked: false });
  return [
    ...dirs(ctx, CONNECTED_DIRS_KEY).map(([kind, dir]): Found => ({ id: placeId("folder", kind, dir), kind: "folder", name: MEMORY_NAMES[kind] ?? kind, level: "on", ...place(kind as MemorySystemKind, dir) })),
    ...dirs(ctx, PLUGIN_DIRS_KEY).map(([id, dir]): Found => ({ id: placeId("plugin", id, dir), kind: "plugin", name: id, level: "on", ...place(`custom:${id}`, dir) })),
    ...(info ? [{ id: "forest", kind: "forest", name: info.name, level: "on", place: info.dir, chats: info.conversations, ...(forest.problem && { away: true as const }), tracked: true } as const] : []),
  ];
}

function rest({ db }: SolumContext): Found[] {
  const { models, connections, advanced, scheduler } = getSettings(db), auto = models.routingMode === "auto";
  const asked = (auto ? [...new Set([...Object.values(models.taskOverrides), ...models.providerPriority])] : [models.defaultProvider]).filter((id) => id && id !== LOCAL_MODEL);
  // While the scheduler is paused, it does not run by itself. It does again after that.
  const job = db.sqlite.prepare("SELECT last_run_at FROM scheduler_jobs WHERE id = 'backup' AND enabled = 1").get();
  return [
    ...(asked.length ? [{ id: "models", kind: "models", name: "", level: "on", auto, models: asked, tracked: false } as const] : []),
    ...(connections.repriseCaptureEnabled ? [{ id: "capture", kind: "capture", name: "", level: "on", tracked: false } as const] : []),
    ...(job ? [{ id: "backup", kind: "backup", name: "", level: scheduler.enabled ? "on" : "off", place: advanced.backupDir, encrypted: !!encryptionId(db), tracked: true, ...(typeof job.last_run_at === "string" && { lastUsed: job.last_run_at }) } as const] : []),
  ];
}

/** Read from each feature at this moment. Starts nothing and asks nobody else. */
function current(ctx: SolumContext): Found[] {
  const all = [...tools(ctx), ...agents(ctx), ...channels(ctx), ...memory(ctx), ...rest(ctx)];
  // A server can list two tools with one name. They are allowed and taken back together.
  return [...new Map(all.map((item) => [item.id, item])).values()];
}

/** After something may have changed: what is another than before goes into the record. That failing takes nothing back from what was done. */
export function notePermissions(ctx: SolumContext, by: PermissionActor): void {
  try {
    new PermissionLog(ctx.db).note(current(ctx), by);
  } catch (error) {
    console.error(`The record of permissions could not be written: ${(error as Error).message}`);
  }
}

export function listPermissions(ctx: SolumContext): PermissionList {
  const log = new PermissionLog(ctx.db), found = current(ctx);
  // Such as when another program on the workspace has changed something. This also begins the record.
  log.note(found, "solum");
  const [searched] = new SentLog(ctx.db).list({ usedFor: "web_search", left: true }, { limit: 1 }).entries;
  const lastUse = ({ id, kind }: Found) => kind === "mcp-server" ? log.lastUse({ under: `${id}:` }) : kind === "agents-http" ? log.lastUse({ by: "mcp_http" }) : log.lastUse({ subject: id });
  return {
    recordedSince: log.began()!, ...(searched && { webSearchedAt: searched.at }),
    permissions: found.map((item) => {
      const noted = log.since(item.id, item.level), lastUsed = item.lastUsed ?? (item.tracked ? lastUse(item) : undefined);
      // What the feature knows itself goes further back than the record.
      return { ...item, ...(noted?.before && item.since ? {} : noted), ...(lastUsed && { lastUsed }) };
    }),
  };
}

async function leaveMemory(ctx: SolumContext, item: Found): Promise<void> {
  const { db, memoryHub, forest } = ctx, [, id] = item.id.split(":") as [string, string], plugin = item.kind === "plugin", key = plugin ? PLUGIN_DIRS_KEY : CONNECTED_DIRS_KEY;
  const gone = db.transaction(() => {
    const { [id]: dir, ...others } = Object.fromEntries(dirs(ctx, key));
    if (dir !== item.place) return false;
    db.setSetting(key, others);
    return true;
  });
  if (!gone) return;
  if (!plugin) {
    // Its chats went to the forest in this folder, as when another folder is connected.
    const agent = forest.info();
    if (id === "memory-forest" && agent && path.resolve(agent.dir) === path.resolve(item.place!)) forest.leave();
    // One that the user connects meanwhile is newer than this.
    await memoryHub.leaveFolder(id as MemorySystemKind, forest.begin());
    return;
  }
  const kind = `custom:${id}` as const;
  forest.begin();
  if (getSettings(db).memory.activeSystem === kind) updateSettings(db, { memory: { activeSystem: "memory-forest" } });
  if (memoryHub.activeKind === kind) await memoryHub.switchSystem("memory-forest");
  if (memoryHub.kinds.includes(kind)) memoryHub.removePlugin(kind);
}

/** The switch of each feature itself. It is off whatever else happens at the same time, and doing it twice is no error. */
const OFF: Record<Permission["kind"], (ctx: SolumContext, item: Found) => unknown> = {
  "mcp-server": ({ db }, { server }) => new McpServers(db).takeBack(server!),
  "mcp-tool": ({ db }, { server, tool }) => new McpServers(db).takeBack(server!, tool!),
  agents: ({ db }) => updateSettings(db, { connections: { mcpServerEnabled: false } }),
  "agents-http": ({ db }) => updateSettings(db, { connections: { mcpHttpEnabled: false } }),
  "agents-write": ({ db }) => updateSettings(db, { privacy: { gateStrictness: "strict" } }),
  channel: ({ channels }, { id }) => channels.setEnabled(id.split(":")[1] as ChannelId, false),
  folder: leaveMemory,
  plugin: leaveMemory,
  forest: ({ forest, memoryHub }) => {
    forest.leave();
    // What the app shows was read as its agent.
    if (!memoryHub.unavailableDir("memory-forest")) memoryHub.registerAdapter(memoryHub.getAdapter("memory-forest"));
  },
  models: ({ db }) => updateSettings(db, { models: { routingMode: "manual", defaultProvider: LOCAL_MODEL } }),
  capture: async (ctx) => { updateSettings(ctx.db, { connections: { repriseCaptureEnabled: false } }); await ctx.followSettings(); },
  backup: ({ scheduler }) => scheduler.switchOff("backup"),
};

/** Only the ones that the user has seen, so what was allowed meanwhile stays and shows up. One that is gone already is none to fail on. */
export async function takeBack(ctx: SolumContext, body: Input): Promise<TakenBack> {
  const { ids } = body;
  if (!Array.isArray(ids) || !ids.length || ids.length > 10_000 || !ids.every((id) => typeof id === "string")) throw new InputError("ids must be a list of the permissions to take back.");
  const wanted = new Set(ids), failed: TakenBack["failed"] = [];
  for (const item of current(ctx).filter(({ id }) => wanted.has(id))) {
    try {
      assertExecutionAllowed(
        { action: "settings_change", target: `take back ${item.kind}${item.name && ` ${item.name}`}`, provenance: "user_direct", actor: UI_ACTOR },
        (decision) => ctx.db.recordAudit({ ...decision, actor: UI_ACTOR }),
      );
      await OFF[item.kind](ctx, item);
    } catch (error) {
      const text = textOf(error);
      failed.push({ id: item.id, error: (error as Error).message, ...(text && { text }) });
    }
  }
  // Whatever two requests at the same time have left half done follows what is stored now.
  await ctx.followSettings();
  notePermissions(ctx, "user");
  return { failed, ...listPermissions(ctx) };
}
