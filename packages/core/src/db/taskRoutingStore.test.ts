import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { OneDbRecord } from "../types.js";
import { OneDb } from "./oneDb.js";
import { RecordTrash } from "./recordTrash.js";
import { resolveTaskExecutionTarget } from "./taskRouting.js";
import {
  buildTaskRoutingAuditEntry,
  DEFAULT_TASK_EXECUTION_TARGET,
  planTaskRouting,
  readTaskExecutionTarget,
  resolveRecordTaskRouting,
  serializeTaskRoutingAuditEntry,
  TASK_EXECUTION_TARGET_PROPERTY,
  TASK_ROUTING_AUDIT_LIMITS,
  TASK_ROUTING_AUDIT_PRUNE_LIMITS,
  TaskRoutingStore,
  taskRoutingInputFor,
  taskRoutingSummaryOf,
  withTaskExecutionTarget,
  withoutTaskExecutionTarget,
  type RecordTaskRoutingDecision,
  type TaskRoutingPlanTask,
} from "./taskRoutingStore.js";

const SECRET_TITLE = "Wire the Stripe key sk_live_TITLE_SECRET";
const SECRET_BODY = "token=ghp_BODY_SECRET and private notes";
const SECRET_PROPERTY = "sk_live_PROPERTY_SECRET";

type PlanRecord = Pick<OneDbRecord, "id" | "type" | "properties">;
const task = (id: string, properties: Record<string, unknown> = {}): PlanRecord => ({ id, type: "task", properties });
const stored = (target: string, assignee?: string): Record<string, unknown> => ({
  [TASK_EXECUTION_TARGET_PROPERTY]: JSON.stringify(assignee === undefined ? { target } : { target, assignee }),
});

describe("the execution target a record property keeps", () => {
  it("is named taskExecutionTarget, and a task without one defaults to Auto", () => {
    expect(TASK_EXECUTION_TARGET_PROPERTY).toBe("taskExecutionTarget");
    expect(DEFAULT_TASK_EXECUTION_TARGET).toEqual({ target: "auto" });
    expect(Object.isFrozen(DEFAULT_TASK_EXECUTION_TARGET)).toBe(true);
  });

  it("reads a stored target from canonical JSON text, a plain name, an object, or nothing", () => {
    expect(readTaskExecutionTarget({ properties: {} })).toBeNull();
    expect(readTaskExecutionTarget({ properties: { other: "value" } })).toBeNull();
    expect(readTaskExecutionTarget({ properties: stored("local") })).toEqual({ target: "local" });
    expect(readTaskExecutionTarget({ properties: stored("delegate", " Mina ") })).toEqual({ target: "delegate", assignee: "Mina" });
    expect(readTaskExecutionTarget({ properties: { taskExecutionTarget: "cloud" } })).toEqual({ target: "cloud" });
    expect(readTaskExecutionTarget({ properties: { taskExecutionTarget: { target: "auto", assignee: "Mina" } } }))
      .toEqual({ target: "auto", assignee: "Mina" });
  });

  it("adds and removes the target without changing the properties object it was given", () => {
    const before = { project: "solum", order: 1 };
    const added = withTaskExecutionTarget(before, { target: "delegate", assignee: " Mina " });
    expect(added).toEqual({ project: "solum", order: 1, taskExecutionTarget: '{"target":"delegate","assignee":"Mina"}' });
    expect(before).toEqual({ project: "solum", order: 1 });
    expect(added).not.toBe(before);

    const removed = withoutTaskExecutionTarget(added);
    expect(removed).toEqual(before);
    expect(added.taskExecutionTarget).toBe('{"target":"delegate","assignee":"Mina"}');
    expect(withoutTaskExecutionTarget(before)).toEqual(before);
    expect(withoutTaskExecutionTarget(before)).not.toBe(before);
  });

  it("writes the canonical text of every selector", () => {
    expect(withTaskExecutionTarget({}, "local")).toEqual({ taskExecutionTarget: '{"target":"local"}' });
    expect(withTaskExecutionTarget({}, { target: "auto" })).toEqual({ taskExecutionTarget: '{"target":"auto"}' });
    expect(withTaskExecutionTarget({}, { target: "auto", assignee: "Mina" })).toEqual({ taskExecutionTarget: '{"target":"auto","assignee":"Mina"}' });
    expect(withTaskExecutionTarget({}, { target: "cloud" })).toEqual({ taskExecutionTarget: '{"target":"cloud"}' });
  });

  it("refuses an invalid selector when writing and a corrupt stored value when reading", () => {
    expect(() => withTaskExecutionTarget({}, { target: "delegate" })).toThrow(/needs an assignee/);
    expect(() => withTaskExecutionTarget({}, { target: "local", assignee: "Mina" })).toThrow(/cannot have an assignee/);
    expect(() => withTaskExecutionTarget({}, "bogus" as never)).toThrow(/Unknown/);
    for (const corrupt of ["bogus", '{"target":"delegate"}', '{"target":"auto","extra":1}', 5, null, ["auto"]]) {
      expect(() => readTaskExecutionTarget({ properties: { taskExecutionTarget: corrupt } }), JSON.stringify(corrupt)).toThrow();
    }
    expect(() => readTaskExecutionTarget({ properties: null } as unknown as PlanRecord)).toThrow(/properties/);
    expect(() => readTaskExecutionTarget(null as unknown as PlanRecord)).toThrow(/properties/);
  });
});

