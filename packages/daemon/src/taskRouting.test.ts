import { mkdtemp, rm } from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { LimitLog, updateSettings } from "@solum/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSolumContext, createSolumServer, type SolumContext } from "./app.js";
import { setTaskRouting } from "./taskRouting.js";
import { runnable } from "../../../scripts/testing/stand-in.mjs";

const SECRET_TITLE = "Wire the Stripe key sk_live_TITLE_SECRET";
const SECRET_BODY = "token=ghp_BODY_SECRET and private notes";
const SECRET_PROPERTY = "sk_live_PROPERTY_SECRET";

let workspaceDir: string;
let binDir: string;
let ctx: SolumContext;
let server: http.Server;

beforeEach(async () => {
  workspaceDir = await mkdtemp(path.join(os.tmpdir(), "solum-task-routing-"));
  // The workspace is the same machine for every run: one CLI program on PATH is a local executor, so the detected
  // models do not depend on what the computer running the tests has installed. No ollama means no local model.
  binDir = await mkdtemp(path.join(os.tmpdir(), "solum-task-routing-bin-"));
  runnable(path.join(binDir, "claude"), "");
  ctx = await createSolumContext({ workspaceDir, port: 0 });
  vi.stubEnv("PATH", binDir);
  // The workspace starts with sample tasks; a test plans only the tasks it makes itself.
  for (const record of ctx.db.listRecords({ type: "task" })) ctx.db.sqlite.prepare("DELETE FROM records WHERE id = ?").run(record.id);
  server = createSolumServer(ctx);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
});

afterEach(async () => {
  vi.unstubAllEnvs();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  ctx.db.close();
  await rm(workspaceDir, { recursive: true, force: true, maxRetries: 10 });
  await rm(binDir, { recursive: true, force: true, maxRetries: 10 });
});

async function call(method: string, route: string, body?: unknown) {
  const response = await fetch(`http://127.0.0.1:${ctx.port}${route}`, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, data: text ? JSON.parse(text) : undefined };
}

async function ok(method: string, route: string, body?: unknown) {
  const { status, data } = await call(method, route, body);
  expect(status, JSON.stringify(data)).toBe(200);
  return data;
}

/** A task with text that must never reach the routing audit log. */
function addTask(id: string, more: { status?: "inbox" | "todo" | "in_progress" | "done" | "archived"; properties?: Record<string, unknown> } = {}) {
  return ctx.db.createRecord({
    id,
    type: "task",
    title: `${SECRET_TITLE} ${id}`,
    body: SECRET_BODY,
    tags: ["secret-tag"],
    properties: { project: "solum", secretProperty: SECRET_PROPERTY, ...more.properties },
    provenance: "user_direct",
    ...(more.status && { status: more.status }),
  });
}

const stored = (target: string, assignee?: string): Record<string, unknown> => ({
  taskExecutionTarget: JSON.stringify(assignee === undefined ? { target } : { target, assignee }),
});

/** What the workspace's own sources say in a fresh test workspace: a CLI program here, no cloud agent, no limit report. */
const REAL_INPUTS = {
  requiresLocal: false, localOnly: false, privateOnly: false, offline: false,
  localAvailable: true, cloudAvailable: false, quotaHeadroom: "unknown",
};
const WITH_CLOUD = { ...REAL_INPUTS, cloudAvailable: true };
/** The same workspace readings as the flat snapshot `GET /api/tasks/routing/summary` reports. */
const REAL_ENVIRONMENT = {
  localAvailable: true, cloudAvailable: false, hasQuotaHeadroom: "unknown", offline: false, privateOnly: false, localOnly: false,
};

/** A summary snapshot as the environment inputs a decision records (`requiresLocal` is per task). */
function promisedInputs(snapshot: typeof REAL_ENVIRONMENT) {
  return {
    localOnly: snapshot.localOnly, privateOnly: snapshot.privateOnly, offline: snapshot.offline,
    localAvailable: snapshot.localAvailable, cloudAvailable: snapshot.cloudAvailable, quotaHeadroom: snapshot.hasQuotaHeadroom,
  };
}

/** A connected cloud agent: the inbox door is open and an agent holds a live token. */
function connectAgent() {
  ctx.inbox.add("pickle", "Pickle");
  ctx.inbox.setDoor({ enabled: true });
}

