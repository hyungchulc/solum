import { createHash } from "node:crypto";
import { McpServers } from "../adapters/mcpServers.js";
import { Conversations } from "../db/conversations.js";
import type { OneDb } from "../db/oneDb.js";
import { defaultModelOf } from "../settings/settings.js";
import { asksOnlyHere, isOpen, resolveModels } from "../models/routing.js";
import { reasonOf, told, type SolumText } from "../texts.js";
import type { MemorySystemKind, ModelProviderInfo } from "../types.js";
import { memoryUnder, profileInUse, settingsUnder, type MemoryInUse } from "./profileInUse.js";
import { DEFAULT_PROFILE_ID, ProjectProfileStore, readProfile, type ProfileOverrides, type ProjectProfile, type ResolvedProfile } from "./projectProfiles.js";

/** What this computer has, for saying what of a profile works here. */
export interface ProfilePlace { models: ModelProviderInfo[]; memories: readonly MemorySystemKind[] }

/** What the chat has to know about a profile. The rules stay out, because they can be long. */
export interface ProfileShort {
  id: string;
  name: string;
  digest: string;
  defaultModel: string;
  /** The only models that it uses, by id. Missing when it leaves none out. */
  models?: string[];
  onDeviceOnly: boolean;
  webSearch: boolean;
  /** Null when its chats read none. */
  memory: MemoryInUse | null;
  hasRules: boolean;
  folders: string[];
}

export interface ProfileView extends ProjectProfile, Pick<ResolvedProfile, "values" | "sources"> {
  /** Stands for what is stored of this one, so that a change reaches only what the user has seen. */
  version: string;
  folders: string[];
  /** How many chats went under it last. */
  chats: number;
  /** What of it does not work here, or is not allowed by the settings. */
  problems: SolumText[];
}

const sha256 = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
export const profileVersion = ({ id, name, extends: parent, overrides }: ProjectProfile) => sha256([id, name, parent ?? null, overrides]);

export function shortProfiles(db: OneDb, models: ModelProviderInfo[]): ProfileShort[] {
  const store = new ProjectProfileStore(db), bindings = store.bindings();
  return store.list().map(({ id, name }) => {
    const inUse = profileInUse(db, id), { routingMode, defaultProvider } = settingsUnder(db, inUse).models, { allowedProviders, privacy, harness = {} } = inUse?.values ?? {};
    return {
      id, name, digest: inUse?.digest ?? "", defaultModel: defaultModelOf({ routingMode, defaultProvider }),
      ...(allowedProviders && { models: resolveModels(allowedProviders, models) }),
      onDeviceOnly: privacy?.onDeviceOnly === true, webSearch: privacy?.webSearch !== false, memory: memoryUnder(inUse?.values ?? {}),
      hasRules: Object.values(harness).some((text) => text.trim()), folders: bindings.filter(({ profileId }) => profileId === id).map(({ folder }) => folder),
    };
  });
}

export function profileViews(db: OneDb, place: ProfilePlace): ProfileView[] {
  const store = new ProjectProfileStore(db), bindings = store.bindings(), chats = new Conversations(db);
  return store.list().map((profile) => {
    const { values, sources } = store.resolve(profile.id);
    return {
      ...profile, values, sources, version: profileVersion(profile), chats: chats.countUnder(profile.id), problems: problemsOf(db, values, place),
      folders: bindings.filter(({ profileId }) => profileId === profile.id).map(({ folder }) => folder),
    };
  });
}

/** A profile only narrows what is allowed here. This says where it asks for more, or for what is not there. */
export function problemsOf(db: OneDb, values: ProfileOverrides, { models, memories }: ProfilePlace): SolumText[] {
  const { models: { routingMode, defaultProvider, taskOverrides = {} } = {}, allowedProviders = [], enabledMcpServers = [] } = values, found: SolumText[] = [];
  const name = (id: string) => models.find((model) => model.id === id)?.name ?? id;
  if (asksOnlyHere(db, models)) {
    const asks = routingMode && routingMode !== "manual" ? !values.privacy?.onDeviceOnly && routingMode : defaultProvider;
    if (asks && !isOpen(db, asks, models)) found.push({ key: "Settings, Models asks no service by itself now, so this profile does not either. Choose Auto or a service as the default there, pick a model for each message, or keep the profile on this computer." });
  } else if (defaultProvider && !isOpen(db, defaultProvider, models)) found.push({ key: "{model} is not among your models in Settings, Models, so a chat that goes by the default of this profile is not sent.", params: { model: name(defaultProvider) } });
  for (const id of new Set(resolveModels([...allowedProviders, ...Object.values(taskOverrides).filter((id) => !!id)], models))) {
    if (!asksOnlyHere(db, models) && !isOpen(db, id, models)) found.push({ key: "Auto does not ask {model} for this profile, because it is not among your models in Settings, Models.", params: { model: name(id) } });
  }
  const kind = memoryUnder(values)?.kind;
  if (kind && !memories.includes(kind)) found.push({ key: "The memory {memory} is not connected here, so a chat with this profile is not sent.", params: { memory: kind.replace("custom:", "") } });
  const servers = new McpServers(db).list(), gone = enabledMcpServers.filter((id) => !servers.some((server) => server.id === id)).length;
  if (gone) found.push({ key: "{count} MCP servers of this profile are not in Solum any more.", params: { count: gone } });
  for (const server of servers) if (!server.enabled && enabledMcpServers.includes(server.id)) found.push({ key: "The MCP server {server} is switched off under Connections, so this profile does not use it either.", params: { server: server.name } });
  return found;
}

