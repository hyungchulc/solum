import { mkdtemp, rm } from "node:fs/promises";
import type http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { todosOf, withSummary } from "@solum/core";
import { afterEach, beforeEach, expect, it } from "vitest";
import { createSolumContext, createSolumServer, type SolumContext } from "./app.js";

let dir: string, ctx: SolumContext, server: http.Server;
beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), "solum-meeting-tasks-")); ctx = await createSolumContext({ workspaceDir: dir, port: 0 }); server = createSolumServer(ctx);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
});
afterEach(async () => { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); ctx.db.close(); await rm(dir, { recursive: true, force: true }); });

it("makes tasks of a meeting over the API, once, and takes back what is unchanged", async () => {
  const post = async (route: string, body: unknown) => { const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/records/${route}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }); return { status: response.status, data: await response.json() as any }; };
  const { id, body } = ctx.db.createRecord({ type: "event", title: "Weekly", body: withSummary("", "**To do**\n\n- Call Ana", "Summary"), provenance: "user_direct", properties: { kind: "meeting" } }), todos = todosOf(body).map(({ key }) => key);
  const { data } = await post(`${id}/todos`, { todos }); expect(data).toMatchObject({ made: [{ id: expect.any(String), updatedAt: expect.any(String) }], there: 0 });
  expect((await post(`${id}/todos`, { todos })).data).toEqual({ made: [], there: 1 });
  expect([(await post(`${id}/todos`, { todos: ["other"] })).status, (await post("none/todos", { todos })).status, (await post(`${id}/todos/undo`, { ids: ["a"], updatedAt: [] })).status]).toEqual([409, 404, 400]);
  expect((await post(`${id}/todos/undo`, { ids: [data.made[0].id], updatedAt: [data.made[0].updatedAt] })).data).toEqual({ undone: 1, kept: 0 }); expect(ctx.db.getRecord(data.made[0].id)).toBeNull();
});

it("takes who and until when with a to-do, and refuses what is no day", async () => {
  const post = async (body: unknown) => { const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/records/${id}/todos`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }); return { status: response.status, data: await response.json() as any }; };
  const { id, body } = ctx.db.createRecord({ type: "event", title: "Weekly", body: withSummary("", "**To do**\n\n- [ ] Call Ana · Who: Bob · Due: 2027-01-01 (inferred)", "Summary"), provenance: "user_direct", properties: { kind: "meeting" } }), todos = todosOf(body).map(({ key }) => key);
  for (const details of ["x", [1], [{ key: todos[0], due: "Friday" }], [{ key: todos[0], due: "2027-02-30" }], [{ key: todos[0], who: "x".repeat(81) }], [{ due: "2027-01-02" }]]) expect((await post({ todos, details })).status).toBe(400);
  expect(ctx.db.listRecords({ type: "task" }).filter(({ partOf }) => partOf?.includes(id))).toEqual([]);
  const { data } = await post({ todos, details: [{ key: todos[0], title: "Call her", due: "2027-01-02" }] });
  expect(ctx.db.getRecord(data.made[0].id)).toMatchObject({ title: "Call her", dueAt: "2027-01-02", properties: { Who: "Bob" } });
});
