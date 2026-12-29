import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { McpServers } from "../adapters/mcpServers.js";
import { OneDb } from "../db/oneDb.js";
import { DEFAULT_SOLUM_SETTINGS, getSettings, OLD_SETTINGS, moveOldSettings, SETTINGS_SECTIONS, updateSettings } from "../settings/settings.js";
import type { SettingsPatch } from "../types.js";
import { createBackup } from "./backup.js";
import { applyRestore, prepareRestore } from "./restore.js";
import { NARROWED_SETTINGS, RESTORED } from "./restoredSettings.js";

let base: string, workspace: string, folder: string, db: OneDb;
beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), "solum-narrower-"));
  workspace = join(base, "workspace");
  folder = join(base, "backups");
  db = new OneDb({ workspaceDir: workspace });
});
afterEach(() => {
  try { db.close(); } catch { /* Closed by the test. */ }
  rmSync(base, { recursive: true, force: true });
});

/** Makes a backup of this state, goes on to the state of `now`, and restores. */
async function restored(now: () => void) {
  const { name } = await createBackup(db, folder);
  now();
  await prepareRestore(db, folder, name);
  db.close();
  const status = (await applyRestore(workspace))!;
  db = new OneDb({ workspaceDir: workspace });
  moveOldSettings(db);
  return status;
}
const value = (path: string) => path.split(".").reduce<unknown>((all, key) => (all as Record<string, unknown>)[key], getSettings(db));
const patch = (path: string, to: unknown) => { const [section, field] = path.split("."); return { [section!]: { [field!]: to } } as SettingsPatch; };
const raw = (key: string, text: string) => db.sqlite.prepare("INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES (?, ?, 'x')").run(key, text);

const dirs = [join(import.meta.dirname, ".."), join(import.meta.dirname, "../../../daemon/src")];
const files = dirs.flatMap((dir) => readdirSync(dir, { recursive: true, encoding: "utf8" }).filter((file) => file.endsWith(".ts") && !/(\.(test|d)|testVault)\.ts$/.test(file)).map((file) => readFileSync(join(dir, file), "utf8")));

