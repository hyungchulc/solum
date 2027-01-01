import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createBackup } from "../backup/backup.js";
import { OneDb } from "../db/oneDb.js";
import { updateSettings } from "../settings/settings.js";
import type { Effort } from "../types.js";
import { API_KEYS_FOLDER, ApiKeys, clearRestoredApiKeys } from "./apiKeys.js";
import { ANSWERS, ModelCompanies, OFFICIAL, refusing, streamed, TEST_KEYS, TEST_MODELS, type TestVendor } from "./apiKeys.testServer.js";
import { API_BILLING_TERMS, apiChoice, vendorOf } from "./apiVendors.js";
import { Harness } from "./harness.js";
import { canAsk, MODEL_IMAGE_LIMITS, ModelError, placeOf, type ModelImage } from "./providers.js";
import { answerChat, type ChatRequest } from "./routing.js";
import { SentLog } from "./sentLog.js";
import { UsageLog } from "./usage.js";

const VENDORS = Object.keys(OFFICIAL) as TestVendor[];
let dir: string, db: OneDb, companies: ModelCompanies, keys: ApiKeys;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "solum-api-"));
  db = new OneDb({ workspaceDir: join(dir, "workspace") });
  companies = await new ModelCompanies().open();
  vi.stubGlobal("fetch", companies.fetch);
  // No program of this computer is found.
  vi.stubEnv("PATH", dir);
  keys = new ApiKeys(db);
});
afterEach(async () => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  await companies.close();
  db.close();
  rmSync(dir, { recursive: true, force: true, maxRetries: 10 });
});

const idOf = (vendor: TestVendor) => `${vendor}/${TEST_MODELS[vendor]}`;
async function ready(vendor: TestVendor) {
  await keys.save(vendor, TEST_KEYS[vendor], API_BILLING_TERMS);
  await keys.check(vendor);
  keys.choose(vendor, [TEST_MODELS[vendor]]);
  return idOf(vendor);
}
const chat = (request: Partial<ChatRequest> = {}, options = {}) => answerChat(db, {
  message: "What is new?", modelId: "auto", contextSnippets: ["A note."], recordStats: { total: 0, tasks: 0, projects: 0, events: 0 }, ...request,
}, options);
const failure = async (run: Promise<unknown>) => { const error = await run.then(() => undefined, (caught: unknown) => caught); expect(error).toBeInstanceOf(ModelError); return error as ModelError; };
const filesIn = (folder: string): string[] => readdirSync(folder, { withFileTypes: true }).flatMap((entry) => entry.isDirectory() ? filesIn(join(folder, entry.name)) : entry.isFile() ? [join(folder, entry.name)] : []);

