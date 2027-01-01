import type { ModelUsageTotal } from "../models/usage.js";
import type { WidgetPart } from "../types.js";

export interface UsageCounts {
  calls: number;
  failures: number;
  tokens: number;
  estimatedCalls: number;
  unknownCalls: number;
}
export interface WidgetUsage {
  kind: "usage";
  period: NonNullable<WidgetPart["period"]>;
  groupBy: NonNullable<WidgetPart["groupBy"]>;
  total: UsageCounts;
  rows: (UsageCounts & { label: string })[];
}

const empty = (): UsageCounts => ({ calls: 0, failures: 0, tokens: 0, estimatedCalls: 0, unknownCalls: 0 });
function add(counts: UsageCounts, row: ModelUsageTotal) {
  counts.calls += row.calls;
  counts.failures += row.failures;
  // Cached input is already counted in inputTokens.
  counts.tokens += row.inputTokens + row.outputTokens;
  counts.estimatedCalls += row.estimatedCalls;
  counts.unknownCalls += row.unknownCalls;
}

/** Only aggregate counts and the requested labels go to widgets. A missing token report is never a measured zero. */
export function groupUsage(usage: (ModelUsageTotal & { day: string })[], period: WidgetUsage["period"], groupBy: WidgetUsage["groupBy"]): WidgetUsage {
  const total = empty(), groups = new Map<string, UsageCounts>();
  for (const row of usage) {
    add(total, row);
    if (groupBy === "total") continue;
    const key = row[groupBy], counts = groups.get(key) ?? empty();
    add(counts, row);
    groups.set(key, counts);
  }
  return { kind: "usage", period, groupBy, total, rows: [...groups].map(([label, counts]) => ({ label, ...counts })) };
}