/**
 * A file of a profile for another computer. MCP servers go by their names, without address, program or secret. A folder means
 * nothing elsewhere, so a memory that is limited to one is not read there until the user chooses again.
 */
export function profileToFile(db: OneDb, id: string): string {
  const servers = new McpServers(db).list();
  const nameOf = (id: string) => {
    const name = servers.find((server) => server.id === id)?.name;
    if (name !== undefined && servers.filter((server) => server.name === name).length > 1) throw told(TypeError, "Several MCP servers have the name {name}, so the file could not say which one is meant. Rename one under Connections first.", { name });
    return name;
  };
  return new ProjectProfileStore(db).exportProfile(id, ({ enabledMcpServers, mcpTools, memoryScope, memory, ...values }) => ({
    ...values,
    ...(enabledMcpServers && { enabledMcpServers: enabledMcpServers.flatMap((server) => nameOf(server) ?? []) }),
    ...(mcpTools && { mcpTools: Object.fromEntries(Object.entries(mcpTools).flatMap(([server, tools]) => { const name = nameOf(server); return name === undefined ? [] : [[name, tools]]; })) }),
    ...(memoryScope && memoryScope.kind !== "folder" && { memoryScope }),
    ...((memory || memoryScope?.kind === "folder") && { memory: { ...memory, ...(memoryScope?.kind === "folder" && { read: false }) } }),
  }));
}

export interface ProfileImport {
  name: string;
  overrides: ProfileOverrides;
  /** What was left out of the file, and what does not work here. */
  notes: SolumText[];
  /** Of exactly this. An import makes only what the user has seen. */
  digest: string;
}

/** What an import of this file would make here. It stores nothing, switches nothing on and adds no server. */
export function readProfileFile(db: OneDb, content: string, place: ProfilePlace): ProfileImport {
  let file: ReturnType<typeof readProfile>;
  try { file = readProfile(content); } catch (error) {
    throw told(TypeError, "This file is not a profile that Solum can read. {reason}", { reason: reasonOf(error as Error) });
  }
  const { enabledMcpServers, mcpTools, memoryScope, enabledSkills, privacy: { gateStrictness, flagSuspiciousDirectives, ...privacy } = {}, ...rest } = file.overrides;
  const notes: SolumText[] = [], servers = new McpServers(db).list();
  const idOf = new Map([...new Set([...enabledMcpServers ?? [], ...Object.keys(mcpTools ?? {})])].map((name) => {
    const same = servers.filter((server) => server.name === name);
    if (same.length === 1) return [name, same[0]!.id];
    notes.push(same.length ? { key: "Left out: several MCP servers here have the name {name}.", params: { name } } : { key: "Left out: there is no MCP server with the name {name} here.", params: { name } });
    return [name, undefined];
  }));
  const overrides: ProfileOverrides = {
    ...rest,
    ...(Object.keys(privacy).length && { privacy }),
    // Tools that are named for a server that is not here must not leave the servers open that are.
    ...((enabledMcpServers || mcpTools) && { enabledMcpServers: enabledMcpServers ? enabledMcpServers.flatMap((name) => idOf.get(name) ?? []) : servers.map(({ id }) => id) }),
    ...(mcpTools && { mcpTools: Object.fromEntries(Object.entries(mcpTools).flatMap(([name, tools]) => { const id = idOf.get(name); return id ? [[id, tools]] : []; })) }),
    ...(memoryScope && memoryScope.kind !== "folder" && { memoryScope }),
  };
  if (memoryScope?.kind === "folder") {
    overrides.memory = { ...overrides.memory, read: false };
    notes.push({ key: "Left out: the folder of its memory, which is one of another computer. Its chats read no memory until you choose what they may read." });
  }
  // Nothing goes by these in a profile, so they would only look as if they did something.
  if (enabledSkills) notes.push({ key: "Left out: Solum does not use skills in a profile yet." });
  if (gateStrictness !== undefined || flagSuspiciousDirectives !== undefined) notes.push({ key: "Left out: its settings for agents and for marking text, which count for the whole workspace." });
  notes.push(...problemsOf(db, overrides, place));
  return { name: file.name, overrides, notes, digest: sha256([file.name, overrides, notes]) };
}

/** The settings that something goes by. The app stores no other one, so that no switch looks as if it worked. */
export function assertUsed({ enabledSkills, privacy = {} }: ProfileOverrides): void {
  if (enabledSkills || privacy.gateStrictness !== undefined || privacy.flagSuspiciousDirectives !== undefined) throw new TypeError("A profile does not use enabledSkills, privacy.gateStrictness and privacy.flagSuspiciousDirectives yet.");
}

export const isDefaultProfile = (id: string) => id === DEFAULT_PROFILE_ID;
