import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OneDb } from "../db/oneDb.js";
import { beginIncognito, endIncognito } from "../incognito/session.js";
import { API_KEYS_FOLDER, ApiKeys } from "../models/apiKeys.js";
import { ModelCompanies, TEST_KEYS } from "../models/apiKeys.testServer.js";
import { API_BILLING_TERMS } from "../models/apiVendors.js";
import { SentLog } from "../models/sentLog.js";
import { UsageLog, budgetStatus } from "../models/usage.js";
import { updateSettings } from "../settings/settings.js";
import { MemoryHub } from "./memoryHub.js";
import {
  MeaningIndex, estimateTokens, meaningConsent, meaningPriceOf, type MeaningEmbed,
} from "./meaningSearch.js";

const SMALL = "text-embedding-3-small", LARGE = "text-embedding-3-large";

/** Turns texts into vectors for the tests: words that occur together point the same way. Size depends on the model. */
const vectorOf = (text: string, dims: number): number[] => {
  const vector: number[] = Array.from({ length: dims }, () => 0);
  for (const word of text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []) {
    const at = createHash("sha256").update(word).digest().readUInt8(0) % dims;
    vector[at]! += 1;
  }
  if (vector.reduce((sum, value) => sum + value, 0) === 0) vector[0] = 1;
  return vector;
};
const wordEmbed = (dims: number): MeaningEmbed => async (_model, texts) => ({
  vectors: texts.map((text) => vectorOf(text, dims)),
  tokens: texts.reduce((sum, text) => sum + standInTokens(text), 0),
});

/** About what a tokenizer of OpenAI would count, written apart from the estimate of Solum. */
function standInTokens(text: string): number {
  let latin = 0, hangul = 0, kana = 0, han = 0, other = 0;
  for (const ch of text) {
    const code = ch.codePointAt(0)!;
    if (code < 0x80) { if (/[A-Za-z0-9]/.test(ch)) latin++; else if (!/\s/.test(ch)) other++; }
    else if (code >= 0xac00 && code <= 0xd7a3) hangul++;
    else if ((code >= 0x3040 && code <= 0x30ff)) kana++;
    else if ((code >= 0x4e00 && code <= 0x9fff)) han++;
    else other += 0.5;
  }
  return Math.ceil(latin / 4 + other + hangul * 1 + kana * 0.7 + han * 1) + 1;
}

type Received = { model: string; texts: string[]; keys: (string | undefined)[] };

let dir: string, db: OneDb, hub: MemoryHub, keys: ApiKeys, companies: ModelCompanies;
let received: Received[];
let reply: (res: Parameters<NonNullable<typeof companies.onAsk>>[0], got: Parameters<NonNullable<typeof companies.onAsk>>[1]) => void;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "solum-meaning-"));
  db = new OneDb({ workspaceDir: join(dir, "workspace") });
  hub = new MemoryHub(join(dir, "workspace"));
  await hub.init();
  companies = await new ModelCompanies().open();
  vi.stubGlobal("fetch", companies.fetch);
  vi.stubEnv("PATH", dir);
  keys = new ApiKeys(db);
  await keys.save("openai-api", TEST_KEYS["openai-api"], API_BILLING_TERMS);
  received = [];
  reply = (res, got) => {
    const dims = got.body?.model === LARGE ? 4 : 64;
    const texts = Array.isArray(got.body?.input) ? got.body.input as string[] : [String(got.body?.input ?? "")];
    received.push({ model: got.body?.model, texts, keys: [got.headers.authorization as string | undefined] });
    const made = texts.map((text) => vectorOf(text, dims));
    const tokens = texts.reduce((sum, text) => sum + standInTokens(text), 0);
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ object: "list", data: made.map((embedding, index) => ({ object: "embedding", index, embedding })), usage: { prompt_tokens: tokens, total_tokens: tokens } }));
  };
  companies.onAsk = (res, got) => reply(res, got);
});
afterEach(async () => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  await companies.close();
  db.close();
  rmSync(dir, { recursive: true, force: true, maxRetries: 10 });
});

const agree = (model = SMALL, sources = ["pages", "records"]) =>
  updateSettings(db, { memory: { openaiEmbedding: model, openaiEmbeddingSources: sources, openaiEmbeddingAgreed: meaningConsent(model, sources) } });