describe("TaskRoutingStore on One DB", () => {
  let dir: string, db: OneDb, store: TaskRoutingStore, trash: RecordTrash;

  const addTask = (id: string, more: Partial<Parameters<OneDb["createRecord"]>[0]> = {}) =>
    db.createRecord({
      id,
      type: "task",
      title: SECRET_TITLE,
      body: SECRET_BODY,
      tags: ["secret-tag"],
      properties: { project: "solum", secretProperty: SECRET_PROPERTY },
      provenance: "user_direct",
      ...more,
    });

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "solum-task-routing-"));
    db = new OneDb({ workspaceDir: dir });
    store = new TaskRoutingStore(db);
    trash = new RecordTrash(db);
  });

  afterEach(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("stores, reads and clears the target on a task, keeping its other properties", () => {
    addTask("t1");
    const updated = store.set("t1", { target: "delegate", assignee: " Mina " })!;
    expect(updated.properties).toEqual({
      project: "solum",
      secretProperty: SECRET_PROPERTY,
      taskExecutionTarget: '{"target":"delegate","assignee":"Mina"}',
    });
    expect(store.get("t1")).toEqual({ target: "delegate", assignee: "Mina" });

    const cleared = store.clear("t1")!;
    expect(cleared.properties).toEqual({ project: "solum", secretProperty: SECRET_PROPERTY });
    expect(store.get("t1")).toBeNull();
    expect(store.clear("t1")!.updatedAt).toBe(cleared.updatedAt);
  });

  it("leaves the record alone when the same target is stored again", () => {
    addTask("t1");
    const first = store.set("t1", "local", { actor: "desktop_ui" })!;
    const changes = trash.history("t1").length;
    const again = store.set("t1", { target: "local" }, { actor: "desktop_ui" })!;
    expect(again.updatedAt).toBe(first.updatedAt);
    expect(trash.history("t1")).toHaveLength(changes);
  });

  it("notes the actor and the properties before the change in the record's history", () => {
    addTask("t1");
    store.set("t1", "cloud", { actor: "desktop_ui" });
    expect(trash.history("t1")).toMatchObject([
      { action: "edit", actor: "desktop_ui", before: { properties: { project: "solum", secretProperty: SECRET_PROPERTY } } },
    ]);
    store.clear("t1", { actor: "desktop_ui" });
    expect(trash.history("t1")).toMatchObject([
      { action: "edit", actor: "desktop_ui", before: { properties: { project: "solum", secretProperty: SECRET_PROPERTY, taskExecutionTarget: '{"target":"cloud"}' } } },
      { action: "edit", actor: "desktop_ui", before: { properties: { project: "solum", secretProperty: SECRET_PROPERTY } } },
    ]);
    store.set("t1", "local");
    expect(trash.history("t1")).toHaveLength(2);
  });

  it("returns null for a missing record and refuses a record that is not a task", () => {
    expect(store.get("gone")).toBeNull();
    expect(store.set("gone", "local")).toBeNull();
    expect(store.clear("gone")).toBeNull();
    expect(store.resolve("gone")).toBeNull();

    db.createRecord({ id: "n1", type: "note", title: "Note", provenance: "user_direct", properties: { project: "solum" } });
    expect(store.get("n1")).toBeNull();
    expect(() => store.set("n1", "local")).toThrow(/Only a task/);
    expect(() => store.resolve("n1")).toThrow(/Only a task/);
    expect(db.getRecord("n1")!.properties).toEqual({ project: "solum" });
  });

  it("validates before writing and leaves the record as it was on a bad target or actor", () => {
    const before = addTask("t1");
    expect(() => store.set("t1", { target: "delegate" })).toThrow(/needs an assignee/);
    expect(() => store.set("t1", { target: "cloud", assignee: "Mina" } as never)).toThrow(/cannot have an assignee/);
    expect(() => store.set("t1", "local", { actor: "   " })).toThrow(/actor/);
    expect(() => store.set("t1", "local", { actor: "bad\u0000actor" })).toThrow(/control/);
    const after = db.getRecord("t1")!;
    expect(after.properties).toEqual(before.properties);
    expect(after.updatedAt).toBe(before.updatedAt);
    expect(trash.history("t1")).toEqual([]);
  });

  it("keeps the target across a reload of the database", () => {
    addTask("t1");
    store.set("t1", { target: "auto", assignee: "Mina" });
    db.close();
    db = new OneDb({ workspaceDir: dir });
    store = new TaskRoutingStore(db);
    expect(store.get("t1")).toEqual({ target: "auto", assignee: "Mina" });
  });

  it("reads a target that came in on a record, such as from an import", () => {
    addTask("t1", { properties: { project: "solum", taskExecutionTarget: '{"target":"cloud"}' } });
    addTask("t2", { properties: { taskExecutionTarget: { target: "local" } } });
    expect(store.get("t1")).toEqual({ target: "cloud" });
    expect(store.get("t2")).toEqual({ target: "local" });
  });

  it("resolves the stored record against current conditions, never guessing past a corrupt value", () => {
    addTask("t1", { properties: stored("cloud") });
    expect(store.resolve("t1", { privateOnly: true })).toMatchObject({
      recordId: "t1",
      defaulted: false,
      spec: { target: "cloud" },
      resolution: { target: "local", reason: "private_only" },
    });
    expect(store.resolve("t1", { hasQuotaHeadroom: true })).toMatchObject({ resolution: { target: "cloud", reason: "explicit_cloud" } });

    addTask("t2", { properties: {} });
    expect(store.resolve("t2", { hasQuotaHeadroom: true })).toMatchObject({
      defaulted: true,
      spec: { target: "auto" },
      resolution: { target: "cloud", reason: "cloud_selected" },
    });
    for (const hasQuotaHeadroom of [undefined, null, "unknown"] as const) {
      expect(store.resolve("t2", { hasQuotaHeadroom })).toMatchObject({
        resolution: { target: "local", reason: "cloud_quota_unknown" },
        inputs: { quotaHeadroom: "unknown" },
      });
    }
    expect(store.resolve("t2", { cloudAvailable: false, hasQuotaHeadroom: true })).toMatchObject({
      resolution: { target: "local", reason: "cloud_unavailable" },
    });

    addTask("t3", { properties: stored("delegate", "Mina") });
    expect(store.resolve("t3", { offline: true, hasQuotaHeadroom: false, privateOnly: true })).toMatchObject({
      resolution: { target: "delegate", reason: "explicit_delegate", assignee: "Mina" },
    });

    addTask("t4", { properties: stored("local") });
    expect(store.resolve("t4", { localAvailable: false })).toMatchObject({
      resolution: { target: "manual_required", reason: "local_unavailable" },
    });

    addTask("t5", { properties: { taskExecutionTarget: "bogus" } });
    expect(() => store.resolve("t5")).toThrow(/Unknown/);
    expect(() => store.get("t5")).toThrow(/Unknown/);
  });
});

