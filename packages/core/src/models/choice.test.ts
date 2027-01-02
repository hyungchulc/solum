import { describe, expect, it, vi } from "vitest";
import { attempts, byQuota, nearestEffort, needOf, roomOf, type Choice, type QuotaState } from "./choice.js";
import type { LimitWindow, ModelLimit } from "./limits.js";

const now = new Date("2030-01-10T12:00:00Z"), HOUR = 3_600_000;
const inHours = (hours: number) => new Date(now.getTime() + hours * HOUR).toISOString();
/** A report: the model, its window, how much is used, in how many hours it resets, and how many hours ago that was said. */
const report = (model: string, window: LimitWindow, usedPct: number | undefined, resets?: number, ago = 0, more: Partial<ModelLimit> = {}): ModelLimit => ({
  model, window, ...(usedPct !== undefined && { usedPct }), ...(resets !== undefined && { resetsAt: inHours(resets) }), at: inHours(-ago), reached: false, over: false, room: false, ...more,
});
const state = (limits: ModelLimit[], more: Partial<QuotaState> = {}): QuotaState => ({ limits, reserve: () => 10, turns: false, busy: new Map(), now, ...more });
const order = (ids: string[], limits: ModelLimit[], more?: Partial<QuotaState>) => byQuota(ids.map((id) => ({ id })), state(limits, more)).map(({ id }) => id).join(" ");

describe("Quota", () => {
  it.each<[string, string, ModelLimit[], Partial<QuotaState>?]>([
    ["the one whose room would expire first", "b a", [report("a", "seven_day", 40, 96), report("b", "seven_day", 40, 48)]],
    ["much left for a short time before more left for long", "b a", [report("a", "seven_day", 10, 150), report("b", "seven_day", 50, 30)]],
    ["one that is unknown after one with much to use up", "a b", [report("a", "seven_day", 20, 48)]],
    ["one that is unknown also after one with a little left for long", "a b", [report("a", "seven_day", 70, 100)]],
    ["the tightest of several limits", "b a", [report("a", "five_hour", 5, 4), report("a", "seven_day", 80, 160), report("b", "seven_day", 50, 100)]],
    ["no reserve on the last day before a reset", "a b", [report("a", "seven_day", 95, 5), report("b", "seven_day", 50, 100)]],
    ["the reserve last", "b a", [report("a", "seven_day", 92, 30)]],
    ["the reserve of the user", "b a", [report("a", "seven_day", 60, 30)], { reserve: (id) => id === "a" ? 50 : 10 }],
    ["a limit that is reached after a reserve", "b a", [report("a", "five_hour", 100, 2, 0, { reached: true }), report("b", "seven_day", 95, 100)]],
    ["a reset in the past as unknown", "b a", [report("a", "seven_day", 0, -1, 10, { over: true }), report("b", "seven_day", 50, 48)]],
    ["an old report as unknown", "b a", [report("a", "seven_day", 0, 30, 40), report("b", "seven_day", 50, 48)]],
    ["an old report of a reserve all the same, because it can only have become less", "b a", [report("a", "seven_day", 95, 30, 100)]],
    ["a report from before the clock was set back as unknown", "b a", [report("a", "seven_day", 0, 30, -5), report("b", "seven_day", 50, 48)]],
    ["a reset that its window cannot have as unknown", "b a", [report("a", "five_hour", 0, 30), report("b", "seven_day", 50, 48)]],
    ["a limit of one of its models not for the others", "a b", [report("a", "seven_day_opus", 100, 100, 0, { reached: true }), report("a", "seven_day", 10, 48)]],
    ["turns among the unknown, after the one that answered last", "b a", [], { last: "a" }],
    ["turns among the unknown, first the one that is not busy", "b a", [], { busy: new Map([["a", 1]]) }],
    ["what is left before turns", "a b", [report("a", "seven_day", 20, 48)], { last: "a" }],
    ["turns before what is left, when the user wants that", "b a", [report("a", "seven_day", 20, 48)], { last: "a", turns: true }],
    ["one with much of five hours left only as unknown, while nobody knows about its week", "b a", [report("a", "five_hour", 5, 4)], { last: "a" }],
    ["one with little of five hours left after an unknown one all the same", "b a", [report("a", "five_hour", 98, 4.9)]],
    ["no turn for one that has only its reserve", "a b", [report("b", "seven_day", 95, 48)], { last: "a", turns: true }],
  ])("puts first: %s", (_, expected, limits, more) => {
    expect(order(["a", "b"], limits, more)).toBe(expected);
  });

  it("goes around three of them, and passes over one that is out", () => {
    const next = (last?: string, limits: ModelLimit[] = []) => order(["a", "b", "c"], limits, { last });
    expect([next(), next("a"), next("b"), next("c"), next("gone")]).toEqual(["a b c", "b c a", "c a b", "a b c", "a b c"]);
    expect(next("a", [report("b", "five_hour", 100, 1, 0, { reached: true })])).toBe("c a b");
  });

  it("says only what was reported", () => {
    const room = (...limits: ModelLimit[]) => roomOf("a", state(limits));
    expect(room()).toEqual({ state: "unknown", rate: 100 / 7 });
    expect(room(report("a", "seven_day", undefined, 48))).toEqual({ state: "unknown", rate: 100 / 7 });
    expect(room(report("a", "seven_day", 40))).toEqual({ state: "unknown", rate: 100 / 7 });
    expect(room(report("a", "five_hour", 20, 4))).toMatchObject({ state: "unknown", rate: 100 / 7, left: 80 });
    expect(room(report("a", "seven_day", 95))).toEqual({ state: "reserve", rate: 0, left: 5, window: "seven_day" });
    expect(room(report("a", "seven_day", 40, 48))).toEqual({ state: "room", rate: 25, left: 60, window: "seven_day", resetsAt: inHours(48), at: expect.any(String) });
    // Without a time, asking is the only way to know.
    expect(room(report("a", "seven_day", undefined, undefined, 0, { reached: true }))).toEqual({ state: "unknown", rate: 100 / 7 });
    // The limit of Codex has no name.
    expect(room({ model: "a", at: inHours(-90), reached: true, over: false, room: false, resetsAt: inHours(3) })).toEqual({ state: "used", rate: 0, left: 0, resetsAt: inHours(3) });
  });

  it("counts hours and not days when the clocks change", () => {
    vi.stubEnv("TZ", "America/New_York");
    try {
      const spring = new Date("2030-03-10T04:00:00Z");
      const limit = (hours: number): ModelLimit => ({ model: "a", window: "seven_day", usedPct: 95, at: spring.toISOString(), resetsAt: new Date(spring.getTime() + hours * HOUR).toISOString(), reached: false, over: false, room: false });
      const of = (hours: number) => roomOf("a", { limits: [limit(hours)], reserve: () => 10, now: spring }).state;
      // The same time on the next day is only 23 hours away then.
      expect([of(23), of(24), of(24.1)]).toEqual(["room", "room", "reserve"]);
    } finally { vi.unstubAllEnvs(); }
  });
});

