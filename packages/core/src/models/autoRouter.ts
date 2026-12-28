import { randomUUID } from "node:crypto";
import type { OneDb } from "../db/oneDb.js";
import type {
  CompactUsageSummary, ModelProviderInfo, ModelUsageEntry, ProviderQuotaSnapshot, RoutingDecisionRecord,
  SolumSettings, TaskCategory, UsageDashboardSnapshot, UsageProvenance, UsageTimePoint,
} from "../types.js";

export const OFFICIAL_CLI_COMMANDS = ["claude", "codex", "grok", "agy", "cursor-agent", "ollama"] as const;
export const isLocalProvider = (id: string) => id === "ollama" || id === "solum-local";
/** A detected binary is not evidence of login, quota or API access. */
export function isCliFirstProvider(provider: ModelProviderInfo): boolean {
  return provider.id === "solum-local" ? provider.kind === "builtin"
    : (provider.kind === "cli" || provider.kind === "local") &&
      OFFICIAL_CLI_COMMANDS.some(command => command === provider.id && command === provider.command);
}

export function classifyTaskCategory(message: string): TaskCategory {
  if (/\b(private|confidential|offline|local.only|sensitive)\b|비공개|개인정보|로컬|오프라인|기밀/i.test(message)) return "local_private";
  if (/\b(code|coding|debug|implement|refactor|function|typescript|javascript|python|bug|test|tests)\b|코드|코딩|구현|디버그|버그|개발/i.test(message)) return "coding";
  if (/\b(analy[sz]e|analysis|compare|research|reason|evaluate|strategy)\b|분석|비교|조사|평가/i.test(message)) return "analysis";
  if (/\b(lookup|look up|quick|search|find|what is|who is|when is)\b|검색|찾아|조회|누구|언제/i.test(message)) return "quick_lookup";
  return "chat";
}

const capability: Record<string, Record<TaskCategory, number>> = {
  codex: { chat: 72, coding: 100, analysis: 88, quick_lookup: 60, local_private: 0 },
  claude: { chat: 95, coding: 96, analysis: 100, quick_lookup: 65, local_private: 0 },
  grok: { chat: 85, coding: 70, analysis: 85, quick_lookup: 100, local_private: 0 },
  agy: { chat: 85, coding: 85, analysis: 95, quick_lookup: 90, local_private: 0 },
  "cursor-agent": { chat: 65, coding: 98, analysis: 75, quick_lookup: 50, local_private: 0 },
  ollama: { chat: 55, coding: 45, analysis: 45, quick_lookup: 65, local_private: 100 },
  "solum-local": { chat: 5, coding: 0, analysis: 0, quick_lookup: 10, local_private: 50 },
};

