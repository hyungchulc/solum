import { createHash } from "node:crypto";
import path from "node:path";
import {
  appPluginPermission, assertExecutionAllowed, CALL_APPS, captureChoice, channelPermission, chooseCapture, chooseSpeechProgram, chooseMeetings, meetingChoice, CLI_NAMES, cliPermission, CliPermissionStore, listCliPresets, CONNECTED_DIRS_KEY, connectorService, devicePermission, encryptionId, getDefaultChannelAdapters, programOrder, getSettings, homePolicy, inboxPermission, LOCAL_MODEL, McpServers, PermissionStore, PLUGIN_DIRS_KEY, SentLog, speechProgramChoice, textOf, told, toolPermission, updateSettings, withoutSecrets,
  type ChannelId, type CliPermissionCli, type FeaturePermission, type McpServerInfo, type MemorySystemKind, type OneDb, type Permission, type PermissionActor, type PermissionList, type PermissionLogEntry, type TakenBack,
  forgetMem0Server, placeOfSource,
} from "@solum/core";
import type { SolumContext } from "./app.js";
import { revokeConnectionsOfInboxAgent } from "./connectionGrants.js";
import { InputError, type Input } from "./validate.js";
import { disconnected } from "./memoryConnection.js";

const UI_ACTOR = "desktop_ui";
const MEMORY_NAMES: Record<string, string> = { "memory-forest": "Memory Forest", "llm-wiki": "LLM Wiki" };
type Found = Omit<Permission, "since" | "before" | "lastUsed" | "revision"> & { /** Known without the record. */ since?: string; lastUsed?: string };

/** Everything that decides what a permission is, without what only says when it was made or used. */
const REVISION_SKIP = new Set(["revision", "since", "maySince", "before", "lastUsed", "tracked", "away"]);
function revisionOf(item: object): string {
  const stable = (value: unknown): unknown => Array.isArray(value) ? value.map(stable)
    : value && typeof value === "object" ? Object.fromEntries(Object.keys(value as object).sort().map((key) => [key, stable((value as Record<string, unknown>)[key])]))
    : value;
  const record = item as Record<string, unknown>;
  return createHash("sha256").update(JSON.stringify(Object.fromEntries(Object.keys(record).filter((key) => !REVISION_SKIP.has(key)).sort().map((key) => [key, stable(record[key])])))).digest("hex").slice(0, 32);
}
/** What was shown here, and what a take-back sends back so that a permission that has changed since is not taken back. */
type Shown = { id: string; revision: string };

/** Without what can hold a key: the end of an address, and an option of a program that is called like one. */
function placeOf({ url, command }: McpServerInfo): string | undefined {
  if (command) return withoutSecrets(command.join(" "));
  const { origin, pathname } = new URL(url!);
  return withoutSecrets(origin + pathname);
}

function tools({ db }: SolumContext): Found[] {
  return new McpServers(db).list().flatMap((server): Found[] => {
    const allowed = server.tools.filter(({ mode }) => mode !== "off");
    if (!server.enabled && !allowed.length) return [];
    return [{
      id: `mcp:${server.id}`, kind: "mcp-server", name: server.name, level: server.enabled ? "on" : "off", server: server.id, place: placeOf(server),
      toolsOff: server.tools.length - allowed.length, ...(server.secrets.length && { secrets: server.secrets }), ...(!server.check.ok && { away: true }), tracked: true,
    }, ...allowed.map((tool): Found => ({
      id: toolPermission(server.id, tool.name), kind: "mcp-tool", name: `${server.name}: ${tool.name}`, level: tool.mode, server: server.id, tool: tool.name, digest: tool.digest,
      ...(tool.description && { description: tool.description }), readOnly: tool.readOnly, ...(tool.outside && { outside: tool.outside }), ...(tool.reach ? { reach: tool.reach } : tool.targets?.length && { exact: tool.targets.length }), tracked: true,
    }))];
  });
}

