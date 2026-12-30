import { mkdirSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { HistoryRun } from "@solum/core";
import { createSolumContext, createSolumServer, type SolumContext } from "./app.js";
import { runnable } from "../../../scripts/testing/stand-in.mjs";

let dir: string, ctx: SolumContext, server: http.Server;
const open = async () => {
  ctx = await createSolumContext({ workspaceDir: path.join(dir, "workspace"), port: 0, cliPlace: { home: path.join(dir, "home"), env: {} } });
  server = createSolumServer(ctx);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
};
const close = async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  await ctx.historyWork.close();
  ctx.db.close();
};
beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), "solum-history-"));
  vi.stubEnv("PATH", dir);
  const say = (uuid: string, project: string, text: string) => JSON.stringify({ type: "user", uuid, sessionId: uuid, timestamp: "2026-12-01T09:00:00.000Z", cwd: path.join(dir, "home", project), message: { role: "user", content: text } }) + "\n";
  const folder = path.join(dir, "home", ".claude", "projects", "-app");
  mkdirSync(folder, { recursive: true });
  writeFileSync(path.join(folder, "a.jsonl"), say("a", "app", "Build the app"));
  writeFileSync(path.join(folder, "b.jsonl"), say("b", "api", "Build the api"));
  await open();
});
afterEach(async () => { await close(); vi.unstubAllEnvs(); await rm(dir, { recursive: true, force: true, maxRetries: 10 }); });

async function call(method: string, what = "", body?: object, headers: Record<string, string> = { "X-Solum-Request": "1" }) {
  const response = await fetch(`http://127.0.0.1:${ctx.port}/api/agent-history${what}`, { method, headers: { "Content-Type": "application/json", ...headers }, ...(body && { body: JSON.stringify(body) }) });
  return { status: response.status, data: await response.json() as any };
}
const ask = async (more: object = {}) => {
  const { data: { sources } } = await call("POST", "/look", {});
  return { sources: sources.filter(({ state }: { state: string }) => state === "available").map(({ id }: { id: string }) => ({ id })), language: "en", ...more };
};
const until = (state: string) => vi.waitFor(async () => { const { data } = await call("GET"); expect(data.runs[0]).toMatchObject({ state }); return data.runs[0] as HistoryRun; }, 5000);
/** A stand-in for Claude that never answers, or answers with nothing to keep. */
const claude = (answers: boolean) => {
  writeFileSync(path.join(dir, "claude"), `#!${process.execPath}\n${answers ? `require("node:fs").readFileSync(0); console.log(JSON.stringify({ type: "result", is_error: false, result: '{"items":[]}', usage: { input_tokens: 5, output_tokens: 1 } }));` : "setInterval(() => {}, 1000);"}`);
  runnable(path.join(dir, "claude"));
};

it("looks, shows and makes only what was shown, and the user approves each page as any other", async () => {
  const wanted = await ask();
  expect(wanted.sources).toHaveLength(1);
  const { data: { preview } } = await call("POST", "/preview", wanted);
  expect(preview.projects.map(({ name }: { name: string }) => name).sort()).toEqual(["api", "app"]);
  expect((await call("GET")).data).toEqual({ runs: [] });
  expect((await call("POST", "/start", { ...wanted, receipt: "0".repeat(64), modelId: "solum-local" })).status).toBe(409);
  expect((await call("POST", "/start", { ...wanted, receipt: preview.receipt, modelId: "solum-local" })).status).toBe(200);
  const run = await until("done");
  expect(run.pages.map(({ state }) => state)).toEqual(["pending", "pending"]);
  const [proposal] = (await ctx.memoryHub.listProposals());
  const saved = await fetch(`http://127.0.0.1:${ctx.port}/api/memory/commit`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ proposalId: proposal!.id }) });
  expect(saved.status).toBe(200);
  expect((await call("GET")).data.runs[0].pages.map(({ state }: { state: string }) => state).sort()).toEqual(["pending", "saved"]);
  expect((await call("DELETE", `/${run.receipt}`)).data).toEqual({ runs: [], result: { removed: 2, kept: [] } });
  await expect(ctx.memoryHub.read(proposal!.path)).rejects.toThrow("ENOENT");
});

it("ends at a stop, and goes on by itself only after a restart that cut it off", async () => {
  claude(false);
  const wanted = await ask(), { data: { preview } } = await call("POST", "/preview", wanted);
  await call("POST", "/start", { ...wanted, receipt: preview.receipt, modelId: "claude" });
  await until("working");
  expect((await call("POST", `/${preview.receipt}/stop`, {})).data.runs[0].state).toBe("stopped");
  await close();
  await open();
  ctx.historyWork.recall();
  expect((await call("GET")).data.runs[0].state).toBe("stopped");

  await call("POST", `/${preview.receipt}/go-on`, { modelId: "claude" });
  await until("working");
  await close();
  claude(true);
  await open();
  expect((await call("GET")).data.runs[0].state).toBe("working");
  ctx.historyWork.recall();
  expect(await until("done")).toMatchObject({ modelsUsed: ["claude"] });
  expect(await ctx.memoryHub.listProposals()).toHaveLength(2);
});

it("wants the header of the app and whole answers", async () => {
  const wanted = await ask();
  for (const [method, what] of [["GET", ""], ["POST", "/look"], ["POST", "/preview"], ["POST", "/start"], ["POST", "/x/stop"], ["POST", "/x/go-on"], ["DELETE", "/x"]] as const) expect((await call(method, what, method === "POST" ? {} : undefined, {})).status, what).toBe(403);
  for (const body of [{}, { ...wanted, language: "xx" }, { ...wanted, sources: "a" }, { ...wanted, sources: [] }, { ...wanted, scope: { excludeTerms: [1] } }, { ...wanted, scope: { since: "soon" } }]) expect((await call("POST", "/preview", body)).status, JSON.stringify(body)).toBe(400);
  expect((await call("POST", "/x/go-on", { modelId: "claude" })).status).toBe(400);
});