export function selectModelRoute(input: {
  message: string; requestedModelId?: string; settings: SolumSettings; providers: ModelProviderInfo[];
  usageSnapshot: UsageDashboardSnapshot; now?: Date;
}): RoutingDecisionRecord {
  const { settings, usageSnapshot, requestedModelId } = input;
  const now = input.now ?? new Date();
  const taskCategory = classifyTaskCategory(input.message);
  // An explicit selector choice is a per-request manual override; "auto" always opts back in.
  const explicit = requestedModelId && requestedModelId !== "auto" ? requestedModelId : undefined;
  const routingMode = requestedModelId === "auto" ? "auto" : explicit ? "manual" : settings.models.routingMode;
  const override = settings.models.taskOverrides[taskCategory];
  const preferred = explicit || override || settings.models.defaultProvider;
  const priority = [...new Set([override, ...settings.models.providerPriority, settings.models.defaultProvider].filter(Boolean))];
  const providers: ModelProviderInfo[] = [...input.providers.filter(p => p.id !== "solum-local"),
    { id: "solum-local", name: "Solum Local", kind: "builtin", available: true, note: "Offline fallback" }];
  const candidates = providers.map(provider => {
    const quota = usageSnapshot.providers.find(p => p.providerId === provider.id);
    const inCooldown = quota?.cooldownUntil ? Date.parse(quota.cooldownUntil) > now.getTime() : quota?.health === "cooldown";
    const remainingPct = quota?.remainingPct ?? 100;
    const overBudget = !isLocalProvider(provider.id) && settings.models.monthlyBudgetUsd > 0 && usageSnapshot.totalCostUsdMonth >= settings.models.monthlyBudgetUsd;
    const available = provider.available && isCliFirstProvider(provider);
    const position = priority.indexOf(provider.id);
    const score = (capability[provider.id]?.[taskCategory] ?? 0) +
      (position < 0 ? 0 : Math.max(0, 24 - position * 4)) + Math.max(0, Math.min(100, remainingPct)) * 0.4 +
      (provider.id === override ? 100 : 0);
    const skippedReason = !available ? "Official CLI unavailable" :
      taskCategory === "local_private" && !isLocalProvider(provider.id) ? "Private task requires local execution" :
      inCooldown ? "Rate-limit cooldown active" : remainingPct <= 0 ? "Quota exhausted" : overBudget ? "Monthly budget cap reached" : undefined;
    return { providerId: provider.id, available, score, remainingPct, inCooldown, overBudget, skippedReason };
  });
  const healthy = candidates.filter(p => !p.skippedReason).sort((a, b) => b.score - a.score || a.providerId.localeCompare(b.providerId));
  const chosen = candidates.find(p => p.providerId === preferred);
  let selected = healthy[0];
  let fallbackFrom: string | undefined;
  let reason: string;
  if (routingMode === "manual" && chosen && (!chosen.skippedReason ||
    (!settings.models.autoFallbackOnRateLimit && (chosen.inCooldown || chosen.remainingPct <= 0) && !chosen.overBudget && chosen.available && taskCategory !== "local_private"))) {
    selected = chosen;
    reason = chosen.skippedReason ? `Manual selection ${preferred}: ${chosen.skippedReason}; automatic fallback is disabled.` : `Manual selection ${preferred} for ${taskCategory}.`;
  } else {
    // The built-in fallback remains available even if all detected CLIs are blocked.
    selected ??= candidates.find(p => p.providerId === "solum-local")!;
    const skipped = routingMode === "manual" ? chosen :
      candidates.find(p => p.providerId === override && p.skippedReason) ??
      priority.map(id => candidates.find(p => p.providerId === id)).find(p => p?.skippedReason &&
        (priority.indexOf(p.providerId) < priority.indexOf(selected!.providerId) || priority.indexOf(selected!.providerId) < 0));
    if (skipped?.skippedReason || (routingMode === "manual" && !chosen)) {
      fallbackFrom = skipped?.providerId ?? preferred;
      reason = `${fallbackFrom}: ${skipped?.skippedReason ?? "Provider unavailable"}. Selected ${selected.providerId} for ${taskCategory}.`;
    } else {
      reason = `Auto selected ${selected.providerId} for ${taskCategory} using capability, provider priority and ${Math.round(selected.remainingPct)}% quota headroom.`;
    }
    if (selected.providerId === "solum-local") reason += " Offline workspace fallback; no eligible external CLI selected.";
  }
  return { id: randomUUID(), taskCategory, routingMode, requestedProvider: requestedModelId,
    selectedProvider: selected.providerId, fallbackFrom, reason, candidates, createdAt: now.toISOString() };
}

/** UTC billing windows, clamping e.g. a 31st reset to February's last day. */
function billingWindow(now: Date, day: number) {
  const reset = (month: number) => new Date(Date.UTC(now.getUTCFullYear(), month,
    Math.min(day, new Date(Date.UTC(now.getUTCFullYear(), month + 1, 0)).getUTCDate())));
  const month = now.getUTCMonth();
  const current = reset(month);
  return now >= current ? { start: current, end: reset(month + 1) } : { start: reset(month - 1), end: current };
}
const provenanceOf = (rows: ModelUsageEntry[]): UsageProvenance => rows.length > 0 && rows.every(row => row.provenance === "measured") ? "measured" : "estimated";
const sum = (rows: ModelUsageEntry[], key: "inputTokens" | "outputTokens" | "costUsd") => rows.reduce((n, row) => n + row[key], 0);

