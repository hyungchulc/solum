import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { API_BILLING_TERMS, ApiKeys, exportAll, updateSettings } from "@solum/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ANSWERS, ModelCompanies, refusing, streamed, TEST_KEYS } from "../../core/dist/models/apiKeys.testServer.js";
import { createSolumContext, createSolumServer, type SolumContext } from "./app.js";
import { lookForModels } from "./modelUpdateRoutes.js";

const KEY = TEST_KEYS["openai-api"], ID = "openai-api/gpt-6.3-astra", ROUTE = "/api/model-keys/openai-api";
let base: string, ctx: SolumContext, server: http.Server, companies: ModelCompanies, said = "";

beforeEach(async () => {
  base = await mkdtemp(path.join(os.tmpdir(), "solum-model-keys-"));
  companies = await new ModelCompanies().open();
  vi.stubGlobal("fetch", companies.fetch);
  vi.stubEnv("PATH", base);
  for (const kind of ["log", "error", "warn"] as const) vi.spyOn(console, kind).mockImplementation((...words) => { said += words.join(" "); });
  said = "";
  ctx = await createSolumContext({ workspaceDir: path.join(base, "workspace"), port: 0 });
  server = createSolumServer(ctx);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
});
afterEach(async () => {
  await ctx.inboxServer.close();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  ctx.db.close();
  await companies.close();
  vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.unstubAllEnvs();
  await rm(base, { recursive: true, force: true, maxRetries: 10 });
});

