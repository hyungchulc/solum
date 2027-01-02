import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { McpServers } from "../adapters/mcpServers.js";
import { OneDb } from "../db/oneDb.js";
import { AnswerEvalCases } from "../models/answerEvalCases.js";
import { DEFAULT_SOLUM_SETTINGS, getSettings, OLD_SETTINGS, moveOldSettings, SETTINGS_SECTIONS, updateSettings } from "../settings/settings.js";
import type { SettingsPatch, SolumSettings } from "../types.js";
import { ChatQueue } from "../models/chatQueue.js";
import { LimitLog } from "../models/limits.js";
import { budgetStatus, UsageLog } from "../models/usage.js";
import { ProjectProfileStore } from "../profiles/projectProfiles.js";
import { projectRules, setProjectRules } from "../profiles/projectRules.js";
import { Conversations } from "../db/conversations.js";
import { installHomeConversationSchema } from "../db/homeConversationSchema.js";
import { SchedulerEngine } from "../scheduler/scheduler.js";
import { Credentials } from "../security/credentials.js";
import { createBackup, listBackups, PLUGIN_DIRS_KEY } from "./backup.js";
import { encryptBackups, ENCRYPTION_KEY } from "./encryption.js";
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

/** What is stored has to be what `RESTORED` decides about. */
function decided(kind: "settings" | "keys" | "tables", stored: string[], rows: string[]) {
  const where = `RESTORED.${kind} in packages/core/src/backup/restoredSettings.ts`;
  expect(stored.filter((name) => !rows.includes(name)), `New. Add a line for each to ${where}: "back" if it cannot make Solum do, send, spend or delete more than the user allows now, else "now" or a rule for the narrower one`).toEqual([]);
  expect(rows.filter((name) => !stored.includes(name)), `Nothing stores these any more. Take them out of ${where}`).toEqual([]);
}

