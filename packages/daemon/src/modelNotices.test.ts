import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { getSettings, readModelUpdatesFile, updateSettings, type ModelUpdateSuggestion, type Notice } from "@solum/core";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createSolumContext, createSolumServer, type SolumContext } from "./app.js";
import { lookForModels, startModelLooks } from "./modelUpdateRoutes.js";
import { ending, runnable } from "../../../scripts/testing/stand-in.mjs";

const DAY = 86_400_000;
let dir: string, bin: string, ctx: SolumContext, server: http.Server;
const signal = new AbortController().signal;
const asked = () => existsSync(path.join(dir, "asked")) ? readFileSync(path.join(dir, "asked"), "utf8").trim().split("\n") : [];
/** What Codex has written down about the models of the account. */
const codexLists = (...slugs: string[]) => writeFileSync(path.join(dir, "codex", "models_cache.json"), JSON.stringify({ fetched_at: String(Math.random()), models: slugs.map((slug) => ({
  slug, visibility: "list", display_name: slug.toUpperCase(), supported_reasoning_levels: [{ effort: "low" }, { effort: "high" }], ...(slug.endsWith("5") && { service_tiers: [{ id: "priority" }] }),
})) }));

async function open() {
  ctx = await createSolumContext({ workspaceDir: path.join(dir, "workspace"), port: 0, seedDemo: false });
  server = createSolumServer(ctx);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
}
async function close() {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  ctx.db.close();
}
beforeEach(async () => {
  dir = mkdtempSync(path.join(tmpdir(), "solum-model-notices-"));
  bin = path.join(dir, "bin");
  mkdirSync(bin); mkdirSync(path.join(dir, "codex"));
  // Both write down with what they were started. The help is all that anybody may ask for.
  for (const name of ["codex", "claude"]) {
    writeFileSync(path.join(bin, name), `#!${process.execPath}
      require("node:fs").appendFileSync(${JSON.stringify(path.join(dir, "asked"))}, ${JSON.stringify(name)} + " " + process.argv.slice(2).join(" ") + "\\n");
      console.log("  --model <model>  Provide an alias for the latest model (e.g. 'opus' or 'sonnet')\\n  --effort <level>  low, high");`);
    runnable(path.join(bin, name));
  }
  for (const [key, value] of Object.entries({ PATH: bin, CODEX_HOME: path.join(dir, "codex"), OLLAMA_HOST: "127.0.0.1:1" })) vi.stubEnv(key, value);
  codexLists("gpt-5");
  await open();
});
afterEach(async () => {
  await close();
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true, maxRetries: 10 });
});

async function call(method: string, route: string, body?: unknown, headers: Record<string, string> = { "X-Solum-Request": "1" }) {
  const response = await fetch(`http://127.0.0.1:${ctx.port}/api/${route}`, { method, headers: { "Content-Type": "application/json", "X-Solum-Workspace": ctx.workspaceKey, ...headers }, ...(body !== undefined && { body: JSON.stringify(body) }) });
  return { status: response.status, data: await response.json() as any };
}
const bell = async () => ((await call("GET", "notices")).data.notices as Notice[]).filter(({ kind }) => kind === "new_models");
const store = () => readModelUpdatesFile(path.join(ctx.workspaceDir, "model-updates.json"));
const later = (ms: number) => new Date(Date.parse(store().look!.at) + ms);
const cards = async () => (await call("GET", "models/suggestions")).data.suggestions as ModelUpdateSuggestion[];
const decision = ({ provider, modelId, fingerprint }: ModelUpdateSuggestion) => ({ provider, modelId, fingerprint });

it("looks once a day by itself, tells of a new model in the bell once, and asks no model and changes nothing", async () => {
  updateSettings(ctx.db, { models: { defaultProvider: "codex/gpt-5" } });
  const settings = getSettings(ctx.db);
  expect(await lookForModels(ctx, signal)).toBe(true);
  // What is there at first is no news.
  expect(await bell()).toEqual([]);
  expect(await lookForModels(ctx, signal, later(DAY - 1))).toBe(false);
  // A start of solumd is no reason for a look either.
  await close(); await open();
  expect(await lookForModels(ctx, signal, later(60_000))).toBe(false);
  expect(await lookForModels(ctx, signal, later(DAY))).toBe(true);
  expect(await bell()).toEqual([]);

  codexLists("gpt-5", "gpt-6", "gpt-7");
  // Codex has written down new ones, so it does not wait for the next day.
  expect(await lookForModels(ctx, signal, later(60_000))).toBe(true);
  const [notice, ...more] = await bell();
  expect([notice, more]).toEqual([expect.objectContaining({ seen: false, models: [{ provider: "codex", name: "GPT-6" }, { provider: "codex", name: "GPT-7" }] }), []]);
  await call("POST", "notices/seen", { ids: [notice!.id] });
  expect(await lookForModels(ctx, signal, later(DAY))).toBe(true);
  await close(); await open();
  expect(await bell()).toEqual([{ ...notice, seen: true }]);
  expect(getSettings(ctx.db)).toEqual(settings);
  expect([...new Set(asked())]).toEqual(["claude --help"]);
});

