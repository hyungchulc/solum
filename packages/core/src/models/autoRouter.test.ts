import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OneDb } from "../db/oneDb.js";
import { DEFAULT_SOLUM_SETTINGS, validateSettingsPatch } from "../settings/settings.js";
import type { ModelProviderInfo, ModelUsageEntry, SolumSettings } from "../types.js";
import { buildCompactUsageSummary, buildUsageDashboardSnapshot, classifyTaskCategory, selectModelRoute } from "./autoRouter.js";
import { executeCliModel, ModelExecutionError, parseCliOutput } from "./cliExecutor.js";

const now = new Date("2026-12-15T12:00:00Z");
const providers: ModelProviderInfo[] = [
  { id: "solum-local", name: "Solum Local", kind: "builtin", available: true, note: "Offline" },
  ...["codex", "claude", "grok", "agy", "cursor-agent", "ollama"].map(id => ({ id, name: id, command: id,
    kind: id === "ollama" ? "local" as const : "cli" as const, available: true, note: "Installed" })),
];
let db: OneDb, dir: string, settings: SolumSettings;
beforeEach(() => {
  dir = mkdtempSync(join(process.cwd(), ".usage-test-"));
  db = new OneDb({ workspaceDir: dir });
  settings = structuredClone(DEFAULT_SOLUM_SETTINGS);
});
afterEach(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });
const snapshot = (list = providers) => buildUsageDashboardSnapshot({ db, settings, providers: list, now });
const route = (message = "Implement a function", requestedModelId?: string) => selectModelRoute({ message, requestedModelId, settings, providers, usageSnapshot: snapshot(), now });
const record = (patch: Partial<ModelUsageEntry> = {}) => db.recordModelUsage({ providerId: "codex", modelName: "codex-default", taskCategory: "coding",
  inputTokens: 120, outputTokens: 80, costUsd: 0.1, latencyMs: 10, status: "ok", provenance: "measured", createdAt: now.toISOString(), ...patch });

describe("usage-aware route selection", () => {
  it.each([
    ["Hello there", "chat"], ["Implement a Python function", "coding"], ["Compare the research", "analysis"],
    ["Quick search for launch date", "quick_lookup"], ["Analyze confidential notes", "local_private"],
    ["코드 버그 수정", "coding"], ["계획을 비교 분석해줘", "analysis"], ["개인정보 검색", "local_private"],
  ])("classifies %s as %s", (message, category) => expect(classifyTaskCategory(message)).toBe(category));

  it("balances capability, configured priority and quota headroom", () => {
    expect(route().selectedProvider).toBe("codex");
    expect(route("Analyze a report").selectedProvider).toBe("claude");
    const usageSnapshot = snapshot();
    usageSnapshot.providers.find(p => p.providerId === "codex")!.remainingPct = 1;
    expect(selectModelRoute({ message: "Implement code", settings, providers, usageSnapshot, now }).selectedProvider).toBe("claude");
    settings.models.taskOverrides.coding = "grok";
    expect(route().selectedProvider).toBe("grok");
  });

  it("skips active cooldowns with a reason and resumes after expiry", () => {
    db.setProviderCooldown("codex", "2026-12-15T12:01:00Z", "429");
    expect(route()).toMatchObject({ selectedProvider: "claude", fallbackFrom: "codex", reason: expect.stringContaining("cooldown") });
    const expired = new Date("2026-12-15T12:02:00Z");
    const usageSnapshot = buildUsageDashboardSnapshot({ db, settings, providers, now: expired });
    expect(selectModelRoute({ message: "Implement code", settings, providers, usageSnapshot, now: expired }).selectedProvider).toBe("codex");
  });

  it("skips exhausted quotas and enforces the budget except on zero-cost local routes", () => {
    const usageSnapshot = snapshot();
    usageSnapshot.providers.find(p => p.providerId === "codex")!.remainingPct = 0;
    expect(selectModelRoute({ message: "Code a test", settings, providers, usageSnapshot, now })).toMatchObject({ fallbackFrom: "codex", selectedProvider: "claude" });
    settings.models.monthlyBudgetUsd = 1;
    record({ costUsd: 1 });
    expect(route()).toMatchObject({ selectedProvider: "ollama", fallbackFrom: "codex", reason: expect.stringContaining("budget") });
    expect(route().candidates.filter(p => !["ollama", "solum-local"].includes(p.providerId)).every(p => p.overBudget)).toBe(true);
    settings.models.monthlyBudgetUsd = 0;
    expect(route().selectedProvider).toBe("codex");
  });

  it("honors manual exhausted-quota fallback on and off", () => {
    settings.models.routingMode = "manual";
    const usageSnapshot = snapshot();
    usageSnapshot.providers.find(p => p.providerId === "codex")!.remainingPct = 0;
    const choose = () => selectModelRoute({message:"Code a test",settings,providers,usageSnapshot,now});
    expect(choose()).toMatchObject({selectedProvider:"claude",fallbackFrom:"codex"});
    settings.models.autoFallbackOnRateLimit = false;
    expect(choose()).toMatchObject({selectedProvider:"codex",fallbackFrom:undefined});
  });

  it("honors manual defaults, overrides, explicit choices, and the fallback switch", () => {
    settings.models.routingMode = "manual";
    settings.models.defaultProvider = "grok";
    expect(route().selectedProvider).toBe("grok");
    settings.models.taskOverrides.coding = "claude";
    expect(route().selectedProvider).toBe("claude");
    expect(route(undefined, "codex").selectedProvider).toBe("codex");
    db.setProviderCooldown("claude", "2026-12-16T00:00:00Z", "429");
    expect(route()).toMatchObject({ selectedProvider: "codex", fallbackFrom: "claude" });
    settings.models.autoFallbackOnRateLimit = false;
    expect(route()).toMatchObject({ selectedProvider: "claude", fallbackFrom: undefined, reason: expect.stringContaining("disabled") });
    expect(route(undefined, "auto")).toMatchObject({ selectedProvider: "codex", routingMode: "auto", fallbackFrom: "claude" });
  });

  it("retains explicit local selection and never sends private tasks to external providers", () => {
    expect(route("Hello", "solum-local").selectedProvider).toBe("solum-local");
    expect(route("Analyze confidential data").selectedProvider).toBe("ollama");
    expect(route("Private data", "codex").selectedProvider).toBe("ollama");
    const unavailable = providers.map(p => ({ ...p, available: false }));
    expect(selectModelRoute({ message: "Write code", settings, providers: unavailable, usageSnapshot: snapshot(), now }).selectedProvider).toBe("solum-local");
  });

  it("enforces CLI-first policy and rejects all non-OpenAI OAuth settings", () => {
    for (const provider of ["claude", "grok", "agy", "cursor", "ollama"]) {
      expect(() => validateSettingsPatch({ models: { [provider + "AuthMode"]: "oauth" } })).toThrow("Unknown setting");
    }
    expect(validateSettingsPatch({ models: { openaiAuthMode: "chatgpt-oauth" } })).toEqual({ models: { openaiAuthMode: "chatgpt-oauth" } });
    const unsafe: ModelProviderInfo[] = [{ id: "codex", name: "OAuth API", available: true, kind: "api", note: "" }, { id: "claude", name: "Fake CLI", kind: "cli", command: "custom-shell", available: true, note: "" }];
    const decision = selectModelRoute({ message: "Hello", settings, providers: unsafe, usageSnapshot: snapshot(), now });
    expect(decision.selectedProvider).toBe("solum-local");
    expect(decision.candidates.slice(0, 2).every(p => !p.available)).toBe(true);
  });
});