function agents({ db, mcpEndpointUrl, localAgents }: SolumContext): Found[] {
  const { connections, privacy } = getSettings(db);
  const on = connections.mcpServerEnabled, known = localAgents.list().map(({ id, name, createdAt, lastSeenAt }): Found => ({ id: LOCAL_AGENT + id, kind: "local-agent", name, level: on ? "on" : "off", since: createdAt, ...(lastSeenAt && { lastUsed: lastSeenAt }), tracked: true }));
  // Its key counts again when agents are switched on, so it is still on the list.
  if (!on) return known;
  return [
    ...known,
    { id: "agents", kind: "agents", name: "", level: "on", tracked: true },
    ...(privacy.gateStrictness === "strict" ? [] : [{ id: "agents-write", kind: "agents-write", name: "", level: "ask", tracked: true } as const]),
    ...(connections.mcpHttpEnabled ? [{ id: "agents-http", kind: "agents-http", name: "", level: "on", place: mcpEndpointUrl, tracked: true } as const] : []),
  ];
}

const LOCAL_AGENT = "local-agent:";

/** The token of an agent stays good while the inbox is closed, so it is still on the list then. */
function inbox({ db, inbox, inboxServer }: SolumContext): Found[] {
  const { enabled, port, url, problem, agentsOff } = inboxServer.status(), agents = inbox.agents(), level = enabled && !agentsOff ? "on" : "off";
  const lastUsed = agents.map(({ lastSeenAt }) => lastSeenAt ?? "").sort().at(-1);
  return [
    ...(enabled ? [{ id: "inbox", kind: "inbox", name: "", level, place: url || `http://127.0.0.1:${port}`, ...(problem && { away: true as const }), tracked: true, ...(lastUsed && { lastUsed }) } as const] : []),
    ...agents.filter(({ token }) => token === "active").map(({ id, name, tokenMadeAt, lastSeenAt }): Found => ({ id: inboxPermission(id), kind: "inbox-agent", name, level, since: tokenMadeAt, ...(lastSeenAt && { lastUsed: lastSeenAt }), tracked: true })),
  ];
}

/** A paired device stays on the list while the door is closed, because it can come in again with it. */
function devices({ devices, deviceServer }: SolumContext): Found[] {
  const { enabled, port, address, problem, home } = deviceServer.status(), all = devices.list(), level = enabled ? "on" : "off", lastUsed = all.map(({ lastSeenAt }) => lastSeenAt ?? "").sort().at(-1);
  return [
    ...(enabled ? [{ id: "devices", kind: "devices", name: "", level, place: address || `http://127.0.0.1:${port}`, ...(problem && { away: true as const }), tracked: true, ...(lastUsed && { lastUsed }) } as const] : []),
    // On a line of its own, because everybody in the network can knock there. While it is closed in another network, it is still allowed.
    ...(home ? [{ id: "devices-home", kind: "devices-home", name: "", level: "on", ...(home.open && { place: home.at.join(", ") }), tracked: false } as const] : []),
    ...all.map(({ id, name, may, since, pairedAt, lastSeenAt }): Found => ({ id: devicePermission(id), kind: "device", name, level, may, maySince: since, since: pairedAt, ...(lastSeenAt && { lastUsed: lastSeenAt }), tracked: true })),
  ];
}

function channels({ db, channels }: SolumContext): Found[] {
  return db.sqlite.prepare("SELECT channel, id, since FROM channel_connections WHERE enabled = 1 ORDER BY channel, rowid").all().map((row): Found => {
    const channel = row.channel as ChannelId, chat = channels.status(channel).chats?.find(({ id }) => id === row.id);
    return {
      id: channelPermission(channel, row.id as string), kind: "channel", name: getDefaultChannelAdapters().find(({ id }) => id === channel)?.name ?? channel, level: "on",
      place: chat?.name, people: chat?.people, ...(chat?.problem && { away: true }), since: new Date(row.since as number).toISOString(), tracked: true,
    };
  });
}

/** With the folder, because another folder needs another yes. Not in plain, because the id goes into the record. */
const placeId = (kind: "folder" | "plugin", id: string, dir: string) => `${kind}:${id}:${createHash("sha256").update(dir).digest("hex").slice(0, 16)}`;
const dirs = ({ db }: SolumContext, key: string) => Object.entries(db.getSetting<Record<string, string>>(key) ?? {});

