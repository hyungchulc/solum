import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { OneDb } from "../db/oneDb.js";
import { DEFAULT_SOLUM_SETTINGS } from "../settings/settings.js";
import { installTaskLifecycleSchema, TASKS_DO_NOT_CARE } from "./taskLifecycleSchema.js";

let root: string, db: OneDb;
beforeEach(() => { root = mkdtempSync(join(tmpdir(), "solum-task-schema-")); db = new OneDb({ workspaceDir: root }); });
afterEach(() => { db.close(); rmSync(root, { recursive: true, force: true }); });
const revision = () => db.sqlite.prepare("SELECT revision FROM task_api_policy").get()!.revision as number;
/** Whether saving, changing and removing a setting makes waiting proposals stale. */
function moves(key: string): boolean[] {
  return ["\"first\"", "\"second\"", undefined].map((value) => {
    const before = revision();
    if (value) db.sqlite.prepare("INSERT INTO settings (key, value, updated_at) VALUES (?, ?, '') ON CONFLICT (key) DO UPDATE SET value = excluded.value").run(key, value);
    else db.sqlite.prepare("DELETE FROM settings WHERE key = ?").run(key);
    return revision() !== before;
  });
}

it("makes proposals stale for every setting about who gets a Task, what may leave and which limits count, and for no other", () => {
  installTaskLifecycleSchema(db);
  const stale: string[] = [];
  for (const [section, fields] of Object.entries(DEFAULT_SOLUM_SETTINGS)) for (const field of Object.keys(fields)) {
    const key = `${section}.${field}`, moved = moves(key);
    expect(new Set(moved).size, key).toBe(1);
    if (moved[0]) stale.push(key);
  }
  // A new setting is here until somebody has decided that it is none of these three things.
  expect(stale.sort()).toEqual([
    "models.autoDifficulty", "models.autoFallbackOnRateLimit", "models.autoTaskProposals", "models.dailyTokenLimits", "models.defaultProvider", "models.learnsConsent", "models.monthlyBudgetUsd", "models.openaiAuthMode",
    "models.providerPriority", "models.quotaTurns", "models.reasoningEffort", "models.reserves", "models.roles", "models.routingMode", "models.taskOverrides", "models.tierModels", "models.tokenCapDay", "models.tokenCapMonth", "models.tokenLimits", "models.whenOffline",
    "privacy.flagSuspiciousDirectives", "privacy.gateStrictness", "privacy.homeLocalOnly", "privacy.homeWebSearch", "privacy.meetingAutoSummary", "privacy.pictureOutside", "privacy.privateLocalOnly", "privacy.privateMode", "privacy.privateNames", "privacy.telemetryCollectionAuthorized", "privacy.telemetryShare",
    "usage.resetDayOfMonth",
  ].sort());
  expect(moves("privacy.somethingNew")).toEqual([true, true, true]);
  for (const key of TASKS_DO_NOT_CARE) expect(Object.hasOwn(DEFAULT_SOLUM_SETTINGS[key.split(".")[0] as "models"], key.split(".")[1]!), key).toBe(true);
});

it("replaces the triggers of an earlier version once, and draws nothing again after that", () => {
  installTaskLifecycleSchema(db);
  db.sqlite.exec("DROP TRIGGER task_api_policy_update; CREATE TRIGGER task_api_policy_update AFTER UPDATE ON settings WHEN OLD.value<>NEW.value AND NEW.key LIKE 'usage.%' BEGIN UPDATE task_api_policy SET revision=revision+1 WHERE singleton=1; END");
  installTaskLifecycleSchema(db);
  expect(moves("usage.showCompactIndicator")).toEqual([false, false, false]);
  const drawn = () => db.sqlite.prepare("PRAGMA schema_version").get()!.schema_version, before = drawn();
  installTaskLifecycleSchema(db);
  expect(drawn()).toBe(before);
});