describe("the decisions of a restore", () => {
  it("are there for every setting, and for nothing else", () => {
    for (const section of SETTINGS_SECTIONS) expect(Object.keys(RESTORED.settings[section]).sort(), section).toEqual(Object.keys(DEFAULT_SOLUM_SETTINGS[section]).sort());
    expect(Object.keys(RESTORED.settings)).toEqual(SETTINGS_SECTIONS);
  });

  it("are there for every key that Solum stores among the settings", () => {
    const names = (text: string) => new Map([...text.matchAll(/\b([A-Z][A-Z_]+) = ("[^"\n]*"|[A-Z][A-Z_]+)[;,]/g)].map(([, name, to]) => [name!, to!]));
    const everywhere = names(files.join("\n"));
    const found = files.flatMap((text) => {
      const here = names(text);
      // Also in a file that writes to the table without `setSetting`.
      return [...text.matchAll(/\.setSetting\(\s*([^,\s]+),/g), ...(text.includes("INTO settings") ? text.matchAll(/\b([A-Z_]*KEY) = "/g) : [])].map(([, name]) => {
        let to = name!;
        while (here.has(to) || everywhere.has(to)) to = here.get(to) ?? everywhere.get(to)!;
        return to.startsWith('"') ? JSON.parse(to) as string : to;
      });
    });
    // The settings themselves are written by their paths.
    const own = [...new Set(found)].filter((key) => key !== "path" && !SETTINGS_SECTIONS.some((section) => Object.hasOwn(DEFAULT_SOLUM_SETTINGS[section], key.split(".")[1]!) && key.startsWith(`${section}.`)));
    expect(own.length).toBeGreaterThan(4);
    expect(own.sort()).toEqual(Object.keys(RESTORED.keys).sort());
  });

  it("are there for every table", () => {
    const tables = [...files.join("\n").matchAll(/CREATE (?:VIRTUAL )?TABLE (?:IF NOT EXISTS )?([a-z_]+)/g)].map(([, name]) => name!);
    expect([...new Set(tables)].sort()).toEqual(Object.keys(RESTORED.tables).sort());
  });
});

/** What the backup has, what this workspace has, and what is there after the restore. */
const CASES: [path: string, backup: unknown, now: unknown, after: unknown][] = [
  ...["connections.mcpServerEnabled", "connections.mcpHttpEnabled", "connections.repriseCaptureEnabled", "connections.tailscaleBridgeEnabled", "memory.autoIndexCaptures", "models.autoFallbackOnRateLimit", "scheduler.enabled", "privacy.keepSentText"]
    .flatMap((path) => [[path, true, false, false], [path, false, true, false], [path, true, true, true]] as [string, unknown, unknown, unknown][]),
  ["privacy.flagSuspiciousDirectives", false, true, true], ["privacy.flagSuspiciousDirectives", true, false, true],
  ["privacy.gateStrictness", "standard", "strict", "strict"], ["privacy.gateStrictness", "strict", "standard", "strict"],
  ...["excludeApps", "excludeNotificationApps", "excludeNotificationKeywords"].map((field) => [`privacy.${field}`, ["Old", "Both"], ["Both", "New"], ["Old", "Both", "New"]] as [string, unknown, unknown, unknown]),
  ["privacy.excludeApps", ["B", "A"], ["A", "B"], ["B", "A"]], ["privacy.excludeApps", [], ["New"], ["New"]], ["privacy.excludeApps", ["Old"], [], ["Old"]],
  ["models.routingMode", "auto", "manual", "manual"], ["models.routingMode", "manual", "auto", "manual"], ["models.routingMode", "auto", "auto", "auto"],
  ["models.defaultProvider", "codex", "solum-local", "solum-local"], ["models.defaultProvider", "solum-local", "codex", "solum-local"], ["models.defaultProvider", "codex", "claude", "claude"],
  // By its name alone nobody knows where it runs.
  ["models.defaultProvider", "ollama/big-cloud", "claude", "claude"], ["models.defaultProvider", "ollama", "claude", "ollama"],
  ["models.providerPriority", ["codex", "claude", "ollama"], ["ollama", "claude"], ["ollama", "claude"]], ["models.providerPriority", ["ollama"], ["codex", "ollama"], ["ollama"]],
  ["models.taskOverrides", { coding: "codex", chat: "ollama" }, { chat: "claude", analysis: "grok" }, { chat: "ollama", coding: "", analysis: "grok", quick_lookup: "", local_private: "" }],
  ["models.monthlyBudgetUsd", 50, 5, 5], ["models.monthlyBudgetUsd", 5, 50, 5], ["models.monthlyBudgetUsd", 0, 5, 5], ["models.monthlyBudgetUsd", 5, 0, 5], ["models.monthlyBudgetUsd", 0, 0, 0],
  ["models.tokenLimits", { codex: 100, claude: 7 }, { codex: 10, grok: 3 }, { codex: 10, claude: 7, grok: 3 }],
  ["connections.captureIntervalSec", 1, 60, 60], ["connections.captureIntervalSec", 60, 1, 60],
  ...["advanced.dataRetentionDays", "advanced.soundRetentionDays", "advanced.trashRetentionDays", "privacy.sentRetentionDays"]
    .flatMap((path) => [[path, 7, 0, 0], [path, 0, 7, 0], [path, 7, 90, 90], [path, 90, 7, 90]] as [string, unknown, unknown, unknown][]),
  ["advanced.backupsKept", 1, 9, 9], ["advanced.backupsKept", 9, 1, 1],
  ["appearance.theme", "dark", "light", "dark"], ["general.language", "ko", "en", "ko"], ["memory.embeddingModel", "nomic", "", "nomic"],
];

describe("a restore", () => {
  it.each(CASES)("of %s from %j over %j gives %j, and says when that is less than in the backup", async (path: string, backup, now, after) => {
    updateSettings(db, patch(path, backup));
    const had = value(path);
    const { settingsKept = [] } = await restored(() => {
      // As the app leaves it when it is changed.
      db.sqlite.prepare("DELETE FROM settings WHERE key = ?").run(path);
      updateSettings(db, patch(path, now));
    });
    expect(value(path)).toEqual(after);
    expect(settingsKept).toEqual(JSON.stringify(after) === JSON.stringify(had) || !NARROWED_SETTINGS.some((name) => name === path) ? [] : [path]);
  });

  it("has a case for every setting of which the narrower one stays", () => {
    // Nothing obeys this one yet, and it cannot be saved.
    expect(NARROWED_SETTINGS.filter((path) => !CASES.some(([name]) => name === path))).toEqual(["general.launchAtLogin"]);
  });

  it("counts a default as the choice when only the backup has saved one, and the other way round", async () => {
    updateSettings(db, { connections: { repriseCaptureEnabled: true } });
    const { settingsKept } = await restored(() => {
      db.sqlite.exec("DELETE FROM settings");
      // On by default, so the backup has no row for it.
      updateSettings(db, { connections: { mcpServerEnabled: false } });
    });
    expect(settingsKept).toEqual(["connections.mcpServerEnabled", "connections.repriseCaptureEnabled"]);
    expect(getSettings(db).connections).toMatchObject({ mcpServerEnabled: false, repriseCaptureEnabled: false });
  });

  it.each(["now", "backup"])("counts what cannot be read in %s as the narrowest", async (where) => {
    const open = { connections: { mcpServerEnabled: true, repriseCaptureEnabled: true }, models: { routingMode: "auto", defaultProvider: "codex", monthlyBudgetUsd: 50 }, advanced: { dataRetentionDays: 3 }, privacy: { excludeApps: ["Mine"] } } as const;
    const damage = () => {
      raw("connections.mcpServerEnabled", "tr"); raw("connections.repriseCaptureEnabled", '"yes"'); raw("models.routingMode", '"always"'); raw("models.defaultProvider", "7");
      raw("models.monthlyBudgetUsd", "-1"); raw("advanced.dataRetentionDays", "null"); raw("privacy.excludeApps", "{}"); raw("models.providerPriority", "3");
    };
    updateSettings(db, open as unknown as SettingsPatch);
    if (where === "backup") damage();
    await restored(() => { db.sqlite.exec("DELETE FROM settings"); updateSettings(db, open as unknown as SettingsPatch); if (where === "now") damage(); });
    const { connections, models, advanced, privacy } = getSettings(db);
    expect(connections).toMatchObject({ mcpServerEnabled: false, repriseCaptureEnabled: false });
    expect(models).toMatchObject({ routingMode: "manual", defaultProvider: "solum-local", monthlyBudgetUsd: 0.01, providerPriority: [] });
    expect(advanced.dataRetentionDays).toBe(0);
    expect(privacy.excludeApps).toEqual(expect.arrayContaining(["Mine", ...DEFAULT_SOLUM_SETTINGS.privacy.excludeApps]));
  });

  it("sends nothing to a model that Auto was never to ask here", async () => {
    updateSettings(db, { models: { defaultProvider: "codex" } });
    const auto = (providerPriority: string[]) => () => updateSettings(db, { models: { routingMode: "auto", defaultProvider: "codex", providerPriority } });
    const { settingsKept } = await restored(auto(["ollama"]));
    expect(getSettings(db).models).toMatchObject({ routingMode: "manual", defaultProvider: "solum-local", providerPriority: ["ollama"] });
    expect(settingsKept).toEqual(["models.defaultProvider", "models.providerPriority"]);
  });

  it("lets no name from an older version bring anything back", async () => {
    raw("reprise.enabled", "true");
    raw("security.exclusionRules", JSON.stringify({ excludeApps: ["Old"], excludeNotifications: { apps: [], keywords: [] } }));
    raw("memory.active", '"llm-wiki"');
    raw("models.somethingNew", "true");
    const { settingsKept } = await restored(() => { db.sqlite.exec("DELETE FROM settings"); updateSettings(db, { privacy: { excludeApps: ["New"], excludeNotificationKeywords: ["pin"] } }); });
    const settings = getSettings(db);
    expect(settings.connections.repriseCaptureEnabled).toBe(false);
    expect(settings.privacy).toMatchObject({ excludeApps: ["Old", "New"], excludeNotificationKeywords: ["pin"] });
    expect(settings.memory.activeSystem).toBe("llm-wiki");
    expect(settingsKept).toContain("connections.repriseCaptureEnabled");
    for (const key of [...Object.keys(OLD_SETTINGS), "models.somethingNew"]) expect(db.getSetting(key as `${string}.${string}`), key).toBeNull();
  });

  it("on a new computer keeps what Solum starts with, brings every limit back, and says the rest", async () => {
    updateSettings(db, {
      connections: { repriseCaptureEnabled: true, mcpHttpEnabled: false }, advanced: { dataRetentionDays: 30 }, appearance: { theme: "dark" }, privacy: { excludeApps: ["Diary of mine"], gateStrictness: "strict" },
      models: { routingMode: "auto", defaultProvider: "claude", monthlyBudgetUsd: 5, tokenLimits: { claude: 9 }, providerPriority: ["ollama", "claude"] },
    });
    const { name } = await createBackup(db, folder);
    db.close();
    workspace = join(base, "new computer");
    db = new OneDb({ workspaceDir: workspace });
    await prepareRestore(db, folder, name);
    db.close();
    const status = await applyRestore(workspace);
    db = new OneDb({ workspaceDir: workspace });
    const { connections, advanced, models, privacy, appearance } = getSettings(db);
    expect(connections).toMatchObject({ mcpServerEnabled: true, mcpHttpEnabled: false, repriseCaptureEnabled: false });
    // Nobody has put them in an order there, so it is the one of the backup.
    expect(models).toMatchObject({ routingMode: "manual", defaultProvider: "solum-local", monthlyBudgetUsd: 5, tokenLimits: { claude: 9 }, providerPriority: ["ollama", "claude"] });
    expect([advanced.dataRetentionDays, privacy.gateStrictness, appearance.theme]).toEqual([0, "strict", "dark"]);
    expect(privacy.excludeApps).toEqual(["Diary of mine", ...DEFAULT_SOLUM_SETTINGS.privacy.excludeApps]);
    expect(status!.settingsKept!.sort()).toEqual(["advanced.dataRetentionDays", "connections.repriseCaptureEnabled", "models.defaultProvider", "models.routingMode",
      ...(DEFAULT_SOLUM_SETTINGS.privacy.excludeApps.length ? ["privacy.excludeApps"] : [])].sort());
  });

  it("turns MCP servers off, with tools that allow no more than here", async () => {
    const servers = () => new McpServers(db);
    const tools = (modes: Record<string, string>, digest = "d") => JSON.stringify(Object.entries(modes).map(([name, mode]) => ({ name, description: "", inputSchema: {}, readOnly: true, digest, mode })));
    const put = (id: string, url: string, list: string, offs: number) => db.sqlite.prepare("INSERT OR REPLACE INTO mcp_servers (id, name, url, secrets, enabled, tools, last_check, offs) VALUES (?, ?, ?, '[]', 1, ?, '{}', ?)").run(id, id, url, list, offs);
    servers();
    put("known", "https://a.test/", tools({ a: "free", b: "free", c: "ask", gone: "ask", odd: "always" }), 1);
    put("moved", "https://b.test/", tools({ a: "free" }), 0);
    put("theirs", "https://c.test/", tools({ a: "ask" }), 0);
    const before = servers().grants().chat;
    const status = await restored(() => {
      db.sqlite.exec("DELETE FROM mcp_servers");
      put("known", "https://a.test/", tools({ a: "ask", b: "off", c: "free", odd: "free" }), 4);
      put("moved", "https://elsewhere.test/", tools({ a: "free" }), 0);
    });
    expect(status.serversOff).toEqual(["known", "moved", "theirs"]);
    expect(servers().list().map(({ id, enabled, offs, tools: all }) => [id, enabled, offs, all.map(({ mode }) => mode)])).toEqual([
      ["known", false, 5, ["ask", "off", "ask", "off", "off"]], ["moved", false, 1, ["off"]], ["theirs", false, 1, ["off"]],
    ]);
    for (const { id } of servers().list()) servers().setEnabled(id, true);
    expect(servers().grants().chat).not.toBe(before);
  });

  it("lets a chat that is here too reach no further, and leaves the others as they were", async () => {
    const { Conversations } = await import("../db/conversations.js");
    new Conversations(db);
    const put = (id: string, model: string | null, onDevice: number) => db.sqlite.prepare("INSERT OR REPLACE INTO conversations (id, title, model, on_device, created_at, updated_at) VALUES (?, ?, ?, ?, 'x', 'x')").run(id, id, model, onDevice);
    put("a", "codex", 0); put("b", "codex", 1); put("c", null, 0); put("d", "ollama", 0); put("same", "claude", 0);
    const status = await restored(() => { db.sqlite.exec("DELETE FROM conversations"); put("a", "claude", 1); put("b", null, 0); put("d", "codex", 0); put("same", "claude", 0); });
    expect(db.sqlite.prepare("SELECT id, model, on_device FROM conversations ORDER BY id").all().map((row) => Object.values(row))).toEqual([["a", "claude", 1], ["b", null, 1], ["c", null, 0], ["d", "ollama", 0], ["same", "claude", 0]]);
    expect(status.chatsKept!.sort()).toEqual(["a", "b"]);
  });
});