describe("a key of the user's own", () => {
  it.each(VENDORS)("lists the models of %s, asks one of them and counts what the company reports", async (vendor) => {
    const id = await ready(vendor);
    expect(companies.got.map(({ method }) => method)).toEqual(["GET"]);
    const reply = await chat({ modelId: id, effort: "high" });
    expect(reply).toMatchObject({ reply: "Hello there", modelUsed: id, usage: { inputTokens: 12, cachedInputTokens: 4, outputTokens: 5 } });
    expect(reply.usage?.costUsd).toBe(vendor === "xai-api" ? 0.025 : undefined);
    expect(new UsageLog(db).list(1)[0]).toMatchObject({ model: id, status: "ok", usageSource: "measured", inputTokens: 12, outputTokens: 5 });
    expect(new SentLog(db).list().entries[0]).toMatchObject({ name: id, place: { at: "provider" }, status: "ok" });
    const [ask] = companies.asks(), said = JSON.stringify(ask!.body);
    expect(companies.asks()).toHaveLength(1);
    expect(said).toContain("What is new?"); expect(said).toContain("A note."); expect(said).toContain('"high"');
    // Never in an address, where it would be written down on the way.
    expect(ask!.path + said).not.toContain(TEST_KEYS[vendor]);
    expect(JSON.stringify(ask!.headers)).toContain(TEST_KEYS[vendor]);
  });

  it("sends each company what its documentation names, and has nothing kept there", async () => {
    for (const vendor of VENDORS) await chat({ modelId: await ready(vendor), effort: "low" });
    const [openai, anthropic, xai, gemini] = companies.asks();
    expect(openai).toMatchObject({ path: "/v1/responses", headers: { authorization: `Bearer ${TEST_KEYS["openai-api"]}` }, body: { model: "gpt-6.3-astra", stream: true, store: false, reasoning: { effort: "low" }, input: [{ role: "system" }, { role: "user" }] } });
    expect(anthropic).toMatchObject({ path: "/v1/messages", headers: { "x-api-key": TEST_KEYS["anthropic-api"], "anthropic-version": "2026-10-21" }, body: { model: "claude-opus-5-6", stream: true, max_tokens: 32_000, output_config: { effort: "low" }, messages: [{ role: "user" }] } });
    expect(xai).toMatchObject({ path: "/v1/responses", body: { model: "grok-4.7", store: false } });
    expect(gemini).toMatchObject({ path: "/v1beta/models/gemini-3.8-flash:streamGenerateContent?alt=sse", headers: { "x-goog-api-key": TEST_KEYS["gemini-api"] }, body: { store: false, generationConfig: { thinkingConfig: { thinkingLevel: "low" } }, contents: [{ role: "user" }] } });
  });

  it("offers only what the company lists and what writes text, with the levels that are documented", async () => {
    const lists: Record<string, [string, Effort[] | undefined][]> = {};
    for (const vendor of VENDORS) { await keys.save(vendor, TEST_KEYS[vendor], API_BILLING_TERMS); lists[vendor] = (await keys.check(vendor)).map(({ id, efforts }) => [id, efforts]); }
    expect(lists).toEqual({
      "openai-api": [["gpt-6.3-astra", ["low", "medium", "high"]], ["gpt-4o", undefined]],
      "anthropic-api": [["claude-opus-5-6", ["low", "medium", "high", "xhigh"]]],
      "xai-api": [["grok-4.7", ["low", "medium", "high", "xhigh"]]],
      "gemini-api": [["gemini-3.8-flash", ["low", "medium", "high"]], ["gemini-2.5-pro", undefined]],
    });
    // A level goes nowhere when the company has not named it for this model.
    keys.choose("openai-api", ["gpt-4o"]);
    await chat({ modelId: "openai-api/gpt-4o", effort: "high" });
    expect(companies.asks()[0]!.body).not.toHaveProperty("reasoning");
  });

  it("reads every page of a list", async () => {
    await keys.save("gemini-api", TEST_KEYS["gemini-api"], API_BILLING_TERMS);
    const page = (name: string) => ({ name: `models/${name}`, supportedGenerationMethods: ["generateContent"] });
    companies.onList = (res, { path }) => void res.end(JSON.stringify(path.includes("pageToken=two") ? { models: [page("b")] } : { models: [page("a")], nextPageToken: "two" }));
    expect((await keys.check("gemini-api")).map(({ id }) => id)).toEqual(["a", "b"]);
  });

  it("is refused without a yes to the bill, at another company, and when it is no key", async () => {
    const save = (vendor: TestVendor, key: string, agreed = API_BILLING_TERMS) => () => keys.save(vendor, key, agreed);
    await expect(save("openai-api", TEST_KEYS["openai-api"], "")).rejects.toThrow("Agree first");
    await expect(save("openai-api", TEST_KEYS["openai-api"], "2020-01-01")).rejects.toThrow("Agree first");
    await expect(save("openai-api", TEST_KEYS["anthropic-api"])).rejects.toThrow("This looks like a key for Anthropic API, so OpenAI API does not get it.");
    await expect(save("anthropic-api", TEST_KEYS["openai-api"])).rejects.toThrow("This looks like a key for OpenAI API");
    await expect(save("anthropic-api", "sk-ant-oat01-SignInOfTheProgram0")).rejects.toThrow("sign-in of a program");
    for (const text of ["", "short", "two words that are long enough", "with\r\nX-Header: more-than-a-key"]) await expect(save("xai-api", text)).rejects.toThrow("This is not an API key");
    expect(keys.list().some(({ hasKey }) => hasKey)).toBe(false);
    expect(companies.got).toHaveLength(0);
  });

  it("is used for nothing until its models are checked and chosen, or when the words about the bill have changed", async () => {
    await keys.save("openai-api", TEST_KEYS["openai-api"], API_BILLING_TERMS);
    expect(keys.models()).toEqual([]);
    expect(() => keys.choose("openai-api", ["gpt-6.3-astra"])).toThrow("Stale choice");
    await keys.check("openai-api");
    expect(keys.models()).toEqual([]);
    expect((await failure(chat({ modelId: "openai-api/gpt-6.3-astra" }))).unsent).toBe(true);
    keys.choose("openai-api", ["gpt-6.3-astra"]);
    expect(keys.models()).toMatchObject([{ id: "openai-api/gpt-6.3-astra", kind: "api", available: true }]);
    db.sqlite.exec("UPDATE model_api_keys SET agreed = '2020-01-01'");
    expect([keys.models(), keys.list()[0]]).toMatchObject([[], { hasKey: true, ready: false }]);
    expect((await failure(chat({ modelId: "openai-api/gpt-6.3-astra" }))).message).toContain("has changed");
    expect(companies.asks()).toHaveLength(0);
  });

  it("takes its list and its choices with it when it is replaced or removed", async () => {
    const id = await ready("openai-api"), [before] = readdirSync(join(db.workspaceDir, API_KEYS_FOLDER));
    await keys.save("openai-api", "sk-proj-Another0Key1Of2The3User", API_BILLING_TERMS);
    expect(keys.list()[0]).toMatchObject({ ready: true, models: [], chosen: [] });
    expect(readdirSync(join(db.workspaceDir, API_KEYS_FOLDER))).not.toContain(before);
    await failure(chat({ modelId: id }));
    expect(await keys.remove("openai-api")).toBe(true);
    expect(readdirSync(join(db.workspaceDir, API_KEYS_FOLDER))).toEqual([]);
    expect((await failure(chat({ modelId: id }))).message).toContain("There is no key for OpenAI API");
    expect(await keys.remove("openai-api")).toBe(false);
    expect(companies.asks()).toHaveLength(0);
  });

  it("writes no list of an older key over a newer one", async () => {
    await keys.save("openai-api", TEST_KEYS["openai-api"], API_BILLING_TERMS);
    const arrived = new Promise<void>((resolve) => { companies.onList = () => resolve(); });
    const checking = failure(keys.check("openai-api"));
    await arrived;
    await keys.save("openai-api", "sk-proj-Another0Key1Of2The3User", API_BILLING_TERMS);
    expect((await checking).message).toContain("was changed or removed");
    expect(keys.list()[0]).toMatchObject({ models: [] });
  });

  it("keeps a chosen model that is gone from the list as one that cannot be asked", async () => {
    const id = await ready("openai-api");
    companies.onList = refusing(200, { data: [{ id: "gpt-4o" }] });
    await keys.check("openai-api");
    expect(keys.models()).toMatchObject([{ id, available: false }]);
    await failure(chat({ modelId: id }));
    expect(companies.asks()).toHaveLength(0);
  });
});