describe("SQLite usage history and aggregation", () => {
  it("persists usage, decisions and cooldowns across reopen, filters and clears", () => {
    const usage = record();
    const decision = db.recordRoutingDecision(route());
    db.setProviderCooldown("codex", "2026-12-16T00:00:00Z", "first");
    db.setProviderCooldown("codex", "2026-12-17T00:00:00Z", "updated");
    db.close(); db = new OneDb({ workspaceDir: dir });
    expect(db.listModelUsage({ providerId: "codex", since: "2026-12-01", limit: 1 })).toEqual([usage]);
    expect(db.listModelUsage({ providerId: "other" })).toEqual([]);
    expect(db.listRoutingDecisions(1)).toEqual([decision]);
    expect(db.listProviderCooldowns(now.toISOString())).toMatchObject([{ providerId: "codex", reason: "updated" }]);
    expect(db.listProviderCooldowns("2026-12-18T00:00:00Z")).toEqual([]);
    db.clearProviderCooldown("codex");
    expect(db.listProviderCooldowns(now.toISOString())).toEqual([]);
    expect(() => record({ costUsd: NaN })).toThrow();
  });

  it("aggregates only the billing window, fills daily gaps, and includes future resets", () => {
    record(); record({ providerId: "claude", costUsd: 0.2 });
    record({ createdAt: "2026-11-30T00:00:00Z", inputTokens: 999 });
    record({ createdAt: "2026-12-16T00:00:00Z" });
    settings.models.monthlyBudgetUsd = 0.3;
    const result = snapshot();
    expect(result).toMatchObject({ totalRequestsMonth: 2, totalTokensMonth: 400, budgetUsedPct: expect.any(Number), resetAt: "2027-01-01T00:00:00.000Z", warningTriggered: true });
    expect(result.dailySeries).toHaveLength(30);
    expect(result.dailySeries.at(-1)).toMatchObject({ requests: 2, tokens: 400, byProvider: { codex: 1, claude: 1 } });
    expect(result.dailySeries.some(point => point.requests === 0)).toBe(true);
  });

  it("clamps a 31st reset in short months and handles year rollover", () => {
    settings.usage.resetDayOfMonth = 31;
    const result = buildUsageDashboardSnapshot({ db, settings, providers, now: new Date("2026-02-28T01:00:00Z") });
    expect(result.resetAt).toBe("2026-03-31T00:00:00.000Z");
    const before = buildUsageDashboardSnapshot({ db, settings, providers, now: new Date("2026-02-27T01:00:00Z") });
    expect(before.resetAt).toBe("2026-02-28T00:00:00.000Z");
  });

  it("never fabricates measured provenance for empty data, estimates or default ceilings", () => {
    const local = providers.filter(p => p.id === "solum-local");
    expect(snapshot(local).overallProvenance).toBe("estimated");
    record({ providerId: "solum-local", costUsd: 0 });
    expect(snapshot(local).overallProvenance).toBe("measured");
    record({ providerId: "solum-local", provenance: "estimated", createdAt: "2026-11-30T00:00:00Z" });
    expect(snapshot(local).overallProvenance).toBe("estimated");
    expect(snapshot().overallProvenance).toBe("estimated");
    record({ providerId: "solum-local", provenance: "estimated" });
    expect(snapshot(local).overallProvenance).toBe("estimated");
    expect(snapshot(local).providers[0].provenance).toBe("estimated");
  });

  it("counts monthly fallbacks independently of the recent feed limit and builds compact health", () => {
    db.setProviderCooldown("codex", "2026-12-16T00:00:00Z", "429");
    for (let i = 0; i < 25; i++) db.recordRoutingDecision(route());
    const result = snapshot();
    expect(result.autoFallbackCount).toBe(25);
    expect(result.recentDecisions).toHaveLength(20);
    expect(buildCompactUsageSummary(result, settings)).toMatchObject({ activeRoutingMode: "auto", activeProvider: "claude", cooldownProviders: ["codex"], warningTriggered: true });
  });
});

