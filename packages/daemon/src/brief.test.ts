import { mkdtemp, rm } from "node:fs/promises";
import type http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createSolumContext, createSolumServer, type SolumContext } from "./app.js";

let dir: string, ctx: SolumContext, server: http.Server;
beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), "solum-brief-route-"));
  vi.stubEnv("PATH", dir); vi.stubEnv("OLLAMA_HOST", "127.0.0.1:1");
  ctx = await createSolumContext({ workspaceDir: dir });
  server = createSolumServer(ctx);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
});
afterEach(async () => {
  server.closeAllConnections(); await new Promise((done) => server.close(done));
  ctx.db.close(); vi.unstubAllEnvs();
  await rm(dir, { recursive: true, force: true, maxRetries: 10 });
});
const call = async (method: string, route: string, body?: unknown) => {
  const reply = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${route}`, { method, ...(body !== undefined && { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }) });
  return { status: reply.status, data: await reply.json() };
};

it("gives the brief of today, forgets what was done in it, and never brings back what was dropped", async () => {
  expect(await call("GET", "/api/brief")).toEqual({ status: 200, data: { brief: null } });
  const today = new Date().toLocaleDateString("sv"), add = async (title: string) => (await call("POST", "/api/records", { type: "task", title, dueAt: today })).data.record.id as string;
  const letter = await add("Letter"), ring = await add("Call");
  expect(await call("POST", "/api/scheduler/brief/run", {})).toMatchObject({ status: 200 });
  expect((await call("GET", "/api/scheduler/brief/runs")).data.runs[0]).toMatchObject({ status: "ok", metrics: { told: 2 } });
  const titles = async () => (await call("GET", "/api/brief")).data.brief.items.map(({ record }: { record: { title: string } }) => record.title).sort();
  expect(await titles()).toEqual(["Call", "Letter"]);
  expect((await call("GET", "/api/notices")).data.notices).toMatchObject([{ kind: "brief", count: 2 }]);
  expect(await call("PATCH", `/api/records/${letter}`, { status: "done" })).toMatchObject({ status: 200 });
  expect(await titles()).toEqual(["Call"]);
  expect(await call("POST", "/api/brief/drop", { item: `record:${ring}` })).toEqual({ status: 200, data: { dropped: true } });
  expect(await titles()).toEqual([]);
  await call("POST", "/api/scheduler/brief/run", {});
  expect(await titles()).toEqual([]);
  expect((await call("POST", "/api/brief/drop", { item: "record:none" })).status).toBe(400);
  expect((await call("POST", "/api/brief/drop", {})).status).toBe(400);
});