describe("the order of attempts", () => {
  const names = { a: { light: "a-small", top: "a-big" }, b: { light: "b-small" } };
  const plan = (choice: Partial<Choice>) => attempts({
    picked: [], order: ["c", "b", "a", "here"], isOnDevice: (id) => id === "here", tier: "standard", range: { min: "light", max: "top" }, names, quota: state([]), ...choice,
  }).map(({ id, tier, model, out }) => out ? `${id}!` : `${id}${tier ? `:${tier}` : ""}${model ? `=${model}` : ""}`).join(" ");

  it("is the user's order while nothing has a name and nobody knows what is left, with this computer last", () => {
    expect(plan({ names: {} })).toBe("c b a here");
    expect(plan({ names: {}, order: ["here", "c"] })).toBe("c here");
    expect(plan({ names: {}, picked: ["a"] })).toBe("a c b here");
  });

  it("stays with a strength before it takes another", () => {
    expect(plan({ tier: "light" })).toBe("b:light=b-small a:light=a-small c b:standard a:standard a:top=a-big here");
    expect(plan({ tier: "standard" })).toBe("c b:standard a:standard a:top=a-big b:light=b-small a:light=a-small here");
    expect(plan({ tier: "top" })).toBe("a:top=a-big c b:standard a:standard b:light=b-small a:light=a-small here");
  });

  it("keeps within what the user allows for a role, and lets the pick for the role win", () => {
    expect(plan({ tier: "top", range: { min: "top", max: "top" } })).toBe("a:top=a-big c b! here");
    expect(plan({ tier: "light", range: { min: "light", max: "standard" } })).not.toContain("a-big");
    expect(plan({ tier: "top", range: { min: "top", max: "top" }, picked: ["b"] })).toMatch(/^b a:top/);
  });

  it("goes by what is left within a strength, and keeps the reserve while another strength is free", () => {
    const quota = state([report("a", "seven_day", 20, 30), report("b", "seven_day", 95, 100)]);
    expect(plan({ tier: "light", quota })).toBe("a:light=a-small c a:standard a:top=a-big b:light=b-small b:standard here");
    expect(plan({ tier: "standard", quota, order: ["here", "b", "c", "a"] })).toMatch(/^a:standard c .*b:standard b:light=b-small here$/);
    // Nothing about the message is in it, so nothing can make it take a weaker one.
    expect(plan({ quota, names: {} })).toBe("a c b here");
    expect(plan({ quota, picked: ["b"] })).toMatch(/^b:standard/);
  });
});

describe("what a message needs", () => {
  it.each([
    ["What is due today?", "quick_lookup", "light", "task"], ["Prove it step by step", "quick_lookup", "standard", "care"], ["Think it through carefully", "analysis", "top", "care"],
    ["Fix this bug quickly", "coding", "light", "quick"], ["Fix this bug", "coding", "standard", "task"], ["x".repeat(601), "analysis", "top", "long"],
    ["꼼꼼하게 비교해줘", "analysis", "top", "care"], ["간단히 비교해줘", "analysis", "light", "quick"], ["じっくり比較して", "analysis", "top", "care"], ["手短に比較して", "analysis", "light", "quick"],
    ["Carefully, but quickly", "chat", "top", "care"],
  ] as const)("%s", (message, role, tier, why) => {
    expect(needOf(message, role)).toMatchObject({ tier, why });
  });

  it("counts files and findings", () => {
    expect(needOf("Fix this bug", "coding", true)).toEqual({ tier: "top", effort: "high", why: "long" });
  });

  it("takes a level that there is, the next lower one first", () => {
    expect(nearestEffort("max", ["low", "medium", "high"])).toBe("high");
    expect(nearestEffort("low", ["medium", "high"])).toBe("medium");
    expect(nearestEffort("high", ["high"])).toBe("high");
    expect(nearestEffort("high", [])).toBeUndefined();
  });
});
