import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AgentInbox } from "../adapters/agentInbox.js";
import { LimitLog, type ModelLimit } from "../models/limits.js";
import { UsageLog } from "../models/usage.js";
import { updateSettings } from "../settings/settings.js";
import type { ModelProviderInfo } from "../types.js";
import { OneDb } from "./oneDb.js";
import { taskRoutingEnvironmentFrom, taskRoutingEnvironmentSnapshot, hasLocalTaskExecutor, quotaHeadroomOfLimits, taskRoutingEnvironmentOf } from "./taskRoutingEnvironment.js";
import { resolveRecordTaskRouting } from "./taskRoutingStore.js";

const HOUR = 3_600_000;
const now = new Date("2030-01-10T12:00:00.000Z");
const ago = (hours: number) => new Date(now.getTime() - hours * HOUR).toISOString();
const ahead = (hours: number) => new Date(now.getTime() + hours * HOUR).toISOString();

const reading = (model: string, window: ModelLimit["window"], usedPct: number, more: Partial<ModelLimit> = {}): ModelLimit => ({
  model, window, usedPct, reached: false, over: false, room: false, at: ago(0.5), resetsAt: ahead(120), ...more,
});
/** A fresh weekly report with plenty left: confirmed room for one provider. */
const roomy = (model: string, more: Partial<ModelLimit> = {}) => [
  reading(model, "five_hour", 20, { resetsAt: ahead(2) }),
  reading(model, "seven_day", 20, { resetsAt: ahead(120), ...more }),
];

const localModel: ModelProviderInfo = { id: "ollama/llama3", name: "llama3 (Ollama)", kind: "local", command: "ollama", model: "llama3", available: true, note: "Runs on this computer." };
const cloudCli: ModelProviderInfo = { id: "claude", name: "Claude", kind: "cli", command: "claude", available: true, note: "Runs through the claude command." };
const builtin: ModelProviderInfo = { id: "solum-local", name: "Solum Local", kind: "builtin", available: true, note: "Offline workspace search and live dashboards." };
const elsewhere: ModelProviderInfo = { id: "ollama/qwen", name: "qwen (Ollama)", kind: "api", command: "ollama", model: "qwen", available: true, note: "Runs on another computer." };
const missing: ModelProviderInfo = { id: "codex", name: "Codex", kind: "cli", command: "codex", available: false, note: "Command unavailable on PATH." };