describe("what can go wrong", () => {
  it.each(VENDORS)("says that %s does not take the key, without the words that repeat it", async (vendor) => {
    const id = await ready(vendor), key = TEST_KEYS[vendor];
    companies.onAsk = refusing(vendor === "gemini-api" || vendor === "xai-api" ? 400 : 401, vendor === "xai-api" ? { code: "invalid", error: `Incorrect API key provided: ${key}.` }
      : { error: { message: vendor === "gemini-api" ? "API key not valid. Please pass a valid API key." : `Incorrect API key provided: ${key}.` } });
    const error = await failure(chat({ modelId: id }));
    expect(error.message).toContain("does not accept your key"); expect(error.message).not.toContain(key);
    expect(new UsageLog(db).list(1)[0]).toMatchObject({ status: "error" });
    companies.onList = companies.onAsk;
    expect((await failure(keys.check(vendor))).message).toContain("does not accept your key");
  });

  it("takes the key out of any other words of a company", async () => {
    const id = await ready("openai-api");
    companies.onAsk = refusing(400, { error: { message: `Odd request with ${TEST_KEYS["openai-api"]} in it.` } });
    expect((await failure(chat({ modelId: id }))).message).toBe("OpenAI API: Odd request with […] in it.");
  });

  it.each(VENDORS)("says when the limit of %s resets, only as far as it says so itself", async (vendor) => {
    const id = await ready(vendor), named = vendor === "gemini-api" ? { details: [{ "@type": "type.googleapis.com/google.rpc.RetryInfo", retryDelay: "90s" }], status: "RESOURCE_EXHAUSTED" } : { type: "rate_limit_error" };
    companies.onAsk = refusing(429, { error: { message: "Slow down.", ...named } }, vendor === "gemini-api" ? {} : { "retry-after": "90" });
    const error = await failure(chat({ modelId: id }));
    expect(error.kind).toBe("limit");
    expect(Date.parse(new UsageLog(db).lastOutcome(id)!.limit!.resetsAt!) - Date.now()).toBeGreaterThan(80_000);
    companies.onAsk = refusing(429, { error: { message: "Slow down." } });
    expect((await failure(chat({ modelId: id }))).message).toContain("Its limit is used up.");
    expect(new UsageLog(db).lastOutcome(id)).toMatchObject({ status: "limit", limit: {} });
    // Nothing was asked a second time by itself.
    expect(companies.asks()).toHaveLength(2);
  });

  it("tells a used-up credit from a limit that waiting ends", async () => {
    const id = await ready("openai-api");
    companies.onAsk = refusing(429, { error: { message: "You have no credit.", type: "insufficient_quota", code: "credit_balance_exhausted" } }, { "retry-after": "5" });
    const error = await failure(chat({ modelId: id }));
    expect([error.kind, error.message]).toEqual(["limit", "OpenAI API says that the credit or the spending limit of your account there is used up."]);
  });

  it("names a model that the key has no access to, and a fault of the company", async () => {
    const id = await ready("anthropic-api");
    companies.onAsk = refusing(404, { type: "error", error: { type: "not_found_error", message: "model" } });
    expect((await failure(chat({ modelId: id }))).message).toContain("has no model “claude-opus-5-6” for your key");
    companies.onAsk = (res) => { streamed(res, [ANSWERS["anthropic-api"][0]!, { type: "error", error: { type: "overloaded_error", message: "Overloaded" } }]); res.end(); };
    expect((await failure(chat({ modelId: id }))).message).toContain("has a fault or too much to do");
  });

  it("is offline and unsent only when nobody took the connection", async () => {
    const id = await ready("openai-api");
    await companies.close();
    const error = await failure(chat({ modelId: id }));
    expect([error.kind, error.unsent, error.uncertain]).toEqual(["offline", true, undefined]);
    companies = await new ModelCompanies().open();
  });

  it.each(VENDORS)("treats an answer of %s that breaks off as uncertain, and gives the message to nobody else", async (vendor) => {
    const id = await ready(vendor), other = await ready(vendor === "openai-api" ? "xai-api" : "openai-api");
    updateSettings(db, { models: { providerPriority: [id, other] } });
    // First before a word came, then in the middle, then with an end of the connection that looks in order.
    for (const cut of [(res) => res.destroy(), (res) => { streamed(res, ANSWERS[vendor].slice(0, 2)); setTimeout(() => res.destroy(), 20); }, (res) => { streamed(res, ANSWERS[vendor].slice(0, 2)); res.end(); }] as NonNullable<ModelCompanies["onAsk"]>[]) {
      companies.got.length = 0;
      companies.onAsk = cut;
      const error = await failure(chat());
      expect(error.message).toContain("broke off after the request had gone out");
      expect([error.kind, error.uncertain, error.unsent]).toEqual(["failed", true, undefined]);
      expect(companies.asks().map((ask) => ask.vendor)).toEqual([vendor]);
      expect(new SentLog(db).list().entries[0]!.status).toBe("error");
      expect(new UsageLog(db).list(1)[0]).toMatchObject({ usageSource: "unknown" });
    }
  });

  it.each(VENDORS)("ends a request to %s in the middle when the user stops it", async (vendor) => {
    const id = await ready(vendor), stop = new AbortController();
    const gone = new Promise<void>((resolve) => { companies.onAsk = (res) => { res.on("close", resolve); streamed(res, ANSWERS[vendor].slice(0, 2)); setTimeout(() => stop.abort(), 20); }; });
    const error = await failure(chat({ modelId: id }, { signal: stop.signal }));
    expect([error.kind, error.unsent]).toEqual(["stopped", undefined]);
    await gone;
  });

  it("gives up after the time that it has", async () => {
    const id = await ready("openai-api");
    companies.onAsk = () => {};
    expect((await failure(chat({ modelId: id }, { timeoutMs: 1000 }))).message).toBe("OpenAI API did not answer within 1 seconds.");
  });

  it("stops what runs when its key is removed", async () => {
    const id = await ready("anthropic-api");
    const gone = new Promise<void>((resolve) => { companies.onAsk = (res) => { res.on("close", resolve); streamed(res, ANSWERS["anthropic-api"].slice(0, 2)); setTimeout(() => new ApiKeys(db).remove("anthropic-api"), 20); }; });
    const error = await failure(chat({ modelId: id }));
    expect([error.kind, error.message]).toEqual(["stopped", "The key for Anthropic API was changed or removed, so this was stopped. What went out before may still be billed there."]);
    await gone;
  });

  it("keeps nothing of an answer that was declined or cut off, but counts what it used", async () => {
    const id = await ready("anthropic-api");
    const ending = (reason: string) => { companies.onAsk = (res) => { streamed(res, [...ANSWERS["anthropic-api"].slice(0, 4), { type: "message_delta", delta: { stop_reason: reason }, usage: { output_tokens: 3 } }]); res.end(); }; };
    ending("refusal");
    expect((await failure(chat({ modelId: id }))).message).toContain("declined");
    ending("max_tokens");
    expect((await failure(chat({ modelId: id }))).message).toContain("greatest length");
    expect(new UsageLog(db).list(1)[0]).toMatchObject({ status: "error", usageSource: "measured", inputTokens: 12, outputTokens: 3 });
  });
});