describe("the decisions of a restore", () => {
  it("are there for every setting, and for nothing else", () => {
    const names = (settings: object) => Object.entries(settings).flatMap(([section, fields]) => Object.keys(fields as object).map((field) => `${section}.${field}`));
    decided("settings", names(DEFAULT_SOLUM_SETTINGS), names(RESTORED.settings));
  });

  it("are there for every key that Solum stores among the settings", () => {
    const names = (text: string) => new Map([...text.matchAll(/\b([A-Z][A-Z_]+) = ("[^"\n]*"|[A-Z][A-Z_]+)[;,]/g)].map(([, name, to]) => [name!, to!]));
    const everywhere = names(files.join("\n"));
    const found = files.flatMap((text) => {
      const here = names(text);
      // Also in a file that writes to the table without `setSetting`.
      return [...text.matchAll(/\.setSetting\(\s*([^,\s]+),/g), ...(text.includes("INTO settings") ? text.matchAll(/\b([A-Z_]*(?:KEY|CHOICES)) = "/g) : [])].map(([, name]) => {
        let to = name!;
        while (here.has(to) || everywhere.has(to)) to = here.get(to) ?? everywhere.get(to)!;
        return to.startsWith('"') ? JSON.parse(to) as string : to;
      });
    });
    // The settings themselves are written by their paths.
    const own = [...new Set(found)].filter((key) => key !== "path" && !SETTINGS_SECTIONS.some((section) => Object.hasOwn(DEFAULT_SOLUM_SETTINGS[section], key.split(".")[1]!) && key.startsWith(`${section}.`)));
    expect(own.length).toBeGreaterThan(4);
    decided("keys", own, Object.keys(RESTORED.keys));
  });

  it("are there for every table", () => {
    const tables = [...files.join("\n").matchAll(/CREATE (?:VIRTUAL )?TABLE (?:IF NOT EXISTS )?([a-z_]+)/g)].map(([, name]) => name!);
    // The lock of the Linux keyring is in a file of its own.
    decided("tables", [...new Set(tables)].filter((name) => name !== "solum_keyring_lock"), Object.keys(RESTORED.tables));
  });
});

/** What the backup has, what this workspace has, and what is there after the restore. */
const CASES: [path: string, backup: unknown, now: unknown, after: unknown][] = [
  ...["connections.mcpServerEnabled", "connections.mcpHttpEnabled", "connections.repriseCaptureEnabled", "connections.tailscaleBridgeEnabled", "connections.agentTimelineEnabled", "memory.autoIndexCaptures", "models.autoFallbackOnRateLimit", "scheduler.enabled", "privacy.keepSentText"]
    .flatMap((path) => [[path, true, false, false], [path, false, true, false], [path, true, true, true]] as [string, unknown, unknown, unknown][]),
  ...["privacy.flagSuspiciousDirectives", "privacy.skipSecureFields", "privacy.scrubCaptures"].flatMap((path) => [[path, false, true, true], [path, true, false, true], [path, false, false, false]] as [string, unknown, unknown, unknown][]),
  ["privacy.gateStrictness", "standard", "strict", "strict"], ["privacy.gateStrictness", "strict", "standard", "strict"],
  ["privacy.agentAskWait", "day", "hour", "hour"], ["privacy.agentAskWait", "hour", "evening", "hour"], ["privacy.agentAskWait", "day", "evening", "evening"], ["privacy.agentAskWait", "day", "day", "day"],
  ...["excludeApps", "excludeNotificationApps", "excludeNotificationKeywords"].map((field) => [`privacy.${field}`, ["Old", "Both"], ["Both", "New"], ["Old", "Both", "New"]] as [string, unknown, unknown, unknown]),
  ["privacy.excludeApps", ["B", "A"], ["A", "B"], ["B", "A"]], ["privacy.excludeApps", [], ["New"], ["New"]], ["privacy.excludeApps", ["Old"], [], ["Old"]],
  ["models.routingMode", "quota", "manual", "manual"], ["models.routingMode", "manual", "quota", "manual"], ["models.routingMode", "quota", "quota", "quota"],
  ["models.defaultProvider", "codex", "solum-local", "solum-local"], ["models.defaultProvider", "solum-local", "codex", "solum-local"], ["models.defaultProvider", "codex", "claude", "claude"],
  // By its name alone nobody knows where it runs.
  ["models.defaultProvider", "ollama/big-cloud", "claude", "claude"], ["models.defaultProvider", "ollama", "claude", "ollama"],
  // An exact version and Fast are another model too, so a restore neither turns Fast on nor changes the version.
  ["models.defaultProvider", "codex/a/fast", "codex/a", "codex/a"], ["models.defaultProvider", "codex/a/fast", "solum-local", "solum-local"],
  ...[["wait", "wait", "wait"], ["local", "local", "local"], ["wait", "tell", "tell"], ["tell", "wait", "tell"], ["wait", "local", "tell"], ["local", "wait", "tell"]].map((all) => ["models.whenOffline", ...all] as [string, unknown, unknown, unknown]),
  ["models.providerPriority", ["ollama"], ["codex", "ollama"], ["ollama"]],
  ["models.providersOff", ["codex"], ["grok"], ["codex", "grok"]], ["models.providersOff", [], ["agy"], ["agy"]], ["models.providersOff", ["agy"], [], ["agy"]],
  ["models.taskOverrides", { coding: "codex", chat: "ollama" }, { chat: "claude", analysis: "grok" }, { chat: "ollama", coding: "", analysis: "grok", quick_lookup: "", summary: "", writing: "", local_private: "" }],
  ["models.monthlyBudgetUsd", 50, 5, 5], ["models.monthlyBudgetUsd", 5, 50, 5], ["models.monthlyBudgetUsd", 0, 5, 5], ["models.monthlyBudgetUsd", 5, 0, 5], ["models.monthlyBudgetUsd", 0, 0, 0],
  ["models.tokenLimits", { codex: 100, claude: 7 }, { codex: 10, grok: 3 }, { codex: 10, claude: 7, grok: 3 }],
  ["models.dailyTokenLimits", { codex: 100 }, { codex: 10, grok: 3 }, { codex: 10, grok: 3 }], ...["models.tokenCapDay", "models.tokenCapMonth"].flatMap((path) => [[path, 9, 0, 9], [path, 9, 5, 5], [path, 5, 9, 5]] as [string, unknown, unknown, unknown][]),
  // 10 percent is what Quota keeps of one that is not there.
  ["models.reserves", { claude: 50, codex: 0 }, { claude: 20, grok: 5, agy: 30 }, { claude: 50, agy: 30 }],
  ["models.tierModels", { claude: { top: "opus" } }, { claude: { top: "sonnet" }, codex: { light: "mini" } }, { claude: { top: "sonnet" }, codex: { light: "mini" } }], ["models.tierModels", { claude: { top: "opus" } }, {}, {}],
  ["models.quotaTurns", true, false, true],
  ["connections.captureIntervalSec", 1, 60, 60], ["connections.captureIntervalSec", 60, 1, 60],
  ...["advanced.dataRetentionDays", "advanced.captureStorageLimitGB", "advanced.shrinkCapturePicturesDays", "advanced.soundRetentionDays", "advanced.trashRetentionDays", "advanced.versionRetentionDays", "privacy.sentRetentionDays"]
    .flatMap((path) => [[path, 7, 0, 0], [path, 0, 7, 0], [path, 7, 90, 90], [path, 90, 7, 90]] as [string, unknown, unknown, unknown][]),
  ["advanced.backupsKept", 1, 9, 9], ["advanced.backupsKept", 9, 1, 1],
  // The one-time line about the memory that Setup skipped follows this computer, never the backup.
  ["general.memoryChoiceOffered", true, false, false], ["general.memoryChoiceOffered", false, true, true],
  ["appearance.theme", "dark", "light", "dark"], ["appearance.highContrast", true, false, true], ["appearance.textSize", "large", "default", "large"], ["general.language", "ko", "en", "ko"], ["general.voiceLanguage", "ja-JP", "", "ja-JP"], ["general.voiceAnswerVoice", "voice:Yuna", "", "voice:Yuna"], ["general.voiceAnswerSpeed", "fast", "slow", "fast"], ["memory.embeddingModel", "nomic", "", "nomic"],
  // Both are of Solum. A plugin has a test of its own below.
  ["scheduler.briefModel", "claude", "claude", "claude"], ["scheduler.briefModel", "claude", "", ""], ["scheduler.briefModel", "", "claude", ""], ["scheduler.briefModel", "claude", "codex", ""],
  ["memory.activeSystem", "llm-wiki", "memory-forest", "llm-wiki"], ["memory.activeSystem", "memory-forest", "llm-wiki", "memory-forest"],
  // Pages of the memory go to it at night, so it is one that was picked on both sides or none.
  ["scheduler.questionModel", "claude", "", ""], ["scheduler.questionModel", "claude", "codex", ""], ["scheduler.questionModel", "", "claude", ""], ["scheduler.questionModel", "claude", "claude", "claude"],
  ["models.limitWarnings", false, true, false], ["models.limitWarningPct", 50, 90, 50],
  // What leaves this computer for Home, and what private mode takes out: on in either is less.
  ...["privacy.homeLocalOnly", "privacy.privateMode", "privacy.privateLocalOnly"].flatMap((path) => [[path, true, false, true], [path, false, true, true], [path, false, false, false]] as [string, unknown, unknown, unknown][]),
  // The sound of voice input goes away, what was said goes out unread, and answers are read aloud, only where the user has it so now.
  ...["privacy.homeWebSearch", "models.autoTaskProposals", "general.voiceElsewhere", "general.voiceSendOnRelease", "general.voiceAnswers", "general.personalTouches", "general.awakeForTasks", "general.updateCheck", "general.updateInstall"].flatMap((path) => [[path, true, false, false], [path, false, true, false], [path, true, true, true]] as [string, unknown, unknown, unknown][]),
  // Beta versions come only to whom they come now.
  ["general.updateChannel", "beta", "stable", "stable"], ["general.updateChannel", "stable", "beta", "stable"], ["general.updateChannel", "beta", "beta", "beta"],
  // Quick write hears, reads and writes in other apps, so no restore switches it on, also where it is on now.
  ...[[true, true], [true, false], [false, true]].map(([backup, now]) => ["general.quickWrite", backup, now, false] as [string, unknown, unknown, unknown]),
  ...["general.quickWriteCleanUp", "general.quickWriteContext", "general.quickWriteHistory"].flatMap((path) => [[path, true, false, false], [path, false, true, false], [path, true, true, true]] as [string, unknown, unknown, unknown][]),
  ["general.quickWritePreview", "long", "always", "always"], ["general.quickWritePreview", "always", "long", "always"], ["general.quickWritePreview", "long", "long", "long"], ["general.quickWriteAskShortcut", "Control+Alt+J", "Control+Alt+K", "Control+Alt+J"],
  // One yes for one plugin, and none that only the backup has.
  ["memory.homePlugin", "custom:mem0", "", ""], ["memory.homePlugin", "", "custom:mem0", ""], ["memory.homePlugin", "custom:mem0", "custom:mem0", "custom:mem0"], ["memory.homePlugin", "custom:a", "custom:b", ""],
  ["privacy.privateNames", ["Old", "Both"], ["Both", "New"], ["Both", "New", "Old"]], ["privacy.privateNames", [], ["New"], ["New"]],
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
    // It has a test of its own below.
    expect(NARROWED_SETTINGS.filter((path) => !CASES.some(([name]) => name === path))).toEqual(["models.roles"]);
  });

  const memory = (activeSystem: SolumSettings["memory"]["activeSystem"], ...plugins: string[]) => {
    db.setSetting(PLUGIN_DIRS_KEY, Object.fromEntries(plugins.map((id) => [id, `/plugins/${id}`])));
    updateSettings(db, { memory: { activeSystem } });
  };
  it.each([
    // Still connected, but the user went back to a memory of Solum, or to another plugin.
    ["custom:mine", ["mine"], "llm-wiki", ["mine"], "llm-wiki"], ["custom:mine", ["mine", "other"], "custom:other", ["mine", "other"], "custom:other"],
    ["custom:mine", ["mine"], "custom:mine", ["mine"], "custom:mine"], ["memory-forest", ["mine"], "custom:mine", ["mine"], "memory-forest"],
    // The backup knows nothing of the plugin that is in use now, so nothing would answer for it.
    ["custom:mine", ["mine"], "custom:new", ["mine", "new"], "memory-forest"],
  ] as const)("of the memory %s with %j over %s with %j uses %s", async (backup, had, now, has, after) => {
    memory(backup, ...had);
    const { settingsKept = [] } = await restored(() => memory(now, ...has));
    expect(getSettings(db).memory.activeSystem).toBe(after);
    expect(settingsKept).toEqual(after === backup ? [] : ["memory.activeSystem"]);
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
    const open = { connections: { mcpServerEnabled: true, repriseCaptureEnabled: true }, models: { routingMode: "quota", defaultProvider: "codex", monthlyBudgetUsd: 50 }, advanced: { dataRetentionDays: 3 }, privacy: { excludeApps: ["Mine"] } } as const;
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

  it("sends nothing to a model that Solum was never to choose here", async () => {
    updateSettings(db, { models: { defaultProvider: "codex" } });
    const { settingsKept } = await restored(() => updateSettings(db, { models: { routingMode: "quota", defaultProvider: "codex", providersOff: ["codex"] } }));
    expect(getSettings(db).models).toMatchObject({ routingMode: "manual", defaultProvider: "solum-local", providersOff: ["codex"] });
    expect(settingsKept).toEqual(["models.defaultProvider", "models.providersOff"]);
    // Here it may be chosen, so it is the one that the backup has.
    await restored(() => updateSettings(db, { models: { routingMode: "quota", defaultProvider: "codex", providersOff: [] } }));
    updateSettings(db, { models: { routingMode: "manual", defaultProvider: "codex" } });
    await restored(() => updateSettings(db, { models: { routingMode: "quota", providersOff: [] } }));
    expect(getSettings(db).models).toMatchObject({ routingMode: "manual", defaultProvider: "codex" });
  });

  it("brings Auto and Auto + Quota of an older version back as Quota, and a list of them as what it left out", async () => {
    for (const mode of ["auto", "auto_quota"]) {
      raw("models.routingMode", JSON.stringify(mode)); raw("models.autoDifficulty", "true"); raw("models.providerPriority", '["claude","ollama"]');
      const { settingsKept } = await restored(() => { db.sqlite.exec("DELETE FROM settings"); updateSettings(db, { models: { routingMode: "quota" } }); });
      expect(getSettings(db).models, mode).toMatchObject({ routingMode: "quota", providerPriority: ["claude", "ollama"], providersOff: ["codex"] });
      expect(getSettings(db).models).not.toHaveProperty("autoDifficulty");
      expect(settingsKept).toEqual(undefined);
    }
  });

  it("lets no kind of message reach a model that it could not reach here", async () => {
    const roles = (of: Record<string, object>, providerPriority = ["claude", "codex", "ollama"]) => updateSettings(db, { models: { providerPriority, roles: of } } as SettingsPatch);
    roles({ chat: { order: ["codex", "claude"], min: "standard", effort: "high" }, coding: { order: ["grok", "codex"] }, analysis: { order: ["claude"] }, quick_lookup: { order: ["ollama"], max: "standard" }, writing: { order: ["codex", "ollama"] } });
    const { settingsKept } = await restored(() => {
      db.sqlite.exec("DELETE FROM settings");
      roles({ chat: { order: ["claude", "ollama", "codex"], max: "standard" }, analysis: { order: ["codex"] }, local_private: { order: ["ollama"] } });
    });
    const next = getSettings(db).models.roles;
    expect(Object.fromEntries(Object.entries(next).map(([role, { order }]) => [role, order]))).toEqual({
      // Both have one. In the order of now, and nobody when none is in both.
      chat: ["claude", "codex"], analysis: ["solum-local"],
      // Only the backup has one. Here they went by the list for all, and writing by the ones of its task, too.
      coding: ["codex"], quick_lookup: ["ollama"], writing: ["codex"],
      summary: [], local_private: ["ollama"],
    });
    expect([next.chat, next.quick_lookup]).toMatchObject([{ effort: "high", min: "light", max: "standard" }, { min: "light", max: "standard" }]);
    expect(settingsKept).toEqual(["models.roles"]);
  });

  it("counts roles and limits that cannot be read as the narrowest, whoever has them", async () => {
    const damage = () => { for (const field of ["roles", "reserves", "dailyTokenLimits", "tokenCapDay", "tierModels"]) raw(`models.${field}`, '"?"'); };
    for (const where of ["backup", "now"]) {
      db.sqlite.exec("DELETE FROM settings");
      if (where === "backup") damage();
      await restored(() => { db.sqlite.exec("DELETE FROM settings"); if (where === "now") damage(); });
      expect(getSettings(db).models, where).toMatchObject({ roles: { chat: { max: "light", order: ["solum-local"] } }, reserves: { claude: 90 }, dailyTokenLimits: { claude: 1 }, tokenCapDay: 1, tierModels: {} });
    }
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

  it("lets an old name decide nothing that has a value under the new one", async () => {
    raw("reprise.enabled", "false"); raw("connections.repriseCaptureEnabled", "true"); raw("memory.active", '"llm-wiki"'); raw("memory.activeSystem", '"memory-forest"');
    await restored(() => {});
    expect([value("connections.repriseCaptureEnabled"), value("memory.activeSystem")]).toEqual([true, "memory-forest"]);
    await restored(() => raw("reprise.enabled", "false"));
    expect(value("connections.repriseCaptureEnabled")).toBe(true);
    await restored(() => { db.sqlite.exec("DELETE FROM settings WHERE key = 'connections.repriseCaptureEnabled'"); raw("reprise.enabled", "false"); });
    expect(value("connections.repriseCaptureEnabled")).toBe(false);
  });

  it("leaves Setup and the answer about anonymous usage as they are here", async () => {
    const answers = () => ["general.onboardingCompleted", "privacy.telemetryAsked", "privacy.telemetryShare"].map(value);
    updateSettings(db, { general: { onboardingCompleted: true }, privacy: { telemetryAsked: true, telemetryShare: true } });
    await restored(() => updateSettings(db, { privacy: { telemetryShare: false } }));
    expect(answers()).toEqual([true, true, false]);
    updateSettings(db, { privacy: { telemetryShare: true } });
    await restored(() => db.sqlite.exec("DELETE FROM settings"));
    expect(answers()).toEqual([false, false, false]);
    await restored(() => updateSettings(db, { general: { onboardingCompleted: true }, privacy: { telemetryAsked: true, telemetryShare: false } }));
    expect(answers()).toEqual([true, true, false]);
  });

  it("on a new computer keeps what Solum starts with, brings every limit back, and says the rest", async () => {
    updateSettings(db, {
      connections: { repriseCaptureEnabled: true, mcpHttpEnabled: false }, advanced: { dataRetentionDays: 30 }, appearance: { theme: "dark" }, privacy: { excludeApps: ["Diary of mine"], gateStrictness: "strict" },
      models: { routingMode: "quota", defaultProvider: "claude", monthlyBudgetUsd: 5, tokenLimits: { claude: 9 }, providerPriority: ["ollama", "claude"] },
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
    const tools = (modes: Record<string, string>, digest = "d") => JSON.stringify(Object.entries(modes).map(([name, mode]) => ({ name, description: "", inputSchema: {}, readOnly: true, digest, mode, ...(mode === "free" && { warned: true, targets: ["call"], reach: "any" }) })));
    const put = (id: string, url: string, list: string, offs: number) => db.sqlite.prepare("INSERT OR REPLACE INTO mcp_servers (id, name, url, secrets, enabled, tools, last_check, offs) VALUES (?, ?, ?, '[]', 1, ?, '{}', ?)").run(id, id, url, list, offs);
    servers();
    put("known", "https://a.test/", tools({ a: "free", b: "free", c: "ask", gone: "ask", odd: "always", both: "free" }), 1);
    put("moved", "https://b.test/", tools({ a: "free" }), 0);
    put("theirs", "https://c.test/", tools({ a: "ask" }), 0);
    const before = servers().grants().chat;
    const status = await restored(() => {
      db.sqlite.exec("DELETE FROM mcp_servers");
      put("known", "https://a.test/", tools({ a: "ask", b: "off", c: "free", odd: "free", both: "free" }), 4);
      put("moved", "https://elsewhere.test/", tools({ a: "free" }), 0);
    });
    expect(status.serversOff).toEqual(["known", "moved", "theirs"]);
    expect(servers().list().map(({ id, enabled, offs, tools: all }) => [id, enabled, offs, all.map(({ mode }) => mode)])).toEqual([
      ["known", false, 5, ["ask", "off", "ask", "off", "off", "ask"]], ["moved", false, 1, ["off"]], ["theirs", false, 1, ["off"]],
    ]);
    // No yes that was for one call either, and none for everybody.
    expect(JSON.stringify(servers().list())).not.toMatch(/warned|targets|reach/);
    for (const { id } of servers().list()) servers().setEnabled(id, true);
    expect(servers().grants().chat).not.toBe(before);
  });

  it("leaves the sign-in at an MCP server as it is here", async () => {
    const files = new Credentials(workspace, "credentials-mcp"), issuer = "https://id.test/", url = "https://a.test/";
    const signedIn = async (file: string) => { await files.add(file, JSON.stringify({ url, issuer, tokens: { access: "made-up" } })); return { state: "in", issuer, file, asked: ["read"] }; };
    const put = (id: string, account: object | null) => db.sqlite.prepare("INSERT OR REPLACE INTO mcp_servers (id, name, url, secrets, enabled, tools, last_check, account) VALUES (?, ?, ?, '[]', 1, '[]', '{}', ?)").run(id, id, url, account && JSON.stringify(account));
    const states = () => new McpServers(db).list().map(({ id, enabled, account }) => [id, enabled, account?.state]);
    new McpServers(db);
    put("a renewed", await signedIn("then-a")); put("b out", await signedIn("then-b")); put("c none", null); put("d wants none", { state: "needed" }); put("e only then", await signedIn("then-e"));
    const status = await restored(async () => {
      db.sqlite.exec("DELETE FROM mcp_servers");
      // A new token has a new file, and signing out takes the file away.
      for (const file of ["then-a", "then-b"]) await files.delete(file);
      put("a renewed", await signedIn("now-a")); put("b out", { state: "out", issuer }); put("c none", await signedIn("now-c")); put("d wants none", null);
    });
    expect(states()).toEqual([["a renewed", false, "in"], ["b out", false, "out"], ["c none", false, "in"], ["d wants none", false, undefined], ["e only then", false, "needed"]]);
    expect(status.serversOff).toHaveLength(5);
    // Not even when the file is still there: this workspace has no such server.
    expect(JSON.stringify(db.sqlite.prepare("SELECT account FROM mcp_servers WHERE id = 'e only then'").get())).not.toContain("then-e");

    // From before there were sign-ins.
    db.sqlite.exec("ALTER TABLE mcp_servers DROP COLUMN account");
    await restored(async () => { new McpServers(db); put("a renewed", await signedIn("later")); });
    expect(states()[0]).toEqual(["a renewed", false, "in"]);
    // And over a workspace from then.
    await restored(() => db.sqlite.exec("ALTER TABLE mcp_servers DROP COLUMN account"));
    expect(states()[0]).toEqual(["a renewed", false, undefined]);
  });

  it("says no more about the limits of an account than what is known now", async () => {
    const now = new Date(), later = new Date(now.getTime() + 3_600_000).toISOString();
    const say = (model: string, usedPct: number) => new LimitLog(db).save(model, [{ window: "five_hour", usedPct, reached: usedPct === 100, resetsAt: later }], { answered: false, now });
    const known = () => new LimitLog(db).list(now).map(({ model, usedPct, reached }) => [model, usedPct, reached]);
    say("claude", 100); say("codex", 10);
    await restored(() => { db.sqlite.exec("DELETE FROM model_limits"); say("claude", 5); });
    expect(known()).toEqual([["claude", 5, false]]);
    await restored(() => db.sqlite.exec("DROP TABLE model_limits"));
    expect(known()).toEqual([]);
    await restored(() => say("codex", 100));
    expect(known()).toEqual([["codex", 100, true]]);
  });

  it.each([
    [{ sync: true, out: ["codex"] }, { sync: true, out: ["cursor"] }, { sync: true, out: ["codex", "cursor"] }], [undefined, { sync: false, out: [] }, { sync: false, out: [] }],
    [{ sync: false, out: [] }, undefined, { sync: false, out: [] }], [{ sync: true, out: [] }, "{", { sync: false, out: [] }], ["{", undefined, { sync: false, out: [] }],
  ])("means new servers only for the CLIs of both: %j over %j gives %j", async (backup, now, after) => {
    const choose = (to: unknown) => { db.sqlite.exec("DELETE FROM settings WHERE key = 'extensions.choices'"); if (to) raw("extensions.choices", typeof to === "string" ? to : JSON.stringify(to)); };
    choose(backup);
    await restored(() => choose(now));
    expect(db.getSetting("extensions.choices")).toEqual(after);
  });

  it("brings messages back that wait for a connection, and sends none of them, though waiting is on in both", async () => {
    updateSettings(db, { models: { whenOffline: "wait" } });
    const sent: string[] = [], place = { at: "provider", name: "Claude" } as const, queue = () => new ChatQueue(db, async ({ message }) => { sent.push(message); }, Date.now, () => "10.0.0.2");
    const put = (message: string) => queue().add({ message, chosen: "claude", modelId: "claude", web: false, files: [], consent: queue().consent(), reach: { to: [{ model: "claude", place }], fallback: false, budget: 0, limits: [0] } })!.conversation.id;
    const ids = [put("Taken back since"), put("On its way")];
    db.sqlite.exec("UPDATE chat_queue SET state = 'sending', claim = 'x' WHERE message = 'On its way'");
    await restored(() => { db.sqlite.exec("DELETE FROM chat_queue"); });
    expect(value("models.whenOffline")).toBe("wait");
    await queue().run(new AbortController().signal);
    expect(ids.flatMap((id) => queue().of(id)).map(({ message, state }) => [message, state])).toEqual([["Taken back since", "held"], ["On its way", "held"]]);
    expect(sent).toEqual([]);
    // One that is written now is a new yes.
    put("New");
    await queue().run(new AbortController().signal);
    expect(sent).toEqual(["New"]);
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


  it("brings back what was being answered as questions without an answer, and nothing of who was to answer them", async () => {
    const id = new Conversations(db).touch(undefined, "Plan a trip", "claude", false)!;
    installHomeConversationSchema(db);
    const beside = db.sqlite.prepare(`INSERT INTO home_aside (active_id, active_message, active_private, active_files, active_model, active_effort, active_phase, active_started, active_call, active_owner, active_workspace, active_partial, active_answer)
      VALUES (?, ?, ?, '["f1"]', 'claude', 'high', ?, '2026-12-31T10:00:00.000Z', 'call', 77, 'w', ?, ?)`);
    beside.run("trip", "Plan a trip", 1, "running", "Day one", null);
    beside.run("list", "Write a list", 0, "cancelling", null, null);
    beside.run("done", "What is 2 + 2?", 0, "running", null, 5);
    db.sqlite.prepare("UPDATE home_conversation SET conversation_id = ?, draft = 'Half a', draft_model = 'claude', active_id = 'tents', active_message = 'Compare ten tents', active_private = 0, active_model = 'claude', active_phase = 'waiting', active_started = '2026-12-31T10:01:00.000Z', active_call = 'c', active_owner = 77, active_workspace = 'w', active_clear_revision = 3, active_turn_count = 0").run(id);
    const rows = () => ["home_aside", "home_conversation"].flatMap((table) => db.sqlite.prepare(`SELECT active_message AS message, active_private AS here, active_phase AS phase, active_end AS "end", active_partial AS partial, active_model AS model, active_call AS call, active_owner AS owner FROM ${table} WHERE active_id IS NOT NULL ORDER BY active_id DESC`).all());
    await restored(() => {});
    const over = { phase: "interrupted", model: null, call: null, owner: null };
    expect(rows()).toEqual([
      { ...over, message: "Plan a trip", here: 1, end: "interrupted", partial: "Day one" }, { ...over, message: "Write a list", here: 0, end: "stopped", partial: null },
      { ...over, message: "Compare ten tents", here: 0, end: "interrupted", partial: null },
    ]);
    expect(db.sqlite.prepare("SELECT draft, draft_model FROM home_conversation").get()).toEqual({ draft: "Half a", draft_model: null });

    // An earlier Solum wrote only how many turns there were when it began, and had nothing beside it.
    db.sqlite.exec("DROP TABLE home_aside");
    for (const column of ["active_answer", "active_partial", "active_end", "active_restored", "active_additions"]) db.sqlite.exec(`ALTER TABLE home_conversation DROP COLUMN ${column}`);
    const old = (turns: number) => { db.sqlite.prepare("UPDATE home_conversation SET active_id = 'heron', active_message = 'What is a heron?', active_phase = 'running', active_started = 'x', active_turn_count = ?").run(turns); };
    old(0);
    await restored(() => {});
    expect(db.sqlite.prepare("SELECT active_message, active_phase FROM home_conversation").get()).toEqual({ active_message: "What is a heron?", active_phase: "interrupted" });
    db.transaction(() => new Conversations(db).addInTransaction(id, { message: "What is a heron?", reply: "A bird.", modelUsed: "claude", onDevice: false, context: [], files: [] }));
    old(0);
    await restored(() => {});
    expect(db.sqlite.prepare("SELECT active_id, active_message FROM home_conversation").get()).toEqual({ active_id: null, active_message: null });
  });

  it("never switches private mode off that is on by now for the conversation, for a message or for a project", async () => {
    const chats = () => new Conversations(db), home = () => db.sqlite.prepare("SELECT private_mode FROM home_conversation").get()!.private_mode;
    chats(); installHomeConversationSchema(db);
    const { id } = chats().add(undefined, { message: "Call Kim", reply: "Yes", modelUsed: "claude", onDevice: false, context: [], files: [] })!, project = db.createRecord({ type: "project", title: "Garden", provenance: "user_direct" }).id;
    await restored(() => {
      db.sqlite.exec("UPDATE home_conversation SET private_mode = 1; UPDATE conversation_turns SET private_mode = 1"); setProjectRules(db, project, { privateMode: true, programs: ["claude"] });
    });
    expect([home(), chats().turns(id)[0]!.privateMode, projectRules(db, project)]).toEqual([1, true, { privateMode: true, programs: ["claude"] }]);
    // Switched off since the backup, it comes back on, as it was then.
    await restored(() => { db.sqlite.exec("UPDATE conversation_turns SET private_mode = 0"); setProjectRules(db, project, { privateMode: false }); });
    expect([chats().turns(id)[0]!.privateMode, projectRules(db, project).privateMode]).toEqual([true, true]);
    // From a version that did not know of it.
    db.sqlite.exec("DROP INDEX idx_conversation_turns_private; ALTER TABLE conversation_turns DROP COLUMN private_mode; ALTER TABLE home_conversation DROP COLUMN private_mode");
    await restored(() => { chats(); installHomeConversationSchema(db); db.sqlite.exec("UPDATE home_conversation SET private_mode = 1; UPDATE conversation_turns SET private_mode = 1"); });
    expect([home(), chats().turns(id)[0]!.privateMode]).toEqual([1, true]);
  });

  it("gives a saved answer case that it narrows a new revision, so a result of before keeps out", async () => {
    new AnswerEvalCases(db);
    db.sqlite.prepare("INSERT INTO answer_eval_cases (id, created_at, updated_at, revision, question, cited, model, task, rules, expectation, source, run_with, on_device) VALUES ('one', 'x', 'x', 1, 'When does the heron fly?', '{\"recordIds\":[],\"pageIds\":[]}', 'claude', NULL, NULL, '{\"kind\":\"says-it-does-not-know\"}', '{\"feedbackId\":\"f\",\"conversationId\":\"c\",\"turnId\":1,\"rating\":\"down\"}', 'claude', 0)").run();
    const before = new AnswerEvalCases(db).get("one")!;
    await restored(() => { db.sqlite.prepare("UPDATE answer_eval_cases SET run_with = 'solum-local', revision = revision + 1 WHERE id = 'one'").run(); });
    const cases = new AnswerEvalCases(db), after = cases.get("one")!;
    expect([after.runWith, after.revision]).toEqual(["solum-local", before.revision + 1]);
    expect(cases.note(before, { at: "2030-01-01T00:00:00.000Z", outcome: "pass", model: "claude", answer: "On Friday." })).toBe(false);
    expect(cases.note(after, { at: "2030-01-01T00:00:00.000Z", outcome: "pass", model: "solum-local", answer: "On Friday." })).toBe(true);
  });

  it("gives back nothing of the budget that was used up since", async () => {
    const call = (costUsd: number, at: string) => new UsageLog(db).record({ at, model: "codex", task: "chat", reason: "", status: "ok", inputTokens: 1, cachedInputTokens: 0, outputTokens: 1, usageSource: "measured", costUsd, durationMs: 1 }).id;
    updateSettings(db, { models: { monthlyBudgetUsd: 5 } });
    const now = new Date(2026, 5, 20), ids = [call(1, new Date(2026, 5, 10).toISOString())];
    await restored(() => ids.push(call(4, new Date(2026, 5, 15).toISOString())));
    expect(new UsageLog(db).list().map(({ id }) => id)).toEqual(ids.reverse());
    expect(budgetStatus(db, now)).toMatchObject({ spentUsd: 5, usedUp: true });
  });

  it("leaves the profiles of now and their folders as they are, and brings the others back for no folder", async () => {
    const profiles = () => new ProjectProfileStore(db);
    const open = { models: { defaultProvider: "codex" }, allowedProviders: ["codex", "claude"] }, shut = { allowedProviders: ["ollama"] };
    profiles().updateProfile("default", { overrides: open });
    const kept = profiles().createProfile({ name: "Kept", overrides: open }), gone = profiles().createProfile({ name: "Gone", extends: kept.id, overrides: { harness: { global: "Written by hand." } } });
    profiles().bindFolder("/kept", kept.id); profiles().bindFolder("/gone", gone.id); profiles().bindFolder("/unbound", kept.id);
    let made = "";
    await restored(() => {
      profiles().deleteProfile(gone.id); profiles().unbindFolder("/unbound");
      profiles().updateProfile("default", { overrides: {} }); profiles().updateProfile(kept.id, { overrides: shut });
      made = profiles().createProfile({ name: "Made", overrides: shut }).id;
      profiles().bindFolder("/made", made);
    });
    expect(profiles().list().map(({ name, overrides }) => [name, overrides])).toEqual([["Default", {}], ["Gone", { harness: { global: "Written by hand." } }], ["Kept", shut], ["Made", shut]]);
    expect(profiles().resolve(gone.id).values).toMatchObject(shut);
    expect(["/kept", "/made", "/gone", "/unbound"].map((dir) => profiles().profileForFolder(dir))).toEqual([kept.id, made, "default", "default"]);
  });

  it("lets a default profile of a backup decide nothing where there was none", async () => {
    const all = () => new ProjectProfileStore(db);
    all().updateProfile("default", { overrides: { models: { defaultProvider: "codex" } } });
    const mine = all().createProfile({ name: "Mine" });
    all().bindFolder("/mine", mine.id);
    await restored(() => db.sqlite.exec("DROP TABLE project_profiles; DROP TABLE project_profile_folders"));
    expect(all().list().map(({ name, overrides }) => [name, overrides])).toEqual([["Default", {}], ["Mine", {}]]);
    expect(all().bindings()).toEqual([]);
  });

  it("is as narrow from an encrypted backup, from the same one again, and with everything that solumd has made in the database", async () => {
    await new SchedulerEngine(db).init();
    await encryptBackups(db, "a passphrase that is long", null);
    updateSettings(db, { connections: { repriseCaptureEnabled: true } });
    const { name } = await createBackup(db, folder);
    updateSettings(db, { connections: { repriseCaptureEnabled: false }, scheduler: { enabled: false, timeZone: "Asia/Seoul" } });
    for (let time = 1; time <= 2; time++) {
      await prepareRestore(db, folder, name, undefined, "a passphrase that is long");
      db.close();
      expect(await applyRestore(workspace), `time ${time}`).toMatchObject({ done: true, settingsKept: ["connections.repriseCaptureEnabled", "scheduler.enabled"] });
      db = new OneDb({ workspaceDir: workspace });
      expect([getSettings(db).connections.repriseCaptureEnabled, getSettings(db).scheduler.enabled]).toEqual([false, false]);
    }
  }, 20_000);

  it("does not begin with a database that it cannot read, and leaves everything as it was", async () => {
    db.sqlite.exec("PRAGMA foreign_keys = OFF; DROP TABLE scheduler_jobs");
    const { name } = await createBackup(db, folder);
    db.createRecord({ id: "since", type: "note", title: "since", provenance: "user_direct" });
    await prepareRestore(db, folder, name);
    db.close();
    expect(await applyRestore(workspace)).toMatchObject({ done: false, problem: "This backup is damaged: its database is not sound." });
    db = new OneDb({ workspaceDir: workspace });
    expect(db.getRecord("since")).toBeTruthy();
    expect(readdirSync(workspace).filter((entry) => entry.startsWith("before-restore-"))).toEqual([]);
    expect((await listBackups(db, folder)).length).toBe(1);
  });

  it.each(["now", "backup"])("does not stop at plugins or tools that cannot be read in %s, and allows none of them", async (where) => {
    new McpServers(db);
    const good = () => { db.setSetting(PLUGIN_DIRS_KEY, { mine: "/plugins/mine" }); db.sqlite.exec("DELETE FROM mcp_servers"); db.sqlite.exec(`INSERT INTO mcp_servers (id, name, url, secrets, enabled, tools, last_check) VALUES ('s', 's', 'https://a.test/', '[]', 1, '[{"name":"a","digest":"d","mode":"free"}]', '{}')`); };
    const bad = () => db.sqlite.exec("UPDATE mcp_servers SET tools = '[null]'");
    good();
    if (where === "backup") bad();
    // No backup is made of a workspace whose plugins cannot be read.
    expect(await restored(() => { good(); if (where === "now") { bad(); raw(PLUGIN_DIRS_KEY, "{"); } })).toMatchObject({ done: true });
    expect(db.getSetting(PLUGIN_DIRS_KEY)).toEqual(where === "now" ? {} : { mine: "/plugins/mine" });
    expect(new McpServers(db).list()[0]!.tools.filter(({ mode }) => mode !== "off")).toEqual([]);
  });

  it("counts a database that is damaged like none, and keeps none of its notes about that from the backup", async () => {
    updateSettings(db, { connections: { repriseCaptureEnabled: true, mcpHttpEnabled: false }, models: { defaultProvider: "claude" }, appearance: { theme: "dark" } });
    db.setSetting("database.recovery", { outcome: "restored" }); db.setSetting(PLUGIN_DIRS_KEY, { mine: "/plugins/mine" });
    const { name } = await createBackup(db, folder);
    await prepareRestore(db, folder, name);
    db.close();
    writeFileSync(join(workspace, "solum.db"), Buffer.alloc(8192, 7));
    expect(await applyRestore(workspace)).toMatchObject({ done: true, settingsKept: ["models.defaultProvider", "connections.repriseCaptureEnabled"], pluginsLeftOut: ["mine"] });
    db = new OneDb({ workspaceDir: workspace });
    expect([value("connections.repriseCaptureEnabled"), value("connections.mcpHttpEnabled"), value("models.defaultProvider"), value("appearance.theme"), db.getSetting("database.recovery")]).toEqual([false, false, "solum-local", "dark", null]);
  });

  it("leaves what this Solum does not know as it is here, such as switches of a newer one", async () => {
    // The newer one allows both at first, so a row that is gone would switch them on.
    for (const [key, text] of [["privacy.newerLocalOnly", "true"], ["privacy.newerWebSearch", "false"], ["privacy.newerSame", "false"], ["privacy.newerGone", "true"]]) raw(key!, text!);
    await restored(() => { raw("privacy.newerWebSearch", "true"); raw("privacy.newerSinceThen", "false"); db.sqlite.exec("DELETE FROM settings WHERE key = 'privacy.newerGone'"); });
    expect(db.sqlite.prepare("SELECT key, value FROM settings WHERE key LIKE 'privacy.newer%' ORDER BY key").all().map(({ key, value }) => [key, value]))
      .toEqual([["privacy.newerLocalOnly", "true"], ["privacy.newerSame", "false"], ["privacy.newerSinceThen", "false"], ["privacy.newerWebSearch", "true"]]);
  });

  it("does not go on to plain backups when it cannot read how they are encrypted now", async () => {
    await restored(() => raw(ENCRYPTION_KEY, "{"));
    await expect(createBackup(db, folder)).rejects.toThrow();
    expect(readdirSync(folder)).toHaveLength(1);
  });
});

describe("no row for a setting that is no choice of the user (#939)", () => {
  it("leaves the rows of chosen settings as they were around a restore", async () => {
    updateSettings(db, { appearance: { theme: "dark" }, privacy: { gateStrictness: "strict" }, advanced: { dataRetentionDays: 30 } });
    // Set back to the default of today: no row stays for it.
    updateSettings(db, { general: { defaultLandingView: "Home" } });
    updateSettings(db, { general: { defaultLandingView: "Dashboard" } });
    const rows = () => db.sqlite.prepare("SELECT key, value FROM settings ORDER BY key").all() as { key: string; value: string }[];
    const chosen = ["advanced.dataRetentionDays", "appearance.theme", "privacy.gateStrictness"];
    expect(rows().map(({ key }) => key)).toEqual(chosen);
    const before = rows();
    await restored(() => { updateSettings(db, { appearance: { theme: "system" } }); });
    // The restore writes an explicit Off for automatic meeting summaries, which is not the default of today.
    const settingsRows = () => rows().filter(({ key }) => {
      const [section, field] = key.split(".") as [string, string];
      return Object.hasOwn(DEFAULT_SOLUM_SETTINGS, section) && Object.hasOwn(DEFAULT_SOLUM_SETTINGS[section as keyof typeof DEFAULT_SOLUM_SETTINGS], field);
    });
    expect(settingsRows().filter(({ key }) => key !== "privacy.meetingAutoSummary")).toEqual(before);
    expect(getSettings(db).privacy.meetingAutoSummary).toBe("off");
    expect(getSettings(db).appearance.theme).toBe("dark");
    expect(getSettings(db).general.defaultLandingView).toBe("Dashboard");
  });
});
