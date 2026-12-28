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
  workspaceDir = await mkdtemp(path.join(os.tmpdir(), "solum-captions-api-"));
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

describe("captions API", () => {
  it("reads and saves caption preferences", async () => {
    const initial = await call("GET", "/api/captions/prefs");
    expect(initial.status).toBe(200);
    expect(initial.data.prefs).toMatchObject({ shortcut: "Mod+Shift+L", position: "bottom", lineCount: 2, translateTo: "none" });
    const saved = await call("PUT", "/api/captions/prefs", { fontSize: 30, backgroundOpacity: 40, offsetY: -20 });
    expect(saved.status).toBe(200);
    expect((await call("GET", "/api/captions/prefs")).data.prefs).toMatchObject({ fontSize: 30, backgroundOpacity: 40, offsetY: -20 });
  });

  it("refuses bad caption preferences", async () => {
    expect((await call("PUT", "/api/captions/prefs", { lineCount: 9 })).status).toBe(400);
    expect((await call("PUT", "/api/captions/prefs", { shortcut: "K" })).status).toBe(400);
    expect((await call("PUT", "/api/captions/prefs", { color: "pink" })).status).toBe(400);
  });

  it("does not translate without a language, and says when no model is chosen", async () => {
    expect((await call("POST", "/api/captions/translate", { lines: ["Hello"], target: "none" })).status).toBe(400);
    expect((await call("POST", "/api/captions/translate", { lines: "Hello", target: "ko" })).status).toBe(400);
    expect((await call("POST", "/api/captions/translate", { lines: ["Hello"], target: "xx" })).status).toBe(400);
    const local = await call("POST", "/api/captions/translate", { lines: ["Hello"], target: "ko" });
    expect(local.status).toBe(400);
    expect(local.data.error).toMatch(/needs a model/);
  });
});
