import { mkdtempSync, rmSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { createSolumContext, createSolumServer, type SolumContext } from "./app.js";

let dir: string, ctx: SolumContext, server: http.Server;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "solum-examples-route-"));
  ctx = await createSolumContext({ workspaceDir: join(dir, "workspace"), port: 0, seedDemo: false, cliPlace: { home: dir, env: {} } });
  server = createSolumServer(ctx);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
});
afterEach(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  ctx.db.close();
  rmSync(dir, { recursive: true, force: true });
});

async function call(method: string, route: string, body?: unknown) {
  const response = await fetch(`http://127.0.0.1:${ctx.port}/api/${route}`, {
    method,
    headers: { "Content-Type": "application/json", "X-Solum-Request": "1", "X-Solum-Workspace": ctx.workspaceKey },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: response.status, data: await response.json() };
}

it("starts empty, puts examples in only on request, asks once, removes them together with Undo and keeps a changed one", async () => {
  expect((await call("GET", "bootstrap")).data.examples).toEqual({ count: 0, ask: false });
  expect((await call("POST", "examples", {})).data).toMatchObject({ seeded: true, count: 13, ask: false });
  expect((await call("POST", "examples", {})).data).toMatchObject({ seeded: false, count: 13 });

  const mine = (await call("POST", "records", { type: "task", title: "Mine" })).data.record as { id: string };
  expect((await call("GET", "bootstrap")).data.examples).toEqual({ count: 13, ask: true });
  expect((await call("POST", "examples/keep", {})).data).toMatchObject({ count: 13, ask: false });

  // One that the person has changed belongs to them.
  await new Promise((resolve) => setTimeout(resolve, 5));
  const changed = ctx.db.listRecords().find((r) => r.title === "Weekly kickoff")!;
  expect((await call("PATCH", `records/${changed.id}`, { title: "My kickoff" })).status).toBe(200);

  const removed = await call("POST", "examples/remove", {});
  expect(removed.data).toMatchObject({ removed: 12, count: 0, ask: false });
  expect(removed.data.undo).toEqual(expect.any(String));
  expect(ctx.db.listRecords().map((r) => r.id).sort()).toEqual([changed.id, mine.id].sort());
  expect(ctx.db.listDashboards()).toEqual([]);
  expect((await call("GET", "trash")).data.total).toBe(0);

  expect((await call("POST", "examples/undo", { token: removed.data.undo })).data).toMatchObject({ restored: 12, count: 12 });
  expect(ctx.db.listRecords()).toHaveLength(14);
  expect(ctx.db.listDashboards()).toHaveLength(1);
  expect((await call("POST", "examples/undo", { token: "not-a-token" })).status).toBe(404);
});
