import { readdirSync } from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import type { SyncStatus } from "@solum/core";
import { afterEach, beforeEach, expect, it } from "vitest";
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
it("keeps the grouped sync API disabled even when a generic app header and exact workspace are forged", async () => {
  const before = readdirSync(dir);
  for (const [method, route, body] of [
    ["POST", "sync/look", {dir}],
    ["POST", "sync", {dir,passphrase:PASSPHRASE,name:"Laptop",expects:"new"}],
    ["POST", "sync/now", {}],
    ["DELETE", "sync", {remove:true}],
    ["DELETE", "sync/devices/x", {}],
    ["POST", "sync/conflicts/1", {keep:"theirs",seen:"x"}],
  ] as const) {
    expect((await call(a, method, route, body, {...ASKED,"X-Solum-Workspace":a.ctx.workspaceKey})).status).toBe(403);
    expect((await call(a, method, route, body, {})).status).toBe(403);
  }
  expect((await call(a,"GET","sync")).data.sync).toMatchObject({unavailable:true,on:false,running:false,conflicts:[],devices:[]});
  expect(readdirSync(dir)).toEqual(before);
  expect(JSON.stringify((await call(a,"GET","sync")).data)).not.toContain(PASSPHRASE);
});
