import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { API_BILLING_TERMS, ApiKeys, getSettings, meaningConsent, updateSettings } from "@solum/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ModelCompanies, TEST_KEYS } from "../../core/dist/models/apiKeys.testServer.js";
import { createSolumContext, createSolumServer, type SolumContext } from "./app.js";

const SMALL = "text-embedding-3-small";
let dir: string, ctx: SolumContext, server: http.Server, companies: ModelCompanies;
let received: { model: string; texts: string[] }[] = [];
let carrying: string[] = [];

/** Two directions: things about a boat or a roof point one way, a launch note the other. */
const vectorOf = (text: string): number[] => (/boat|vessel|sail|roof|winter/i.test(text) ? [1, 0] : /launch|draft/i.test(text) ? [0, 1] : [0, 1]);
const countTokens = (text: string): number => Math.ceil(text.length / 4) + 1;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "solum-meaning-http-"));
  for (const [key, value] of [["HOME", dir], ["USERPROFILE", dir], ["PATH", dir], ["OLLAMA_HOST", "127.0.0.1:1"], ["SOLUM_CREDENTIALS", "file"]] as const) vi.stubEnv(key, value);
  companies = await new ModelCompanies().open();
  received = [];
  companies.onAsk = (res, got) => {
    const texts = Array.isArray(got.body?.input) ? got.body.input as string[] : [String(got.body?.input ?? "")];
    received.push({ model: got.body?.model, texts });
    const made = texts.map((text) => vectorOf(text)), tokens = texts.reduce((sum, text) => sum + countTokens(text), 0);
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ object: "list", data: made.map((embedding, index) => ({ object: "embedding", index, embedding })), usage: { prompt_tokens: tokens, total_tokens: tokens } }));
  };
  vi.stubGlobal("fetch", companies.fetch);
  ctx = await createSolumContext({ workspaceDir: join(dir, "workspace"), port: 0 });
  server = createSolumServer(ctx);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  await new ApiKeys(ctx.db).save("openai-api", TEST_KEYS["openai-api"], API_BILLING_TERMS);
});
afterEach(async () => {
  ctx.meaning.stop();
  await ctx.inboxServer.close();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  ctx.db.close();
  await companies.close();
  vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true, maxRetries: 10 });
});