function memory(ctx: SolumContext): Found[] {
  const { memoryHub, forest } = ctx, { activeSystem } = getSettings(ctx.db).memory, info = forest.registration();
  const place = (kind: MemorySystemKind, dir: string) => ({ place: placeOfSource(dir), inUse: !disconnected(ctx.db) && activeSystem === kind, ...(memoryHub.unavailableDir(kind) && { away: true as const }), tracked: false });
  return [
    ...dirs(ctx, CONNECTED_DIRS_KEY).map(([kind, dir]): Found => ({ id: placeId("folder", kind, dir), kind: "folder", name: MEMORY_NAMES[kind] ?? kind, level: "on", ...place(kind as MemorySystemKind, dir) })),
    ...dirs(ctx, PLUGIN_DIRS_KEY).map(([id, dir]): Found => ({ id: placeId("plugin", id, dir), kind: "plugin", name: id, level: "on", ...place(`custom:${id}`, dir) })),
    ...(info ? [{ id: "forest", kind: "forest", name: info.name, level: "on", place: info.dir, chats: info.conversations, ...(forest.problem && { away: true as const }), tracked: true } as const] : []),
  ];
}

/** One whose files have changed is off until the user has looked at it again. */
function appPlugins({ appPlugins }: SolumContext): Found[] {
  return appPlugins.known().filter(({ enabled }) => enabled).map(({ id, name, dir, gaps }): Found => ({ id: appPluginPermission(id), kind: "app-plugin", name, level: "on", place: dir, ...(gaps.length && { gaps }), tracked: true }));
}

/** What each program may do when a message in the chat starts it. In Manual it may do nothing, so that is not on the list. */
function programs({ db }: SolumContext): Found[] {
  return listCliPresets(db).filter(({ preset }) => preset !== "manual").map(({ cli, preset, updatedAt }): Found => ({
    id: cliPermission(cli), kind: "cli", name: CLI_NAMES[cli], level: preset === "bypass" ? "free" : "on", ...(updatedAt && { since: updatedAt }), tracked: true,
  }));
}

const CALL_SOUND = "meetings:others";
function rest({ db, scheduler: jobs, sync }: SolumContext): Found[] {
  const { models, advanced, scheduler, privacy } = getSettings(db), auto = models.routingMode === "quota";
  // Everyone that can be asked as soon as it is connected, because what is connected can change at any time.
  const asked = (auto ? [...new Set([...Object.values(models.taskOverrides), ...programOrder(models)])] : [models.defaultProvider]).filter((id) => id && id !== LOCAL_MODEL);
  // While the scheduler is paused, it does not run by itself. It does again after that.
  const backups = jobs.backupsByThemselves();
  const { on, dir, since, lastAt, problem } = sync.status(), capture = captureChoice(db), speech = speechProgramChoice(db), calls = meetingChoice(db), home = homePolicy(db), web = home.web && !home.localOnly && !(privacy.privateMode && privacy.privateLocalOnly);
  return [
    ...(asked.length ? [{ id: "models", kind: "models", name: "", level: "on", auto, models: asked, tracked: false } as const] : []),
    ...(web ? [{ id: "web", kind: "web", name: "", level: "on", tracked: true } as const] : []),
    ...(capture.on ? [{ id: "capture", kind: "capture", name: "", level: "on", tracked: false, since: capture.since } as const] : []),
    ...(speech ? [{ id: "speech-program", kind: "speech-program", name: "whisper.cpp", level: "on", place: speech.path, digest: speech.digest, since: speech.since, tracked: false } as const] : []),
    // With the names of the apps whose calls are recorded without asking.
    ...(calls.notice ? [{ id: "meetings:notice", kind: "meetings", name: CALL_APPS.filter(({ id }) => calls.own.includes(id)).map(({ name }) => name).join(", "), level: calls.own.length ? "free" : "on", tracked: false } as const] : []),
    ...(calls.others ? [{ id: CALL_SOUND, kind: "meetings", name: "", level: "on", tracked: false } as const] : []),
    ...(backups.on ? [{ id: "backup", kind: "backup", name: "", level: scheduler.enabled ? "on" : "off", place: advanced.backupDir, encrypted: !!encryptionId(db), tracked: true, ...(backups.lastRunAt && { lastUsed: backups.lastRunAt }) } as const] : []),
    ...(on ? [{ id: "sync", kind: "sync", name: "", level: "on", place: dir, encrypted: true, tracked: true, ...(problem && { away: true as const }), ...(since && { since }), ...(lastAt && { lastUsed: lastAt }) } as const] : []),
  ];
}