describe("Auto and the rules for what leaves this computer", () => {
  it("asks a model with a key only when the user has put it in the list, and then goes by the limits", async () => {
    const id = await ready("openai-api");
    await failure(chat());
    expect(companies.asks()).toHaveLength(0);
    updateSettings(db, { models: { providerPriority: [id] } });
    expect((await chat()).modelUsed).toBe(id);
    updateSettings(db, { models: { tokenLimits: { [id]: 10 } } });
    expect((await failure(chat())).message).toContain("Your limit for Auto of 10 tokens a month");
    expect(companies.asks()).toHaveLength(1);
  });

  it("counts a cost that the company reports against the budget", async () => {
    const id = await ready("xai-api");
    updateSettings(db, { models: { providerPriority: [id], monthlyBudgetUsd: 0.02 } });
    await chat();
    expect((await failure(chat())).message).toContain("This month's budget of $0.02 is used up.");
  });

  it("sends nothing while only models on this computer may answer", async () => {
    const id = await ready("gemini-api");
    updateSettings(db, { models: { providerPriority: [id] } });
    await failure(chat({ modelId: id, onDevice: true }));
    await failure(chat({ onDevice: true }));
    updateSettings(db, { privacy: { privateMode: true, privateLocalOnly: true } } as never);
    expect((await failure(chat({ modelId: id }))).message).toContain("Private mode");
    expect(companies.asks()).toHaveLength(0);
  });

  it("is one of a company to the rest of Solum", async () => {
    expect([canAsk("openai-api/gpt-4o"), canAsk("openai-api"), canAsk("openai-api/../x")]).toEqual([true, false, false]);
    expect(await placeOf("gemini-api/gemini-3.8-flash")).toEqual({ at: "provider", name: "Gemini API" });
    expect(apiChoice("other-api/x")).toBeUndefined();
  });
});