describe("routing a record under conditions and needs", () => {
  it("uses Auto when no selector is stored, and records that it did", () => {
    const decision = resolveRecordTaskRouting(task("t1"));
    expect(decision).toMatchObject({
      recordId: "t1",
      spec: { target: "auto" },
      defaulted: true,
      resolution: { target: "local", reason: "cloud_quota_unknown" },
      inputs: {
        requiresLocal: false, localOnly: false, privateOnly: false, offline: false,
        localAvailable: true, cloudAvailable: true, quotaHeadroom: "unknown",
      },
    });
    expect(decision.spec).not.toBe(DEFAULT_TASK_EXECUTION_TARGET);
  });

  it("merges workspace-wide conditions with the task's own needs, local constraints first", () => {
    const auto = (question: Parameters<typeof resolveRecordTaskRouting>[1], needs: Parameters<typeof resolveRecordTaskRouting>[2]) =>
      resolveRecordTaskRouting(task("t1", stored("auto")), question, needs).resolution;

    expect(auto({ offline: true }, {})).toMatchObject({ target: "local", reason: "offline" });
    expect(auto({ privateOnly: true }, { requiresLocal: true })).toMatchObject({ target: "local", reason: "requires_local" });
    expect(auto({ localOnly: true }, { privateOnly: true })).toMatchObject({ target: "local", reason: "local_only" });
    expect(auto({ privateOnly: true }, { offline: true })).toMatchObject({ target: "local", reason: "private_only" });
    expect(auto({ hasQuotaHeadroom: true, cloudAvailable: true, offline: true }, {})).toMatchObject({ target: "local", reason: "offline" });
    expect(auto({ hasQuotaHeadroom: true }, { privateOnly: true })).toMatchObject({ target: "local", reason: "private_only" });
    expect(auto({ privateOnly: true, localAvailable: false }, {})).toMatchObject({ target: "manual_required", reason: "private_only" });

    const decision = resolveRecordTaskRouting(task("t1", stored("auto")), { offline: true, localOnly: true }, { requiresLocal: true });
    expect(decision.inputs).toEqual({
      requiresLocal: true, localOnly: true, privateOnly: false, offline: true,
      localAvailable: true, cloudAvailable: true, quotaHeadroom: "unknown",
    });
  });

  it("treats only true quota as headroom, and any other value as unknown", () => {
    const quota = (hasQuotaHeadroom: unknown) =>
      resolveRecordTaskRouting(task("t1", stored("auto")), { hasQuotaHeadroom: hasQuotaHeadroom as boolean }).inputs.quotaHeadroom;
    expect(quota(true)).toBe("confirmed");
    expect(quota(false)).toBe("exhausted");
    for (const value of [undefined, null, "unknown", "true", 1, {}]) expect(quota(value)).toBe("unknown");
    expect(resolveRecordTaskRouting(task("t1", stored("auto")), { hasQuotaHeadroom: "true" as unknown as boolean }).resolution)
      .toMatchObject({ target: "local", reason: "cloud_quota_unknown" });
  });

  it("gives the resolver exactly the normalized inputs", () => {
    const input = taskRoutingInputFor({ target: "auto" }, { privateOnly: true }, { hasQuotaHeadroom: true });
    expect(input).toEqual({
      target: "auto", requiresLocal: false, localOnly: false, privateOnly: true, offline: false,
      localAvailable: true, cloudAvailable: true, hasQuotaHeadroom: true,
    });
    expect(resolveTaskExecutionTarget(input)).toMatchObject({ target: "local", reason: "private_only" });
    expect(taskRoutingInputFor({ target: "delegate", assignee: " Mina " })).toMatchObject({ target: "delegate", assignee: "Mina" });
  });

  it("fails on a record that is not a task, an empty id, or a selector it cannot read", () => {
    expect(() => resolveRecordTaskRouting({ id: "n1", type: "note", properties: {} })).toThrow(/Only a task/);
    expect(() => resolveRecordTaskRouting(null as unknown as PlanRecord)).toThrow(/task record/);
    expect(() => resolveRecordTaskRouting(task(""))).toThrow(/id/);
    expect(() => resolveRecordTaskRouting(task("t1", { taskExecutionTarget: "bogus" }))).toThrow(/Unknown/);
    expect(() => resolveRecordTaskRouting(task("t1", { taskExecutionTarget: '{"target":"delegate"}' }))).toThrow(/needs an assignee/);
    expect(() => resolveRecordTaskRouting({ id: "t1", type: "task" } as unknown as PlanRecord)).toThrow(/properties/);
  });

  it("keeps the record's own text out of the decision", () => {
    const record: PlanRecord = {
      id: "t1",
      type: "task",
      properties: { project: "solum", secretProperty: SECRET_PROPERTY, ...stored("auto") },
    };
    const decision = resolveRecordTaskRouting(record, { hasQuotaHeadroom: false });
    expect(Object.keys(decision).sort()).toEqual(["defaulted", "inputs", "recordId", "resolution", "spec"]);
    const text = JSON.stringify(decision);
    for (const secret of [SECRET_TITLE, SECRET_BODY, SECRET_PROPERTY, "secret-tag"]) expect(text).not.toContain(secret);
    expect(decision.resolution.detail).toBe("Cloud quota headroom is exhausted. Using the local executor.");
  });
});

