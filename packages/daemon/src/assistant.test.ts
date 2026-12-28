import { mkdtemp, rm } from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createSolumContext, createSolumServer, type SolumContext } from "./app.js";

let workspaceDir: string;
let ctx: SolumContext;
let server: http.Server;

const listen = (target: http.Server) => new Promise<void>((resolve) => target.listen(0, "127.0.0.1", resolve));
const close = (target: http.Server) => new Promise<void>((resolve) => target.close(() => resolve()));

beforeEach(async () => {
  workspaceDir = await mkdtemp(path.join(os.tmpdir(), "solum-assistant-api-"));
  ctx = await createSolumContext({ workspaceDir, port: 0 });
  server = createSolumServer(ctx);
  await listen(server);
});

afterEach(async () => {
  await close(server);
  ctx.db.close();
  await rm(workspaceDir, { recursive: true, force: true });
});

async function call(method: string, route: string, body?: unknown) {
  const response = await fetch(`http://127.0.0.1:${ctx.port}${route}`, {
    method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, data: await response.json() };
}

describe("meeting assistant API", () => {
  it("reads and saves assistant preferences", async () => {
    const initial = await call("GET", "/api/assistant/prefs");
    expect(initial.status).toBe(200);
    expect(initial.data.prefs).toEqual({ shortcut: "Mod+Shift+A", autoAnswer: true, silencePauseMs: 2500, keepOnDevice: false });
    const saved = await call("PUT", "/api/assistant/prefs", { silencePauseMs: 3000, keepOnDevice: true });
    expect(saved.status).toBe(200);
    expect((await call("GET", "/api/assistant/prefs")).data.prefs).toMatchObject({ silencePauseMs: 3000, keepOnDevice: true });
  });

  it("refuses bad assistant preferences", async () => {
    expect((await call("PUT", "/api/assistant/prefs", { silencePauseMs: 10 })).status).toBe(400);
    expect((await call("PUT", "/api/assistant/prefs", { shortcut: "A" })).status).toBe(400);
    expect((await call("PUT", "/api/assistant/prefs", { nope: true })).status).toBe(400);
  });

  it("checks answers, privacy and the chosen model", async () => {
    expect((await call("POST", "/api/assistant/answer", { lines: "Hi" })).status).toBe(400);
    const done = await call("POST", "/api/assistant/answer", { lines: [{ id: "a", text: "Hi?" }], answeredIds: ["a"] });
    expect(done.status).toBe(400);
    expect(done.data.error).toMatch(/no new turn/);
    await call("PATCH", "/api/settings", { privacy: { excludeApps: ["Secret Chat"] } });
    const excluded = await call("POST", "/api/assistant/answer", { lines: [{ id: "a", text: "Hi?" }], sourceApp: "Secret Chat" });
    expect(excluded.status).toBe(400);
    expect(excluded.data.error).toMatch(/excluded/);
    const local = await call("POST", "/api/assistant/answer", { lines: [{ id: "a", text: "Hi?" }] });
    expect(local.status).toBe(400);
    expect(local.data.error).toMatch(/needs a model/);
  });
});