describe("pictures for a model whose company's list says it takes them (#520)", () => {
  const pictureBytes = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from("PICTURE-OF-THE-MARKED-PART")]);
  const picture: ModelImage = { mimeType: "image/jpeg", dataBase64: pictureBytes.toString("base64") };
  const pictureRefused = async (modelId: string, images: readonly ModelImage[] = [picture]) => {
    const before = companies.asks().length;
    const error = await failure(chat({ modelId, images }));
    expect([error.message, error.unsent]).toEqual(["The picture of the marked part cannot be used.", true]);
    expect(companies.asks(), modelId).toHaveLength(before);
  };

  it("records image support only from what the company's own list says, never from a name", async () => {
    for (const vendor of VENDORS) { await keys.save(vendor, TEST_KEYS[vendor], API_BILLING_TERMS); await keys.check(vendor); }
    const support = Object.fromEntries(keys.list().map(({ vendor, models }) => [vendor, models.map(({ id, seesPictures }) => [id, seesPictures === true])]));
    expect(support).toEqual({
      "openai-api": [["gpt-6.3-astra", false], ["gpt-4o", false]],
      "anthropic-api": [["claude-opus-5-6", true]],
      "xai-api": [["grok-4.7", true]],
      "gemini-api": [["gemini-3.8-flash", false], ["gemini-2.5-pro", false]],
    });
  });

  it("gives the picture to Anthropic as an image block before the text of the question", async () => {
    const id = await ready("anthropic-api");
    // The phrase went to the user and was remembered in Settings, or was answered for this message.
    updateSettings(db, { privacy: { pictureOutside: "always" } });
    const reply = await chat({ modelId: id, images: [picture] });
    expect(reply.reply).toBe("Hello there");
    const [ask] = companies.asks();
    expect(ask!.body.messages).toEqual([{ role: "user", content: [
      { type: "image", source: { type: "base64", media_type: "image/jpeg", data: picture.dataBase64 } },
      { type: "text", text: expect.stringContaining("What is new?") },
    ] }]);
    expect(JSON.stringify(ask!.body)).not.toContain(pictureBytes.toString("utf8"));
  });

  it("gives the picture to xAI as an input_image data URL beside the text input, with the system message first", async () => {
    const id = await ready("xai-api");
    updateSettings(db, { privacy: { pictureOutside: "always" } });
    const reply = await chat({ modelId: id, images: [picture] });
    expect(reply.reply).toBe("Hello there");
    const [ask] = companies.asks();
    expect(ask!.body.input[0]).toMatchObject({ role: "system" });
    expect(ask!.body.input[1].content).toEqual([
      { type: "input_image", image_url: `data:image/jpeg;base64,${picture.dataBase64}` },
      { type: "input_text", text: expect.stringContaining("What is new?") },
    ]);
  });

  it("refuses the picture for OpenAI and Gemini, whose lists do not say that a model takes images, before anything is sent", async () => {
    await pictureRefused(await ready("openai-api"));
    await pictureRefused(await ready("gemini-api"));
  });

  it("refuses the picture unless the list literally says the model takes images", async () => {
    const anthropic = await ready("anthropic-api");
    companies.onList = refusing(200, { data: [{ type: "model", id: "claude-opus-5-6", display_name: "Claude Opus 5.6", capabilities: { effort: { low: { supported: true } }, image_input: { supported: false } } }], has_more: false });
    expect((await keys.check("anthropic-api"))[0]).not.toHaveProperty("seesPictures");
    await pictureRefused(anthropic);
    companies.onList = refusing(200, { models: [{ id: "grok-4.7", input_modalities: ["text"], output_modalities: ["text"] }] });
    const xai = await ready("xai-api");
    expect(keys.list().find(({ vendor }) => vendor === "xai-api")!.models[0]).not.toHaveProperty("seesPictures");
    await pictureRefused(xai);
  });

  it("sends the picture to a company's model only by the user's choice, and never in private mode", async () => {
    const anthropic = await ready("anthropic-api");
    // Nothing chosen yet: the daemon would ask first, and no request goes out before an answer.
    await pictureRefused(anthropic);
    // Not allowed and text only give the picture to no model.
    for (const pictureOutside of ["never", "text_only"] as const) {
      updateSettings(db, { privacy: { pictureOutside } });
      await pictureRefused(anthropic);
    }
    // Private mode stays stronger than Always: only the text goes.
    updateSettings(db, { privacy: { pictureOutside: "always", privateMode: true } });
    await pictureRefused(anthropic);
    // Always and this time only send it; the next request is the user's to decide again.
    updateSettings(db, { privacy: { pictureOutside: "always", privateMode: false } });
    const sent = await chat({ modelId: anthropic, images: [picture] });
    expect(sent.reply).toBe("Hello there");
    expect(companies.asks().at(-1)!.body.messages[0].content[0]).toMatchObject({ type: "image", source: { data: picture.dataBase64 } });
    await chat({ modelId: anthropic, images: [picture], pictureOnce: true });
    expect(companies.asks().at(-1)!.body.messages[0].content[0]).toMatchObject({ type: "image" });
    // A model whose list does not say it takes images is refused even with Always.
    const openai = await ready("openai-api");
    updateSettings(db, { privacy: { pictureOutside: "always" } });
    await pictureRefused(openai);
  });

  it("refuses a picture that is not a JPEG or is over the bound before anything is sent", async () => {
    const id = await ready("anthropic-api");
    const notJpeg: ModelImage = { mimeType: "image/jpeg", dataBase64: Buffer.from("<svg/>").toString("base64") };
    const tooBig: ModelImage = { mimeType: "image/jpeg", dataBase64: Buffer.concat([Buffer.from([0xff, 0xd8]), Buffer.alloc(MODEL_IMAGE_LIMITS.bytes)]).toString("base64") };
    await pictureRefused(id, [notJpeg]);
    await pictureRefused(id, [tooBig]);
    await pictureRefused(id, [picture, picture]);
  });
});

