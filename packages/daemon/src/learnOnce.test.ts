import { mkdtemp, rm } from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { hasLearnOnce, takeLearnOnce } from "@solum/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createSolumContext, createSolumServer, type SolumContext } from "./app.js";

let workspaceDir: string;
let ctx: SolumContext;
let server: http.Server;

beforeEach(async () => {
  workspaceDir = await mkdtemp(path.join(os.tmpdir(), "solum-learn-once-"));
  ctx = await createSolumContext({ workspaceDir, port: 0 });
  server = createSolumServer(ctx);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
});
afterEach(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(resolve));
  ctx.db.close();
  await rm(workspaceDir, { recursive: true, force: true });
});

async function call(method: string, route: string, body?: unknown) {
  const response = await fetch(`http://127.0.0.1:${ctx.port}${route}`, {
    method, headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, data: text ? JSON.parse(text) : undefined };
}

describe("a Use once for a model that may learn", () => {
  it("lets exactly one request through, and keeps nothing of it", async () => {
    expect(await call("POST", "/api/models/learn-once", { modelId: "opencode/big-pickle" })).toMatchObject({ status: 200, data: { allowed: true } });
    expect(hasLearnOnce(ctx.db, "opencode/big-pickle")).toBe(true);
    expect(takeLearnOnce(ctx.db, "opencode/big-pickle")).toBe(true);
    expect(takeLearnOnce(ctx.db, "opencode/big-pickle")).toBe(false);
    // Nothing was written to the settings of the workspace.
    expect(ctx.db.getSetting("models.learnsConsent")).toBeNull();
  });

  it("refuses a name that is not a model", async () => {
    expect((await call("POST", "/api/models/learn-once", { modelId: "" })).status).toBe(400);
    expect((await call("POST", "/api/models/learn-once", {})).status).toBe(400);
    expect((await call("POST", "/api/models/learn-once", { modelId: "x".repeat(201) })).status).toBe(400);
  });
});