describe("quota headroom from the last limit reports", () => {
  it("is unknown without a provider or a report, and never optimistically true", () => {
    expect(quotaHeadroomOfLimits([], ["codex", "claude"], {}, now)).toBe("unknown");
    expect(quotaHeadroomOfLimits(roomy("codex"), [], {}, now)).toBe("unknown");
    expect(quotaHeadroomOfLimits(roomy("codex"), ["claude"], {}, now)).toBe("unknown");
    expect(quotaHeadroomOfLimits([], ["codex"], {}, now)).toBe("unknown");
  });

  it("is confirmed true only for a fresh report that leaves room above the reserve", () => {
    expect(quotaHeadroomOfLimits(roomy("codex"), ["codex", "claude"], {}, now)).toBe(true);
    // One provider with confirmed room is enough, even when another is at its limit.
    expect(quotaHeadroomOfLimits([...roomy("codex"), reading("claude", "seven_day", 100, { reached: true, resetsAt: ahead(48) })], ["codex", "claude"], {}, now)).toBe(true);
  });

  it("stays unknown for an old report, a five-hour report alone, or a report without a reset", () => {
    // The weekly report is older than a fifth of its window: it says nothing about now.
    expect(quotaHeadroomOfLimits(roomy("codex", { at: ago(40) }), ["codex"], {}, now)).toBe("unknown");
    // A fresh five-hour window with lots left says nothing about the week it is part of (as in roomOf).
    expect(quotaHeadroomOfLimits([reading("codex", "five_hour", 10, { resetsAt: ahead(2) })], ["codex"], {}, now)).toBe("unknown");
    // No reset time: nobody can tell how long the room lasts, so it is not confirmed.
    const noReset = reading("codex", "seven_day", 20, { resetsAt: undefined });
    expect(quotaHeadroomOfLimits([noReset], ["codex"], {}, now)).toBe("unknown");
    // A report from the future (the clock was set back) is not used.
    expect(quotaHeadroomOfLimits(roomy("codex", { at: ahead(1) }), ["codex"], {}, now)).toBe("unknown");
  });

  it("is false only when every cloud provider is known to have no room for automatic work", () => {
    const reached = reading("codex", "seven_day", 100, { reached: true, resetsAt: ahead(48) });
    expect(quotaHeadroomOfLimits([reached], ["codex"], {}, now)).toBe(false);
    // Reached, but the other provider never reported: not exhausted, unknown.
    expect(quotaHeadroomOfLimits([reached], ["codex", "claude"], {}, now)).toBe("unknown");
    // Only the kept reserve is left: no automatic work may use it.
    const inReserve = reading("codex", "seven_day", 95, { resetsAt: ahead(120) });
    expect(quotaHeadroomOfLimits([inReserve], ["codex"], {}, now)).toBe(false);
    // With the reserve set to 0 by the user, the same 5% is room.
    expect(quotaHeadroomOfLimits([inReserve], ["codex"], { codex: 0 }, now)).toBe(true);
    // An old report that said the limit was reached still stands until the reset it named.
    expect(quotaHeadroomOfLimits([{ ...reached, at: ago(40) }], ["codex"], {}, now)).toBe(false);
    // Its reset has passed (over): what runs now is not known.
    expect(quotaHeadroomOfLimits([{ ...reached, over: true, resetsAt: ago(1) }], ["codex"], {}, now)).toBe("unknown");
  });
});

describe("which detected models run a task on this computer", () => {
  it("counts a local model available now or a CLI program on this computer only", () => {
    expect(hasLocalTaskExecutor([localModel])).toBe(true);
    expect(hasLocalTaskExecutor([cloudCli])).toBe(true);
    expect(hasLocalTaskExecutor([localModel, missing])).toBe(true);
    expect(hasLocalTaskExecutor([builtin])).toBe(false);
    expect(hasLocalTaskExecutor([elsewhere])).toBe(false);
    expect(hasLocalTaskExecutor([missing])).toBe(false);
    expect(hasLocalTaskExecutor([])).toBe(false);
  });
});