describe("routing decision audit entry", () => {
  const record: PlanRecord = {
    id: "task-1",
    type: "task",
    properties: { project: "solum", secretProperty: SECRET_PROPERTY, ...stored("auto") },
  };

  it("copies only the audit fields, with a fixed explanation and no task text or credentials", () => {
    const decision = resolveRecordTaskRouting(record, { privateOnly: true });
    const entry = buildTaskRoutingAuditEntry(decision, { at: "2026-12-30T03:00:00Z", actor: " desktop_ui " });
    expect(entry).toEqual({
      recordId: "task-1",
      selected: { target: "auto" },
      defaulted: false,
      resolved: "local",
      reason: "private_only",
      detail: "Private-only policy applies; the task must not be sent to a cloud agent. Using the local executor.",
      inputs: {
        requiresLocal: false, localOnly: false, privateOnly: true, offline: false,
        localAvailable: true, cloudAvailable: true, quotaHeadroom: "unknown",
      },
      at: "2026-12-30T03:00:00.000Z",
      actor: "desktop_ui",
    });
  });

  it("drops anything that is not an audit field, even when it sits on the decision or the entry", () => {
    const decision = resolveRecordTaskRouting(record, { hasQuotaHeadroom: true }) as RecordTaskRoutingDecision & Record<string, unknown>;
    decision.title = SECRET_TITLE;
    decision.body = SECRET_BODY;
    decision.properties = { apiKey: SECRET_PROPERTY };
    const entry = buildTaskRoutingAuditEntry(decision, { at: new Date("2026-12-30T03:00:00Z") });
    expect(JSON.stringify(entry)).not.toContain(SECRET_TITLE);
    expect(JSON.stringify(entry)).not.toContain(SECRET_BODY);
    expect(JSON.stringify(entry)).not.toContain(SECRET_PROPERTY);

    const polluted = { ...entry, title: SECRET_TITLE, apiKey: SECRET_PROPERTY } as typeof entry;
    const text = serializeTaskRoutingAuditEntry(polluted);
    expect(text).not.toContain(SECRET_TITLE);
    expect(text).not.toContain(SECRET_PROPERTY);
    expect(JSON.parse(text)).toEqual(entry);
  });

  it("serializes canonical JSON text with a fixed key order", () => {
    const decision = resolveRecordTaskRouting(
      { id: "task-2", type: "task", properties: stored("delegate", "Mina") },
      {},
    );
    const entry = buildTaskRoutingAuditEntry(decision, { at: "2026-12-30T03:00:00Z", actor: "me" });
    const text = serializeTaskRoutingAuditEntry(entry);
    expect(text).toBe(
      '{"recordId":"task-2","selected":{"target":"delegate","assignee":"Mina"},"defaulted":false,"resolved":"delegate",'
      + '"reason":"explicit_delegate","detail":"Assigned to the named assignee.","assignee":"Mina","inputs":'
      + '{"requiresLocal":false,"localOnly":false,"privateOnly":false,"offline":false,"localAvailable":true,'
      + '"cloudAvailable":true,"quotaHeadroom":"unknown"},"at":"2026-12-30T03:00:00.000Z","actor":"me"}',
    );
    expect(JSON.parse(text)).toEqual(entry);

    const withoutActor = buildTaskRoutingAuditEntry(decision, { at: "2026-12-30T03:00:00Z" });
    expect(withoutActor).not.toHaveProperty("actor");
    expect(serializeTaskRoutingAuditEntry(withoutActor)).not.toContain("actor");
  });

  it("stamps the time by default and keeps quota headroom honest in the inputs", () => {
    const before = Date.now();
    const entry = buildTaskRoutingAuditEntry(resolveRecordTaskRouting(record));
    expect(Date.parse(entry.at)).toBeGreaterThanOrEqual(before);
    expect(Date.parse(entry.at)).toBeLessThanOrEqual(Date.now());
    expect(entry.inputs.quotaHeadroom).toBe("unknown");

    const headroom = (hasQuotaHeadroom: boolean | "unknown" | null) => buildTaskRoutingAuditEntry(
      resolveRecordTaskRouting(record, { hasQuotaHeadroom }),
    ).inputs.quotaHeadroom;
    expect(headroom(true)).toBe("confirmed");
    expect(headroom(false)).toBe("exhausted");
    expect(headroom("unknown")).toBe("unknown");
    expect(headroom(null)).toBe("unknown");
  });

  it("refuses an entry or decision that lacks what it needs", () => {
    const decision = resolveRecordTaskRouting(record, { hasQuotaHeadroom: true });
    expect(() => buildTaskRoutingAuditEntry(null as unknown as RecordTaskRoutingDecision)).toThrow(/decision/);
    expect(() => buildTaskRoutingAuditEntry({ ...decision, recordId: "  " })).toThrow(/record id/);
    expect(() => buildTaskRoutingAuditEntry({ ...decision, resolution: null } as unknown as RecordTaskRoutingDecision)).toThrow(/decision/);
    expect(() => buildTaskRoutingAuditEntry({ ...decision, resolution: { ...decision.resolution, target: "bogus" } } as unknown as RecordTaskRoutingDecision)).toThrow(/Unknown resolved/);
    expect(() => buildTaskRoutingAuditEntry({ ...decision, resolution: { ...decision.resolution, reason: "" } } as unknown as RecordTaskRoutingDecision)).toThrow(/reason/);
    expect(() => buildTaskRoutingAuditEntry({ ...decision, resolution: { ...decision.resolution, detail: "" } })).toThrow(/explanation/);
    expect(() => buildTaskRoutingAuditEntry(decision, { at: "not a time" })).toThrow(/valid date/);
    expect(() => buildTaskRoutingAuditEntry(decision, { actor: "   " })).toThrow(/actor/);
    expect(() => buildTaskRoutingAuditEntry(decision, { actor: "a".repeat(201) })).toThrow(/200/);
    expect(() => buildTaskRoutingAuditEntry(decision, { actor: "bad\u0007actor" })).toThrow(/control/);

    const entry = buildTaskRoutingAuditEntry(decision, { at: "2026-12-30T03:00:00Z" });
    expect(() => serializeTaskRoutingAuditEntry(null as unknown as typeof entry)).toThrow(/object/);
    expect(() => serializeTaskRoutingAuditEntry({ ...entry, recordId: "" })).toThrow(/record id/);
    expect(() => serializeTaskRoutingAuditEntry({ ...entry, resolved: "bogus" as never })).toThrow(/Unknown resolved/);
    expect(() => serializeTaskRoutingAuditEntry({ ...entry, detail: "" })).toThrow(/explanation/);
    expect(() => serializeTaskRoutingAuditEntry({ ...entry, at: "never" })).toThrow(/valid date/);
    expect(() => serializeTaskRoutingAuditEntry({ ...entry, actor: "  " })).toThrow(/actor/);
  });
});

