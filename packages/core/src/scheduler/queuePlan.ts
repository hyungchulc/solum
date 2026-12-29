/**
 * A read-only view of which independent jobs could be considered next. The
 * caller owns task identity, approval/check state, freshness and dispatch.
 * Nothing here executes a task, grants approval, reserves a slot, retries a
 * failed action or changes routing. Recompute from a fresh, atomically claimed
 * snapshot before dispatch; a plan alone is not authorization.
 */
export type QueueTaskState = "queued" | "running" | "awaiting_approval" | "succeeded" | "failed" | "cancelled";

export interface QueueTask {
  readonly id: string;
  readonly lane: string;
  readonly dependsOn: readonly string[];
  readonly state: QueueTaskState;
}

export interface QueueLimits {
  readonly concurrent: number;
  /** Only explicitly configured lanes may be considered for dispatch; zero pauses a lane. */
  readonly lanes: Readonly<Record<string, number>>;
}

export type QueueWait =
  | { readonly id: string; readonly reason: "approval" | "global_capacity" | "lane_capacity" | "lane_unconfigured" }
  | { readonly id: string; readonly reason: "dependency_missing" | "dependency_failed" | "dependencies" | "dependency_cycle"; readonly waitingFor: readonly string[] };

export interface QueuePlan {
  /** Input order is the caller's stable queue order. These IDs are candidates, not reservations. */
  candidates: readonly string[];
  running: readonly string[];
  waiting: readonly QueueWait[];
}

const STATES = new Set<QueueTaskState>(["queued", "running", "awaiting_approval", "succeeded", "failed", "cancelled"]);
const MAX_TASKS = 4096, MAX_EDGES = 65536, MAX_ID = 256;
const count = (value: number) => Number.isSafeInteger(value) && value >= 0;
const name = (value: string) => typeof value === "string" && value.trim().length > 0 && value.length <= MAX_ID;
const live = (task: QueueTask) => task.state === "queued" || task.state === "running" || task.state === "awaiting_approval";

/**
 * Unresolved-cycle impact set. Remove nodes in topological order from the
 * nonterminal dependency graph, without recursion. Remaining nodes either
 * belong to a cycle or depend (perhaps transitively) on one. Failed, missing
 * and terminal dependencies are handled independently by the wait reasons.
 */
function cycleImpact(tasks: ReadonlyMap<string, QueueTask>, edges: ReadonlyMap<string, readonly string[]>): Set<string> {
  const counts = new Map<string, number>();
  const children = new Map<string, string[]>();
  for (const task of tasks.values()) {
    if (!live(task)) continue;
    const dependencies = edges.get(task.id)!.filter(id => {
      const dependency = tasks.get(id);
      return dependency !== undefined && live(dependency);
    });
    counts.set(task.id, dependencies.length);
    for (const dependency of dependencies) {
      const list = children.get(dependency) ?? [];
      list.push(task.id);
      children.set(dependency, list);
    }
  }
  const ready = [...counts].filter(([, degree]) => degree === 0).map(([id]) => id);
  for (let at = 0; at < ready.length; at++) {
    const id = ready[at]!;
    counts.delete(id);
    for (const child of children.get(id) ?? []) {
      const next = counts.get(child)! - 1;
      counts.set(child, next);
      if (next === 0) ready.push(child);
    }
  }
  return new Set(counts.keys());
}

/** Classify every nonterminal task, allocating at most the currently free global and per-lane capacity. */
export function planQueue(snapshot: readonly QueueTask[], limits: QueueLimits): QueuePlan {
  if (!count(limits.concurrent)) throw new TypeError("Queue capacity must be a nonnegative safe integer.");
  const lanes = new Map(Object.entries(limits.lanes));
  for (const [lane, capacity] of lanes) if (!name(lane) || !count(capacity)) throw new TypeError("Invalid queue lane capacity.");
  if (snapshot.length > MAX_TASKS) throw new RangeError("Queue snapshot exceeds the task limit.");

  const tasks = new Map<string, QueueTask>(), edges = new Map<string, readonly string[]>();
  let edgeCount = 0;
  for (const task of snapshot) {
    if (!name(task.id) || !name(task.lane) || !STATES.has(task.state) || tasks.has(task.id) || !Array.isArray(task.dependsOn)) {
      throw new TypeError("Invalid or duplicate queue task.");
    }
    edgeCount += task.dependsOn.length;
    if (edgeCount > MAX_EDGES) throw new RangeError("Queue snapshot exceeds the dependency limit.");
    if (task.dependsOn.some(id => !name(id))) throw new TypeError("Invalid queue dependency.");
    tasks.set(task.id, task);
    edges.set(task.id, [...new Set(task.dependsOn)]);
  }

  const cycle = cycleImpact(tasks, edges), busy = new Map<string, number>();
  const running = snapshot.filter(task => task.state === "running").map(task => {
    busy.set(task.lane, (busy.get(task.lane) ?? 0) + 1);
    return task.id;
  });
  const candidates: string[] = [], waiting: QueueWait[] = [];
  for (const task of snapshot) {
    const { id, lane, state } = task;
    if (state === "awaiting_approval") {
      waiting.push({ id, reason: "approval" });
      continue;
    }
    if (state !== "queued") continue;
    const dependencies = edges.get(id)!;
    const missing = dependencies.filter(dependency => !tasks.has(dependency));
    const failed = dependencies.filter(dependency => ["failed", "cancelled"].includes(tasks.get(dependency)?.state ?? ""));
    const unresolved = dependencies.filter(dependency => tasks.get(dependency)?.state !== "succeeded");
    if (missing.length > 0) waiting.push({ id, reason: "dependency_missing", waitingFor: missing });
    else if (failed.length > 0) waiting.push({ id, reason: "dependency_failed", waitingFor: failed });
    else if (cycle.has(id)) waiting.push({ id, reason: "dependency_cycle", waitingFor: unresolved });
    else if (unresolved.length > 0) waiting.push({ id, reason: "dependencies", waitingFor: unresolved });
    else if (!lanes.has(lane)) waiting.push({ id, reason: "lane_unconfigured" });
    else if ((busy.get(lane) ?? 0) >= lanes.get(lane)!) waiting.push({ id, reason: "lane_capacity" });
    else if (running.length + candidates.length >= limits.concurrent) waiting.push({ id, reason: "global_capacity" });
    else {
      candidates.push(id);
      busy.set(lane, (busy.get(lane) ?? 0) + 1);
    }
  }
  return { candidates, running, waiting };
}