describe("the routing environment assembled from readings", () => {
  it("states both availability flags and is fail-closed when nothing is confirmed", () => {
    expect(taskRoutingEnvironmentFrom({ now })).toEqual({ localAvailable: false, cloudAvailable: false, hasQuotaHeadroom: "unknown" });
    expect(taskRoutingEnvironmentFrom({ localExecutor: true, cloudAgent: true, now })).toEqual({
      localAvailable: true, cloudAvailable: true, hasQuotaHeadroom: "unknown",
    });
  });

  it("maps private mode to privateOnly and only with privateLocalOnly to localOnly as well", () => {
    expect(taskRoutingEnvironmentFrom({ privateMode: true, now })).toMatchObject({ privateOnly: true });
    expect(taskRoutingEnvironmentFrom({ privateMode: true, now })).not.toHaveProperty("localOnly");
    expect(taskRoutingEnvironmentFrom({ privateMode: true, privateLocalOnly: true, now })).toMatchObject({ privateOnly: true, localOnly: true });
    // Without private mode, privateLocalOnly does nothing (as in privateMode(db)).
    expect(taskRoutingEnvironmentFrom({ privateLocalOnly: true, now })).not.toHaveProperty("localOnly");
    expect(taskRoutingEnvironmentFrom({ privateLocalOnly: true, now })).not.toHaveProperty("privateOnly");
  });

  it("sets offline only when offline is proven", () => {
    expect(taskRoutingEnvironmentFrom({ offline: true, now })).toMatchObject({ offline: true });
    expect(taskRoutingEnvironmentFrom({ offline: false, now })).not.toHaveProperty("offline");
    expect(taskRoutingEnvironmentFrom({ now })).not.toHaveProperty("offline");
  });

  it("treats a used-up budget or a cap for all models as no cloud headroom", () => {
    expect(taskRoutingEnvironmentFrom({ limits: roomy("codex"), cloudProviders: ["codex"], now }).hasQuotaHeadroom).toBe(true);
    expect(taskRoutingEnvironmentFrom({ limits: roomy("codex"), cloudProviders: ["codex"], budgetExhausted: true, now }).hasQuotaHeadroom).toBe(false);
  });

  it("feeds the resolver honestly: unknown quota and no confirmed cloud agent never pick cloud", () => {
    const task = { id: "t1", type: "task" as const, properties: {} };
    expect(resolveRecordTaskRouting(task, taskRoutingEnvironmentFrom({ now })).resolution).toMatchObject({
      target: "manual_required", reason: "cloud_unavailable",
    });
    expect(resolveRecordTaskRouting(task, taskRoutingEnvironmentFrom({ localExecutor: true, now })).resolution).toMatchObject({
      target: "local", reason: "cloud_unavailable",
    });
    // A connected cloud agent with no fresh quota report stays local: unknown quota withholds cloud.
    expect(resolveRecordTaskRouting(task, taskRoutingEnvironmentFrom({ localExecutor: true, cloudAgent: true, now })).resolution).toMatchObject({
      target: "local", reason: "cloud_quota_unknown",
    });
    // Fresh confirmed room on a connected cloud agent routes Auto to cloud.
    expect(resolveRecordTaskRouting(task, taskRoutingEnvironmentFrom({ localExecutor: true, cloudAgent: true, limits: roomy("codex"), cloudProviders: ["codex"], now })).resolution).toMatchObject({
      target: "cloud", reason: "cloud_selected",
    });
    // Private mode keeps it local, whatever the quota says.
    expect(resolveRecordTaskRouting(task, taskRoutingEnvironmentFrom({
      privateMode: true, localExecutor: true, cloudAgent: true, limits: roomy("codex"), cloudProviders: ["codex"], now,
    })).resolution).toMatchObject({ target: "local", reason: "private_only" });
  });
});