const ahead = (hours: number) => new Date(Date.now() + hours * 3_600_000).toISOString();
function saveLimit(model: string, window: string, usedPct: number, { reached = false, resetsAt, at = new Date().toISOString() }: { reached?: boolean; resetsAt?: string; at?: string } = {}) {
  new LimitLog(ctx.db);
  ctx.db.sqlite.prepare("INSERT OR REPLACE INTO model_limits (model, window, used_pct, reached, resets_at, known_as, at) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .run(model, window, usedPct, reached ? 1 : 0, resetsAt ?? null, resetsAt ?? null, at);
}
/** Fresh limit reports with room left, for the two cloud providers of the default list. */
function saveRoomyLimits(model: string) {
  saveLimit(model, "five_hour", 20, { resetsAt: ahead(2) });
  saveLimit(model, "seven_day", 20, { resetsAt: ahead(120) });
}

describe("One DB task routing API", () => {
  it("reads the selector and resolves with the workspace's own conditions: no cloud agent means local, unknown quota never picks cloud", async () => {
    addTask("t1");
    const first = await ok("GET", "/api/tasks/t1/routing");
    expect(first).toEqual({
      routing: {
        recordId: "t1",
        spec: { target: "auto" },
        defaulted: true,
        resolution: { target: "local", reason: "cloud_unavailable", detail: "No eligible cloud agent is available. Using the local executor." },
        inputs: REAL_INPUTS,
      },
    });
    expect(await ok("GET", "/api/tasks/t1/routing")).toEqual(first);
    // A read never writes to the audit log.
    expect(await ok("GET", "/api/tasks/routing/audit")).toEqual({ entries: [] });

    // A "what if" in the query sits on the real conditions: a cloud agent with confirmed quota picks cloud.
    const withCloud = await ok("GET", "/api/tasks/t1/routing?cloudAvailable=true&hasQuotaHeadroom=true");
    expect(withCloud.routing.resolution).toMatchObject({ target: "cloud", reason: "cloud_selected" });
    expect(withCloud.routing.inputs).toMatchObject({ cloudAvailable: true, quotaHeadroom: "confirmed" });

    // A connected cloud agent without a quota report stays local.
    const unknown = await ok("GET", "/api/tasks/t1/routing?cloudAvailable=true");
    expect(unknown.routing.resolution).toMatchObject({ target: "local", reason: "cloud_quota_unknown" });

    const offline = await ok("GET", "/api/tasks/t1/routing?cloudAvailable=true&hasQuotaHeadroom=true&offline=true");
    expect(offline.routing.resolution).toMatchObject({ target: "local", reason: "offline" });
    expect(offline.routing.inputs).toMatchObject({ offline: true, quotaHeadroom: "confirmed" });

    const needsLocal = await ok("GET", "/api/tasks/t1/routing?cloudAvailable=true&hasQuotaHeadroom=true&requiresLocal=true");
    expect(needsLocal.routing.resolution).toMatchObject({ target: "local", reason: "requires_local" });
    expect(needsLocal.routing.inputs).toMatchObject({ requiresLocal: true });

    // Offline with no local executor asks for a manual choice.
    const noLocal = await ok("GET", "/api/tasks/t1/routing?offline=true&localAvailable=false");
    expect(noLocal.routing.resolution).toMatchObject({ target: "manual_required", reason: "offline" });
    expect(noLocal.routing.inputs).toMatchObject({ localAvailable: false, offline: true });

    // A query key that is not a condition is ignored, and a bad value is refused.
    expect((await ok("GET", "/api/tasks/t1/routing?cachebust=1")).routing.resolution.reason).toBe("cloud_unavailable");
    expect((await call("GET", "/api/tasks/t1/routing?offline=maybe")).status).toBe(400);
    expect((await call("GET", "/api/tasks/t1/routing?hasQuotaHeadroom=plenty")).status).toBe(400);
  });

  it("keeps the selector the user chose on the record and the decision in the audit log, without task text", async () => {
    addTask("t1");
    const set = await ok("PUT", "/api/tasks/t1/routing", { target: "delegate", assignee: " Mina " });
    expect(set.routing).toMatchObject({
      recordId: "t1",
      spec: { target: "delegate", assignee: "Mina" },
      defaulted: false,
      resolution: { target: "delegate", reason: "explicit_delegate", assignee: "Mina" },
      inputs: REAL_INPUTS,
    });
    expect(set.audit).toMatchObject({
      id: 1,
      recordId: "t1",
      selected: { target: "delegate", assignee: "Mina" },
      defaulted: false,
      resolved: "delegate",
      reason: "explicit_delegate",
      detail: "Assigned to the named assignee.",
      assignee: "Mina",
      inputs: REAL_INPUTS,
      actor: "desktop_ui",
    });
    expect(Date.parse(set.audit.at)).not.toBeNaN();
    expect(ctx.db.getRecord("t1")!.properties).toEqual({
      project: "solum", secretProperty: SECRET_PROPERTY, taskExecutionTarget: '{"target":"delegate","assignee":"Mina"}',
    });
    // The record's change history names the desktop UI as the actor.
    const history = ctx.db.sqlite.prepare("SELECT actor, action FROM record_changes WHERE record_id = ?").all("t1") as { actor: string; action: string }[];
    expect(history).toContainEqual({ actor: "desktop_ui", action: "edit" });

    const read = await ok("GET", "/api/tasks/t1/routing");
    expect(read.routing).toMatchObject({ spec: { target: "delegate", assignee: "Mina" }, defaulted: false, resolution: { target: "delegate", assignee: "Mina" } });

    const local = await ok("PUT", "/api/tasks/t1/routing", { target: "local" });
    expect(local.routing).toMatchObject({ spec: { target: "local" }, defaulted: false, resolution: { target: "local", reason: "explicit_local" } });
    expect(local.audit).toMatchObject({ id: 2, selected: { target: "local" }, resolved: "local", reason: "explicit_local", actor: "desktop_ui" });
    expect(local.audit).not.toHaveProperty("assignee");

    // The audit list is newest first, can be narrowed to one task and holds no title, body or other property.
    const audit = await ok("GET", "/api/tasks/routing/audit");
    expect(audit.entries.map(({ id }: { id: number }) => id)).toEqual([2, 1]);
    const text = JSON.stringify(audit);
    for (const secret of [SECRET_TITLE, SECRET_BODY, SECRET_PROPERTY, "secret-tag"]) expect(text).not.toContain(secret);
    expect((await ok("GET", "/api/tasks/routing/audit?recordId=t1")).entries).toEqual(audit.entries);

    // Cloud chosen explicitly needs a cloud agent, not quota headroom.
    const noAgent = await ok("PUT", "/api/tasks/t1/routing", { target: "cloud" });
    expect(noAgent.routing).toMatchObject({ spec: { target: "cloud" }, resolution: { target: "manual_required", reason: "cloud_unavailable" } });
    connectAgent();
    const cloud = await ok("PUT", "/api/tasks/t1/routing", { target: "cloud" });
    expect(cloud.routing).toMatchObject({ spec: { target: "cloud" }, resolution: { target: "cloud", reason: "explicit_cloud" } });
    // Auto with a connected agent but unknown quota stays local; fresh confirmed room delegates to the named assignee.
    const auto = await ok("PUT", "/api/tasks/t1/routing", { target: "auto", assignee: "Mina" });
    expect(auto.routing).toMatchObject({ spec: { target: "auto", assignee: "Mina" }, resolution: { target: "local", reason: "cloud_quota_unknown" } });
    saveRoomyLimits("claude");
    const autoRoom = await ok("PUT", "/api/tasks/t1/routing", { target: "auto", assignee: "Mina" });
    expect(autoRoom.routing).toMatchObject({ spec: { target: "auto", assignee: "Mina" }, resolution: { target: "delegate", reason: "assignee_selected", assignee: "Mina" } });
    expect(autoRoom.routing.inputs).toMatchObject({ cloudAvailable: true, quotaHeadroom: "confirmed" });
  });

  it("changes the selector only when it still matches the one the desktop reviewed", async () => {
    addTask("t1");
    const stale = await call("PUT", "/api/tasks/t1/routing", { target: "local", expectedRouting: { target: "auto" } });
    expect(stale.status).toBe(409);
    expect(ctx.db.getRecord("t1")!.properties).not.toHaveProperty("taskExecutionTarget");
    const saved = await ok("PUT", "/api/tasks/t1/routing", { target: "delegate", assignee: "Mina", expectedRouting: null });
    expect(saved.routing.spec).toEqual({target:"delegate",assignee:"Mina"});
    expect((await call("DELETE", "/api/tasks/t1/routing", {expectedRouting:null})).status).toBe(409);
    expect((await ok("GET", "/api/tasks/routing/audit")).entries).toHaveLength(1);
    const clear = await ok("DELETE", "/api/tasks/t1/routing", {expectedRouting:{target:"delegate",assignee:"Mina"}});
    expect(clear.routing.defaulted).toBe(true);
    expect(ctx.db.getRecord("t1")!.properties).not.toHaveProperty("taskExecutionTarget");
    expect((await ok("GET", "/api/tasks/routing/audit")).entries).toHaveLength(2);
  });

  it("rejects a concurrent stale choice and a workspace change during asynchronous detection", async () => {
    addTask("t1");
    const results = await Promise.all([call("PUT", "/api/tasks/t1/routing", {target:"local",expectedRouting:null}),call("PUT", "/api/tasks/t1/routing", {target:"cloud",expectedRouting:null})]);
    expect(results.map(result=>result.status).sort()).toEqual([200,409]);
    expect((await ok("GET", "/api/tasks/routing/audit")).entries).toHaveLength(1);
    addTask("t2");
    const other = {...ctx};
    const pending = setTaskRouting({ctx:other,params:["t2"],query:{},body:{target:"local",expectedRouting:null},workspaceSeen:ctx.workspaceKey});
    other.workspaceKey = "replaced-workspace";
    await expect(pending).rejects.toMatchObject({status:409});
    expect(ctx.db.getRecord("t2")!.properties).not.toHaveProperty("taskExecutionTarget");
    expect((await ok("GET", "/api/tasks/routing/audit")).entries).toHaveLength(1);
  });

  it("clears the selector back to Auto and keeps that decision too", async () => {
    addTask("t1", { properties: stored("local") });
    expect((await ok("GET", "/api/tasks/t1/routing")).routing).toMatchObject({ spec: { target: "local" }, defaulted: false, resolution: { target: "local", reason: "explicit_local" } });

    const cleared = await ok("DELETE", "/api/tasks/t1/routing");
    expect(cleared.routing).toMatchObject({
      recordId: "t1", spec: { target: "auto" }, defaulted: true,
      resolution: { target: "local", reason: "cloud_unavailable" }, inputs: REAL_INPUTS,
    });
    expect(cleared.audit).toMatchObject({
      id: 1, recordId: "t1", selected: { target: "auto" }, defaulted: true, resolved: "local", reason: "cloud_unavailable", actor: "desktop_ui",
    });
    expect(ctx.db.getRecord("t1")!.properties).toEqual({ project: "solum", secretProperty: SECRET_PROPERTY });

    const audit = await ok("GET", "/api/tasks/routing/audit");
    expect(audit.entries).toHaveLength(1);
    expect(audit.entries[0]).toMatchObject({ id: 1, selected: { target: "auto" }, defaulted: true });
  });

  it("refuses a missing record, a record that is not a task and a bad selector, writing nothing", async () => {
    ctx.db.createRecord({ id: "n1", type: "note", title: SECRET_TITLE, body: SECRET_BODY, provenance: "user_direct" });
    addTask("t1", { properties: stored("local") });

    for (const [method, route, body] of [
      ["GET", "/api/tasks/gone/routing", undefined],
      ["PUT", "/api/tasks/gone/routing", { target: "local" }],
      ["DELETE", "/api/tasks/gone/routing", undefined],
    ] as const) {
      expect(await call(method, route, body)).toMatchObject({ status: 404, data: { error: "Task not found." } });
    }
    for (const [method, route, body] of [
      ["GET", "/api/tasks/n1/routing", undefined],
      ["PUT", "/api/tasks/n1/routing", { target: "local" }],
      ["DELETE", "/api/tasks/n1/routing", undefined],
    ] as const) {
      expect(await call(method, route, body)).toMatchObject({ status: 400, data: { error: "Only a task record has an execution target routing decision." } });
    }

    const before = ctx.db.getRecord("t1")!;
    for (const bad of [
      {}, { target: "bogus" }, { target: "delegate" }, { target: "local", assignee: "Mina" }, { target: "auto", extra: 1 },
      { target: "auto", assignee: "" }, { target: "cloud", assignee: "x".repeat(81) }, { target: "auto", assignee: "bad\u0007name" },
    ]) {
      expect((await call("PUT", "/api/tasks/t1/routing", bad)).status, JSON.stringify(bad)).toBe(400);
    }
    expect((await call("PUT", "/api/tasks/t1/routing", { target: ["auto"] })).status).toBe(400);
    const after = ctx.db.getRecord("t1")!;
    expect(after.properties).toEqual(before.properties);
    expect(after.updatedAt).toBe(before.updatedAt);
    expect(await ok("GET", "/api/tasks/routing/audit")).toEqual({ entries: [] });

    // Other methods on the routing routes are refused with 405.
    expect((await call("POST", "/api/tasks/t1/routing", { target: "auto" })).status).toBe(405);
    expect((await call("GET", "/api/tasks/routing/plan")).status).toBe(405);
  });

  it("plans the waiting tasks together under the real conditions or the ones the caller asks and keeps nothing unless asked to", async () => {
    addTask("a", { properties: stored("delegate", "Mina") });
    addTask("b", { properties: stored("local") });
    addTask("c", { properties: stored("cloud") });
    addTask("d", { properties: stored("auto"), status: "in_progress" });
    addTask("e");
    addTask("f", { properties: stored("auto") });
    addTask("done", { status: "done" });
    addTask("archived", { status: "archived" });
    ctx.db.createRecord({ id: "n1", type: "note", title: "Note", provenance: "user_direct" });

    // Without an environment the plan uses the workspace's own conditions: a local executor, no cloud agent.
    const real = await ok("POST", "/api/tasks/routing/plan", {});
    expect(real.plan.decisions.map(({ recordId }: { recordId: string }) => recordId).sort()).toEqual(["a", "b", "c", "d", "e", "f"]);
    expect(real.plan.counts).toEqual({ delegate: 1, local: 4, cloud: 0, manual_required: 1 });
    expect(real.plan.reasons).toContainEqual({ reason: "cloud_unavailable", resolved: "manual_required", count: 1 });
    expect(real.recorded).toBe(0);
    expect(await ok("GET", "/api/tasks/routing/audit")).toEqual({ entries: [] });

    const planned = await ok("POST", "/api/tasks/routing/plan", { environment: { hasQuotaHeadroom: true, cloudAvailable: true } });
    expect(planned.plan.decisions.map(({ recordId }: { recordId: string }) => recordId).sort()).toEqual(["a", "b", "c", "d", "e", "f"]);
    expect(planned.plan.counts).toEqual({ delegate: 1, local: 1, cloud: 4, manual_required: 0 });
    expect(planned.plan.reasons).toContainEqual({ reason: "cloud_selected", resolved: "cloud", count: 3 });
    expect(planned.recorded).toBe(0);
    expect(await ok("GET", "/api/tasks/routing/audit")).toEqual({ entries: [] });

    // With a cloud agent but no quota signal, Auto withholds cloud; an explicit cloud choice still stands.
    const unknown = await ok("POST", "/api/tasks/routing/plan", { environment: { cloudAvailable: true } });
    expect(unknown.plan.counts).toEqual({ delegate: 1, local: 4, cloud: 1, manual_required: 0 });
    expect(unknown.plan.decisions.find(({ recordId }: { recordId: string }) => recordId === "d")).toMatchObject({
      resolution: { target: "local", reason: "cloud_quota_unknown" },
    });

    // Offline with no local executor asks for a manual choice for everything except a human delegate.
    const offline = await ok("POST", "/api/tasks/routing/plan", { environment: { hasQuotaHeadroom: true, cloudAvailable: true, offline: true, localAvailable: false } });
    expect(offline.plan.counts).toEqual({ delegate: 1, local: 0, cloud: 0, manual_required: 5 });

    // Needs are given per task id.
    const needed = await ok("POST", "/api/tasks/routing/plan", {
      ids: ["d", "e"], environment: { hasQuotaHeadroom: true, cloudAvailable: true }, needs: { d: { requiresLocal: true }, e: { privateOnly: true } },
    });
    expect(needed.plan.decisions).toMatchObject([
      { recordId: "d", resolution: { target: "local", reason: "requires_local" }, inputs: { requiresLocal: true } },
      { recordId: "e", resolution: { target: "local", reason: "private_only" }, inputs: { privateOnly: true } },
    ]);

    // With record: true, every decision is kept with one time and the desktop UI as actor.
    const recorded = await ok("POST", "/api/tasks/routing/plan", { ids: ["a", "c", "e"], environment: { hasQuotaHeadroom: true, cloudAvailable: true }, record: true });
    expect(recorded.recorded).toBe(3);
    const audit = await ok("GET", "/api/tasks/routing/audit");
    expect(audit.entries).toHaveLength(3);
    expect(audit.entries.map(({ recordId }: { recordId: string }) => recordId)).toEqual(["e", "c", "a"]);
    expect(new Set(audit.entries.map(({ at }: { at: string }) => at)).size).toBe(1);
    expect(audit.entries.every((entry: { actor: string }) => entry.actor === "desktop_ui")).toBe(true);
    expect(JSON.stringify(audit)).not.toContain(SECRET_TITLE);
    expect((await ok("GET", "/api/tasks/routing/audit?recordId=c")).entries).toHaveLength(1);
    expect((await ok("GET", "/api/tasks/routing/audit?limit=1")).entries).toHaveLength(1);
    expect((await ok("GET", "/api/tasks/routing/audit?limit=0")).entries).toHaveLength(1);
    expect((await call("GET", "/api/tasks/routing/audit?limit=-1")).status).toBe(400);
    expect((await call("GET", "/api/tasks/routing/audit?limit=abc")).status).toBe(400);

    // A plan names a missing task, a note, a duplicate, an unknown condition or need, a bad flag: all refused.
    expect((await call("POST", "/api/tasks/routing/plan", { ids: ["a", "gone"] })).status).toBe(404);
    expect((await call("POST", "/api/tasks/routing/plan", { ids: ["a", "n1"] })).status).toBe(400);
    expect((await call("POST", "/api/tasks/routing/plan", { ids: ["a", "a"] })).status).toBe(400);
    for (const bad of [
      { environment: { offline: "maybe" } }, { environment: { quota: true } }, { environment: "offline" },
      { ids: ["a"], needs: { gone: { requiresLocal: true } } }, { ids: ["a"], needs: { a: { needsScreen: true } } },
      { ids: ["a"], needs: { a: true } }, { ids: ["a"], needs: [] }, { ids: "a" }, { record: "yes" },
    ]) {
      expect((await call("POST", "/api/tasks/routing/plan", bad)).status, JSON.stringify(bad)).toBe(400);
    }
    expect((await call("POST", "/api/tasks/routing/plan", { environment: { hasQuotaHeadroom: "plenty" } })).status).toBe(400);
    expect((await ok("GET", "/api/tasks/routing/audit")).entries).toHaveLength(3);
  });

  it("pages the audit log with before and nextBefore and refuses a bad cursor", async () => {
    addTask("t1");
    addTask("t2", { properties: stored("local") });
    for (let i = 0; i < 5; i++) {
      await ok("PUT", `/api/tasks/${i % 2 === 0 ? "t1" : "t2"}/routing`, i % 2 === 0 ? { target: "local" } : { target: "delegate", assignee: "Mina" });
    }

    const first = await ok("GET", "/api/tasks/routing/audit?limit=2");
    expect(first.entries.map(({ id }: { id: number }) => id)).toEqual([5, 4]);
    expect(first.nextBefore).toBe(4);
    const second = await ok("GET", `/api/tasks/routing/audit?limit=2&before=${first.nextBefore}`);
    expect(second.entries.map(({ id }: { id: number }) => id)).toEqual([3, 2]);
    expect(second.nextBefore).toBe(2);
    const last = await ok("GET", `/api/tasks/routing/audit?limit=2&before=${second.nextBefore}`);
    expect(last.entries.map(({ id }: { id: number }) => id)).toEqual([1]);
    expect(last).not.toHaveProperty("nextBefore");
    expect(JSON.stringify([first, second, last])).not.toContain(SECRET_TITLE);

    // The cursor combines with recordId, and a cursor at the oldest row is a valid empty page.
    const t1First = await ok("GET", "/api/tasks/routing/audit?recordId=t1&limit=2");
    expect(t1First.entries.map(({ id }: { id: number }) => id)).toEqual([5, 3]);
    expect(t1First.nextBefore).toBe(3);
    expect((await ok("GET", "/api/tasks/routing/audit?recordId=t1&limit=2&before=3")).entries.map(({ id }: { id: number }) => id)).toEqual([1]);
    expect((await ok("GET", "/api/tasks/routing/audit?before=0")).entries).toEqual([]);

    // A decision kept meanwhile gets a newer id and does not shift the older page.
    await ok("PUT", "/api/tasks/t1/routing", { target: "auto" });
    expect((await ok("GET", `/api/tasks/routing/audit?limit=2&before=${first.nextBefore}`)).entries.map(({ id }: { id: number }) => id)).toEqual([3, 2]);

    for (const bad of ["abc", "-1", "1.5", "999999999999999999", "1e3", "3,4", "%20"]) {
      expect((await call("GET", `/api/tasks/routing/audit?before=${bad}`)).status, bad).toBe(400);
    }
  });

  it("keeps every task on this computer under private mode's policy, whatever the caller asks", async () => {
    addTask("t1");
    connectAgent();
    saveRoomyLimits("claude");
    updateSettings(ctx.db, { privacy: { privateMode: true, privateLocalOnly: true } });

    const read = await ok("GET", "/api/tasks/t1/routing?localOnly=false");
    expect(read.routing.resolution).toMatchObject({ target: "local", reason: "local_only" });
    expect(read.routing.inputs).toMatchObject({ localOnly: true, privateOnly: true, cloudAvailable: true, quotaHeadroom: "confirmed" });

    const set = await ok("PUT", "/api/tasks/t1/routing", { target: "cloud" });
    expect(set.routing.resolution).toMatchObject({ target: "local", reason: "local_only" });
    expect(set.audit).toMatchObject({ selected: { target: "cloud" }, resolved: "local", reason: "local_only", inputs: { localOnly: true } });

    const plan = await ok("POST", "/api/tasks/routing/plan", { environment: { localOnly: false } });
    expect(plan.plan.counts).toEqual({ delegate: 0, local: 1, cloud: 0, manual_required: 0 });
    expect(plan.plan.decisions[0]).toMatchObject({ resolution: { target: "local", reason: "local_only" } });

    // With private mode on but not limited to this computer, no task goes to a cloud agent either (privateOnly),
    // and the caller cannot turn that policy off.
    updateSettings(ctx.db, { privacy: { privateLocalOnly: false } });
    const privateOnly = await ok("GET", "/api/tasks/t1/routing?privateOnly=false");
    expect(privateOnly.routing.resolution).toMatchObject({ target: "local", reason: "private_only" });
    expect(privateOnly.routing.inputs).toMatchObject({ privateOnly: true, localOnly: false });
    const setClosed = await ok("PUT", "/api/tasks/t1/routing", { target: "cloud" });
    expect(setClosed.routing.resolution).toMatchObject({ target: "local", reason: "private_only" });

    // With private mode off, the stored cloud choice is honored again now that an agent is connected and the quota has room.
    updateSettings(ctx.db, { privacy: { privateMode: false } });
    const open = await ok("GET", "/api/tasks/t1/routing");
    expect(open.routing.resolution).toMatchObject({ target: "cloud", reason: "explicit_cloud" });
    expect(open.routing.inputs).toMatchObject({ privateOnly: false, localOnly: false, cloudAvailable: true, quotaHeadroom: "confirmed" });
    const auto = await ok("PUT", "/api/tasks/t1/routing", { target: "auto" });
    expect(auto.routing.resolution).toMatchObject({ target: "cloud", reason: "cloud_selected" });
  });

  it("reads the real condition sources by default: connected cloud agent, fresh limit reports, stale reports and detected local programs", async () => {
    addTask("t1");
    connectAgent();

    // A connected agent, a CLI program here, but no limit report yet: Auto stays local with unknown quota.
    const unknown = await ok("GET", "/api/tasks/t1/routing");
    expect(unknown.routing.inputs).toEqual(WITH_CLOUD);
    expect(unknown.routing.resolution).toMatchObject({ target: "local", reason: "cloud_quota_unknown" });

    // What a program that is not here has left says nothing.
    saveRoomyLimits("codex");
    expect((await ok("GET", "/api/tasks/t1/routing")).routing.inputs).toEqual(WITH_CLOUD);

    // A fresh report with room (from the same stored readings providerLimitSnapshot lists) confirms headroom.
    saveRoomyLimits("claude");
    const confirmed = await ok("GET", "/api/tasks/t1/routing");
    expect(confirmed.routing.inputs).toEqual({ ...WITH_CLOUD, quotaHeadroom: "confirmed" });
    expect(confirmed.routing.resolution).toMatchObject({ target: "cloud", reason: "cloud_selected" });
    const plan = await ok("POST", "/api/tasks/routing/plan", {});
    expect(plan.plan.counts).toEqual({ delegate: 0, local: 0, cloud: 1, manual_required: 0 });

    // An old report is not headroom either: it falls back to unknown.
    ctx.db.sqlite.prepare("UPDATE model_limits SET at = ?").run(new Date(Date.now() - 40 * 3_600_000).toISOString());
    const stale = await ok("GET", "/api/tasks/t1/routing");
    expect(stale.routing.resolution).toMatchObject({ target: "local", reason: "cloud_quota_unknown" });

    // Every cloud provider's limit reached until its reset: exhausted (still local, not manual_required).
    ctx.db.sqlite.prepare("DELETE FROM model_limits").run();
    saveLimit("claude", "seven_day", 100, { reached: true, resetsAt: ahead(48) });
    const exhausted = await ok("GET", "/api/tasks/t1/routing");
    expect(exhausted.routing.inputs).toMatchObject({ quotaHeadroom: "exhausted" });
    expect(exhausted.routing.resolution).toMatchObject({ target: "local", reason: "cloud_quota_exhausted" });

    // A closed inbox door disconnects the cloud agent; without a local program on PATH nothing is confirmed locally.
    ctx.inbox.setDoor({ enabled: false });
    vi.stubEnv("PATH", workspaceDir);
    const closed = await ok("GET", "/api/tasks/t1/routing");
    expect(closed.routing.inputs).toMatchObject({ cloudAvailable: false, localAvailable: false });
    expect(closed.routing.resolution).toMatchObject({ target: "manual_required", reason: "cloud_unavailable" });
  });

  it("summarizes routing: selector counts, recent audit decisions and the live conditions at one instant, with no task text", async () => {
    // A fresh workspace: nothing to count, no audit table, and the summary read creates none.
    expect(ctx.db.sqlite.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'task_routing_audit'").get()).toBeUndefined();
    const empty = await ok("GET", "/api/tasks/routing/summary");
    expect(empty).toMatchObject({
      tasks: { total: 0, assigned: { delegate: 0, auto: 0, local: 0, cloud: 0 }, unassigned: 0, invalid: 0 },
      audit: { total: 0, last24h: 0, last7d: 0, lastDecidedAt: null, byResolved: { delegate: 0, local: 0, cloud: 0, manual_required: 0 } },
      environment: REAL_ENVIRONMENT,
    });
    expect(Date.parse(empty.generatedAt)).not.toBeNaN();
    expect(ctx.db.sqlite.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'task_routing_audit'").get()).toBeUndefined();

    addTask("d", { properties: stored("delegate", "Mina") });
    addTask("a", { properties: stored("auto") });
    addTask("l", { properties: stored("local") });
    addTask("c", { properties: stored("cloud") });
    addTask("u");
    // A delegate without an assignee is not a readable selector: counted as invalid, never guessed into a target.
    addTask("x", { properties: { taskExecutionTarget: '{"target":"delegate"}' } });
    ctx.db.createRecord({ id: "n1", type: "note", title: SECRET_TITLE, body: SECRET_BODY, provenance: "user_direct", properties: stored("local") });

    // Two decisions kept by the API: a selector change and a cleared selector.
    await ok("PUT", "/api/tasks/a/routing", { target: "local" });
    await ok("DELETE", "/api/tasks/l/routing");

    const summary = await ok("GET", "/api/tasks/routing/summary");
    expect(summary.tasks).toEqual({ total: 6, assigned: { delegate: 1, auto: 0, local: 1, cloud: 1 }, unassigned: 2, invalid: 1 });

    const audit = await ok("GET", "/api/tasks/routing/audit");
    expect(summary.audit).toEqual({
      total: 2, last24h: 2, last7d: 2, lastDecidedAt: audit.entries[0].at,
      byResolved: { delegate: 0, local: 2, cloud: 0, manual_required: 0 },
    });
    // The snapshot is exactly the environment inputs a decision made now records (minus the per-task need).
    expect(summary.environment).toEqual(REAL_ENVIRONMENT);
    const { requiresLocal, quotaHeadroom, ...rest } = audit.entries[0].inputs;
    expect(requiresLocal).toBe(false);
    expect(summary.environment).toEqual({ ...rest, hasQuotaHeadroom: quotaHeadroom });
    const routing = await ok("GET", "/api/tasks/d/routing");
    expect(routing.routing.inputs).toEqual(REAL_INPUTS);

    // No title, body, tag, property, assignee, record id or note text leaves the summary.
    const text = JSON.stringify(summary);
    for (const secret of [SECRET_TITLE, SECRET_BODY, SECRET_PROPERTY, "secret-tag", "Mina", "taskExecutionTarget", '"u"', '"x"', '"n1"', "note"]) {
      expect(text, secret).not.toContain(secret);
    }

    // With private mode on, a connected agent and fresh roomy limits, the snapshot and the next kept decision agree.
    connectAgent();
    saveRoomyLimits("claude");
    updateSettings(ctx.db, { privacy: { privateMode: true, privateLocalOnly: true } });
    const underPolicy = await ok("GET", "/api/tasks/routing/summary");
    const expected = { localAvailable: true, cloudAvailable: true, hasQuotaHeadroom: "confirmed", offline: false, privateOnly: true, localOnly: true };
    expect(underPolicy.environment).toEqual(expected);
    const put = await ok("PUT", "/api/tasks/c/routing", { target: "auto" });
    expect(put.audit.inputs).toEqual({ requiresLocal: false, ...promisedInputs(expected) });
    expect(put.audit).toMatchObject({ resolved: "local", reason: "local_only" });
    const after = await ok("GET", "/api/tasks/routing/summary");
    expect(after.audit).toMatchObject({ total: 3, last24h: 3, last7d: 3 });
    expect(after.audit.byResolved.local).toBe(3);

    // The summary is a plain read of the workspace's own conditions: a query "what if" is not applied to it.
    expect((await ok("GET", "/api/tasks/routing/summary?offline=true&cloudAvailable=false")).environment).toEqual(expected);
    // Other methods on the summary route are refused with 405.
    expect((await call("POST", "/api/tasks/routing/summary", {})).status).toBe(405);
    expect((await call("DELETE", "/api/tasks/routing/summary")).status).toBe(405);
  });
});