describe("planning the routing of waiting tasks", () => {
  const tasks: TaskRoutingPlanTask[] = [
    { record: task("a", stored("delegate", "Mina")) },
    { record: task("b", stored("local")) },
    { record: task("c", stored("cloud")) },
    { record: task("d", stored("auto")) },
    { record: task("e") },
    { record: task("f", stored("auto")), needs: { privateOnly: true } },
  ];

  it("returns empty counts and reasons for no tasks", () => {
    expect(planTaskRouting([])).toEqual({
      decisions: [],
      counts: { delegate: 0, local: 0, cloud: 0, manual_required: 0 },
      reasons: [],
    });
  });

  it("keeps each decision in order and counts resolved targets and reasons", () => {
    const plan = planTaskRouting(tasks, { hasQuotaHeadroom: true });
    expect(plan.decisions.map((decision) => `${decision.recordId}:${decision.resolution.target}:${decision.resolution.reason}`)).toEqual([
      "a:delegate:explicit_delegate",
      "b:local:explicit_local",
      "c:cloud:explicit_cloud",
      "d:cloud:cloud_selected",
      "e:cloud:cloud_selected",
      "f:local:private_only",
    ]);
    expect(plan.counts).toEqual({ delegate: 1, local: 2, cloud: 3, manual_required: 0 });
    expect(plan.reasons).toEqual([
      { reason: "cloud_selected", resolved: "cloud", count: 2 },
      { reason: "explicit_cloud", resolved: "cloud", count: 1 },
      { reason: "explicit_delegate", resolved: "delegate", count: 1 },
      { reason: "explicit_local", resolved: "local", count: 1 },
      { reason: "private_only", resolved: "local", count: 1 },
    ]);
    expect(plan.decisions.map((decision) => decision.recordId)).toEqual(["a", "b", "c", "d", "e", "f"]);
  });

  it("replans the same tasks when cloud quota runs out or the machine goes offline", () => {
    const exhausted = planTaskRouting(tasks, { hasQuotaHeadroom: false });
    expect(exhausted.counts).toEqual({ delegate: 1, local: 4, cloud: 1, manual_required: 0 });
    expect(exhausted.decisions.find(({ recordId }) => recordId === "d")).toMatchObject({
      resolution: { target: "local", reason: "cloud_quota_exhausted" },
    });
    expect(exhausted.reasons).toContainEqual({ reason: "cloud_quota_exhausted", resolved: "local", count: 2 });
    // An explicit cloud choice is honored even when quota is exhausted.
    expect(exhausted.decisions.find(({ recordId }) => recordId === "c")).toMatchObject({
      resolution: { target: "cloud", reason: "explicit_cloud" },
    });

    const offline = planTaskRouting(tasks, { hasQuotaHeadroom: true, offline: true, localAvailable: false });
    expect(offline.counts).toEqual({ delegate: 1, local: 0, cloud: 0, manual_required: 5 });
    expect(offline.decisions.map((decision) => `${decision.recordId}:${decision.resolution.target}:${decision.resolution.reason}`)).toEqual([
      "a:delegate:explicit_delegate",
      "b:manual_required:local_unavailable",
      "c:manual_required:offline",
      "d:manual_required:offline",
      "e:manual_required:offline",
      "f:manual_required:private_only",
    ]);
    expect(offline.reasons).toContainEqual({ reason: "offline", resolved: "manual_required", count: 3 });
  });

  it("never sends any task to cloud in private mode, and keeps explicit human delegation", () => {
    const plan = planTaskRouting(tasks, { privateOnly: true, hasQuotaHeadroom: true });
    expect(plan.counts).toEqual({ delegate: 1, local: 5, cloud: 0, manual_required: 0 });
    expect(plan.decisions.filter((decision) => decision.resolution.target === "cloud")).toEqual([]);
    expect(plan.decisions.find(({ recordId }) => recordId === "c")).toMatchObject({
      resolution: { target: "local", reason: "private_only" },
    });
    expect(plan.decisions.find(({ recordId }) => recordId === "a")).toMatchObject({
      resolution: { target: "delegate", reason: "explicit_delegate", assignee: "Mina" },
    });
  });

  it("keeps one reason apart when the same reason resolves to different targets", () => {
    const plan = planTaskRouting(
      [{ record: task("auto") }, { record: task("explicit", stored("cloud")) }],
      { cloudAvailable: false },
    );
    expect(plan.counts).toEqual({ delegate: 0, local: 1, cloud: 0, manual_required: 1 });
    expect(plan.reasons).toEqual([
      { reason: "cloud_unavailable", resolved: "local", count: 1 },
      { reason: "cloud_unavailable", resolved: "manual_required", count: 1 },
    ]);
  });

  it("refuses a duplicate record, a non-task, an unreadable selector or a bad list", () => {
    expect(() => planTaskRouting([{ record: task("a") }, { record: task("a") }])).toThrow(/more than once/);
    expect(() => planTaskRouting([{ record: { id: "n1", type: "note", properties: {} } }])).toThrow(/Only a task/);
    expect(() => planTaskRouting([{ record: task("a", { taskExecutionTarget: "bogus" }) }])).toThrow(/Unknown/);
    expect(() => planTaskRouting([{ record: task("a") }, null as unknown as TaskRoutingPlanTask])).toThrow(/record/);
    expect(() => planTaskRouting(null as unknown as TaskRoutingPlanTask[])).toThrow(/list/);
  });

  it("never resolves local work or unknown quota to cloud, and always explains why", () => {
    const mixed: TaskRoutingPlanTask[] = [
      { record: task("a", stored("auto")), needs: { requiresLocal: true } },
      { record: task("b", stored("auto")), needs: { localOnly: true } },
      { record: task("c", stored("auto")), needs: { privateOnly: true } },
      { record: task("d", stored("auto")), needs: { offline: true } },
      { record: task("e", stored("cloud")), needs: { privateOnly: true } },
      { record: task("f", stored("auto")) },
    ];
    for (const environment of [{ hasQuotaHeadroom: true }, { hasQuotaHeadroom: "unknown" }, {}] as const) {
      const plan = planTaskRouting(mixed, environment);
      for (const decision of plan.decisions) {
        const { inputs, resolution } = decision;
        const constrained = inputs.requiresLocal || inputs.localOnly || inputs.privateOnly || inputs.offline;
        if (constrained || inputs.quotaHeadroom !== "confirmed") expect(resolution.target, decision.recordId).not.toBe("cloud");
        expect(resolution.reason).toBeTruthy();
        expect(resolution.detail.length).toBeGreaterThan(0);
      }
      expect(plan.counts.cloud).toBe(environment.hasQuotaHeadroom === true ? 1 : 0);
    }
  });
});