describe("the routing environment read from One DB", () => {
  let dir: string;
  let db: OneDb;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "solum-routing-env-"));
    db = new OneDb({ workspaceDir: dir });
  });
  afterEach(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const saveLimit = (model: string, window: string, usedPct: number, { reached = false, resetsAt, at = ago(0.5) }: { reached?: boolean; resetsAt?: string; at?: string } = {}) => {
    new LimitLog(db);
    db.sqlite.prepare("INSERT OR REPLACE INTO model_limits (model, window, used_pct, reached, resets_at, known_as, at) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(model, window, usedPct, reached ? 1 : 0, resetsAt ?? null, resetsAt ?? null, at);
  };

  it("confirms nothing in a fresh workspace and leaves no table behind", () => {
    const env = taskRoutingEnvironmentOf(db, { now, offline: false });
    expect(env).toEqual({ localAvailable: false, cloudAvailable: false, hasQuotaHeadroom: "unknown" });
    for (const table of ["model_limits", "model_usage", "inbox_agents"]) {
      expect(db.sqlite.prepare("SELECT 1 FROM sqlite_schema WHERE name = ?").get(table)).toBeUndefined();
    }
  });

  it("counts a local executor only from the models detected now", () => {
    expect(taskRoutingEnvironmentOf(db, { now, offline: false }).localAvailable).toBe(false);
    expect(taskRoutingEnvironmentOf(db, { now, offline: false, models: [missing, builtin] }).localAvailable).toBe(false);
    expect(taskRoutingEnvironmentOf(db, { now, offline: false, models: [missing, localModel] }).localAvailable).toBe(true);
    expect(taskRoutingEnvironmentOf(db, { now, offline: false, models: [cloudCli] }).localAvailable).toBe(true);
  });

  it("takes private mode from the privacy settings, and does not map Home chats' local-only setting", () => {
    updateSettings(db, { privacy: { homeLocalOnly: true } });
    expect(taskRoutingEnvironmentOf(db, { now, offline: false })).not.toHaveProperty("localOnly");
    expect(taskRoutingEnvironmentOf(db, { now, offline: false })).not.toHaveProperty("privateOnly");

    updateSettings(db, { privacy: { privateMode: true } });
    expect(taskRoutingEnvironmentOf(db, { now, offline: false })).toMatchObject({ privateOnly: true });
    expect(taskRoutingEnvironmentOf(db, { now, offline: false })).not.toHaveProperty("localOnly");

    updateSettings(db, { privacy: { privateLocalOnly: true } });
    expect(taskRoutingEnvironmentOf(db, { now, offline: false })).toMatchObject({ privateOnly: true, localOnly: true });

    updateSettings(db, { privacy: { privateMode: false } });
    expect(taskRoutingEnvironmentOf(db, { now, offline: false })).not.toHaveProperty("localOnly");
    expect(taskRoutingEnvironmentOf(db, { now, offline: false })).not.toHaveProperty("privateOnly");
  });

  it("reads quota headroom from the stored limit reports of the user's cloud providers", () => {
    // Default provider list: codex and claude are cloud; ollama is local and not a cloud provider.
    saveLimit("codex", "five_hour", 20, { resetsAt: ahead(2) });
    saveLimit("codex", "seven_day", 20, { resetsAt: ahead(120) });
    expect(taskRoutingEnvironmentOf(db, { now, offline: false }).hasQuotaHeadroom).toBe(true);

    // An old report is not confirmed room.
    db.sqlite.prepare("UPDATE model_limits SET at = ?").run(ago(40));
    expect(taskRoutingEnvironmentOf(db, { now, offline: false }).hasQuotaHeadroom).toBe("unknown");

    // A reached limit with its reset still ahead is exhausted.
    db.sqlite.prepare("DELETE FROM model_limits").run();
    saveLimit("codex", "seven_day", 100, { reached: true, resetsAt: ahead(48) });
    saveLimit("claude", "seven_day", 100, { reached: true, resetsAt: ahead(48) });
    expect(taskRoutingEnvironmentOf(db, { now, offline: false }).hasQuotaHeadroom).toBe(false);

    // A provider the user took off the routing list does not count either way.
    updateSettings(db, { models: { providerPriority: ["claude"] } });
    expect(taskRoutingEnvironmentOf(db, { now, offline: false }).hasQuotaHeadroom).toBe(false);
    updateSettings(db, { models: { providerPriority: ["ollama"] } });
    expect(taskRoutingEnvironmentOf(db, { now, offline: false }).hasQuotaHeadroom).toBe("unknown");
  });

  it("treats a used-up monthly budget as no headroom, even with room on the limit reports", () => {
    saveLimit("codex", "five_hour", 20, { resetsAt: ahead(2) });
    saveLimit("codex", "seven_day", 20, { resetsAt: ahead(120) });
    updateSettings(db, { models: { monthlyBudgetUsd: 5 } });
    new UsageLog(db).record({
      at: ago(1), model: "codex", task: "chat", reason: "test", status: "ok", inputTokens: 10, cachedInputTokens: 0, outputTokens: 10,
      usageSource: "measured", costUsd: 6, durationMs: 10,
    });
    expect(taskRoutingEnvironmentOf(db, { now, offline: false }).hasQuotaHeadroom).toBe(false);
    updateSettings(db, { models: { monthlyBudgetUsd: 0 } });
    expect(taskRoutingEnvironmentOf(db, { now, offline: false }).hasQuotaHeadroom).toBe(true);
  });

  it("counts a cloud agent only when agents are allowed, the inbox door is open and an agent holds a live token", () => {
    expect(taskRoutingEnvironmentOf(db, { now, offline: false }).cloudAvailable).toBe(false);
    const inbox = new AgentInbox(db);
    const { agent } = inbox.add("pickle", "Pickle");
    // Door still closed: the agent cannot pick a task up.
    expect(taskRoutingEnvironmentOf(db, { now, offline: false }).cloudAvailable).toBe(false);
    inbox.setDoor({ enabled: true });
    expect(taskRoutingEnvironmentOf(db, { now, offline: false }).cloudAvailable).toBe(true);
    // Agents switched off at the MCP server setting.
    updateSettings(db, { connections: { mcpServerEnabled: false } });
    expect(taskRoutingEnvironmentOf(db, { now, offline: false }).cloudAvailable).toBe(false);
    updateSettings(db, { connections: { mcpServerEnabled: true } });
    // A revoked token is no connection.
    inbox.revoke(agent.id);
    expect(taskRoutingEnvironmentOf(db, { now, offline: false }).cloudAvailable).toBe(false);
  });

  it("takes the offline reading from what the caller proved", () => {
    expect(taskRoutingEnvironmentOf(db, { now, offline: true })).toMatchObject({ offline: true });
    expect(taskRoutingEnvironmentOf(db, { now, offline: false })).not.toHaveProperty("offline");
  });
});