async function call(method: string, route: string, body?: unknown) {
  const response = await fetch(`http://127.0.0.1:${(server.address() as { port: number }).port}${route}`, {
    method, headers: { "Content-Type": "application/json", "X-Solum-Request": "1", "X-Solum-Workspace": ctx.workspaceKey }, ...(body !== undefined && { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  return { status: response.status, data: text ? JSON.parse(text) : undefined };
}
const page = (path: string, text: string) => { const at = join(ctx.memoryHub.rootDir, path); mkdirSync(dirname(at), { recursive: true }); writeFileSync(at, text); };
const sentTexts = () => received.flatMap(({ texts }) => texts);
const waitFor = (check: () => Promise<boolean>) => vi.waitFor(async () => { expect(await check()).toBe(true); }, { timeout: 8000, interval: 50 });

describe("search by meaning with OpenAI's embeddings through the daemon", () => {
  it("waits for the agreement, then builds, answers searches, and deletes everything when switched off", async () => {
    page("02-ltm/sea.md", "# Sea\n\nA vessel under sail.\nThe verification code is 482913.\nPay the rent on Friday.");
    const roof = ctx.db.createRecord({ type: "note", title: "Roof", body: "Fix the roof before winter.", provenance: "user_direct" });
    const launch = ctx.db.createRecord({ type: "capture", title: "Editor", body: "A draft of the launch note.", provenance: "ocr", properties: { appName: "TextEdit" } });
    ctx.db.createRecord({ type: "capture", title: "1Password", body: "The launch password is hunter2.", provenance: "ocr", properties: { appName: "1Password" } });

    // Before anything is chosen: off, and no estimate that asks for a key.
    const first = await call("GET", "/api/memory/meaning");
    expect(first.status).toBe(200);
    expect(first.data).toMatchObject({ choice: "off", agreed: false, key: { saved: true, ready: true } });
    expect(first.data.estimate.model).toBe(SMALL);
    expect(first.data.estimate.tokens).toBeGreaterThan(0);
    expect(first.data.status).toMatchObject({ state: "off" });

    // Chosen, not agreed: nothing goes to OpenAI, even after some time and a search.
    expect((await call("PATCH", "/api/settings", { memory: { openaiEmbedding: SMALL } })).status).toBe(200);
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(companies.asks()).toHaveLength(0);
    const waiting = await call("GET", "/api/memory/meaning", undefined);
    expect(waiting.data).toMatchObject({ choice: "openai", agreed: false, status: { state: "not-agreed" } });
    expect(sentTexts()).toHaveLength(0);

    // Agreed to exactly this: pages and records, not captures. The estimate was shown before.
    const sources = ["pages", "records"], consent = meaningConsent(SMALL, sources);
    expect(waiting.data.consent).toBe(consent);
    expect((await call("PATCH", "/api/settings", { memory: { openaiEmbeddingSources: sources, openaiEmbeddingAgreed: consent } })).status).toBe(200);
    await waitFor(async () => (await call("GET", "/api/memory/meaning")).data.status.state === "ready");
    const done = await call("GET", "/api/memory/meaning");
    expect(done.data).toMatchObject({ agreed: true, choice: "openai", status: { state: "ready", searchModel: `openai/${SMALL}` } });
    // What went out: the page without the excluded line, the record, and never the captures (not chosen).
    const sent = sentTexts();
    expect(sent.some((text) => text.includes("vessel under sail"))).toBe(true);
    expect(sent.some((text) => text.includes("Fix the roof"))).toBe(true);
    expect(sent.some((text) => text.includes("482913"))).toBe(false);
    expect(sent.some((text) => text.includes("launch note"))).toBe(false);
    expect(sent.some((text) => text.includes("hunter2"))).toBe(false);
    // Listed under what leaves the computer and counted against the budget.
    const log = await call("GET", "/api/sent?usedFor=meaning_index");
    expect(log.data.entries.length).toBeGreaterThan(0);
    expect(log.data.entries[0]).toMatchObject({ usedFor: "meaning_index", place: { at: "provider", name: "OpenAI API" }, status: "ok" });
    expect(done.data.status.tokens).toBeGreaterThan(0);
    expect(done.data.budget.spentUsd).toBeGreaterThan(0);

    // A page found by meaning although it has none of the search's words.
    const found = await call("GET", "/api/memory/search?q=" + encodeURIComponent("boat"));
    expect(found.status).toBe(200);
    expect(found.data.hits.some((hit: { path: string; scores?: { vector?: number } }) => hit.path === "02-ltm/sea.md")).toBe(true);
    expect(found.data.hits.find((hit: { path: string }) => hit.path === "02-ltm/sea.md").scores.vector).toBeGreaterThan(0);

    // The record found by meaning in the local search, next to the words that found nothing.
    const records = await call("POST", "/api/search", { query: "boat", save: false });
    expect(records.status).toBe(200);
    expect(records.data.hits.map((hit: { recordId: string }) => hit.recordId)).toContain(roof.id);
    expect(records.data.hits.find((hit: { recordId: string }) => hit.recordId === roof.id).excerpt).toContain("Fix the roof");
    const session = await call("POST", "/api/search/session", { workspaceKey: ctx.workspaceKey, query: "boat", includeMemory: true });
    expect(session.status).toBe(200);
    expect(session.data.records.map((hit: { recordId: string }) => hit.recordId)).toContain(roof.id);

    // Captures chosen now: they go out, except those of an excluded app, and one can be found by meaning.
    const withCaptures = ["pages", "records", "captures"], nextConsent = meaningConsent(SMALL, withCaptures);
    expect((await call("PATCH", "/api/settings", { memory: { openaiEmbeddingSources: withCaptures, openaiEmbeddingAgreed: nextConsent } })).status).toBe(200);
    received = [];
    await waitFor(async () => sentTexts().some((text) => text.includes("launch note")) && (ctx.db.sqlite.prepare("SELECT COUNT(*) AS n FROM meaning_items WHERE source = 'captures'").get()!.n as number) > 0);
    expect(sentTexts().some((text) => text.includes("launch note"))).toBe(true);
    expect(sentTexts().some((text) => text.includes("hunter2"))).toBe(false);
    const captures = await call("POST", "/api/search", { query: "launch", type: "capture", save: false });
    expect(captures.data.hits.map((hit: { recordId: string }) => hit.recordId)).toContain(launch.id);

    // Switched off: the vectors are deleted.
    expect((await call("PATCH", "/api/settings", { memory: { openaiEmbedding: "", openaiEmbeddingAgreed: "", openaiEmbeddingSources: ["pages", "records"] } })).status).toBe(200);
    expect((await call("GET", "/api/memory/meaning")).data).toMatchObject({ choice: "off", status: { state: "off" } });
    expect(ctx.db.sqlite.prepare("SELECT COUNT(*) AS n FROM meaning_embeddings").get()!.n).toBe(0);
    expect(ctx.db.sqlite.prepare("SELECT COUNT(*) AS n FROM meaning_items").get()!.n).toBe(0);
    // The setting is stored as it was saved.
    expect(getSettings(ctx.db).memory).toMatchObject({ openaiEmbedding: "", openaiEmbeddingSources: ["pages", "records"] });
  });

  it("goes by words and says so in one line when the key is refused, and sends nothing in incognito", async () => {
    page("02-ltm/sea.md", "# Sea\n\nA vessel under sail.");
    updateSettings(ctx.db, { memory: { openaiEmbedding: SMALL, openaiEmbeddingSources: ["pages"], openaiEmbeddingAgreed: meaningConsent(SMALL, ["pages"]) } });
    await ctx.meaning.run();
    expect(ctx.meaning.status()).toMatchObject({ state: "ready" });

    // The key is refused now. Words answer, and the status names why.
    companies.onAsk = (res) => { res.writeHead(401, { "Content-Type": "application/json" }); res.end(JSON.stringify({ error: { message: "Incorrect API key provided." } })); };
    const search = await call("GET", "/api/memory/search?q=" + encodeURIComponent("vessel"));
    expect(search.status).toBe(200);
    expect(search.data.hits.length).toBeGreaterThan(0);
    // The search answers by words and says so in one word for a line under it.
    expect(search.data.meaningProblem).toBe("key-failed");
    const records = await call("POST", "/api/search", { query: "vessel", save: false });
    expect(records.data.meaningProblem).toBe("key-failed");
    const after = await call("GET", "/api/memory/meaning");
    expect(after.data.status).toMatchObject({ problemCode: "key-failed" });
    expect(after.data.status.problem).toContain("not accepted");

    // Incognito: a search asks nothing.
    const written = [...received];
    ctx.db.setSetting("incognito.session", { id: "i1", since: new Date().toISOString(), reads: true });
    const hidden = await call("GET", "/api/memory/search?q=" + encodeURIComponent("vessel"));
    expect(hidden.status).toBe(200);
    expect(received).toEqual(written);
  });
});