export function buildUsageDashboardSnapshot(input: {
  db: OneDb; settings: SolumSettings; providers: ModelProviderInfo[]; now?: Date; days?: number;
}): UsageDashboardSnapshot {
  const { db, settings } = input;
  const now = input.now ?? new Date();
  const { start, end } = billingWindow(now, settings.usage.resetDayOfMonth);
  const resetAt = end.toISOString(), today = now.toISOString().slice(0, 10);
  const days = Math.max(1, Math.min(365, Math.floor(input.days || 30)));
  const seriesStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - days + 1));
  const rows = db.listModelUsage({ since: new Date(Math.min(start.getTime(), seriesStart.getTime())).toISOString(), until: now.toISOString() });
  const monthly = rows.filter(row => row.createdAt >= start.toISOString());
  const cooldowns = db.listProviderCooldowns(now.toISOString());
  const monthlyBudgetUsd = settings.models.monthlyBudgetUsd;
  const totalCostUsdMonth = sum(monthly, "costUsd");
  const budgetUsedPct = monthlyBudgetUsd > 0 ? totalCostUsdMonth / monthlyBudgetUsd * 100 : 0;
  const quotaWarningThresholdPct = settings.usage.quotaWarningThresholdPct;
  const providers: ProviderQuotaSnapshot[] = input.providers.map(provider => {
    const usage = monthly.filter(row => row.providerId === provider.id);
    // CLI login does not expose a contractual quota. This ceiling is a routing heuristic, never measured.
    const monthlyLimitRequests = isLocalProvider(provider.id) ? 0 : 1000;
    const remainingPct = monthlyLimitRequests ? Math.max(0, 100 * (1 - usage.length / monthlyLimitRequests)) : 100;
    const cooldownUntil = cooldowns.find(c => c.providerId === provider.id)?.cooldownUntil;
    const available = provider.available && isCliFirstProvider(provider);
    const overBudget = !isLocalProvider(provider.id) && monthlyBudgetUsd > 0 && budgetUsedPct >= 100;
    return { providerId: provider.id, name: provider.name, kind: provider.kind === "api" ? "cli" : provider.kind,
      command: provider.command, available,
      health: !available ? "unavailable" : cooldownUntil ? "cooldown" : remainingPct <= 0 || overBudget ? "exhausted" :
        100 - remainingPct >= quotaWarningThresholdPct || (!isLocalProvider(provider.id) && budgetUsedPct >= quotaWarningThresholdPct) ? "warning" : "ready",
      requestsToday: rows.filter(row => row.providerId === provider.id && row.createdAt.startsWith(today)).length,
      requestsMonth: usage.length, inputTokensMonth: sum(usage, "inputTokens"), outputTokensMonth: sum(usage, "outputTokens"),
      costUsdMonth: sum(usage, "costUsd"), monthlyLimitRequests, remainingPct, resetAt, cooldownUntil,
      provenance: monthlyLimitRequests ? "estimated" : provenanceOf(usage) };
  });
  const dailySeries: UsageTimePoint[] = Array.from({ length: days }, (_, index) => ({
    date: new Date(seriesStart.getTime() + index * 86400000).toISOString().slice(0, 10), requests: 0, tokens: 0, costUsd: 0, byProvider: {},
  }));
  const daily = new Map(dailySeries.map(point => [point.date, point]));
  for (const row of rows) {
    const point = daily.get(row.createdAt.slice(0, 10));
    if (!point) continue;
    point.requests++; point.tokens += row.inputTokens + row.outputTokens; point.costUsd += row.costUsd;
    point.byProvider[row.providerId] = (point.byProvider[row.providerId] ?? 0) + 1;
  }
  const decisions = db.listRoutingDecisions().filter(d => d.createdAt <= now.toISOString());
  return { totalRequestsMonth: monthly.length, totalTokensMonth: sum(monthly, "inputTokens") + sum(monthly, "outputTokens"),
    totalCostUsdMonth, monthlyBudgetUsd, budgetUsedPct,
    autoFallbackCount: decisions.filter(d => d.createdAt >= start.toISOString() && d.fallbackFrom).length,
    overallProvenance: providers.some(p => p.monthlyLimitRequests > 0) ? "estimated" : provenanceOf(rows),
    quotaWarningThresholdPct, warningTriggered: budgetUsedPct >= quotaWarningThresholdPct ||
      providers.some(p => p.available && ["warning", "cooldown", "exhausted"].includes(p.health)),
    providers, dailySeries, recentDecisions: decisions.slice(0, 20), resetAt };
}

export function buildCompactUsageSummary(snapshot: UsageDashboardSnapshot, settings: SolumSettings): CompactUsageSummary {
  return { totalRequestsMonth: snapshot.totalRequestsMonth, totalTokensMonth: snapshot.totalTokensMonth,
    totalCostUsdMonth: snapshot.totalCostUsdMonth, monthlyBudgetUsd: snapshot.monthlyBudgetUsd,
    budgetUsedPct: snapshot.budgetUsedPct, warningTriggered: snapshot.warningTriggered,
    overallProvenance: snapshot.overallProvenance, activeRoutingMode: settings.models.routingMode,
    activeProvider: snapshot.recentDecisions[0]?.selectedProvider,
    cooldownProviders: snapshot.providers.filter(p => p.health === "cooldown").map(p => p.providerId) };
}
