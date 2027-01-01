import { describe, expect, it } from "vitest";
import { groupChoice, type GroupWindow } from "./groupQuota.js";
import { parseAgyModels } from "./namedChoices.js";

const now = new Date("2030-01-01T00:00:00Z");
const after = (hours: number) => new Date(now.getTime() + hours * 3_600_000).toISOString();
const catalog = parseAgyModels("alpha\tOrchestrator (One)\nbeta\tOther (Medium)\nbeta-high\tOther (High)");
const group = (name: string, weekly: number, five = 0): GroupWindow[] => {
  const common = { group: "Models within this group: " + name, reached: false };
  return [
    { ...common, window: "five_hour", usedPct: five, ...(five && { resetsAt: after(3) }) },
    { ...common, window: "seven_day", usedPct: weekly, resetsAt: after(96) },
  ];
};
const first = group("Orchestrator (One)", 98);
const second = group("Other", 20);
const choose = (windows: GroupWindow[], at = after(0)) => groupChoice({ at, windows }, catalog, now, 10);

describe("matching usage groups to listed IDs", () => {
  it("uses a fresh, explicitly full five-hour bucket without inventing a reset", () => {
    const choice = choose([...first, ...second]);
    expect(choice?.model).toBe("beta");
    expect(choice?.limits[0]?.resetsAt).toBeUndefined();
    expect(choose([...first, ...second], after(-1))).toBeUndefined();
    expect(choose([...first, ...second], after(1))).toBeUndefined();
  });

  it("uses the tightest rate in each group and preserves parentheses in family names", () => {
    const ample = group("Orchestrator (One)", 30);
    expect(choose([...ample, ...second])?.model).toBe("beta");
    expect(choose([...ample, ...group("Other", 20, 99)])?.model).toBe("alpha");
    expect(groupChoice({ at: after(0), windows: [...ample, ...second] }, catalog, now, 10, "low")).toBeUndefined();
  });

  it("requires a whole pair, unambiguous membership and valid clocks for used buckets", () => {
    expect(choose([...first, second[1]!])).toBeUndefined();
    expect(choose([...first, ...group("Other, Orchestrator (One)", 20)])).toBeUndefined();
    expect(choose([...first, { ...second[0]!, usedPct: 1 }, second[1]!])).toBeUndefined();
    expect(choose([...first, second[0]!, { ...second[1]!, resetsAt: after(-1) }])).toBeUndefined();
    expect(choose([...first, second[0]!, { ...second[1]!, resetsAt: undefined }])).toBeUndefined();
  });
});
