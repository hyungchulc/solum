import { mkdtemp, rm } from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { updateSettings } from "@solum/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createSolumContext, createSolumServer, type SolumContext } from "./app.js";

const SECRET_TITLE = "Wire the Stripe key sk_live_TITLE_SECRET";
const SECRET_BODY = "token=ghp_BODY_SECRET and private notes";
const SECRET_PROPERTY = "sk_live_PROPERTY_SECRET";

let workspaceDir: string;
let ctx: SolumContext;
let server: http.Server;

beforeEach(async () => {
  workspaceDir = await mkdtemp(path.join(os.tmpdir(), "solum-task-routing-"));
  ctx = await createSolumContext({ workspaceDir, port: 0 });
  // The workspace starts with sample tasks; a test plans only the tasks it makes itself.
  for (const record of ctx.db.listRecords({ type: "task" })) ctx.db.sqlite.prepare("DELETE FROM records WHERE id = ?").run(record.id);
  server = createSolumServer(ctx);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
});

afterEach(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  ctx.db.close();
  await rm(workspaceDir, { recursive: true, force: true });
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

const UNKNOWN_INPUTS = {
  requiresLocal: false, localOnly: false, privateOnly: false, offline: false,
  localAvailable: true, cloudAvailable: true, quotaHeadroom: "unknown",
};

describe("One DB task routing API", () => {
  it("reads the selector and resolves a task with honest conditions: unknown quota never picks cloud", async () => {
    addTask("t1");
    const first = await ok("GET", "/api/tasks/t1/routing");
    expect(first).toEqual({
      routing: {
        recordId: "t1",
        spec: { target: "auto" },
        defaulted: true,
        resolution: { target: "local", reason: "cloud_quota_unknown", detail: "Cloud quota headroom is unknown. Using the local executor." },
        inputs: UNKNOWN_INPUTS,
      },
    });
    expect(await ok("GET", "/api/tasks/t1/routing")).toEqual(first);
    // A read never writes to the audit log.
    expect(await ok("GET", "/api/tasks/routing/audit")).toEqual({ entries: [] });

    const confirmed = await ok("GET", "/api/tasks/t1/routing?hasQuotaHeadroom=true");
    expect(confirmed.routing.resolution).toMatchObject({ target: "cloud", reason: "cloud_selected" });
    expect(confirmed.routing.inputs.quotaHeadroom).toBe("confirmed");

    const offline = await ok("GET", "/api/tasks/t1/routing?hasQuotaHeadroom=true&offline=true");
    expect(offline.routing.resolution).toMatchObject({ target: "local", reason: "offline" });
    expect(offline.routing.inputs).toMatchObject({ offline: true, quotaHeadroom: "confirmed" });

    const needsLocal = await ok("GET", "/api/tasks/t1/routing?hasQuotaHeadroom=true&requiresLocal=true");
    expect(needsLocal.routing.resolution).toMatchObject({ target: "local", reason: "requires_local" });
    expect(needsLocal.routing.inputs).toMatchObject({ requiresLocal: true });

    // A query key that is not a condition is ignored, and a bad value is refused.
    expect((await ok("GET", "/api/tasks/t1/routing?cachebust=1")).routing.resolution.reason).toBe("cloud_quota_unknown");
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
      inputs: UNKNOWN_INPUTS,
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
      inputs: UNKNOWN_INPUTS,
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

    // Cloud chosen explicitly needs no quota headroom; Auto with unknown quota stays local.
    const cloud = await ok("PUT", "/api/tasks/t1/routing", { target: "cloud" });
    expect(cloud.routing).toMatchObject({ spec: { target: "cloud" }, resolution: { target: "cloud", reason: "explicit_cloud" } });
    const auto = await ok("PUT", "/api/tasks/t1/routing", { target: "auto", assignee: "Mina" });
    expect(auto.routing).toMatchObject({ spec: { target: "auto", assignee: "Mina" }, resolution: { target: "local", reason: "cloud_quota_unknown" } });
  });

  it("clears the selector back to Auto and keeps that decision too", async () => {
    addTask("t1", { properties: stored("cloud") });
    expect((await ok("GET", "/api/tasks/t1/routing")).routing).toMatchObject({ spec: { target: "cloud" }, defaulted: false });

    const cleared = await ok("DELETE", "/api/tasks/t1/routing");
    expect(cleared.routing).toMatchObject({
      recordId: "t1", spec: { target: "auto" }, defaulted: true,
      resolution: { target: "local", reason: "cloud_quota_unknown" }, inputs: UNKNOWN_INPUTS,
    });
    expect(cleared.audit).toMatchObject({
      id: 1, recordId: "t1", selected: { target: "auto" }, defaulted: true, resolved: "local", reason: "cloud_quota_unknown", actor: "desktop_ui",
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

  it("plans the waiting tasks together under one set of conditions and keeps nothing unless asked to", async () => {
    addTask("a", { properties: stored("delegate", "Mina") });
    addTask("b", { properties: stored("local") });
    addTask("c", { properties: stored("cloud") });
    addTask("d", { properties: stored("auto"), status: "in_progress" });
    addTask("e");
    addTask("f", { properties: stored("auto") });
    addTask("done", { status: "done" });
    addTask("archived", { status: "archived" });
    ctx.db.createRecord({ id: "n1", type: "note", title: "Note", provenance: "user_direct" });

    const planned = await ok("POST", "/api/tasks/routing/plan", { environment: { hasQuotaHeadroom: true } });
    expect(planned.plan.decisions.map(({ recordId }: { recordId: string }) => recordId).sort()).toEqual(["a", "b", "c", "d", "e", "f"]);
    expect(planned.plan.counts).toEqual({ delegate: 1, local: 1, cloud: 4, manual_required: 0 });
    expect(planned.plan.reasons).toContainEqual({ reason: "cloud_selected", resolved: "cloud", count: 3 });
    expect(planned.recorded).toBe(0);
    expect(await ok("GET", "/api/tasks/routing/audit")).toEqual({ entries: [] });

    // Without a quota signal Auto withholds cloud; an explicit cloud choice still stands.
    const unknown = await ok("POST", "/api/tasks/routing/plan", {});
    expect(unknown.plan.counts).toEqual({ delegate: 1, local: 4, cloud: 1, manual_required: 0 });
    expect(unknown.plan.decisions.find(({ recordId }: { recordId: string }) => recordId === "d")).toMatchObject({
      resolution: { target: "local", reason: "cloud_quota_unknown" },
    });

    // Offline with no local executor asks for a manual choice for everything except a human delegate.
    const offline = await ok("POST", "/api/tasks/routing/plan", { environment: { hasQuotaHeadroom: true, offline: true, localAvailable: false } });
    expect(offline.plan.counts).toEqual({ delegate: 1, local: 0, cloud: 0, manual_required: 5 });

    // Needs are given per task id.
    const needed = await ok("POST", "/api/tasks/routing/plan", {
      ids: ["d", "e"], environment: { hasQuotaHeadroom: true }, needs: { d: { requiresLocal: true }, e: { privateOnly: true } },
    });
    expect(needed.plan.decisions).toMatchObject([
      { recordId: "d", resolution: { target: "local", reason: "requires_local" }, inputs: { requiresLocal: true } },
      { recordId: "e", resolution: { target: "local", reason: "private_only" }, inputs: { privateOnly: true } },
    ]);

    // With record: true, every decision is kept with one time and the desktop UI as actor.
    const recorded = await ok("POST", "/api/tasks/routing/plan", { ids: ["a", "c", "e"], environment: { hasQuotaHeadroom: true }, record: true });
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

  it("keeps every task on this computer under private mode's local-only policy, whatever the caller asks", async () => {
    addTask("t1");
    updateSettings(ctx.db, { privacy: { privateMode: true, privateLocalOnly: true } });

    const read = await ok("GET", "/api/tasks/t1/routing?hasQuotaHeadroom=true&localOnly=false");
    expect(read.routing.resolution).toMatchObject({ target: "local", reason: "local_only" });
    expect(read.routing.inputs).toMatchObject({ localOnly: true });

    const set = await ok("PUT", "/api/tasks/t1/routing", { target: "cloud" });
    expect(set.routing.resolution).toMatchObject({ target: "local", reason: "local_only" });
    expect(set.audit).toMatchObject({ selected: { target: "cloud" }, resolved: "local", reason: "local_only", inputs: { localOnly: true } });

    const plan = await ok("POST", "/api/tasks/routing/plan", { environment: { hasQuotaHeadroom: true, localOnly: false } });
    expect(plan.plan.counts).toEqual({ delegate: 0, local: 1, cloud: 0, manual_required: 0 });
    expect(plan.plan.decisions[0]).toMatchObject({ resolution: { target: "local", reason: "local_only" } });

    // With private mode on but not limited to this computer, the policy is not applied.
    updateSettings(ctx.db, { privacy: { privateLocalOnly: false } });
    const open = await ok("GET", "/api/tasks/t1/routing?hasQuotaHeadroom=true");
    expect(open.routing.resolution).toMatchObject({ target: "cloud", reason: "explicit_cloud" });
    expect(open.routing.inputs).toMatchObject({ localOnly: false });
  });
});
