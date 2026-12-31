import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { existsSync, readFileSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { beginIncognito, endIncognito, updateSettings } from "@solum/core";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { runnable } from "../../../scripts/testing/stand-in.mjs";
import { createSolumContext, createSolumServer, type SolumContext } from "./app.js";

let root: string, ctx: SolumContext, server: http.Server;
const mail = { id: "com.apple.mail", name: "Mail" };
const asked = () => { const file = path.join(root, "asked"); return existsSync(file) ? readFileSync(file, "utf8") : undefined; };
beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "solum-quick-write-"));
  const bin = path.join(root, "bin");
  await mkdir(bin);
  runnable(path.join(bin, "claude"), `#!${process.execPath}
    if (["auth", "login"].includes(process.argv[2])) process.exit(0);
    const fs = require("node:fs"); fs.writeFileSync(${JSON.stringify(path.join(root, "asked"))}, fs.readFileSync(0, "utf8"));
    console.log(JSON.stringify({ type: "result", is_error: false, result: "Thursday works.", usage: { input_tokens: 30, output_tokens: 7 } }));`);
  vi.stubEnv("PATH", bin); vi.stubEnv("OLLAMA_HOST", "127.0.0.1:1");
  ctx = await createSolumContext({ workspaceDir: path.join(root, "workspace"), port: 0 });
  server = createSolumServer(ctx);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  await ctx.memoryHub.importEntries([{ path: "03-mtm/harbour.md", layer: "mtm", title: "Harbour", content: "# Harbour\nThe harbour walk is on Thursday.", updatedAt: "2030-01-02T00:00:00Z" }], "test");
  updateSettings(ctx.db, { general: { quickWrite: true }, models: { defaultProvider: "claude" } });
});
afterEach(async () => {
  server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); ctx.db.close();
  vi.unstubAllEnvs(); await rm(root, { recursive: true, force: true });
});
async function call(method: string, route: string, body?: unknown, headers: Record<string, string> = { "X-Solum-Request": "1" }) {
  const response = await fetch(`http://127.0.0.1:${ctx.port}${route}`, { method, headers: { "Content-Type": "application/json", ...headers }, ...(body !== undefined && { body: JSON.stringify(body) }) });
  return { status: response.status, data: await response.json() as any };
}

it("tells the window what it needs, and nothing of the workspace", async () => {
  const { status, data } = await call("GET", "/api/quick-write");
  expect([status, Object.keys(data).sort(), data.general.quickWrite, data.speaksHere]).toEqual([200, ["appearance", "excludeApps", "general", "incognito", "privateMode", "speaksHere", "workspaceKey"], true, false]);
  expect(data.excludeApps).toContain("1Password");
});

it("writes with the memory of the user, unless they are incognito without it", async () => {
  const body = { app: mail, window: "Ana: When is the harbour walk?" };
  expect((await call("POST", "/api/quick-write", body)).data).toMatchObject({ text: "Thursday works.", modelUsed: "claude", place: { at: "provider" }, used: { window: body.window, memory: [{ title: "Harbour", path: "03-mtm/harbour.md" }] } });
  expect(asked()).toContain("The harbour walk is on Thursday.");
  beginIncognito(ctx.db, false);
  expect((await call("POST", "/api/quick-write", body)).data).toMatchObject({ used: { memory: [] } });
  expect([asked()!.includes("on Thursday"), (await call("POST", "/api/quick-write/history", { kind: "write", app: mail, request: "", result: "Thursday works." })).data]).toEqual([false, { kept: false }]);
  endIncognito(ctx.db);
});

it("takes nothing from a page without the header, no app without a name, and nothing for one on the list", async () => {
  for (const [method, route] of [["GET", ""], ["POST", ""], ["POST", "/clean-up"], ["GET", "/history"], ["POST", "/history"], ["DELETE", "/history"]] as const) {
    expect((await call(method, `/api/quick-write${route}`, method === "POST" ? { app: mail } : undefined, {})).status, method + route).toBe(403);
  }
  expect((await call("POST", "/api/quick-write", { request: "Hi" })).status).toBe(400);
  expect((await call("POST", "/api/quick-write", { request: "Hi", app: { id: "", name: "" } })).status).toBe(400);
  expect((await call("POST", "/api/quick-write", { app: mail, window: "a".repeat(6001) })).status).toBe(400);
  const refused = await call("POST", "/api/quick-write", { request: "Hi", app: { id: "com.apple.keychainaccess", name: "Schlüsselbund" } });
  expect([refused.status >= 400, refused.data.text.key]).toEqual([true, "Quick write leaves this app alone, because it is on your list of apps that Solum stays out of."]);
  expect(asked()).toBeUndefined();
});

it("keeps what was inserted, shows it and empties the list", async () => {
  expect((await call("POST", "/api/quick-write/history", { kind: "dictate", app: mail, result: "Hello" })).data).toEqual({ kept: true });
  expect((await call("GET", "/api/quick-write/history")).data.entries).toMatchObject([{ kind: "dictate", app: "Mail", request: "", result: "Hello" }]);
  expect([(await call("DELETE", "/api/quick-write/history")).data, (await call("GET", "/api/quick-write/history")).data]).toEqual([{ removed: 1 }, { entries: [] }]);
  updateSettings(ctx.db, { general: { quickWrite: false } });
  expect((await call("POST", "/api/quick-write/history", { kind: "dictate", app: mail, result: "Hello" })).data).toEqual({ kept: false });
});

it("cleans up what was dictated", async () => {
  expect((await call("POST", "/api/quick-write/clean-up", { words: "um thursday works", app: mail })).data).toMatchObject({ text: "Thursday works." });
  expect(asked()).toMatch(/"um thursday works"$/);
});
