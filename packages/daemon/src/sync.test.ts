import { readdirSync } from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { createHash, randomBytes } from "node:crypto";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import type { SyncStatus } from "@solum/core";
import { afterEach, beforeEach, expect, it } from "vitest";
import { createSolumContext, createSolumServer, type SolumContext } from "./app.js";
import { MANAGED_HTTP_HEADER, MANAGED_NONCE_HEADER, managedHttpVerifier } from "./managedLaunch.js";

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

it("requires the authenticated managed app of the exact current workspace for sync changes, and keeps sync staged off", async () => {
  const managed = await createSolumContext({ workspaceDir: path.join(root, "managed"), port: 0 });
  const challenge = randomBytes(32).toString("hex"), token = createHash("sha256").update("solum-managed-http-v1\0").update(challenge).digest("hex");
  const server = createSolumServer(managed, http.createServer(), managedHttpVerifier(Buffer.from(challenge)));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  /** A request of the packaged managed app: one managed proof, then one request on the same socket, as the launcher does. */
  const owner = async (method: string, route: string, body?: unknown, headers: Record<string, string | undefined> = {}) => {
    const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
    const send = (method: string, route: string, fields: Record<string, string>, text?: string) => new Promise<{ status: number; data: any }>((resolve, reject) => {
      const req = http.request({ host: "127.0.0.1", port: managed.port, method, path: route, agent, headers: { ...fields, ...(text !== undefined && { "Content-Length": String(Buffer.byteLength(text)) }) } }, (res) => {
        let answer = ""; res.on("data", (chunk) => answer += chunk); res.on("end", () => resolve({ status: res.statusCode!, data: answer ? JSON.parse(answer) : undefined }));
      });
      req.on("error", reject); req.end(text);
    });
    try {
      expect((await send("GET", "/api/managed-proof", { [MANAGED_NONCE_HEADER]: randomBytes(32).toString("hex") })).status).toBe(204);
      const text = body === undefined ? undefined : JSON.stringify(body);
      const fields = Object.fromEntries(Object.entries({ "Content-Type": "application/json", [MANAGED_HTTP_HEADER]: token, "X-Solum-Request": "1", "X-Solum-Workspace": managed.workspaceKey, ...headers })
        .filter(([, value]) => value !== undefined)) as Record<string, string>;
      return await send(method, route, fields, text);
    } finally { agent.destroy(); }
  };
  const before = readdirSync(dir), start = { dir, passphrase: PASSPHRASE, name: "Laptop", expects: "new" };
  try {
    // A plain loopback call, even with the app header and the exact workspace, has no managed launch credential.
    const plain = await fetch(`http://127.0.0.1:${managed.port}/api/sync`, { method: "POST", headers: { "Content-Type": "application/json", ...ASKED, "X-Solum-Workspace": managed.workspaceKey }, body: JSON.stringify(start) });
    expect(plain.status).toBe(401);
    // The launch credential alone is not the app's own request for the workspace that is open now.
    expect(await owner("POST", "/api/sync", start, { "X-Solum-Request": undefined })).toMatchObject({ status: 403, data: { error: "Authenticated workspace sync request required." } });
    expect(await owner("POST", "/api/sync", start, { "X-Solum-Workspace": undefined })).toMatchObject({ status: 403, data: { error: "Authenticated workspace sync request required." } });
    expect((await owner("POST", "/api/sync", start, { "X-Solum-Workspace": "another-workspace" })).status).toBe(409);
    // With all three the request passes that authority, and meets the product gate: sync is still off in this build.
    const denied = await owner("POST", "/api/sync", start);
    expect(denied).toMatchObject({ status: 403, data: { error: "Device sync is not available in this build." } });
    for (const [method, route, body] of [["POST", "/api/sync/look", { dir }], ["POST", "/api/sync/now", {}], ["DELETE", "/api/sync", { remove: true }], ["DELETE", "/api/sync/devices/x", {}], ["POST", "/api/sync/conflicts/1", { keep: "theirs", seen: "x" }]] as const) {
      const answer = await owner(method, route, body);
      expect([method, route, answer.status, answer.data.error]).toEqual([method, route, 403, "Device sync is not available in this build."]);
    }
    // Nothing started: the folder was not touched and the status still says unavailable.
    expect(readdirSync(dir)).toEqual(before);
    expect((await owner("GET", "/api/sync")).data.sync).toMatchObject({ unavailable: true, on: false, running: false, devices: [], conflicts: [] });
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await managed.sync.close();
    managed.db.close();
  }
});
