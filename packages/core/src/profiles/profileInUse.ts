import { createHash } from "node:crypto";
import type { OneDb } from "../db/oneDb.js";
import { getSettings, mergeSettings } from "../settings/settings.js";
import type { MemorySystemKind, SolumSettings } from "../types.js";
import { told } from "../texts.js";
import { DEFAULT_PROFILE_ID, ProjectProfileStore, settingsPatchFor, type ProfileOverrides } from "./projectProfiles.js";

/** A project profile as one message uses it. A chat without one goes by the settings alone. */
export interface ProfileInUse {
  id: string;
  name: string;
  /** Stands for all that it sets. After any change, also of a profile that it is based on, it is another one. */
  digest: string;
  values: ProfileOverrides;
  /** Whether it is still there and the same. */
  live(): boolean;
  /** Called right before anything goes out. Throws when the profile is not the one that the user saw any more. */
  check(): void;
}

const digestOf = (id: string, values: ProfileOverrides) => createHash("sha256").update(JSON.stringify([id, values])).digest("hex");

/** Undefined when there is none with this id, or when it is the default and sets nothing. */
export function profileInUse(db: OneDb, id: string): ProfileInUse | undefined {
  const store = new ProjectProfileStore(db), read = () => {
    const profile = store.get(id);
    if (!profile) return undefined;
    const { values } = store.resolve(id);
    return { name: profile.name, values, digest: digestOf(id, values) };
  };
  const now = read();
  if (!now || (id === DEFAULT_PROFILE_ID && !Object.keys(now.values).length)) return undefined;
  const live = () => read()?.digest === now.digest;
  return { id, ...now, live, check() {
    if (!live()) throw told(Error, "Stale profile: \"{name}\" was changed or deleted meanwhile, so nothing more was sent. Look at it and try again.", { name: now.name });
  } };
}

/**
 * The settings as they count for a message with this profile. Whoever picks a model for a chat reads them here, so a later kind of
 * choice, such as roles of models, needs only its field in the profile. A profile never loosens a limit: the lower budget counts,
 * and words are kept only when both want that.
 */
export function settingsUnder(db: OneDb, profile?: ProfileInUse): SolumSettings {
  const settings = getSettings(db);
  if (!profile) return settings;
  const merged = mergeSettings(settings, settingsPatchFor(profile.values)), budgets = [settings.models.monthlyBudgetUsd, merged.models.monthlyBudgetUsd].filter((usd) => usd > 0);
  merged.models.monthlyBudgetUsd = budgets.length ? Math.min(...budgets) : 0;
  merged.privacy.keepSentText &&= settings.privacy.keepSentText;
  return merged;
}

/** Only takes tools away. Whether one is on at all, and whether it asks first, stays with the server. */
export function mayUseTool(profile: ProfileInUse | undefined, server: string, tool: string): boolean {
  if (!profile) return true;
  const { enabledMcpServers: servers, mcpTools: tools = {} } = profile.values;
  return (!servers || servers.includes(server)) && (!Object.hasOwn(tools, server) || tools[server]!.includes(tool));
}

export const staysHere = (profile?: ProfileInUse) => profile?.values.privacy?.onDeviceOnly === true;
export const mayBrowse = (profile?: ProfileInUse) => profile?.values.privacy?.webSearch !== false;

/** What a chat reads: the memory in use, another one, only a folder of it, or nothing. */
export interface MemoryInUse { kind?: MemorySystemKind; folder?: string; mode?: SolumSettings["memory"]["retrievalMode"] }

export function memoryUnder(values: ProfileOverrides): MemoryInUse | null {
  const { memory = {}, memoryScope: scope } = values;
  if (memory.read === false) return null;
  const kind = scope?.kind === "plugin" ? `custom:${scope.pluginId}` as const : memory.activeSystem;
  return { ...(kind && { kind }), ...(scope?.kind === "folder" && { folder: scope.folder }), ...(memory.retrievalMode && { mode: memory.retrievalMode }) };
}

/** Its chats have nothing to look for in the forest that takes all others: they read no memory, another one, or only a part. */
export function keptApart(profile?: ProfileInUse): boolean {
  const memory = profile ? memoryUnder(profile.values) : {};
  return !memory || !!memory.folder || (!!memory.kind && memory.kind !== "memory-forest");
}