it("looks again when a program was updated, and when the clock was ahead", async () => {
  await lookForModels(ctx, signal);
  expect(await lookForModels(ctx, signal, later(1000))).toBe(false);
  utimesSync(path.join(bin, "codex" + ending), new Date(), new Date(Date.now() - 5000));
  expect(await lookForModels(ctx, signal, later(1000))).toBe(true);
  expect(await lookForModels(ctx, signal, later(1000))).toBe(false);
  expect(await lookForModels(ctx, signal, later(-DAY))).toBe(true);
});

it("does not look while that is switched off, in Incognito or while only this computer may be used, and starts no program then", async () => {
  updateSettings(ctx.db, { models: { newModelNotices: false } });
  expect(await lookForModels(ctx, signal)).toBe(false);
  updateSettings(ctx.db, { models: { newModelNotices: true }, privacy: { homeLocalOnly: true } });
  expect(await lookForModels(ctx, signal)).toBe(false);
  updateSettings(ctx.db, { privacy: { homeLocalOnly: false } });
  expect((await call("PUT", "incognito", {})).status).toBe(200);
  expect(await lookForModels(ctx, signal)).toBe(false);
  expect([asked(), store().look]).toEqual([[], undefined]);
  await call("DELETE", "incognito", { mark: (await call("GET", "incognito")).data.incognito.mark });
  expect(await lookForModels(ctx, signal)).toBe(true);
});

it("goes on for as long as solumd runs, also after a look that failed, and ends with it", async () => {
  // Another workspace has its place for a moment.
  const { workspaceKey } = ctx;
  ctx.workspaceKey = "another";
  const end = startModelLooks(ctx, { firstMs: 1, everyMs: 20 });
  await new Promise((resolve) => setTimeout(resolve, 60));
  expect(store().look).toBeUndefined();
  ctx.workspaceKey = workspaceKey;
  await vi.waitFor(() => expect(store().look).toBeDefined());
  await end();
  codexLists("gpt-5", "gpt-6");
  const { look } = store();
  await new Promise((resolve) => setTimeout(resolve, 80));
  expect(store().look).toEqual(look);
});

it("puts a model where the user has seen that it would come, by one press, and tells of it no more", async () => {
  updateSettings(ctx.db, { models: { defaultProvider: "codex/gpt-4/fast", taskOverrides: { coding: "codex/gpt-4" } } });
  await lookForModels(ctx, signal);
  codexLists("gpt-5", "gpt-5.5", "gpt-6");
  const [fast, plain] = await cards(), shown = { from: "codex/gpt-4/fast", to: "codex/gpt-5.5/fast", places: ["default"] };
  expect([fast!.modelId, fast!.facts.fast, plain!.facts.fast]).toEqual(["codex/gpt-5.5", true, null]);
  const before = getSettings(ctx.db);
  // Without the header, for another version, for other places or another target than what stands there: nothing.
  expect((await call("POST", "models/suggestions/use", { ...decision(fast!), ...shown }, {})).status).toBe(403);
  for (const wrong of [{ fingerprint: "0000000000000000" }, { from: "codex/gpt-4" }, { to: "codex/gpt-5.5" }, { places: ["default", "coding"] }, { modelId: "codex/gpt-9" }]) {
    expect((await call("POST", "models/suggestions/use", { ...decision(fast!), ...shown, ...wrong })).status).toBe(409);
  }
  expect((await call("POST", "models/suggestions/use", { ...decision(fast!), from: shown.from, to: shown.to })).status).toBe(400);
  expect(getSettings(ctx.db)).toEqual(before);
  expect(await bell()).toMatchObject([{ models: [{ name: "GPT-5.5" }, { name: "GPT-6" }] }]);

  const { status, data } = await call("POST", "models/suggestions/use", { ...decision(fast!), ...shown });
  expect([status, data.settings]).toEqual([200, { ...before, models: { ...before.models, defaultProvider: "codex/gpt-5.5/fast" } }]);
  expect(getSettings(ctx.db)).toEqual(data.settings);
  expect(await bell()).toMatchObject([{ models: [{ name: "GPT-6" }] }]);
  expect((await cards()).map(({ modelId }) => modelId)).toEqual(["codex/gpt-6"]);
  // The press is over: the same one again finds something else there.
  expect((await call("POST", "models/suggestions/use", { ...decision(fast!), ...shown })).status).toBe(409);
  // The last one is ignored, and then nothing is left to tell.
  await call("POST", "models/suggestions/ignore", decision(plain!));
  expect(await bell()).toEqual([]);
  expect(asked().every((line) => line === "claude --help")).toBe(true);
});

it("changes every role with the same model at once when Quota picks, and refuses a model that has gone", async () => {
  updateSettings(ctx.db, { models: { routingMode: "quota", taskOverrides: { chat: "codex/gpt-5", coding: "codex/gpt-5", writing: "claude/opus" } } });
  await lookForModels(ctx, signal);
  codexLists("gpt-5", "gpt-6");
  const [card] = await cards(), press = { ...decision(card!), from: "codex/gpt-5", to: "codex/gpt-6", places: ["coding", "chat"] };
  codexLists("gpt-5");
  expect((await call("POST", "models/suggestions/use", press)).status).toBe(409);
  codexLists("gpt-5", "gpt-6");
  const { data } = await call("POST", "models/suggestions/use", press);
  expect(data.settings.models).toMatchObject({ routingMode: "quota", taskOverrides: { chat: "codex/gpt-6", coding: "codex/gpt-6", writing: "claude/opus" } });
});