/** Rules of the store, for whoever has no switch of a feature. The store knows itself since when, and writes its own log. */
function rules({ db }: SolumContext): Found[] {
  const servers = new Map(new McpServers(db).list().map(({ id, name }) => [id, name]));
  return new PermissionStore(db).list().map(({ id, subject, capability, scope, mode, createdAt, lastUsedAt }): Found => ({
    id: `rule:${id}`, kind: "rule", name: (subject.kind === "mcp_server" && servers.get(subject.id)) || subject.id, level: mode, subject: subject.kind, capability, place: withoutSecrets(scope), since: createdAt, ...(lastUsedAt && { lastUsed: lastUsedAt }), tracked: mode === "always",
  }));
}

const isFeature = (item: Found): item is Found & FeaturePermission => item.kind !== "rule";

/** Read from each feature at this moment. Starts nothing and asks nobody else. */
function current(ctx: SolumContext): Found[] {
  const all = [...tools(ctx), ...agents(ctx), ...inbox(ctx), ...devices(ctx), ...channels(ctx), ...memory(ctx), ...appPlugins(ctx), ...programs(ctx), ...rest(ctx), ...rules(ctx)];
  // A server can list two tools with one name. They are allowed and taken back together.
  return [...new Map(all.map((item) => [item.id, item])).values()];
}

/** After something may have changed: what is another than before goes into the log. That failing takes nothing back from what was done. */
export function notePermissions(ctx: SolumContext, by: PermissionActor): void {
  try {
    new PermissionStore(ctx.db).follow(current(ctx).filter(isFeature), by);
  } catch (error) {
    console.error(`The log of permissions could not be written: ${(error as Error).message}`);
  }
}

export function listPermissions(ctx: SolumContext): PermissionList {
  const log = new PermissionStore(ctx.db), found = current(ctx);
  // Such as when another program on the workspace has changed something. This also begins the record.
  log.follow(found.filter(isFeature), "solum");
  const known = log.noted(), began = log.began()!;
  const [searched] = new SentLog(ctx.db).list({ usedFor: "web_search", left: true }, { limit: 1 }).entries;
  const lastUse = ({ id, kind }: Found) => kind === "web" ? searched?.at : kind === "mcp-server" ? log.lastUse({ under: `${id}:` }) : kind === "agents-http" ? log.lastUse({ by: "mcp_http" }) : log.lastUse({ id });
  return {
    recordedSince: began, ...(searched && { webSearchedAt: searched.at }),
    permissions: found.map((item) => {
      const lastUsed = item.lastUsed ?? (item.tracked && item.kind !== "rule" ? lastUse(item) : undefined), noted = known.get(item.id);
      // What the feature knows itself goes further back than the log. What the log has found later than it began was so at an unknown time.
      const since = noted?.level === item.level && !(noted.before && (item.since || noted.at !== began)) && { since: noted.at, ...(noted.before && { before: true as const }) };
      const permission = { ...item, ...since, ...(lastUsed && { lastUsed }) };
      return { ...permission, revision: revisionOf(permission) };
    }),
  };
}

/** With the name of a server that is still there, and of the service of a connection, because an id says nothing to anybody. */
export function permissionLog({ db }: SolumContext, page: { before?: number; limit?: number }): { entries: PermissionLogEntry[]; next?: number } {
  const { entries, ...rest } = new PermissionStore(db).history(page), servers = new Map(new McpServers(db).list().map(({ id, name }) => [`mcp_server:${id}`, name]));
  return { entries: entries.map((entry) => {
    if (entry.capability !== "change_solum") return { ...entry, name: servers.get(entry.subject) ?? entry.name };
    const [kind, connector, service] = entry.target?.split(":") ?? [];
    return { ...entry, name: entry.name.replace(/^(?:mcp_\w+|inbox):/, ""), ...(kind === "connection" && service && { target: `connection:${connectorService(connector!, service)?.name ?? service}` }) };
  }), ...rest };
}

