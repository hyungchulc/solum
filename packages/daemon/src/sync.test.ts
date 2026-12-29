import { readdirSync } from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import type { PermissionList, SyncStatus } from "@solum/core";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createSolumContext, createSolumServer, type SolumContext } from "./app.js";

const PASSPHRASE = "correct horse battery staple", ASKED = { "X-Solum-Request": "1" };
interface Daemon { ctx: SolumContext; server: http.Server }
let root: string, dir: string, a: Daemon, b: Daemon;

async function daemon(name: string): Promise<Daemon> {
  const ctx = await createSolumContext({ workspaceDir: path.join(root, name), port: 0 }), server = createSolumServer(ctx);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { ctx, server };
}
beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "solum-sync-daemon-"));
  dir = path.join(root, "cloud");
  await mkdir(dir);
  [a, b] = [await daemon("laptop"), await daemon("desktop")];
});
afterEach(async () => {
  for (const { ctx, server } of [a, b]) {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await ctx.sync.close();
    ctx.db.close();
  }
  await rm(root, { recursive: true, force: true });
});

async function call<T = { sync: SyncStatus; error: string }>({ ctx }: Daemon, method: string, route: string, body?: unknown, headers: Record<string, string> = ASKED) {
  const response = await fetch(`http://127.0.0.1:${ctx.port}/api/${route}`, { method, headers: { "Content-Type": "application/json", ...headers }, ...(body !== undefined && { body: JSON.stringify(body) }) });
  return { status: response.status, data: await response.json() as T };
}
const join = (one: Daemon, expects: string, name: string, passphrase = PASSPHRASE) => call(one, "POST", "sync", { dir, passphrase, name, expects });
const idle = (one: Daemon) => vi.waitFor(async () => expect((await call(one, "GET", "sync")).data.sync).toMatchObject({ running: false, lastAt: expect.any(String) }), 10_000);

it("syncs two daemons, shows a conflict and takes the choice for what was shown", async () => {
  expect((await call(a, "GET", "sync")).data.sync).toMatchObject({ on: false, devices: [], conflicts: [], filesThere: false });
  expect((await call(a, "POST", "sync/look", { dir })).data).toEqual({ there: "new" });
  expect((await join(a, "new", "Laptop")).data.sync).toMatchObject({ on: true, dir, name: "Laptop" });
  await idle(a);
  expect((await call(b, "POST", "sync/look", { dir })).data).toEqual({ there: "join" });
  expect(await join(b, "join", "Desktop", "something else entirely")).toMatchObject({ status: 400, data: { error: expect.stringContaining("Nothing was changed") } });
  expect((await call(b, "GET", "sync")).data.sync.on).toBe(false);
  await join(b, "join", "Desktop"); await idle(b);

  const { data } = await call<{ record: { id: string } }>(a, "POST", "records", { type: "note", title: "Plan", body: "first" }), id = data.record.id;
  await call(a, "POST", "sync/now", {}); await call(b, "POST", "sync/now", {});
  await call(a, "PATCH", `records/${id}`, { body: "from the laptop" }); await call(b, "PATCH", `records/${id}`, { body: "from the desktop" });
  await call(a, "POST", "sync/now", {});
  const [conflict] = (await call(b, "POST", "sync/now", {})).data.sync.conflicts;
  expect(conflict).toMatchObject({ title: "Plan", device: "Laptop", differences: [{ field: "body", mine: "from the desktop", theirs: "from the laptop" }] });
  const settle = (seen: string) => call(b, "POST", `sync/conflicts/${conflict!.id}`, { keep: "theirs", seen });
  expect((await settle("something else")).status).toBe(409);
  expect((await settle(conflict!.seen)).data.sync.conflictCount).toBe(0);
  expect(b.ctx.db.getRecord(id)!.body).toBe("from the laptop");

  // It is on the list of what is allowed, and can be taken back there. What came in is still there.
  const { permissions } = (await call<PermissionList>(b, "GET", "permissions")).data, item = permissions.find(({ kind }) => kind === "sync")!;
  expect(item).toMatchObject({ level: "on", place: dir, encrypted: true });
  await call(b, "POST", "permissions/revoke", { items: [{ id: item.id, revision: item.revision }] });
  expect([(await call(b, "GET", "sync")).data.sync.on, b.ctx.db.getRecord(id)!.body]).toEqual([false, "from the laptop"]);
  const devices = () => readdirSync(path.join(dir, "solum-sync", "devices")).length;
  expect(devices()).toBe(2);
  expect((await call(b, "DELETE", "sync", { remove: true })).data.sync.filesThere).toBe(false);
  expect(devices()).toBe(1);
  expect(JSON.stringify(b.ctx.db.listAudit()) + JSON.stringify((await call(a, "GET", "bootstrap")).data)).not.toContain(PASSPHRASE);
}, 60_000);

it("needs the header of the app, the workspace that is shown, and answers to what it knows", async () => {
  for (const [method, route] of [["POST", "sync"], ["POST", "sync/look"], ["POST", "sync/now"], ["DELETE", "sync"], ["DELETE", "sync/devices/x"]] as const) {
    expect([route, (await call(a, method, route, {}, {})).status]).toEqual([route, 403]);
    expect([route, (await call(a, method, route, {}, { ...ASKED, "X-Solum-Workspace": "another" })).status]).toEqual([route, 409]);
  }
  expect((await call(a, "POST", "sync/look", { dir: a.ctx.workspaceDir })).status).toBe(400);
  expect((await join(a, "wait", "x")).status).toBe(400);
  expect((await call(a, "DELETE", "sync", {})).status).toBe(400);
  expect((await call(a, "POST", "sync/conflicts/1", { keep: "all", seen: "x" })).status).toBe(400);
  expect((await call(a, "POST", "sync/conflicts/1", { keep: "mine", seen: "x" })).status).toBe(409);
  expect((await join(a, "join", "x")).status).toBe(409);
});