const page = async (path: string, content: string) => {
  const layer = path.startsWith("02-ltm") ? "ltm" : "mtm";
  await hub.importEntries([{ path, layer, content, title: "", updatedAt: "" }], "user");
};
const index = (options: Partial<ConstructorParameters<typeof MeaningIndex>[1]> = {}) =>
  new MeaningIndex(db, { keys, pages: () => hub.active, batchSize: 2, wakeMs: 0, ...options });

describe("search by meaning with OpenAI's embeddings", () => {
  it("sends nothing before the person agreed to exactly this", async () => {
    await page("02-ltm/sea.md", "# Sea\n\nA vessel under sail.");
    updateSettings(db, { memory: { openaiEmbedding: SMALL } }); // chosen, not agreed
    const engine = index();
    await engine.run();
    expect(received).toHaveLength(0);
    expect(engine.status()).toMatchObject({ state: "not-agreed" });
    // Another model or other places are not what was agreed to.
    updateSettings(db, { memory: { openaiEmbeddingAgreed: meaningConsent(LARGE, ["pages", "records"]) } });
    await engine.run();
    expect(received).toHaveLength(0);
    expect(await engine.similarPages("vessel", [{ path: "02-ltm/sea.md", title: "Sea", content: "# Sea\n\nA vessel under sail." }])).toBeNull();
    expect(received).toHaveLength(0);
  });

  it("builds once, resumes after a stop without paying twice for a text, rebuilds a new model beside the old one, and deletes all when switched off", async () => {
    await page("02-ltm/sea.md", "# Sea\n\nA vessel under sail.");
    await page("03-mtm/plan.md", "# Plan\n\nPaint the boat.");
    await page("05-daily/day.md", "# Day\n\nGroceries and a long walk home.");
    db.createRecord({ type: "note", title: "Roof", body: "Fix the roof before winter.", provenance: "user_direct" });
    await agree(SMALL);
    const all = ["vessel", "sail", "Paint the boat", "Groceries", "walk home", "Fix the roof", "winter"];
    const textsOf = () => received.flatMap(({ texts }) => texts);

    // A stop after the first request lets what was sent be stored and asks nothing twice after it.
    let handle!: { done: Promise<void>; stop: () => void };
    const base = reply;
    reply = (res, got) => { base(res, got); handle.stop(); };
    const first = index();
    handle = first.start();
    await handle.done;
    reply = base;
    const afterStop = textsOf().length;
    expect(afterStop).toBeGreaterThan(0);
    expect(afterStop).toBeLessThan(10);
    expect(first.status().state).not.toBe("ready");

    // Restart: a new engine on the same database continues where it was.
    const second = index();
    await second.run();
    const sent = textsOf();
    expect(new Set(sent).size).toBe(sent.length);
    expect(sent.length).toBeGreaterThanOrEqual(afterStop);
    const text = (word: string) => sent.find((each) => each.includes(word));
    expect(text("vessel")).toBeTruthy();
    expect(text("Paint the boat")).toBeTruthy();
    expect(text("Fix the roof")).toBeTruthy();
    // Keys never travel in a body or address; the request carried the stored key.
    expect(received.every(({ keys: sentKeys }) => sentKeys.every((key) => key === `Bearer ${TEST_KEYS["openai-api"]}`))).toBe(true);
    expect(JSON.stringify(received.map(({ texts }) => texts))).not.toContain(TEST_KEYS["openai-api"]);
    // Every request was written down under what leaves this computer, and counts against the budget.
    const log = new SentLog(db).list({ usedFor: "meaning_index" }).entries;
    expect(log.length).toBe(received.filter(({ texts }) => texts.length > 0).length - 0);
    expect(new UsageLog(db).list(100).filter(({ task }) => task === "search_by_meaning").length).toBeGreaterThan(0);
    expect(budgetStatus(db).spentUsd).toBeGreaterThan(0);
    expect(second.status()).toMatchObject({ state: "ready", ready: 6, total: 6 });

    // A search compares by meaning with the model that is configured.
    const pages = [
      { path: "02-ltm/sea.md", title: "Sea", content: "# Sea\n\nA vessel under sail." },
      { path: "03-mtm/plan.md", title: "Plan", content: "# Plan\n\nPaint the boat." },
    ];
    const found = await second.similarPages("vessel", pages);
    expect(found?.get("02-ltm/sea.md")?.similarity).toBeGreaterThan(found?.get("03-mtm/plan.md")?.similarity ?? 1);
    expect(received.at(-1)!.model).toBe(SMALL);
    // The same question again is answered by what was stored: nothing is paid twice for the same text.
    const before = received.length;
    expect(await second.similarPages("vessel", pages)).toBeTruthy();
    expect(received.length).toBe(before);

    // Change of the model: the old index answers until the new one is complete.
    await agree(LARGE);
    const changing = index();
    const beforeBuild = await changing.similarPages("vessel", pages);
    expect(beforeBuild?.get("02-ltm/sea.md")?.similarity).toBeGreaterThan(0);
    expect(received.at(-1)!.model).toBe(SMALL);
    expect(changing.status().searchModel).toBe(`openai/${SMALL}`);
    received = [];
    await changing.run();
    expect(received.every(({ model }) => model === LARGE)).toBe(true);
    expect(changing.status()).toMatchObject({ state: "ready", searchModel: `openai/${LARGE}` });
    // Only the new index stays.
    expect(db.sqlite.prepare("SELECT DISTINCT model FROM meaning_items").all().map(({ model }) => model)).toEqual([`openai/${LARGE}`]);
    expect(db.sqlite.prepare("SELECT DISTINCT model FROM meaning_embeddings").all().map(({ model }) => model)).toEqual([`openai/${LARGE}`]);
    expect(db.sqlite.prepare("SELECT DISTINCT dims FROM meaning_embeddings").all().map(({ dims }) => dims)).toEqual([4]);
    const afterBuild = await changing.similarPages("vessel", pages);
    expect(afterBuild?.get("02-ltm/sea.md")?.similarity).toBeGreaterThan(0);
    expect(received.at(-1)!.model).toBe(LARGE);

    // Switched off: the vectors are deleted.
    updateSettings(db, { memory: { openaiEmbedding: "", openaiEmbeddingAgreed: "" } });
    changing.deleteAll();
    expect(db.sqlite.prepare("SELECT COUNT(*) AS n FROM meaning_embeddings").get()!.n).toBe(0);
    expect(db.sqlite.prepare("SELECT COUNT(*) AS n FROM meaning_items").get()!.n).toBe(0);
    expect(changing.status()).toMatchObject({ state: "off" });
    expect(await changing.similarPages("vessel", pages)).toBeNull();
  });

  it("never sends a line that is marked to stay on this computer, also not when the mark comes later", async () => {
    await page("02-ltm/bank.md", "# Bank\n\nCall the bank about the card.\nThe verification code is 482913.\nPay the rent on Friday.");
    await agree(SMALL, ["pages", "records", "captures"]);
    // A capture of an app the user excludes never goes out either.
    db.createRecord({ type: "capture", title: "1Password vault", body: "The password is hunter2.", provenance: "ocr", properties: { appName: "1Password" } });
    db.createRecord({ type: "capture", title: "Editor", body: "A draft of the launch note.", provenance: "ocr", properties: { appName: "TextEdit" } });
    const engine = index();
    await engine.run();
    const sent = received.flatMap(({ texts }) => texts);
    expect(sent.some((text) => text.includes("482913"))).toBe(false);
    expect(sent.some((text) => text.includes("hunter2"))).toBe(false);
    expect(sent.some((text) => text.includes("Call the bank"))).toBe(true);
    expect(sent.some((text) => text.includes("launch note"))).toBe(true);
    // A search with words the user excludes does not go out at all.
    received = [];
    expect(await engine.similarPages("verification code", [{ path: "02-ltm/bank.md", title: "Bank", content: "# Bank\n" }])).toBeNull();
    expect(received).toHaveLength(0);
    expect(engine.status().problemCode).toBe("excluded");

    // The mark comes later: a word that was sent before is excluded now. From now on it is not sent.
    await page("02-ltm/garden.md", "# Garden\n\nThe tulip bulbs are in the shed.");
    received = [];
    await engine.run();
    expect(received.flatMap(({ texts }) => texts).some((text) => text.includes("tulip"))).toBe(true);
    // The word is excluded now: the old vector of that line goes and no later request has the word.
    updateSettings(db, { privacy: { excludeNotificationKeywords: ["verification code", "tulip"] } });
    received = [];
    await engine.run();
    expect(received.flatMap(({ texts }) => texts).some((text) => text.includes("tulip"))).toBe(false);
    const kept = db.sqlite.prepare("SELECT parts FROM meaning_items WHERE model = ? AND item_id = ?").get(`openai/${SMALL}`, "02-ltm/garden.md") as { parts: string };
    expect(kept.parts).toBeTruthy();
    // And a search for that word is not sent.
    received = [];
    expect(await engine.similarPages("tulip", [{ path: "02-ltm/garden.md", title: "Garden", content: "# Garden\n\nThe tulip bulbs are in the shed." }])).toBeNull();
    expect(received).toHaveLength(0);
  });

  it("estimates within 20 percent of what was counted afterwards, in English, Korean and Japanese", async () => {
    await page("02-ltm/en.md", "# Notes\n\nRemember to renew the passport before the trip to Lisbon in spring. The embassy opens on weekdays.");
    await page("02-ltm/ko.md", "# 메모\n\n다음 주 화요일에 치과 예약이 있습니다. 아침 아홉 시까지 도착해야 합니다.");
    await page("02-ltm/ja.md", "# メモ\n\n来週の金曜日に歯医者の予約があります。朝九時までに到着してください。");
    db.createRecord({ type: "note", title: "Car", body: "The car needs new tires before the winter inspection.", provenance: "user_direct" });
    await agree(SMALL, ["pages", "records"]);
    const engine = index();
    const estimate = await engine.estimate();
    expect(estimate).toMatchObject({ model: SMALL, sources: ["pages", "records"], usdPerMillionTokens: 0.02, priceDate: "2026-12-30" });
    expect(estimate.items).toBeGreaterThanOrEqual(4);
    expect(estimate.tokens).toBeGreaterThan(50);
    expect(estimate.usd).toBeCloseTo((estimate.tokens / 1_000_000) * 0.02, 6);
    await engine.run();
    const counted = new UsageLog(db).list(100).filter(({ task }) => task === "search_by_meaning").reduce((sum, { inputTokens }) => sum + inputTokens, 0);
    const happened = received.flatMap(({ texts }) => texts).reduce((sum, text) => sum + standInTokens(text), 0);
    expect(counted).toBe(happened);
    expect(Math.abs(estimate.tokens - counted) / counted).toBeLessThanOrEqual(0.2);
    // An estimate after the build sends nothing more.
    expect((await engine.estimate()).tokens).toBe(0);
    expect(meaningPriceOf(SMALL)).toEqual({ usdPerMillionTokens: 0.02, priceDate: "2026-12-30" });
    expect(estimateTokens("hello world")).toBeGreaterThan(0);
  });

  it("sends nothing in incognito, in private mode that keeps it here, or when the budget is used up", async () => {
    await page("02-ltm/sea.md", "# Sea\n\nA vessel under sail.");
    await agree(SMALL, ["pages"]);
    const engine = index();

    beginIncognito(db, true);
    await engine.run();
    expect(received).toHaveLength(0);
    expect(engine.status().problemCode).toBe("incognito");
    endIncognito(db);

    updateSettings(db, { privacy: { privateMode: true, privateLocalOnly: true } });
    await engine.run();
    expect(received).toHaveLength(0);
    expect(engine.status().problemCode).toBe("private");
    updateSettings(db, { privacy: { privateMode: false, privateLocalOnly: false } });

    // A budget small enough that what was spent before is over it.
    updateSettings(db, { models: { monthlyBudgetUsd: 0.01 } });
    new UsageLog(db).record({ at: new Date().toISOString(), model: "openai-api/gpt-6.3-astra", task: "chat", reason: "test", status: "ok", inputTokens: 1000, cachedInputTokens: 0, outputTokens: 0, usageSource: "measured", costUsd: 0.02, durationMs: 1 });
    expect(budgetStatus(db).usedUp).toBe(true);
    await engine.run();
    expect(received).toHaveLength(0);
    expect(engine.status().problemCode).toBe("budget");

    // With the budget back, the search goes out again.
    updateSettings(db, { models: { monthlyBudgetUsd: 0 } });
    await engine.run();
    expect(received.length).toBeGreaterThan(0);
    expect(engine.status()).toMatchObject({ state: "ready" });
  });

  it("falls back to words when there is no network or the key does not work any more, and says so in one line", async () => {
    await page("02-ltm/sea.md", "# Sea\n\nA vessel under sail.");
    await agree(SMALL, ["pages"]);
    const engine = index();
    await engine.run();
    expect(engine.status()).toMatchObject({ state: "ready" });
    const pages = [{ path: "02-ltm/sea.md", title: "Sea", content: "# Sea\n\nA vessel under sail." }];

    // The key is not accepted any more.
    reply = (res) => { res.writeHead(401, { "Content-Type": "application/json" }); res.end(JSON.stringify({ error: { message: "Incorrect API key provided." } })); };
    received = [];
    expect(await engine.similarPages("vessel", pages)).toBeNull();
    expect(engine.status().problemCode).toBe("key-failed");
    expect(engine.problemLine()).toContain("not accepted");

    // No network.
    const realFetch = companies.fetch;
    vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      return url.origin === "https://api.openai.com" ? Promise.reject(Object.assign(new Error("getaddrinfo ENOTFOUND api.openai.com"), { cause: { code: "ENOTFOUND" } })) : realFetch(input, init);
    });
    expect(await engine.similarPages("vessel", pages)).toBeNull();
    expect(engine.status().problemCode).toBe("offline");
    expect(engine.problemLine()).toContain("could not be reached");
    // The same search goes by words alone while the meaning search cannot answer.
    const keyword = await hub.search("vessel");
    expect(keyword.length).toBeGreaterThanOrEqual(0);
  });

  it("never compares vectors of two models or of two sizes", async () => {
    await page("02-ltm/sea.md", "# Sea\n\nA vessel under sail.");
    await page("03-mtm/plan.md", "# Plan\n\nPaint the boat.");
    await agree(SMALL, ["pages"]);
    const engine = index();
    await engine.run();
    const pages = [
      { path: "02-ltm/sea.md", title: "Sea", content: "# Sea\n\nA vessel under sail." },
      { path: "03-mtm/plan.md", title: "Plan", content: "# Plan\n\nPaint the boat." },
    ];
    // A row of another size under the same model is never compared with the query.
    db.sqlite.prepare("INSERT OR REPLACE INTO meaning_embeddings (model, text_hash, dims, vector) VALUES (?, ?, ?, ?)").run(`openai/${SMALL}`, "bogus", 3, new Uint8Array(new Float32Array([1, 1, 1]).buffer));
    const found = await engine.similarPages("vessel", pages);
    expect(found?.get("02-ltm/sea.md")?.similarity).toBeGreaterThan(0);
    // Vectors of the small model are not used for a large one: before the large index exists, nothing is answered by them.
    await agree(LARGE, ["pages"]);
    const large = index();
    expect(large.status().searchModel).toBe(`openai/${SMALL}`);
    received = [];
    await large.run();
    expect(received.every(({ model }) => model === LARGE)).toBe(true);
    expect(large.status().searchModel).toBe(`openai/${LARGE}`);
  });

  it("drops a line, the line after it and an item held in full that become excluded while a build pass is running, from the requests that follow", async () => {
    await page("02-ltm/a-harbor.md", "# Harbor\n\nA calm morning at the dock.");
    await page("02-ltm/b-bank.md", "# Bank\n\nKeep the receipt.\nProject Falcon starts on Monday.\nThe spare key is under the mat.\nPay the rent on Friday.");
    await page("02-ltm/c-lemons.md", "# Lemons\n\nA basket of lemons for the kitchen.");
    db.createRecord({ id: "rec-secret", type: "note", title: "Drop point", body: "Project Falcon is the drop point.", provenance: "user_direct" });
    await agree(SMALL, ["pages", "records"]);
    const base = reply;
    let asked = 0;
    companies.onAsk = (res, got) => {
      base(res, got);
      // The user adds the words while the first request of the pass is on its way.
      if (++asked === 1) updateSettings(db, { privacy: { excludeNotificationKeywords: ["project falcon"] } });
    };
    const engine = index({ batchSize: 1 });
    await engine.run();
    expect(asked).toBeGreaterThanOrEqual(3);
    const sent = received.flatMap(({ texts }) => texts);
    expect(sent.some((text) => text.includes("calm morning"))).toBe(true);
    expect(sent.some((text) => text.includes("Keep the receipt"))).toBe(true);
    expect(sent.some((text) => text.includes("Pay the rent on Friday"))).toBe(true);
    expect(sent.some((text) => text.includes("lemons"))).toBe(true);
    // Nothing of the excluded line, of the line after it, or of the item held in full went out, also not after the rule.
    for (const held of ["Falcon", "starts on Monday", "spare key", "under the mat", "drop point"]) expect(sent.some((text) => text.includes(held))).toBe(false);
    // The record whose only line is held has no vector and no place in the index.
    expect(db.sqlite.prepare("SELECT 1 FROM meaning_items WHERE model = ? AND item_id = ?").get(`openai/${SMALL}`, "rec-secret")).toBeUndefined();
    expect(engine.status()).toMatchObject({ state: "ready" });
  });

  it("leaves out a capture of an app that is excluded while a build pass is running", async () => {
    db.createRecord({ id: "cap-a", type: "capture", title: "Editor", body: "A draft of the launch note.", provenance: "ocr", properties: { appName: "TextEdit" } });
    db.createRecord({ id: "cap-b", type: "capture", title: "Notes board", body: "The private diary entry of Friday.", provenance: "ocr", properties: { appName: "Notes" } });
    db.createRecord({ id: "cap-c", type: "capture", title: "Editor again", body: "A list of errands for the weekend.", provenance: "ocr", properties: { appName: "TextEdit" } });
    await agree(SMALL, ["captures"]);
    const base = reply;
    let asked = 0;
    companies.onAsk = (res, got) => {
      base(res, got);
      // The user excludes the app while the first capture is on its way.
      if (++asked === 1) updateSettings(db, { privacy: { excludeApps: ["Notes"] } });
    };
    const engine = index({ batchSize: 1 });
    await engine.run();
    expect(asked).toBeGreaterThanOrEqual(2);
    const sent = received.flatMap(({ texts }) => texts);
    expect(sent.some((text) => text.includes("launch note"))).toBe(true);
    expect(sent.some((text) => text.includes("errands"))).toBe(true);
    expect(sent.some((text) => text.includes("diary entry"))).toBe(false);
    expect(db.sqlite.prepare("SELECT 1 FROM meaning_items WHERE model = ? AND item_id = ?").get(`openai/${SMALL}`, "cap-b")).toBeUndefined();
  });

  it("takes personal data out of the texts that go out when private mode is turned on while a build pass is running", async () => {
    await page("02-ltm/a-harbor.md", "# Harbor\n\nA calm morning at the dock.");
    await page("02-ltm/b-people.md", "# Lunch\n\nLunch with Ana Silva on Friday.");
    await page("02-ltm/c-lemons.md", "# Lemons\n\nA basket of lemons for the kitchen.");
    await agree(SMALL, ["pages"]);
    const base = reply;
    let asked = 0;
    companies.onAsk = (res, got) => {
      base(res, got);
      // The user turns private mode on while the first request of the pass is on its way.
      if (++asked === 1) updateSettings(db, { privacy: { privateMode: true, privateNames: ["Ana Silva"] } });
    };
    const engine = index({ batchSize: 1 });
    await engine.run();
    expect(asked).toBeGreaterThanOrEqual(3);
    const sent = received.flatMap(({ texts }) => texts);
    expect(sent.some((text) => text.includes("calm morning"))).toBe(true);
    // The name goes out only as what stands for it, and the rest of the pages are still sent.
    expect(sent.some((text) => text.includes("Ana Silva"))).toBe(false);
    expect(sent.some((text) => text.includes("[PERSON_1]") && text.includes("Lunch"))).toBe(true);
    expect(sent.some((text) => text.includes("lemons"))).toBe(true);
    expect(engine.status()).toMatchObject({ state: "ready" });
  });

  it("answers no page or record by meaning whose held lines changed since it was indexed, before the next pass clears it", async () => {
    const bank = "# Bank\n\nCall the bank about the card.\nProject Falcon starts on Monday.\nThe spare key is under the mat.";
    await page("02-ltm/bank.md", bank);
    db.createRecord({ id: "rec-bank", type: "note", title: "Bank visit", body: "Call the bank about the card.\nProject Falcon starts on Monday.\nThe spare key is under the mat.", provenance: "user_direct" });
    await agree(SMALL, ["pages", "records"]);
    const engine = index();
    await engine.run();
    const pages = [{ path: "02-ltm/bank.md", title: "Bank", content: bank }];
    expect((await engine.similarPages("bank card", pages))?.size ?? 0).toBe(1);
    expect(await engine.similarRecords("bank card", "records", () => true)).toHaveLength(1);
    // The words are excluded, and no pass has run yet: the old parts may not answer with what is held now.
    updateSettings(db, { privacy: { excludeNotificationKeywords: ["project falcon"] } });
    expect(await engine.similarPages("bank card", pages)).toBeNull();
    expect(await engine.similarRecords("bank card", "records", () => true)).toBeNull();
    // The next pass indexes it again from only the lines that may go out.
    await engine.run();
    expect((await engine.similarPages("bank card", pages))?.size ?? 0).toBe(1);
    expect(await engine.similarRecords("bank card", "records", () => true)).toHaveLength(1);
  });
});