/** Takes back the yes that Home may search this memory plugin. */
export function noLongerInHome(db: OneDb, id: string): void {
  if (getSettings(db).memory.homePlugin === `custom:${id}`) updateSettings(db, { memory: { homePlugin: "" } });
}

async function leaveMemory(ctx: SolumContext, item: Found): Promise<void> {
  const { db, memoryHub, forest } = ctx, [, id] = item.id.split(":") as [string, string], plugin = item.kind === "plugin";
  const key = plugin ? PLUGIN_DIRS_KEY : CONNECTED_DIRS_KEY;
  // The same setting names that the rest of solumd writes.
  const MEMORY_DIRS_KEY = CONNECTED_DIRS_KEY, MEMORY_PLUGINS_KEY = PLUGIN_DIRS_KEY;
  const gone = db.transaction(() => {
    const { [id]: dir, ...others } = Object.fromEntries(dirs(ctx, key));
    if (dir === undefined || placeOfSource(dir) !== item.place || placeId(plugin ? "plugin" : "folder", id, dir) !== item.id) return false;
    if (plugin) db.setSetting(MEMORY_PLUGINS_KEY, others);
    else db.setSetting(MEMORY_DIRS_KEY, others);
    if (getSettings(db).memory.activeSystem === (plugin ? `custom:${id}` : id)) {
      db.setSetting("memory.disconnected", true);
      if (plugin) updateSettings(db, { memory: { activeSystem: "memory-forest" } });
    }
    return dir;
  });
  if (!gone) return;
  if (!plugin) {
    // Its chats went to the forest in this folder, as when another folder is connected.
    const agent = forest.registration();
    if (id === "memory-forest" && agent && path.resolve(agent.dir) === path.resolve(item.place!)) forest.leave();
    if (memoryHub.activeKind === id) {
      forest.begin();
      await memoryHub.markUnavailable(id as MemorySystemKind, path.join(db.workspaceDir, id));
    }
    return;
  }
  const kind = `custom:${id}` as const;
  noLongerInHome(db, id);
  forest.begin();
  if (memoryHub.activeKind === kind) await memoryHub.markUnavailable("memory-forest", path.join(db.workspaceDir, "memory-forest"));
  if (memoryHub.kinds.includes(kind)) memoryHub.removePlugin(kind);
  await forgetMem0Server(db.workspaceDir, gone);
}