describe("keeping the routing audit log on One DB", () => {
  let dir: string, db: OneDb, store: TaskRoutingStore;

  const addTask = (id: string, properties: Record<string, unknown> = {}) =>
    db.createRecord({
      id,
      type: "task",
      title: SECRET_TITLE,
      body: SECRET_BODY,
      tags: ["secret-tag"],
      properties: { project: "solum", secretProperty: SECRET_PROPERTY, ...properties },
      provenance: "user_direct",
    });

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "solum-task-routing-audit-"));
    db = new OneDb({ workspaceDir: dir });
    store = new TaskRoutingStore(db);
  });

  afterEach(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("creates task_routing_audit with the store, with only the audit columns", () => {
    const columns = db.sqlite.prepare("SELECT name FROM pragma_table_info('task_routing_audit')").all().map(({ name }) => name as string);
    expect(columns.sort()).toEqual(["actor", "assignee", "decided_at", "defaulted", "detail", "id", "inputs", "reason", "record_id", "resolved", "selected"]);
    expect(TASK_ROUTING_AUDIT_LIMITS).toEqual({ default: 50, max: 200 });
    expect(TASK_ROUTING_AUDIT_PRUNE_LIMITS).toEqual({
      maxAgeDays: { default: 90, min: 1, max: 36_500 },
      maxRows: { default: 10_000, min: 100, max: 1_000_000 },
    });
    // A second store on the same database is fine and keeps what is there.
    new TaskRoutingStore(db);
    expect(store.listAudit()).toEqual({ entries: [] });
  });

  it("keeps a decision's fixed fields and never the task's title, body, tag or other property", () => {
    addTask("t1");
    const decision = store.resolve("t1", { hasQuotaHeadroom: true })!;
    // Anything that is not an audit field is dropped, even when it sits on the decision.
    const polluted = { ...decision, title: SECRET_TITLE, body: SECRET_BODY, properties: { apiKey: SECRET_PROPERTY } };
    const kept = store.recordAudit(polluted, { at: "2026-12-30T03:00:00Z", actor: " desktop_ui " });
    expect(kept).toEqual({
      id: 1,
      recordId: "t1",
      selected: { target: "auto" },
      defaulted: true,
      resolved: "cloud",
      reason: "cloud_selected",
      detail: "Cloud has an eligible agent with confirmed quota headroom.",
      inputs: {
        requiresLocal: false, localOnly: false, privateOnly: false, offline: false,
        localAvailable: true, cloudAvailable: true, quotaHeadroom: "confirmed",
      },
      at: "2026-12-30T03:00:00.000Z",
      actor: "desktop_ui",
    });
    const row = db.sqlite.prepare("SELECT * FROM task_routing_audit").get() as Record<string, unknown>;
    const storedText = JSON.stringify(row);
    for (const secret of [SECRET_TITLE, SECRET_BODY, SECRET_PROPERTY, "secret-tag"]) expect(storedText).not.toContain(secret);
    expect(row).toMatchObject({ id: 1, record_id: "t1", selected: '{"target":"auto"}', defaulted: 1, resolved: "cloud", reason: "cloud_selected" });
    expect(JSON.parse(row.inputs as string)).toEqual({ ...kept.inputs });
    expect(row).not.toHaveProperty("title");
    expect(row).not.toHaveProperty("body");
    expect(row).not.toHaveProperty("properties");
  });

  it("round-trips every field, newest first, filters by task and survives a reopen", () => {
    addTask("t1", stored("delegate", " Mina "));
    addTask("t2", stored("local"));
    const first = store.recordAudit(store.resolve("t1")!, { at: "2026-12-30T03:00:00Z" });
    const second = store.recordAudit(store.resolve("t2")!, { at: "2026-12-30T03:01:00Z", actor: "desktop_ui" });
    expect(store.listAudit()).toEqual({ entries: [second, first] });
    expect(second).toMatchObject({ id: 2, recordId: "t2", selected: { target: "local" }, defaulted: false, resolved: "local", reason: "explicit_local", actor: "desktop_ui" });
    expect(second.inputs).toEqual({ requiresLocal: false, localOnly: false, privateOnly: false, offline: false, localAvailable: true, cloudAvailable: true, quotaHeadroom: "unknown" });
    expect(second).not.toHaveProperty("assignee");
    expect(first).toMatchObject({ id: 1, recordId: "t1", selected: { target: "delegate", assignee: "Mina" }, resolved: "delegate", reason: "explicit_delegate", assignee: "Mina" });
    expect(first).not.toHaveProperty("actor");
    expect(store.listAudit({ recordId: "t1" })).toEqual({ entries: [first] });
    expect(store.listAudit({ recordId: "nobody" })).toEqual({ entries: [] });

    db.close();
    db = new OneDb({ workspaceDir: dir });
    store = new TaskRoutingStore(db);
    expect(store.listAudit()).toEqual({ entries: [second, first] });
  });

  it("routes the stored record and keeps the decision, writing nothing when the route fails", () => {
    addTask("t1");
    const kept = store.recordResolution("t1", { privateOnly: true }, {}, { at: "2026-12-30T03:00:00Z", actor: "desktop_ui" })!;
    expect(kept).toMatchObject({ id: 1, recordId: "t1", defaulted: true, resolved: "local", reason: "private_only", actor: "desktop_ui" });
    expect(kept.detail).toContain("Private-only policy applies");
    expect(store.recordResolution("gone")).toBeNull();

    db.createRecord({ id: "n1", type: "note", title: "Note", provenance: "user_direct" });
    expect(() => store.recordResolution("n1")).toThrow(/Only a task/);
    addTask("t2", { taskExecutionTarget: "bogus" });
    expect(() => store.recordResolution("t2")).toThrow(/Unknown/);
    expect(store.listAudit()).toEqual({ entries: [kept] });
  });

  it("bounds the listing to 1..200 and defaults to 50", () => {
    addTask("t1");
    for (let i = 0; i < 205; i++) store.recordAudit(store.resolve("t1")!, { at: new Date(Date.UTC(2026, 11, 30, 3, 0, 0) + i * 1000) });
    const latest = store.listAudit();
    expect(latest.entries).toHaveLength(50);
    expect(latest.entries[0]!.id).toBe(205);
    expect(latest.entries.at(-1)!.id).toBe(156);
    expect(latest.nextBefore).toBe(156);
    expect(store.listAudit({ limit: 2 }).entries.map(({ id }) => id)).toEqual([205, 204]);
    expect(store.listAudit({ limit: 1000 }).entries).toHaveLength(200);
    expect(store.listAudit({ limit: 1000 }).entries[0]!.id).toBe(205);
    expect(store.listAudit({ limit: 1000 }).nextBefore).toBe(6);
    expect(store.listAudit({ limit: 0 }).entries.map(({ id }) => id)).toEqual([205]);
    expect(store.listAudit({ limit: 1.9 }).entries.map(({ id }) => id)).toEqual([205]);
    expect(store.listAudit({ limit: Number.NaN }).entries).toHaveLength(50);
    expect(() => store.listAudit({ recordId: "  " })).toThrow(/record id/);
    expect(() => store.listAudit({ recordId: 5 as never })).toThrow(/record id/);
  });

  it("pages by row id with nextBefore and refuses a bad cursor", () => {
    addTask("t1");
    addTask("t2", stored("local"));
    for (let i = 0; i < 5; i++) {
      store.recordAudit(store.resolve(i % 2 === 0 ? "t1" : "t2")!, { at: new Date(Date.UTC(2026, 11, 30, 3, 0, i)).toISOString() });
    }
    const first = store.listAudit({ limit: 2 });
    expect(first.entries.map(({ id }) => id)).toEqual([5, 4]);
    expect(first.nextBefore).toBe(4);
    const second = store.listAudit({ limit: 2, before: first.nextBefore });
    expect(second.entries.map(({ id }) => id)).toEqual([3, 2]);
    expect(second.nextBefore).toBe(2);
    const third = store.listAudit({ limit: 2, before: second.nextBefore });
    expect(third.entries.map(({ id }) => id)).toEqual([1]);
    expect(third).not.toHaveProperty("nextBefore");
    // A cursor at or below the oldest row is a valid empty page; a cursor is exclusive.
    expect(store.listAudit({ limit: 2, before: 1 })).toEqual({ entries: [] });
    expect(store.listAudit({ before: 0 })).toEqual({ entries: [] });
    // Every row is reached exactly once over the pages.
    const seen = [...first.entries, ...second.entries, ...third.entries].map(({ id }) => id);
    expect(seen).toEqual([5, 4, 3, 2, 1]);

    // Narrowed to one task, the cursor continues through that task's rows only.
    const t1First = store.listAudit({ recordId: "t1", limit: 2 });
    expect(t1First.entries.map(({ id }) => id)).toEqual([5, 3]);
    expect(t1First.nextBefore).toBe(3);
    expect(store.listAudit({ recordId: "t1", limit: 2, before: 3 }).entries.map(({ id }) => id)).toEqual([1]);
    expect(store.listAudit({ recordId: "t2", before: t1First.nextBefore }).entries.map(({ id }) => id)).toEqual([2]);

    // A decision kept while paging gets a higher id and does not shift the older pages.
    store.recordAudit(store.resolve("t1")!, { at: "2026-12-30T03:10:00.000Z" });
    expect(store.listAudit({ limit: 2, before: first.nextBefore }).entries.map(({ id }) => id)).toEqual([3, 2]);

    for (const bad of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1, "3", null]) {
      expect(() => store.listAudit({ before: bad as never })).toThrow(/before cursor/);
    }
  });

  it("prunes old audit rows by age and row count within safe clamps, leaving records and their text alone", () => {
    addTask("t1");
    const now = new Date("2026-12-30T03:00:00.000Z");
    const daysAgo = (days: number) => new Date(now.getTime() - days * 86_400_000).toISOString();
    const addAt = (at: string) => store.recordAudit(store.resolve("t1")!, { at });

    // Default age bound: 90 days. Rows strictly older than the cutoff go, the cutoff itself stays.
    for (const days of [100, 95, 91, 90, 2, 0.5]) addAt(daysAgo(days));
    expect(store.pruneAudit({ now })).toEqual({ deleted: 3 });
    expect(store.listAudit().entries.map(({ id }) => id)).toEqual([6, 5, 4]);
    expect(store.pruneAudit({ now })).toEqual({ deleted: 0 });

    db.sqlite.prepare("DELETE FROM task_routing_audit").run();
    // Lower age clamp: a call cannot delete decisions from the last day, whatever it asks.
    addAt(daysAgo(2));
    addAt(daysAgo(0.5));
    expect(store.pruneAudit({ maxAgeDays: 0, now })).toEqual({ deleted: 1 });
    expect(store.listAudit().entries.map(({ id }) => id)).toEqual([2]);
    addAt(daysAgo(2));
    expect(store.pruneAudit({ maxAgeDays: -10, now })).toEqual({ deleted: 1 });
    expect(store.listAudit().entries.map(({ id }) => id)).toEqual([2]);

    // Upper age clamp: 36,500 days, so a huge bound stops at about 100 years.
    db.sqlite.prepare("DELETE FROM task_routing_audit").run();
    addAt(daysAgo(50_000)); // older than the clamp -> deleted
    addAt(daysAgo(10_000)); // inside the clamp -> kept
    expect(store.pruneAudit({ maxAgeDays: 1_000_000, now })).toEqual({ deleted: 1 });
    expect(store.listAudit().entries.map(({ id }) => id)).toEqual([2]);
    // A bound that is not a finite number falls back to the default age.
    db.sqlite.prepare("DELETE FROM task_routing_audit").run();
    addAt(daysAgo(100));
    expect(store.pruneAudit({ maxAgeDays: Number.NaN, now })).toEqual({ deleted: 1 });
    expect(store.listAudit().entries).toEqual([]);

    // Row-count clamp: at least the newest 100 rows are always kept.
    db.sqlite.prepare("DELETE FROM task_routing_audit").run();
    for (let i = 0; i < 150; i++) addAt(daysAgo(0));
    expect(store.pruneAudit({ maxRows: 0, now })).toEqual({ deleted: 50 });
    const kept = store.listAudit({ limit: 200 });
    expect(kept.entries).toHaveLength(100);
    expect(kept.entries[0]!.id).toBe(150);
    expect(kept.entries.at(-1)!.id).toBe(51);
    expect(store.pruneAudit({ maxRows: 1_000_000, now })).toEqual({ deleted: 0 });
    expect(store.listAudit({ limit: 200 }).entries).toHaveLength(100);

    // An explicit larger row limit prunes beyond it (101 rows kept of 150 -> 49 deleted).
    db.sqlite.prepare("DELETE FROM task_routing_audit").run();
    for (let i = 0; i < 150; i++) addAt(daysAgo(0));
    expect(store.pruneAudit({ maxRows: 101, maxAgeDays: 36_500, now })).toEqual({ deleted: 49 });
    expect(store.listAudit({ limit: 200 }).entries.at(-1)!.id).toBe(50);

    // A bad clock deletes nothing; the task record and all its text stay as they were.
    expect(() => store.pruneAudit({ now: "never" })).toThrow(/valid date/);
    expect(store.listAudit({ limit: 200 }).entries).toHaveLength(101);
    const record = db.getRecord("t1")!;
    expect(record).toMatchObject({ title: SECRET_TITLE, body: SECRET_BODY });
    expect(record.properties).toEqual({ project: "solum", secretProperty: SECRET_PROPERTY });
    const stored = JSON.stringify(db.sqlite.prepare("SELECT * FROM task_routing_audit").all());
    for (const secret of [SECRET_TITLE, SECRET_BODY, SECRET_PROPERTY, "secret-tag"]) expect(stored).not.toContain(secret);
  });

  it("refuses a bad decision, actor or time and writes nothing", () => {
    addTask("t1");
    const decision = store.resolve("t1")!;
    expect(() => store.recordAudit(null as never)).toThrow(/decision/);
    expect(() => store.recordAudit({ ...decision, recordId: "  " })).toThrow(/record id/);
    expect(() => store.recordAudit(decision, { at: "never" })).toThrow(/valid date/);
    expect(() => store.recordAudit(decision, { actor: "   " })).toThrow(/actor/);
    expect(() => store.recordAudit(decision, { actor: "bad\u0000actor" })).toThrow(/control/);
    expect(store.listAudit()).toEqual({ entries: [] });
  });

  it("refuses a stored row it cannot read instead of guessing", () => {
    addTask("t1");
    store.recordAudit(store.resolve("t1")!);
    const update = (column: string, value: string) => db.sqlite.prepare(`UPDATE task_routing_audit SET ${column} = ?`).run(value);

    update("inputs", "not json");
    expect(() => store.listAudit()).toThrow(/unreadable inputs/);
    update("inputs", '[]');
    expect(() => store.listAudit()).toThrow(/unreadable inputs/);
    update("inputs", "{}");
    expect(store.listAudit().entries[0]!.inputs.quotaHeadroom).toBe("unknown");

    update("selected", "bogus");
    expect(() => store.listAudit()).toThrow(/Unknown/);
    update("selected", '{"target":"local"}');

    update("detail", "   ");
    expect(() => store.listAudit()).toThrow(/explanation/);
    update("detail", "Local execution was chosen.");

    update("decided_at", "never");
    expect(() => store.listAudit()).toThrow(/valid date/);
    update("decided_at", "2026-12-30T03:00:00.000Z");
    expect(store.listAudit().entries).toHaveLength(1);
  });
});

