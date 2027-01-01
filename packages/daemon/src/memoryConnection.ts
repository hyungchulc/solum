import { createHash } from "node:crypto";
import { stat } from "node:fs/promises";
import path from "node:path";
import { CONNECTED_DIRS_KEY, PLUGIN_DIRS_KEY, MARKDOWN, getSettings, isPluginKind, isSafeMode, MemoryHub, superseded, updateSettings,
  type ForestAgent, type MemoryAdapterStatus, type MemorySystemKind, type OneDb } from "@solum/core";
import type { SolumContext } from "./app.js";
import { HttpError } from "./refuse.js";
import { optString, type Input } from "./validate.js";

export const storedPlugins = (db: OneDb) => db.getSetting<Record<string, string>>(PLUGIN_DIRS_KEY) ?? {};
const folders = (db: OneDb) => db.getSetting<Partial<Record<MemorySystemKind, string>>>(CONNECTED_DIRS_KEY) ?? {};
const DETACHED = "memory.disconnected";
export const chosen = (db: OneDb) => db.getSetting(DETACHED) !== true && db.getSetting("memory.activeSystem") !== null;
export const disconnected = (db: OneDb) => db.getSetting(DETACHED) === true || (db.getSetting("general.onboardingCompleted") === true && !chosen(db));

/** Upgrades can have a saved connection but no record of having seen the picker. */
export function rememberChoice(db: OneDb) {
  if (db.getSetting(DETACHED) === true) return;
  const active = getSettings(db).memory.activeSystem;
  // Older Setup only stored the offered flag when the local default was accepted.
  if (!chosen(db) && !folders(db)[active] && !getSettings(db).general.memoryChoiceOffered) return;
  if (getSettings(db).general.memoryChoiceOffered && db.getSetting("memory.activeSystem") === active) return;
  updateSettings(db, { memory: { activeSystem: active }, general: { memoryChoiceOffered: true } });
}
const source = (db: OneDb, kind: MemorySystemKind) => isPluginKind(kind) ? storedPlugins(db)[kind.slice("custom:".length)] : folders(db)[kind];

export function options(db: OneDb): MemorySystemKind[] {
  return ["memory-forest", "llm-wiki", ...Object.keys(storedPlugins(db)).map(id => `custom:${id}` as const)];
}

/** An offered destination is bound to the current connection and the saved location, without opening that destination. */
export function candidate(db: OneDb, hub: MemoryHub, kind: MemorySystemKind): MemoryAdapterStatus {
  const dir = source(db, kind);
  const instance = kind === hub.activeKind ? hub.instance() : createHash("sha256").update(JSON.stringify([hub.instance(), kind, dir])).digest("hex");
  return { kind, connected: false, instance, fileCount: 0, pendingProposals: 0, currentRevision: "",
    ...(!isPluginKind(kind) && !dir && { about: MARKDOWN }),
    rootDir: isPluginKind(kind) ? "" : dir ?? path.join(db.workspaceDir, kind), ...(isPluginKind(kind) && { pluginDir: dir }) };
}

/** Check consent before opening anything and again inside the transaction that publishes the ready adapter. */
export function prepareChoice({ db, forest, memoryHub: hub }: SolumContext, body: Input, kind: MemorySystemKind, same = false) {
  const current = hub.activeKind, instance = hub.instance(), before = source(db, current), next = source(db, kind);
  const replace = optString(body, "replace"), selected = chosen(db);
  if ((replace !== undefined || (selected && !same)) && (!instance || replace !== instance)) {
    throw new HttpError(409, "Review the current memory before replacing it.");
  }
  const newest = forest.begin();
  const check = () => {
    if (!newest() || instance !== hub.instance() || selected !== chosen(db) || getSettings(db).memory.activeSystem !== current
      || source(db, current) !== before || source(db, kind) !== next) throw superseded();
  };
  check();
  return { newest, save: (also?: () => void) => db.transaction(() => {
    check();
    also?.();
    if (db.getSetting(DETACHED) === true) db.setSetting("memory.disconnected", false);
    updateSettings(db, { memory: { activeSystem: kind }, general: { memoryChoiceOffered: true } });
  }) };
}

/** A Setup retry may skip a completed connection only while this exact instance is still current. */
export async function connectedStatus(hub: MemoryHub, kind: MemorySystemKind, ready?: MemoryAdapterStatus) {
  const instance = hub.instance();
  const status = ready ?? await hub.getAdapter(kind).status();
  if (hub.activeKind !== kind || hub.instance() !== instance) throw superseded();
  return { ...status, instance, connected: true };
}

export async function openChoice(db: OneDb, hub: MemoryHub, forest: ForestAgent, kind: MemorySystemKind, save?: () => void) {
  const dir = source(db, kind);
  if (isPluginKind(kind)) {
    if (!dir) throw new HttpError(409, "This memory plugin is no longer registered.");
    await hub.usePlugin(dir, save && (() => save()), kind);
  } else {
    await hub.activateFolder(kind, dir, { reader: () => dir ? forest.readerOf(dir) : undefined }, save ?? (() => {}));
  }
}

/** Restart and periodic refresh load only the saved selection. The registry is not a list of running plugins. */
export function followMemory(db: OneDb, hub: MemoryHub, forest: ForestAgent) {
  let lastFailure = 0;
  return async () => {
    const kind = getSettings(db).memory.activeSystem, dir = source(db, kind), active = kind === hub.activeKind && hub.kinds.includes(kind);
    if (disconnected(db)) {
      const empty = path.join(db.workspaceDir, kind);
      if (!active || hub.unavailableDir() !== empty) await hub.markUnavailable(kind, empty);
      return;
    }
    const place = dir ?? (isPluginKind(kind) ? kind : path.join(db.workspaceDir, kind));
    const away = active && hub.unavailableDir() === place;
    if (active && !hub.unavailableDir()) {
      if (isPluginKind(kind)) {
        if (dir && hub.pluginDir(kind) === dir) return;
      } else if (hub.rootDir === path.resolve(place)) {
        if (!dir) return;
        try { if ((await stat(dir)).isDirectory()) return; } catch { /* The drive may be away. */ }
      }
    }
    if (away && isPluginKind(kind) && Date.now() - lastFailure < 30_000) return;
    const changes = hub.changes;
    const current = () => !disconnected(db) && changes === hub.changes && getSettings(db).memory.activeSystem === kind && source(db, kind) === dir;
    try {
      await openChoice(db, hub, forest, kind, () => { if (!current()) throw superseded(); });
    } catch (error) {
      if (!current()) return;
      lastFailure = Date.now();
      if (away) return;
      if (!isSafeMode(db.workspaceDir)) console.error(`The selected ${kind} memory is unavailable.`);
      await hub.markUnavailable(kind, place);
    }
  };
}

/** An explicit page copy is separate from connecting or replacing a memory. */
export async function copyHub({ db, memoryHub, forest }: SolumContext, from: MemorySystemKind, to: MemorySystemKind) {
  memoryHub.requireReachable();
  if (from !== memoryHub.activeKind && to !== memoryHub.activeKind) throw new HttpError(409, "Choose the connected memory.");
  const other = from === memoryHub.activeKind ? to : from;
  const hub = new MemoryHub(db.workspaceDir);
  const adapter = memoryHub.active, instance = memoryHub.instance();
  hub.registerAdapter(adapter);
  try {
    await openChoice(db, hub, forest, other);
  } catch {
    throw new HttpError(409, `The memory cannot be reached: ${source(db, other) ?? other}`);
  }
  if (memoryHub.instance() !== instance) throw superseded();
  return hub;
}