/** The switch of each feature itself. It is off whatever else happens at the same time, and doing it twice is no error. */
const OFF: Record<Permission["kind"], (ctx: SolumContext, item: Found) => unknown> = {
  "mcp-server": ({ db }, { server }) => new McpServers(db).takeBack(server!),
  "mcp-tool": ({ db }, { server, tool }) => new McpServers(db).takeBack(server!, tool!),
  agents: ({ db }) => updateSettings(db, { connections: { mcpServerEnabled: false } }),
  "agents-http": ({ db }) => updateSettings(db, { connections: { mcpHttpEnabled: false } }),
  "agents-write": ({ db }) => updateSettings(db, { privacy: { gateStrictness: "strict" } }),
  "local-agent": ({ localAgents }, { id }) => localAgents.remove(id.slice(LOCAL_AGENT.length)),
  inbox: ({ inboxServer }) => inboxServer.change({ enabled: false }),
  "inbox-agent": (ctx, { id, name }) => {
    const agentId = id.slice("inbox-agent:".length);
    ctx.inbox.revoke(agentId);
    // A token that was taken back ends every connection grant it held too (#521).
    revokeConnectionsOfInboxAgent(ctx, agentId, name, "permission_taken_back");
  },
  devices: ({ deviceServer }) => deviceServer.change({ enabled: false }),
  "devices-home": ({ deviceServer }) => deviceServer.homeOff(),
  device: ({ deviceServer }, { id }) => deviceServer.end(id.slice("device:".length)),
  channel: ({ channels }, { id }) => { const [, channel, chat] = id.split(":"); return channels.setEnabled(channel as ChannelId, false, chat); },
  folder: leaveMemory,
  plugin: leaveMemory,
  "app-plugin": ({ appPlugins }, { id }) => appPlugins.setEnabled(id.slice("app-plugin:".length), false),
  forest: ({ forest, memoryHub }) => {
    forest.leave();
    // What the app shows was read as its agent.
    if (memoryHub.activeKind === "memory-forest" && !memoryHub.unavailableDir()) memoryHub.renewInstance();
  },
  cli: ({ db }, { id }) => new CliPermissionStore(db).setPreset(id.slice("cli:".length) as CliPermissionCli, "manual"),
  models: ({ db }) => updateSettings(db, { models: { routingMode: "manual", defaultProvider: LOCAL_MODEL } }),
  web: ({ db }) => updateSettings(db, { privacy: { homeWebSearch: false } }),
  capture: async (ctx) => { chooseCapture(ctx.db, false); await ctx.followSettings(); },
  // What runs with it asks for the yes all the time, and ends.
  "speech-program": ({ db }) => chooseSpeechProgram(db),
  meetings: async (ctx, { id }) => { chooseMeetings(ctx.db, id === CALL_SOUND ? { others: false } : { notice: false }); await ctx.followSettings(); },
  backup: ({ scheduler }) => scheduler.stopBackups(),
  sync: ({ sync }) => sync.stop({ remove: false }),
  rule: ({ db }, { id }) => new PermissionStore(db).revoke(id.slice("rule:".length), "user"),
};

/** Only the ones that the user has seen, with the revision that was shown. One that has changed since is not taken back. */
export async function takeBack(ctx: SolumContext, body: Input): Promise<TakenBack> {
  const raw = body.items;
  if (!Array.isArray(raw) || !raw.length || raw.length > 10_000
    || !raw.every((item) => !!item && typeof item === "object" && typeof (item as Shown).id === "string" && !!(item as Shown).id && typeof (item as Shown).revision === "string" && !!(item as Shown).revision)) {
    throw new InputError("items must be a list of the permissions to take back, each with its id and revision.");
  }
  const seen = new Set<string>(), shown = (raw as Shown[]).filter(({ id }) => !seen.has(id) && !!seen.add(id));
  const wanted = new Set(shown.map(({ id }) => id)), failed: TakenBack["failed"] = [];
  const fail = (id: string, error: unknown) => { const text = textOf(error); failed.push({ id, error: (error as Error).message, ...(text && { text }) }); };
  const refresh = () => new Map(current(ctx).map((item) => [item.id, item]));
  let now = refresh();
  for (const { id, revision } of shown) {
    const item = now.get(id);
    if (!item) continue;
    // What another window changed meanwhile was not part of what the user saw, so it stays and is named.
    if (revisionOf(item) !== revision) { fail(id, told(Error, "It has changed since you saw it, so it was not taken back. Look at it again.")); continue; }
    try {
      assertExecutionAllowed(
        { action: "settings_change", target: `take back ${item.kind}${item.name && ` ${item.name}`}`, provenance: "user_direct", actor: UI_ACTOR },
        (decision) => ctx.db.recordAudit({ ...decision, actor: UI_ACTOR }),
      );
      const waits = OFF[item.kind](ctx, item);
      if (!(waits instanceof Promise)) continue;
      // Another window can have connected another chat or folder in the meantime, which is not the one that was shown.
      await waits.finally(() => { now = refresh(); });
    } catch (error) {
      fail(id, error);
    }
  }
  // Whatever two requests at the same time have left half done follows what is stored now. What was taken back is taken back either way.
  await ctx.followSettings().catch((error: Error) => console.error(error));
  notePermissions(ctx, "user");
  const list = listPermissions(ctx);
  for (const { id } of list.permissions) if (wanted.has(id) && !failed.some((item) => item.id === id)) fail(id, told(Error, "It is still allowed, or was allowed again at the same moment. Look at it again."));
  return { failed, ...list };
}