describe("the task routing summary of One DB", () => {
  let dir: string, db: OneDb;
  const now = new Date("2026-12-30T03:00:00.000Z");
  const addTask = (id: string, properties: Record<string, unknown> = {}) =>
    db.createRecord({
      id,
      type: "task",
      title: SECRET_TITLE,
      body: SECRET_BODY,
      tags: ["secret-tag"],
      properties: { project: "solum", secretProperty: SECRET_PROPERTY, ...properties },
      provenance: "user_direct",
    });

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "solum-task-routing-summary-"));
    db = new OneDb({ workspaceDir: dir });
  });

  afterEach(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("counts tasks by selector, unassigned and invalid, reading no task text and creating no audit table", () => {
    // A fresh workspace: nothing to count, no audit table, and the read creates none.
    expect(taskRoutingSummaryOf(db, { now })).toEqual({
      generatedAt: "2026-12-30T03:00:00.000Z",
      tasks: { total: 0, assigned: { delegate: 0, auto: 0, local: 0, cloud: 0 }, unassigned: 0, invalid: 0 },
      audit: { total: 0, last24h: 0, last7d: 0, lastDecidedAt: null, byResolved: { delegate: 0, local: 0, cloud: 0, manual_required: 0 } },
    });
    expect(db.sqlite.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'task_routing_audit'").get()).toBeUndefined();

    addTask("delegate", stored("delegate", "Mina"));
    addTask("auto", stored("auto"));
    addTask("auto-assignee", stored("auto", "Mina"));
    addTask("local", stored("local"));
    addTask("cloud", stored("cloud"));
    addTask("plain");
    addTask("other-props", { project: "other" });
    // A delegate without an assignee is not a readable selector: never guessed into a target.
    addTask("corrupt", { taskExecutionTarget: '{"target":"delegate"}' });
    addTask("bad-json");
    db.sqlite.prepare("UPDATE records SET properties = ? WHERE id = ?").run("not json", "bad-json");
    // A note that even keeps a selector is not a task.
    db.createRecord({ id: "note", type: "note", title: SECRET_TITLE, body: SECRET_BODY, provenance: "user_direct", properties: stored("local") });

    const summary = taskRoutingSummaryOf(db, { now });
    expect(summary.tasks).toEqual({ total: 9, assigned: { delegate: 1, auto: 2, local: 1, cloud: 1 }, unassigned: 2, invalid: 2 });
    // Every task is in exactly one bucket.
    expect(summary.tasks.total).toBe(Object.values(summary.tasks.assigned).reduce((a, b) => a + b, 0) + summary.tasks.unassigned + summary.tasks.invalid);
    expect(summary.audit).toEqual({ total: 0, last24h: 0, last7d: 0, lastDecidedAt: null, byResolved: { delegate: 0, local: 0, cloud: 0, manual_required: 0 } });
    // With tasks present the read still creates no audit table.
    expect(db.sqlite.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'task_routing_audit'").get()).toBeUndefined();

    // No title, body, tag, property value, record id or assignee is in the summary.
    const text = JSON.stringify(summary);
    for (const secret of [SECRET_TITLE, SECRET_BODY, SECRET_PROPERTY, "secret-tag", "Mina", "taskExecutionTarget"]) {
      expect(text).not.toContain(secret);
    }
    for (const id of ["auto-assignee", "plain", "other-props", "corrupt", "bad-json", "note"]) {
      expect(text, id).not.toContain(`"${id}"`);
    }
    expect(db.getRecord("delegate")!.properties.secretProperty).toBe(SECRET_PROPERTY);
  });

  it("counts kept decisions in the last 24 hours and 7 days at one instant, boundaries included, and refuses a bad row or clock", () => {
    const store = new TaskRoutingStore(db);
    addTask("t1", stored("local"));
    addTask("t2", stored("delegate", "Mina"));
    const HOUR = 3_600_000, DAY = 86_400_000;
    const at = (offset: number) => new Date(now.getTime() + offset);
    // now, exactly 24h ago (inside 24h), 24h + 1ms ago (7d only), exactly 7d ago (inside 7d), 7d + 1ms ago (outside both)
    store.recordAudit(store.resolve("t1")!, { at: at(0), actor: "desktop_ui" });
    store.recordAudit(store.resolve("t1")!, { at: at(-24 * HOUR) });
    store.recordAudit(store.resolve("t1")!, { at: at(-24 * HOUR - 1) });
    store.recordAudit(store.resolve("t2")!, { at: at(-7 * DAY) });
    store.recordAudit(store.resolve("t2")!, { at: at(-7 * DAY - 1) });

    const summary = taskRoutingSummaryOf(db, { now });
    expect(summary.generatedAt).toBe("2026-12-30T03:00:00.000Z");
    expect(summary.audit).toEqual({
      total: 5, last24h: 2, last7d: 4, lastDecidedAt: "2026-12-30T03:00:00.000Z",
      byResolved: { delegate: 2, local: 3, cloud: 0, manual_required: 0 },
    });
    // The counts stay nested: every 24h decision is in the 7d count, and every 7d decision in the total.
    expect(summary.audit.last24h).toBeLessThanOrEqual(summary.audit.last7d);
    expect(summary.audit.last7d).toBeLessThanOrEqual(summary.audit.total);
    expect(Object.values(summary.audit.byResolved).reduce((a, b) => a + b, 0)).toBe(summary.audit.total);

    // One instant drives both windows: a later `now` slides them together.
    const later = taskRoutingSummaryOf(db, { now: at(24 * HOUR) }).audit;
    expect(later).toMatchObject({ total: 5, last24h: 1, last7d: 3 });
    // The same instant as a text date gives the same answer.
    expect(taskRoutingSummaryOf(db, { now: at(0).toISOString() })).toEqual(summary);
    expect(() => taskRoutingSummaryOf(db, { now: "never" })).toThrow(/valid date/i);

    // A stored row the summary cannot read is refused instead of being counted.
    db.sqlite.prepare("UPDATE task_routing_audit SET decided_at = 'never' WHERE id = 1").run();
    expect(() => taskRoutingSummaryOf(db, { now })).toThrow(/not a valid date/);
    db.sqlite.prepare("UPDATE task_routing_audit SET decided_at = '   '").run();
    expect(() => taskRoutingSummaryOf(db, { now })).toThrow(/no time/);
  });
});