/** Every answer of the daemon is kept, to look for the key in all of them at the end. */
let answers = "";
async function call(method: string, route: string, body?: unknown, headers: Record<string, string> = {}) {
  const response = await fetch(`http://127.0.0.1:${(server.address() as { port: number }).port}${route}`, {
    method, headers: { "Content-Type": "application/json", "X-Solum-Request": "1", "X-Solum-Workspace": ctx.workspaceKey, ...headers }, ...(body !== undefined && { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  answers += text;
  return { status: response.status, data: text ? JSON.parse(text) : undefined };
}
async function ready() {
  expect((await call("PUT", ROUTE, { key: KEY, agreed: API_BILLING_TERMS })).status).toBe(200);
  expect((await call("POST", `${ROUTE}/check`, {})).status).toBe(200);
  expect((await call("PUT", `${ROUTE}/models`, { models: ["gpt-6.3-astra"] })).status).toBe(200);
}
const chat = () => call("POST", "/api/chat", { message: "What is new?", modelId: ID });
const files = async (folder: string): Promise<string[]> => (await Promise.all((await readdir(folder, { withFileTypes: true })).map((entry) => entry.isDirectory() ? files(path.join(folder, entry.name)) : entry.isFile() ? [path.join(folder, entry.name)] : []))).flat();

describe("a key for a model company", () => {
  it("is set, checked, used and removed, each by its own press", async () => {
    answers = "";
    expect((await call("GET", "/api/model-keys")).data.keys.map((one: any) => [one.vendor, one.hasKey])).toEqual([["openai-api", false], ["anthropic-api", false], ["xai-api", false], ["gemini-api", false]]);
    await call("PUT", ROUTE, { key: KEY, agreed: API_BILLING_TERMS });
    // Saving asks nobody.
    expect(companies.got).toHaveLength(0);
    await ready();
    const models = async () => (await call("GET", "/api/bootstrap")).data.models.filter(({ kind }: any) => kind === "api").map(({ id, available }: any) => [id, available]);
    expect(await models()).toEqual([[ID, true]]);
    expect(companies.asks()).toHaveLength(0);
    const { data } = await chat();
    expect(data).toMatchObject({ reply: "Hello there", modelUsed: ID });
    expect((await call("GET", "/api/sent")).data.entries[0].allowed).toEqual([{ yes: "model" }, { yes: "billing", version: API_BILLING_TERMS, at: expect.any(String) }]);
    companies.onAsk = refusing(401, { error: { message: `Incorrect API key provided: ${KEY}` } });
    expect(await chat()).toMatchObject({ status: 502, data: { error: expect.stringContaining("does not accept your key") } });
    await call("GET", "/api/usage"); await call("GET", "/api/sent"); await call("GET", "/api/privacy/summary"); await call("GET", "/api/security"); await call("GET", "/api/permissions");
    expect((await call("DELETE", ROUTE)).data.keys[0]).toMatchObject({ hasKey: false, models: [], chosen: [] });
    expect(await models()).toEqual([]);
    expect((await chat()).status).toBe(502);
    expect(companies.asks()).toHaveLength(2);
    expect(answers).not.toContain(KEY.slice(3)); expect(said).not.toContain(KEY.slice(3));
  });

  it("is in the folder for keys and nowhere else in the workspace or an export", async () => {
    await ready();
    updateSettings(ctx.db, { privacy: { keepSentText: true } });
    await chat();
    await exportAll(ctx.db, { folder: base });
    ctx.db.sqlite.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    const found = [];
    for (const file of await files(base)) if ((await readFile(file)).includes(KEY)) found.push(path.relative(base, file).split(path.sep).slice(0, 2).join("/"));
    expect(found).toEqual(["workspace/credentials-models"]);
    const audit = JSON.stringify(ctx.db.listAudit({ limit: 100 }));
    expect(audit).toContain("use your own key for OpenAI API, which bills you for each use"); expect(audit).not.toContain(KEY);
  });

  it("needs the press of the user, a yes to the bill and the workspace that they see", async () => {
    const body = { key: KEY, agreed: API_BILLING_TERMS };
    expect((await call("PUT", ROUTE, body, { "X-Solum-Request": "0" })).status).toBe(403);
    expect((await call("PUT", ROUTE, body, { "X-Solum-Workspace": "another" })).status).toBe(409);
    expect((await call("PUT", ROUTE, { key: KEY, agreed: "yes" })).status).toBe(400);
    expect((await call("PUT", "/api/model-keys/constructor", body)).status).toBe(404);
    const wrong = await call("PUT", "/api/model-keys/xai-api", body);
    expect([wrong.status, JSON.stringify(wrong.data)]).toEqual([400, expect.not.stringContaining(KEY.slice(3))]);
    expect((await call("POST", `${ROUTE}/check`, {})).status).toBe(502);
    expect((await call("PUT", `${ROUTE}/models`, { models: ["gpt-6.3-astra"] })).status).toBe(409);
    expect(new ApiKeys(ctx.db).list().some(({ hasKey }) => hasKey)).toBe(false);
    expect(companies.got).toHaveLength(0);
  });

  it("can have another one beside it, which the app names, and the answers never have either", async () => {
    await ready(); answers = "";
    const other = "sk-proj-Openai0Work1Key2Value3", body = { vendor: "openai-api", name: "Work", key: other, agreed: API_BILLING_TERMS };
    expect((await call("POST", "/api/model-keys", body, { "X-Solum-Request": "0" })).status).toBe(403);
    expect((await call("POST", "/api/model-keys", { ...body, vendor: "openai-api@1a2b3c4d" })).status).toBe(400);
    const { slot } = (await call("POST", "/api/model-keys", body)).data.keys.find(({ name }: any) => name === "Work"), at = `/api/model-keys/${encodeURIComponent(slot)}`;
    await call("POST", `${at}/check`, {}); await call("PUT", `${at}/models`, { models: ["gpt-6.3-astra"] });
    expect((await call("POST", "/api/chat", { message: "What is new?", modelId: `${slot}/gpt-6.3-astra` })).data.modelUsed).toBe(`${slot}/gpt-6.3-astra`);
    const privacy = (await call("GET", "/api/privacy/summary")).data;
    expect(JSON.stringify(privacy).split("Solum asks OpenAI").length).toBeLessThanOrEqual(2);
    expect((await call("DELETE", at)).data.keys.map(({ slot }: any) => slot)).toEqual(["openai-api", "anthropic-api", "xai-api", "gemini-api"]);
    expect(JSON.stringify(ctx.db.listAudit({ limit: 100 }))).toContain("remove your key for OpenAI API (Work)");
    expect(answers).not.toContain(other.slice(3));
  });

  it("stops a chat that runs with it when it is removed", async () => {
    await ready();
    const arrived = new Promise<void>((resolve) => { companies.onAsk = (res) => { streamed(res, ANSWERS["openai-api"].slice(0, 2)); resolve(); }; });
    const running = chat();
    await arrived;
    await call("DELETE", ROUTE);
    expect(JSON.stringify((await running).data)).toContain("was changed or removed, so this was stopped");
  });
});

describe("new models of a key (#527)", () => {
  const listed = (...ids: string[]) => { companies.onList = (res) => void res.end(JSON.stringify({ object: "list", data: ids.map((id) => ({ id, object: "model" })) })); };
  const look = (headers: Record<string, string> = {}) => call("GET", "/api/models/suggestions", undefined, headers);
  const gets = () => companies.got.filter(({ method }) => method === "GET").length;
  /** So that the list is not from just now. */
  const later = () => ctx.db.sqlite.exec("UPDATE model_api_keys SET checked_at = '2026-01-01T00:00:00.000Z'");
  const names = (answer: { data: { suggestions: { modelId: string }[] } }) => answer.data.suggestions.map(({ modelId }) => modelId);
  beforeEach(() => { vi.stubEnv("OLLAMA_HOST", "127.0.0.1:1"); });

  it("are told once, are asked for without asking a model, and change nothing by themselves", async () => {
    await ready();
    // What the key has at first is no news.
    expect(names(await look())).toEqual([]);
    listed("gpt-6.3-astra", "gpt-4o", "gpt-7");
    const before = gets();
    // Nobody but the app makes Solum go out, and a list from just now is not asked for again.
    later(); expect(names(await look({ "X-Solum-Request": "" }))).toEqual([]);
    expect(names({ data: { suggestions: (await call("GET", "/api/models/suggestions/summary")).data.count ? [{ modelId: "x" }] : [] } })).toEqual([]);
    expect(gets()).toBe(before);
    const { data } = await look();
    expect(data.suggestions).toMatchObject([{ provider: "openai-api", providerName: "OpenAI API", providerKind: "api", modelId: "openai-api/gpt-7", autoSwitched: false }]);
    expect(gets()).toBe(before + 1);
    expect(names(await look())).toEqual(["openai-api/gpt-7"]);
    expect(gets()).toBe(before + 1);
    expect(companies.asks()).toHaveLength(0);
    expect((await call("GET", "/api/model-keys")).data.keys[0].chosen).toEqual(["gpt-6.3-astra"]);
    const { provider, modelId, fingerprint } = data.suggestions[0];
    await call("POST", "/api/models/suggestions/ignore", { provider, modelId, fingerprint });
    later(); expect(names(await look())).toEqual([]);
  });

  it("can be tried in the chat and used, each by its own press, and only as they were shown", async () => {
    await ready(); await look();
    listed("gpt-6.3-astra", "gpt-7", "gpt-8"); later();
    const [seven, eight] = (await look()).data.suggestions, decision = ({ provider, modelId, fingerprint }: any) => ({ provider, modelId, fingerprint });
    const settings = JSON.stringify((await call("GET", "/api/settings")).data);
    expect((await call("POST", "/api/models/suggestions/try", decision(seven), { "X-Solum-Request": "" })).status).toBe(403);
    expect((await call("POST", "/api/models/suggestions/try", { ...decision(seven), fingerprint: "0".repeat(16) })).status).toBe(409);
    expect((await call("POST", "/api/models/suggestions/try", decision(seven))).data).toEqual({ modelId: "openai-api/gpt-7" });
    expect(JSON.stringify((await call("GET", "/api/settings")).data)).toBe(settings);
    // Trying is no decision, so the card stays.
    expect(names(await look())).toEqual(["openai-api/gpt-7", "openai-api/gpt-8"]);
    expect((await call("POST", "/api/chat", { message: "Hello", modelId: "openai-api/gpt-7" })).data).toMatchObject({ modelUsed: "openai-api/gpt-7" });
    const used = await call("POST", "/api/models/suggestions/use", { ...decision(eight), from: "solum-local", to: "openai-api/gpt-8", places: ["default"] });
    expect(used.data.settings.models.defaultProvider).toBe("openai-api/gpt-8");
    expect((await call("GET", "/api/model-keys")).data.keys[0].chosen).toEqual(["gpt-6.3-astra", "gpt-7", "gpt-8"]);
  });

  it("keep the last list of a company that does not answer, and nobody is asked while only this computer may be used, in Incognito or with the notices off", async () => {
    await ready(); await look();
    listed("gpt-6.3-astra", "gpt-7"); later(); await look();
    companies.onList = refusing(500, {}); later();
    const { data } = await look();
    expect(data).toMatchObject({ unanswered: ["OpenAI API"], suggestions: [{ modelId: "openai-api/gpt-7" }] });
    const before = gets();
    updateSettings(ctx.db, { privacy: { homeLocalOnly: true } });
    expect(names(await look())).toEqual([]);
    updateSettings(ctx.db, { privacy: { homeLocalOnly: false }, models: { newModelNotices: false } });
    expect((await look()).data.enabled).toBe(false);
    updateSettings(ctx.db, { models: { newModelNotices: true } });
    expect((await call("PUT", "/api/incognito", { reads: false })).status).toBe(200);
    await look();
    expect(gets()).toBe(before);
  });

  it("are looked for once a day without the app", async () => {
    await ready();
    const day = 86_400_000, now = Date.now(), signal = new AbortController().signal;
    expect(await lookForModels(ctx, signal, new Date(now))).toBe(true);
    listed("gpt-6.3-astra", "gpt-7"); later();
    const before = gets();
    expect(await lookForModels(ctx, signal, new Date(now + day / 2))).toBe(false);
    expect(gets()).toBe(before);
    expect(await lookForModels(ctx, signal, new Date(now + day + 60_000))).toBe(true);
    expect(gets()).toBe(before + 1);
    expect((await call("GET", "/api/notices")).data.notices).toMatchObject([{ kind: "new_models", models: [{ provider: "openai-api", name: "gpt-7" }] }]);
  });
});