describe("official CLI execution", () => {
  it.each(["claude", "codex", "grok", "agy", "cursor-agent", "ollama"])("executes %s via its own binary without a shell or sign-in", async providerId => {
    const runner = vi.fn(async (_command: string, args: string[]) => args[0] === "list" ? "NAME ID\nllama3:latest abc\n" : JSON.stringify({ result: "Answer", usage: { input_tokens: 10, output_tokens: 5 }, total_cost_usd: 0.01 }));
    const result = await executeCliModel({ providerId, message: "Hello; $(not-a-command)", contextSnippets: [], cwd: dir }, runner);
    expect(result.modelUsed).toBe(providerId);
    expect(runner.mock.calls.every(call => call[0] === providerId)).toBe(true);
    expect(runner.mock.calls.at(-1)?.[1].join(" ")).toContain("$(not-a-command)");
    expect(runner.mock.calls.at(-1)?.[1].join(" ")).not.toMatch(/login|oauth|api.key|bypass|yolo/);
  });

  it("uses real CLI metrics only when tokens and cost are reported", () => {
    expect(parseCliOutput("claude", JSON.stringify({ result: "Answer", usage: { input_tokens: 10, output_tokens: 5 }, total_cost_usd: 0.02 }), "Hi").metrics)
      .toEqual({ inputTokens: 10, outputTokens: 5, costUsd: 0.02, provenance: "measured" });
    const codex = '{"type":"item.completed","item":{"type":"agent_message","text":"Answer"}}\n{"type":"turn.completed","usage":{"input_tokens":10,"output_tokens":5}}';
    expect(parseCliOutput("codex", codex, "Hi")).toMatchObject({ reply: "Answer", metrics: { inputTokens: 10, outputTokens: 5, provenance: "estimated" } });
    expect(parseCliOutput("ollama", "Answer", "Hi").metrics).toMatchObject({ costUsd: 0, provenance: "estimated" });
    expect(parseCliOutput("grok", JSON.stringify({ text: "Answer", usage: { input_tokens: 10, cache_read_input_tokens: 20, cache_creation_input_tokens: 5, output_tokens: 8 }, total_cost_usd: 0.02 }), "Hi").metrics)
      .toEqual({ inputTokens: 35, outputTokens: 8, costUsd: 0.02, provenance: "measured" });
    expect(parseCliOutput("claude", '{"result":"Hi","usage":{"input_tokens":-1,"output_tokens":5},"total_cost_usd":0}', "Hi").metrics.provenance).toBe("estimated");
  });

  it("handles CLI errors and refuses arbitrary commands and Ollama cloud models", async () => {
    expect(() => parseCliOutput("claude", '{"is_error":true,"result":"429 rate limit"}', "Hi")).toThrow(ModelExecutionError);
    const runner = vi.fn(async () => "NAME ID\nlarge:cloud abc\n");
    await expect(executeCliModel({ providerId: "sh", message: "Hi", contextSnippets: [] }, runner)).rejects.toThrow("official");
    expect(runner).not.toHaveBeenCalled();
    await expect(executeCliModel({ providerId: "ollama", message: "Hi", contextSnippets: [] }, runner)).rejects.toThrow("no installed local model");
  });
});