describe("the routing environment snapshot", () => {
  it("states availability and policies as booleans and keeps a missing quota signal unknown", () => {
    // A missing flag is not confirmed: the snapshot uses the resolver's readings.
    expect(taskRoutingEnvironmentSnapshot()).toEqual({
      localAvailable: true, cloudAvailable: true, hasQuotaHeadroom: "unknown", offline: false, privateOnly: false, localOnly: false,
    });
    // The assembled environment of a workspace that proved nothing is fail-closed.
    expect(taskRoutingEnvironmentSnapshot(taskRoutingEnvironmentFrom({ now }))).toEqual({
      localAvailable: false, cloudAvailable: false, hasQuotaHeadroom: "unknown", offline: false, privateOnly: false, localOnly: false,
    });
    expect(taskRoutingEnvironmentSnapshot(taskRoutingEnvironmentFrom({
      localExecutor: true, cloudAgent: true, limits: roomy("codex"), cloudProviders: ["codex"], privateMode: true, privateLocalOnly: true, offline: true, now,
    }))).toEqual({
      localAvailable: true, cloudAvailable: true, hasQuotaHeadroom: "confirmed", offline: true, privateOnly: true, localOnly: true,
    });
    // Exhausted quota is `exhausted`; unknown, null and missing stay `unknown` and never read as headroom.
    expect(taskRoutingEnvironmentSnapshot({ hasQuotaHeadroom: false }).hasQuotaHeadroom).toBe("exhausted");
    for (const unknown of [undefined, null, "unknown" as const]) {
      expect(taskRoutingEnvironmentSnapshot({ hasQuotaHeadroom: unknown }).hasQuotaHeadroom).toBe("unknown");
    }
    expect(taskRoutingEnvironmentSnapshot({ hasQuotaHeadroom: true }).hasQuotaHeadroom).toBe("confirmed");
    expect(() => taskRoutingEnvironmentSnapshot(null as never)).toThrow(/routing environment/);
  });

  it("matches the environment inputs a recorded decision keeps (minus the per-task need)", () => {
    const environments = [
      taskRoutingEnvironmentFrom({ now }),
      taskRoutingEnvironmentFrom({ localExecutor: true, cloudAgent: true, now }),
      taskRoutingEnvironmentFrom({ localExecutor: true, cloudAgent: true, limits: roomy("codex"), cloudProviders: ["codex"], privateMode: true, privateLocalOnly: true, offline: true, now }),
    ];
    for (const environment of environments) {
      const decision = resolveRecordTaskRouting({ id: "t1", type: "task", properties: {} }, environment);
      const { requiresLocal, quotaHeadroom, ...rest } = decision.inputs;
      expect(requiresLocal).toBe(false);
      expect(taskRoutingEnvironmentSnapshot(environment)).toEqual({ ...rest, hasQuotaHeadroom: quotaHeadroom });
    }
  });
});