describe("where the key is", () => {
  it("is in its own file of this account and nowhere else, also not in a backup", async () => {
    vi.spyOn(console, "error"); vi.spyOn(console, "log");
    for (const vendor of VENDORS) {
      const id = await ready(vendor);
      companies.onAsk = refusing(400, { error: { message: `Odd: ${TEST_KEYS[vendor]}` } });
      updateSettings(db, { privacy: { keepSentText: true } } as never);
      await failure(chat({ modelId: id }));
      companies.onAsk = undefined;
      await chat({ modelId: id });
    }
    db.sqlite.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    await createBackup(db, join(dir, "backups"));
    const has = filesIn(dir).filter((path) => Object.values(TEST_KEYS).some((key) => readFileSync(path).includes(key)));
    expect(has).toHaveLength(4);
    for (const path of has) { expect(path).toContain(join("workspace", API_KEYS_FOLDER)); if (process.platform !== "win32") expect(statSync(path).mode & 0o077).toBe(0); }
    expect(JSON.stringify([keys.list(), keys.models(), vi.mocked(console.error).mock.calls, vi.mocked(console.log).mock.calls])).not.toMatch(/sk-|xai-Grok|AIza/);
  });

  it("does not come back with a restore, and neither does the yes", async () => {
    await ready("openai-api");
    clearRestoredApiKeys(db.sqlite);
    expect(keys.list().some(({ hasKey }) => hasKey)).toBe(false);
    // The key itself goes at the next start, once it is too old to be one that is just being saved.
    const folder = join(db.workspaceDir, API_KEYS_FOLDER), [file] = readdirSync(folder), old = new Date(Date.now() - 2 * 3_600_000);
    await keys.tidy();
    expect(readdirSync(folder)).toEqual([file]);
    utimesSync(join(folder, file!), old, old);
    await keys.tidy();
    expect(readdirSync(folder)).toEqual([]);
  });
});

