import type { Effort } from "../types.js";
import { byQuota } from "./choice.js";
import { LIMIT_READING_FRESH_MS, WINDOW_MS, type ModelLimit } from "./limits.js";
import type { NamedChoice } from "./namedChoices.js";
import type { QuotaRow } from "./quotaStatus.js";

export type GroupWindow = Pick<QuotaRow, "window" | "group" | "usedPct" | "reached" | "resetsAt">;
export const membership = /^Models within this group:\s*(.+)$/i;

/** Only the catalog can supply an ID. The usage report names families, and a
 * final parenthesis can be part of that name rather than a thinking level. */
function groupOf(label: string, owners: Map<string, string>, effort?: Effort) {
  const suffix = / \((Low|Medium|High|XHigh|Max)\)$/i.exec(label);
  const level = suffix?.[1]?.toLowerCase();
  if (effort && level !== effort) return;
  const family = suffix ? label.slice(0, suffix.index) : label;
  return owners.get(family);
}

/** A group is usable only as a unit. Interleaving windows of different groups
 * can manufacture room even when every model is at a limit. */
export function groupChoice(read: { at: string; windows: GroupWindow[] }, catalog: readonly NamedChoice[], now: Date, reserve: number, effort?: Effort) {
  const age = now.getTime() - Date.parse(read.at);
  if (!(age >= 0 && age < LIMIT_READING_FRESH_MS)) return;
  const groups = new Map<string, ModelLimit[]>(), owners = new Map<string, string>();
  for (const { group, window, resetsAt, usedPct, reached } of read.windows) {
    if (!group || !window || usedPct === undefined || reached) return;
    // An unused five-hour bucket may have no running clock. Its explicit
    // 100% balance counts for freshness, but only the week can supply a rate.
    if (resetsAt) {
      const left = Date.parse(resetsAt) - now.getTime();
      if (!(left > 0 && left <= WINDOW_MS[window] + 3_600_000)) return;
    } else if (window !== "five_hour" || usedPct !== 0) return;
    if (!groups.has(group)) {
      const names = membership.exec(group)?.[1];
      if (!names) return;
      for (const name of names.split(",").map((part) => part.trim())) {
        if (!name || owners.has(name)) return;
        owners.set(name, group);
      }
      groups.set(group, []);
    }
    groups.get(group)!.push({ model: group, window, usedPct, resetsAt, reached, at: read.at, asked: true, over: false, room: false });
  }
  const complete = (rows: ModelLimit[]) => rows.length === 2
    && rows.some((row) => row.window === "five_hour") && rows.some((row) => row.window === "seven_day");
  if (groups.size < 2 || ![...groups.values()].every(complete)) return;

  // Without an explicit level, prefer a listed medium variant, then catalog order.
  const options = new Map<string, string>();
  for (const level of effort ? [effort] : ["medium", undefined] as const) {
    for (const { provider, model, label } of catalog) {
      if (provider !== "agy" || !label) continue;
      const group = groupOf(label, owners, level);
      if (group && !options.has(group)) options.set(group, model);
    }
  }
  const [best] = byQuota([...options].map(([id, model]) => ({ id, model })), {
    limits: [...groups.values()].flat(), reserve: () => reserve, now, busy: new Map(), turns: false,
  });
  if (!best) return;
  return { model: best.model, limits: groups.get(best.id)!.map((row) => ({ ...row, model: "agy" })) };
}
