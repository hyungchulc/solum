import { describe, expect, it } from "vitest";
import { planQueue, type QueueTask, type QueueTaskState } from "./queuePlan.js";

const task = (id: string, lane: string, state: QueueTaskState = "queued", dependsOn: readonly string[] = []): QueueTask =>
  ({ id, lane, state, dependsOn });

describe("local queue planning, without dispatch or authority changes", () => {
  it("allows independent lanes to advance while a slow job and an approval hold only their dependants", () => {
    const tasks = [
      task("slow", "analysis", "running"),
      task("after-slow", "coding", "queued", ["slow"]),
      task("approval", "analysis", "awaiting_approval"),
      task("after-approval", "coding", "queued", ["approval"]),
      task("same-lane", "analysis"),
      task("independent", "coding"),
      task("another", "review"),
    ];
    const limits = { concurrent: 3, lanes: { analysis: 1, coding: 1, review: 1 } };
    expect(planQueue(tasks, limits)).toEqual({
      candidates: ["independent", "another"], running: ["slow"],
      waiting: [
        { id: "after-slow", reason: "dependencies", waitingFor: ["slow"] },
        { id: "approval", reason: "approval" },
        { id: "after-approval", reason: "dependencies", waitingFor: ["approval"] },
        { id: "same-lane", reason: "lane_capacity" },
      ],
    });
    // The caller records completion independently of the slow job. A new
    // snapshot permits the next ready work, without automatically approving.
    const later = tasks.map(t => t.id === "independent" || t.id === "another" ? { ...t, state: "succeeded" as const } : t);
    later.push(task("after-independent", "review", "queued", ["independent"]));
    expect(planQueue(later, limits).candidates).toEqual(["after-independent"]);
    expect(planQueue(later, limits).waiting).toContainEqual({ id: "approval", reason: "approval" });
  });

  it("does not choose descendants of failed, cancelled or missing work, but chooses unrelated tasks", () => {
    const input = [
      task("failed", "a", "failed"), task("cancelled", "a", "cancelled"),
      task("blocked", "b", "queued", ["failed", "cancelled"]),
      task("unknown", "a", "queued", ["not-in-snapshot"]),
      task("downstream", "a", "queued", ["blocked"]),
      task("done", "b", "succeeded"), task("unrelated", "a", "queued", ["done"]),
    ];
    expect(planQueue(input, { concurrent: 2, lanes: { a: 1, b: 1 } })).toEqual({
      candidates: ["unrelated"], running: [],
      waiting: [
        { id: "blocked", reason: "dependency_failed", waitingFor: ["failed", "cancelled"] },
        { id: "unknown", reason: "dependency_missing", waitingFor: ["not-in-snapshot"] },
        { id: "downstream", reason: "dependencies", waitingFor: ["blocked"] },
      ],
    });
  });

  it("identifies self-dependencies, cycles and jobs downstream of cycles without blocking other tasks", () => {
    const input = [
      task("one", "a", "queued", ["two"]), task("two", "b", "queued", ["one"]),
      task("child", "a", "queued", ["one"]), task("self", "a", "queued", ["self"]),
      task("independent", "b"),
    ];
    expect(planQueue(input, { concurrent: 2, lanes: { a: 1, b: 1 } })).toEqual({
      candidates: ["independent"], running: [],
      waiting: [
        { id: "one", reason: "dependency_cycle", waitingFor: ["two"] },
        { id: "two", reason: "dependency_cycle", waitingFor: ["one"] },
        { id: "child", reason: "dependency_cycle", waitingFor: ["one"] },
        { id: "self", reason: "dependency_cycle", waitingFor: ["self"] },
      ],
    });
  });

  it("accounts for existing running tasks first and respects capacity even when limits are lowered", () => {
    const input = [
      task("a1", "a"), task("a2", "a"), task("b1", "b"), task("b2", "b"),
      task("running", "a", "running"), task("unconfigured", "c"), task("paused", "paused"),
    ];
    const limits = { concurrent: 3, lanes: { a: 2, b: 4, paused: 0 } };
    expect(planQueue(input, limits)).toEqual({
      candidates: ["a1", "b1"], running: ["running"],
      waiting: [
        { id: "a2", reason: "lane_capacity" }, { id: "b2", reason: "global_capacity" },
        { id: "unconfigured", reason: "lane_unconfigured" }, { id: "paused", reason: "lane_capacity" },
      ],
    });
    expect(planQueue(input, { ...limits, concurrent: 0 }).candidates).toEqual([]);
    expect(planQueue(input, { ...limits, concurrent: 0 }).running).toEqual(["running"]);
    expect(planQueue([task("running-unknown", "unconfigured", "running"), task("queued", "a")],
      { concurrent: 1, lanes: { a: 1 } })).toMatchObject({ candidates: [], waiting: [{ id: "queued", reason: "global_capacity" }] });
  });

  it("does not submit dependent work until a fresh snapshot says the predecessor succeeded", () => {
    const input = [task("first", "a"), task("second", "b", "queued", ["first", "first"])];
    const limits = { concurrent: 2, lanes: { a: 1, b: 1 } };
    expect(planQueue(input, limits)).toEqual({ candidates: ["first"], running: [], waiting: [{id:"second",reason:"dependencies",waitingFor:["first"]}] });
    expect(planQueue([{ ...input[0]!, state: "succeeded" }, input[1]!], limits).candidates).toEqual(["second"]);
  });

  it("does not mutate a caller's snapshot, and is repeatable without creating reservations", () => {
    const input = Object.freeze([Object.freeze(task("start", "constructor")), Object.freeze(task("next", "toString"))]);
    const limits = Object.freeze({ concurrent: 2, lanes: Object.freeze({ constructor: 1 }) });
    const before = JSON.stringify([input, limits]);
    expect(planQueue(input, limits)).toEqual({ candidates: ["start"], running: [], waiting: [{ id: "next", reason: "lane_unconfigured" }] });
    expect(planQueue(input, limits)).toEqual(planQueue(input, limits));
    expect(JSON.stringify([input, limits])).toBe(before);
  });

  it("rejects invalid snapshots and capacity, and bounds graph size before planning", () => {
    const limits = { concurrent: 1, lanes: { a: 1 } };
    for (const concurrent of [-1, NaN, 0.5, Infinity]) expect(() => planQueue([], { ...limits, concurrent })).toThrow(TypeError);
    expect(() => planQueue([], { ...limits, lanes: { a: -1 } })).toThrow(TypeError);
    for (const input of [[task("a", "a"), task("a", "b")], [task("", "a")], [task("a", "")], [task("a", "a", "queued", [""])],
      [task("a", "a", "unexpected" as QueueTaskState)]]) expect(() => planQueue(input, limits)).toThrow(TypeError);
    expect(() => planQueue(Array.from({ length: 4097 }, (_, i) => task(String(i), "a")), limits)).toThrow(RangeError);
    expect(() => planQueue([task("a", "a", "queued", Array.from({ length: 65537 }, () => "b"))], limits)).toThrow(RangeError);
  });
});