describe("more than one key of a company", () => {
  const WORK_KEY = "sk-proj-Openai0Work1Key2Value3", MODEL = TEST_MODELS["openai-api"], FIRST = idOf("openai-api");
  async function work() {
    const slot = await keys.add("openai-api", "  Work\n", WORK_KEY, API_BILLING_TERMS);
    await keys.check(slot);
    keys.choose(slot, [MODEL]);
    return { slot, id: `${slot}/${MODEL}` };
  }
  const usedKeys = () => companies.asks().map(({ headers }) => headers.authorization);

  it("leaves the first one as it was, and asks, counts and limits each by its own", async () => {
    await ready("openai-api");
    const before = keys.models(), { slot, id } = await work();
    expect(slot).toMatch(/^openai-api@[0-9a-f]{8}$/);
    expect(keys.models()[0]).toEqual(before[0]);
    expect(keys.models().map((model) => [model.id, model.name])).toEqual([[FIRST, `${MODEL} (OpenAI API)`], [id, `${MODEL} (OpenAI API, Work)`]]);
    expect((await chat({ modelId: FIRST })).modelUsed).toBe(FIRST);
    expect((await chat({ modelId: id })).modelUsed).toBe(id);
    expect(usedKeys()).toEqual([`Bearer ${TEST_KEYS["openai-api"]}`, `Bearer ${WORK_KEY}`]);
    expect(new UsageLog(db).list().map(({ model }) => model).sort()).toEqual([FIRST, id].sort());
    expect(new SentLog(db).list().entries.map(({ name }) => name).sort()).toEqual([FIRST, id].sort());
    expect([canAsk(id), await placeOf(id)]).toEqual([true, { at: "provider", name: "OpenAI API" }]);
    // A limit of one says nothing about the other. Auto goes on to it only because it is in the list.
    updateSettings(db, { models: { providerPriority: [FIRST, id], tokenLimits: { [FIRST]: 1 } } });
    expect((await chat()).modelUsed).toBe(id);
    updateSettings(db, { models: { providerPriority: [FIRST] } });
    expect((await failure(chat())).message).toContain("Your limit for Auto of 1 tokens");
    expect(companies.asks()).toHaveLength(3);
  });

  it("follows the rules that were written for the model, whichever key asks", async () => {
    const { id } = await work();
    new Harness(db).save(FIRST, "Answer in one line.");
    expect(new Harness(db).compose(id).prompt).toContain("Answer in one line.");
  });

  it("is replaced, stopped and removed alone", async () => {
    await ready("openai-api");
    const { slot, id } = await work();
    let first!: Promise<unknown>;
    const arrived = new Promise<void>((resolve) => { companies.onAsk = (res) => { streamed(res, ANSWERS["openai-api"].slice(0, 2)); resolve(); }; });
    first = failure(chat({ modelId: id }));
    await arrived;
    await keys.remove("openai-api");
    companies.onAsk = undefined;
    // The one that runs with the other key goes on until that one is changed.
    await keys.save(slot, "sk-proj-Openai0Next1Key2Value3", API_BILLING_TERMS);
    expect((await first as ModelError).message).toContain("OpenAI API (Work)");
    expect(keys.list().slice(0, 2)).toMatchObject([{ slot: "openai-api", hasKey: false }, { slot, name: "Work", hasKey: true, chosen: [] }]);
    await keys.remove(slot);
    expect(keys.list().map((info) => info.slot)).toEqual(VENDORS);
    await expect(() => keys.save(slot, WORK_KEY, API_BILLING_TERMS)).rejects.toThrow("Stale choice");
    expect(await failure(chat({ modelId: id }))).toMatchObject({ message: expect.stringContaining("There is no key for OpenAI API") });
  });

  it("needs a name of its own, its own yes, and is not the same key again", async () => {
    await ready("openai-api");
    await work();
    for (const [name, key, agreed, why] of [[" ", "sk-proj-Third0Key1Value2Long3", API_BILLING_TERMS, "at most 40 characters"], ["work", "sk-proj-Third0Key1Value2Long3", API_BILLING_TERMS, "has this name already"],
      ["Mine", WORK_KEY, API_BILLING_TERMS, "already, as OpenAI API (Work)"], ["Mine", TEST_KEYS["openai-api"], API_BILLING_TERMS, "already, as OpenAI API."], ["Mine", "sk-proj-Third0Key1Value2Long3", "yes", "Agree first"]] as const) {
      await expect(() => keys.add("openai-api", name, key, agreed)).rejects.toThrow(why);
    }
    expect(keys.list().filter(({ hasKey }) => hasKey)).toHaveLength(2);
    expect(["openai-api", "openai-api@1a2b3c4d", "openai-api@x", "claude@1a2b3c4d", "constructor"].map(vendorOf)).toEqual(["openai-api", "openai-api", undefined, undefined, undefined]);
  });

  it("finds the key of an older Solum where it was, and neither comes back with a restore", async () => {
    await ready("openai-api");
    db.sqlite.exec("ALTER TABLE model_api_keys DROP COLUMN name");
    keys = new ApiKeys(db);
    expect(keys.list()[0]).toMatchObject({ slot: "openai-api", hasKey: true, chosen: [MODEL] });
    expect(keys.list()[0]).not.toHaveProperty("name");
    await work();
    clearRestoredApiKeys(db.sqlite);
    expect(keys.models()).toEqual([]);
  });
});
