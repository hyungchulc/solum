import { existsSync } from "node:fs";
import { mkdtemp, mkdir, readFile, rm } from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { getSettings, modelFingerprint, readModelUpdatesFile, writeModelUpdatesFile, type ModelChangedField, type ModelDefaultComparison, type ModelUpdateSuggestion } from "@solum/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createSolumContext, createSolumServer, type SolumContext } from "./app.js";
import { modelSuggestions, modelSuggestionSummary, muteModelProvider } from "./modelUpdateRoutes.js";
import { removeProgram, runnable } from "../../../scripts/testing/stand-in.mjs";

interface Tag { name: string; digest: string; context: number }

let workspaceDir: string, binDir: string, savedPath: string | undefined, savedHost: string | undefined;
let ctx: SolumContext, server: http.Server;
let ollama: http.Server, ollamaPort: number, ollamaHits = 0, tags: Tag[] = [];
/** When set, the fake Ollama holds its list of tags until the test lets it go. */
let gate: Promise<void> | undefined;
let tagGate: { arrived: () => void; wait: Promise<void> } | undefined;
function holdNextTags() {
  let arrived!: () => void, release!: () => void;
  const reached = new Promise<void>(resolve => { arrived = resolve; });
  const wait = new Promise<void>(resolve => { release = resolve; });
  tagGate = { arrived, wait };
  return { reached, release };
}
const bodyOf = (suggestion: ModelUpdateSuggestion) => ({ provider: suggestion.provider, modelId: suggestion.modelId, fingerprint: suggestion.fingerprint });

function sendJson(res: http.ServerResponse, value: unknown) {
  res.setHeader("Content-Type", "application/json");
  res.end(JSON.stringify(value));
}

/** A tiny Ollama that lists whatever tags the test puts in `tags`, with a context length per model. */
function startOllama(): Promise<http.Server> {
  const fake = http.createServer(async (req, res) => {
    ollamaHits++;
    const { pathname } = new URL(req.url ?? "/", "http://127.0.0.1");
    if (pathname === "/api/tags") {
      const nextTagGate = tagGate; tagGate = undefined;
      if (nextTagGate) { nextTagGate.arrived(); await nextTagGate.wait; }
      if (gate) await gate;
      return sendJson(res, { models: tags.map((tag) => ({ name: tag.name, model: tag.name, size: 1000, digest: tag.digest, details: { family: "llama", parameter_size: "8B", quantization_level: "Q4_K_M" }, modified_at: "2026-12-29T00:00:00.000Z" })) });
    }
    if (pathname === "/api/version") return sendJson(res, { version: "0.9.0" });
    if (pathname === "/api/ps") return sendJson(res, { models: [] });
    if (pathname === "/api/show") {
      let raw = "";
      req.on("data", (chunk) => { raw += chunk; });
      req.on("end", () => {
        const asked = JSON.parse(raw || "{}") as { model?: string; name?: string };
        const tag = tags.find((one) => one.name === (asked.model ?? asked.name));
        sendJson(res, { model_info: { "general.architecture": "llama", "llama.context_length": tag?.context ?? 4096 }, capabilities: ["completion"] });
      });
      return;
    }
    res.statusCode = 404;
    res.end();
  });
  return new Promise((resolve) => fake.listen(0, "127.0.0.1", () => resolve(fake)));
}

beforeEach(async () => {
  workspaceDir = await mkdtemp(path.join(os.tmpdir(), "solum-model-updates-"));
  binDir = path.join(workspaceDir, "empty-bin");
  await mkdir(binDir);
  savedPath = process.env.PATH;
  savedHost = process.env.OLLAMA_HOST;
  // No CLI program is found during the check, whatever the machine has on PATH.
  process.env.PATH = binDir;
  tags = [{ name: "qwen3:32b", digest: "sha256:qwen3-a", context: 8192 }];
  ollamaHits = 0;
  tagGate = undefined;
  gate = undefined;
  ollama = await startOllama();
  ollamaPort = (ollama.address() as { port: number }).port;
  process.env.OLLAMA_HOST = `127.0.0.1:${ollamaPort}`;
  ctx = await createSolumContext({ workspaceDir, port: 0 });
  server = createSolumServer(ctx);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
});

afterEach(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  ollama.closeAllConnections();
  await new Promise((resolve) => ollama.close(resolve));
  ctx.db.close();
  process.env.PATH = savedPath;
  if (savedHost === undefined) delete process.env.OLLAMA_HOST;
  else process.env.OLLAMA_HOST = savedHost;
  await rm(workspaceDir, { recursive: true, force: true, maxRetries: 10 });
});

async function call(method: string, route: string, body?: unknown, workspace: string | null = ctx.workspaceKey) {
  const response = await fetch(`http://127.0.0.1:${ctx.port}${route}`, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(workspace !== null && { "X-Solum-Workspace": workspace }),
      ...(method !== "GET" && { "X-Solum-Request": "1" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, data: text ? JSON.parse(text) : undefined };
}

const storeFile = () => path.join(workspaceDir, "model-updates.json");
const suggestions = async () => {
  const answer = await call("GET", "/api/models/suggestions");
  expect(answer.status).toBe(200);
  return answer.data as { suggestions: ModelUpdateSuggestion[]; baseline: boolean; enabled: boolean; stored: boolean; mutedProviders: string[] };
};

/** Stops the daemon and opens the same workspace again, so only files on disk survive. */
async function restartDaemon() {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  ctx.db.close();
  ctx = await createSolumContext({ workspaceDir, port: 0 });
  server = createSolumServer(ctx);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
}

describe("new model detection daemon API (#527 Slice 2)", () => {
  it("records a baseline first, then announces a new Ollama tag once and never switches anything", async () => {
    expect(existsSync(storeFile())).toBe(false);
    const first = await suggestions();
    expect(first).toMatchObject({ suggestions: [], baseline: true, enabled: true, stored: true, mutedProviders: [] });
    expect(existsSync(storeFile())).toBe(true);
    expect(ctx.db.getSetting("models.defaultProvider")).toBeNull();

    tags.push({ name: "qwen4:72b", digest: "sha256:qwen4-a", context: 262144 });
    const second = await suggestions();
    expect(second.baseline).toBe(false);
    expect(second.suggestions).toHaveLength(1);
    expect(second.suggestions[0]).toMatchObject({
      provider: "ollama", providerName: "Ollama", providerKind: "local", modelId: "ollama/qwen4:72b",
      autoSwitched: false, requiresConsent: false, consent: null,
      facts: { name: "qwen4:72b", version: "sha256:qwen4-a", contextLength: 262144, learns: false, fast: null, efforts: [] },
      options: { reasoning: false, fast: false },
    });
    // Nothing was switched: the default and the routing are what they were.
    expect(getSettings(ctx.db).models).toMatchObject({ routingMode: "manual", defaultProvider: "solum-local" });
    expect(readModelUpdatesFile(storeFile()).snapshot.providers.ollama!.models["ollama/qwen4:72b"]).toBeDefined();

    // Unchanged catalog: the undecided suggestion stays pending and is returned again, without a duplicate.
    const repeated = await suggestions();
    expect(repeated.suggestions).toHaveLength(1);
    expect(repeated.suggestions[0]).toEqual(second.suggestions[0]);
    expect(readModelUpdatesFile(storeFile()).pending).toHaveLength(1);
  });

  it("ignores a model before it is announced and stays quiet, until a new version or capability appears", async () => {
    await suggestions();
    const fingerprint = modelFingerprint("ollama", { id: "ollama/gemma4:9b", name: "gemma4:9b", version: "sha256:gemma4-a", contextLength: 131072, learns: false });
    tags.push({ name: "gemma4:9b", digest: "sha256:gemma4-a", context: 131072 });
    const ignored = await call("POST", "/api/models/suggestions/ignore", { provider: "ollama", modelId: "ollama/gemma4:9b", fingerprint });
    expect(ignored.status).toBe(200);
    expect(ignored.data.state.decisions.ollama["ollama/gemma4:9b"]).toMatchObject({ status: "ignored", fingerprint });
    // Recorded silently: no notice, and the snapshot now holds it.
    const quiet = await suggestions();
    expect(quiet.suggestions).toEqual([]);
    expect(readModelUpdatesFile(storeFile()).snapshot.providers.ollama!.models["ollama/gemma4:9b"]!.fingerprint).toBe(fingerprint);

    // A new capability version of the same model is news again.
    tags[1]!.context = 262144;
    const bumped = await suggestions();
    expect(bumped.suggestions.map((s) => s.modelId)).toEqual(["ollama/gemma4:9b"]);
    expect(bumped.suggestions[0]!.fingerprint).not.toBe(fingerprint);

    // Dismissing the bumped version works the same way, and clear takes the decision back.
    const dismissed = await call("POST", "/api/models/suggestions/dismiss", bodyOf(bumped.suggestions[0]!));
    expect(dismissed.status).toBe(200);
    expect(dismissed.data.state.decisions.ollama["ollama/gemma4:9b"]!.status).toBe("dismissed");
    const cleared = await call("POST", "/api/models/suggestions/clear", { provider: "ollama", modelId: "ollama/gemma4:9b" });
    expect(cleared.status).toBe(200);
    expect(cleared.data.state.decisions.ollama?.["ollama/gemma4:9b"]).toBeUndefined();
  });

  it("snoozes a suggestion: quiet while it lasts, announced again once it ends or the decision is cleared", async () => {
    await suggestions();
    tags.push({ name: "qwen4:72b", digest: "sha256:qwen4-a", context: 262144 });
    const [found] = (await suggestions()).suggestions;
    expect(found).toBeDefined();

    // A snooze that has already ended brings it back on the next check.
    const ended = await call("POST", "/api/models/suggestions/snooze", { ...bodyOf(found!), until: "2020-01-01T00:00:00.000Z" });
    expect(ended.status).toBe(200);
    expect(ended.data.state.decisions.ollama["ollama/qwen4:72b"]).toMatchObject({ status: "snoozed", snoozedUntil: "2020-01-01T00:00:00.000Z" });
    expect(readModelUpdatesFile(storeFile()).snapshot.providers.ollama!.models["ollama/qwen4:72b"]).toBeUndefined();
    const again = await suggestions();
    expect(again.suggestions.map((s) => s.modelId)).toEqual(["ollama/qwen4:72b"]);

    // A snooze into the future keeps it quiet, and default lasts a week.
    const future = await call("POST", "/api/models/suggestions/snooze", { ...bodyOf(found!), until: "2099-01-01T00:00:00.000Z" });
    expect(future.status).toBe(200);
    expect((await suggestions()).suggestions).toEqual([]);
    const standard = await call("POST", "/api/models/suggestions/snooze", bodyOf(found!));
    const until = Date.parse(standard.data.state.decisions.ollama["ollama/qwen4:72b"].snoozedUntil);
    expect(until - Date.now()).toBeGreaterThan(6 * 86_400_000);
    expect((await suggestions()).suggestions).toEqual([]);

    // Clearing the snooze asks about it again.
    expect((await call("POST", "/api/models/suggestions/clear", { provider: found!.provider, modelId: found!.modelId })).status).toBe(200);
    expect((await suggestions()).suggestions.map((s) => s.modelId)).toEqual(["ollama/qwen4:72b"]);
  });

  it("mutes a provider and unmutes it: muted models are recorded silently and stay quiet after unmuting", async () => {
    await suggestions();
    const muted = await call("POST", "/api/models/providers/ollama/mute");
    expect(muted.status).toBe(200);
    expect(muted.data.state.mutedProviders).toEqual(["ollama"]);
    tags.push({ name: "qwen4:72b", digest: "sha256:qwen4-a", context: 262144 });
    const silent = await suggestions();
    expect(silent.suggestions).toEqual([]);
    expect(silent.mutedProviders).toEqual(["ollama"]);
    expect(readModelUpdatesFile(storeFile()).snapshot.providers.ollama!.models["ollama/qwen4:72b"]).toBeDefined();

    const unmuted = await call("DELETE", "/api/models/providers/ollama/mute");
    expect(unmuted.status).toBe(200);
    expect(unmuted.data.state.mutedProviders).toEqual([]);
    tags.push({ name: "qwen5:32b", digest: "sha256:qwen5-a", context: 131072 });
    expect((await suggestions()).suggestions.map((s) => s.modelId)).toEqual(["ollama/qwen5:32b"]);
  });

  it("stops checking when \"Tell me about new models\" is off, and checks again when it is back on", async () => {
    expect((await call("PATCH", "/api/settings", { models: { newModelNotices: false } })).status).toBe(200);
    const off = await suggestions();
    expect(off).toMatchObject({ suggestions: [], enabled: false });
    expect(existsSync(storeFile())).toBe(false);
    // Nothing was read from Ollama while detection was off (the settings save itself may have refreshed models).
    const hits = ollamaHits;
    tags.push({ name: "qwen4:72b", digest: "sha256:qwen4-a", context: 262144 });
    expect((await suggestions()).enabled).toBe(false);
    expect(ollamaHits).toBe(hits);

    expect((await call("PATCH", "/api/settings", { models: { newModelNotices: true } })).status).toBe(200);
    const back = await suggestions();
    expect(back).toMatchObject({ baseline: true, enabled: true });
    expect(back.suggestions).toEqual([]);
    tags.push({ name: "qwen5:32b", digest: "sha256:qwen5-a", context: 131072 });
    expect((await suggestions()).suggestions.map((s) => s.modelId)).toEqual(["ollama/qwen5:32b"]);
  });

  it("records nothing for a call without the workspace key, and refuses decisions from another workspace", async () => {
    const anonymous = await call("GET", "/api/models/suggestions", undefined, null);
    expect(anonymous.status).toBe(200);
    expect(anonymous.data).toMatchObject({ suggestions: [], baseline: true, stored: false });
    expect(existsSync(storeFile())).toBe(false);

    // Establish the baseline with the key, then the anonymous call sees the new model but cannot silence it.
    await suggestions();
    tags.push({ name: "qwen4:72b", digest: "sha256:qwen4-a", context: 262144 });
    const peek = await call("GET", "/api/models/suggestions", undefined, null);
    expect(peek.data).toMatchObject({ stored: false, baseline: false });
    expect(peek.data.suggestions.map((s: ModelUpdateSuggestion) => s.modelId)).toEqual(["ollama/qwen4:72b"]);
    expect((await call("GET", "/api/models/suggestions", undefined, null)).data.suggestions).toHaveLength(1);
    // The client of this workspace gets the notice; re-opening returns the same undecided pending card.
    expect((await suggestions()).suggestions.map((s) => s.modelId)).toEqual(["ollama/qwen4:72b"]);
    expect((await suggestions()).suggestions.map((s) => s.modelId)).toEqual(["ollama/qwen4:72b"]);

    tags.push({ name: "qwen5:32b", digest: "sha256:qwen5-a", context: 131072 });
    const withBoth = (await suggestions()).suggestions;
    expect(withBoth.map((s) => s.modelId)).toEqual(["ollama/qwen4:72b", "ollama/qwen5:32b"]);
    const next = withBoth.find((s) => s.modelId === "ollama/qwen5:32b");
    expect(next).toBeDefined();
    expect((await call("POST", "/api/models/suggestions/snooze", bodyOf(next!), null)).status).toBe(409);
    expect((await call("POST", "/api/models/suggestions/snooze", bodyOf(next!), "another-workspace")).status).toBe(409);
    expect((await call("POST", "/api/models/providers/ollama/mute", undefined, null)).status).toBe(409);
  });

  it("rejects malformed decisions", async () => {
    const base = { provider: "ollama", modelId: "ollama/x:1b", fingerprint: "0123456789abcdef" };
    for (const [route, body] of [
      ["/api/models/suggestions/ignore", { ...base, provider: "" }],
      ["/api/models/suggestions/dismiss", { ...base, modelId: " " }],
      ["/api/models/suggestions/ignore", { ...base, fingerprint: "not-a-fingerprint" }],
      ["/api/models/suggestions/snooze", { ...base, until: "not a date" }],
      ["/api/models/suggestions/clear", { ...base, modelId: "" }],
    ] as const) {
      expect((await call("POST", route, body)).status, `${route} ${JSON.stringify(body)}`).toBe(400);
    }
    expect(existsSync(storeFile())).toBe(false);
  });

  it("with a local-only Home, still checks the Ollama on this computer and never calls another computer's Ollama", async () => {
    expect((await call("PATCH", "/api/settings", { privacy: { homeLocalOnly: true } })).status).toBe(200);
    const base = await suggestions();
    expect(base).toMatchObject({ enabled: true, baseline: true, suggestions: [] });
    tags.push({ name: "qwen4:72b", digest: "sha256:qwen4-a", context: 262144 });
    const found = await suggestions();
    expect(found.suggestions.map((s) => s.modelId)).toEqual(["ollama/qwen4:72b"]);
    expect(found.suggestions[0]).toMatchObject({ provider: "ollama", providerKind: "local" });

    // An Ollama at another computer (TEST-NET-1, which nothing answers) is not asked at all: the check ends at once
    // instead of waiting for the connect timeout of its tags.
    process.env.OLLAMA_HOST = "192.0.2.1:11434";
    const started = Date.now();
    const remote = await suggestions();
    // The pending card is hidden while its provider is not eligible, but it stays stored for when it is back.
    expect(remote).toMatchObject({ enabled: true, suggestions: [] });
    expect(readModelUpdatesFile(storeFile()).pending.map((s) => s.modelId)).toEqual(["ollama/qwen4:72b"]);
    const beforeRemoteSummary = await readFile(storeFile(), "utf8");
    expect(await summary()).toMatchObject({ count: 0, byProvider: {} });
    expect(await readFile(storeFile(), "utf8")).toBe(beforeRemoteSummary);
    expect(Date.now() - started).toBeLessThan(1500);

    // Back on the local Ollama, the same undecided card is actionable again, without a duplicate.
    process.env.OLLAMA_HOST = `127.0.0.1:${ollamaPort}`;
    expect((await suggestions()).suggestions.map((s) => s.modelId)).toEqual(["ollama/qwen4:72b"]);
  });
});

describe("new model detection recorded on disk", () => {
  it("writes the store where the workspace cleanup expects it", async () => {
    tags.push({ name: "qwen4:72b", digest: "sha256:qwen4-a", context: 262144 });
    const answer = await call("GET", "/api/models/suggestions");
    expect(answer.status).toBe(200);
    const raw = JSON.parse(await readFile(path.join(workspaceDir, "model-updates.json"), "utf8"));
    expect(raw.snapshot.version).toBe(1);
    expect(raw.state.version).toBe(1);
    expect(Object.keys(raw.snapshot.providers)).toEqual(["ollama"]);
  });
});

interface SummaryAnswer {
  count: number; byProvider: Record<string, number>; requiresConsent: number;
  baseline: boolean; enabled: boolean; checkedAt: string; mutedProviders: string[];
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const summary = async (workspace: string | null = ctx.workspaceKey) => {
  const answer = await call("GET", "/api/models/suggestions/summary", undefined, workspace);
  expect(answer.status).toBe(200);
  return answer.data as SummaryAnswer;
};

describe("suggestion summary and batch dismiss (#527 Slice 3)", () => {
  it("summarizes waiting suggestions without recording them, so this workspace is still told what is new", async () => {
    await suggestions();
    tags.push({ name: "qwen4:72b", digest: "sha256:qwen4-a", context: 262144 });
    tags.push({ name: "qwen5:32b", digest: "sha256:qwen5-a", context: 131072 });
    const before = await readFile(storeFile(), "utf8");
    expect(await summary()).toMatchObject({
      count: 2, byProvider: { ollama: 2 }, requiresConsent: 0, baseline: false, enabled: true, mutedProviders: [],
    });
    // Neither a call with the key nor one without it records the check: the store stays as it was.
    expect(await readFile(storeFile(), "utf8")).toBe(before);
    expect(await summary(null)).toMatchObject({ count: 2, byProvider: { ollama: 2 } });
    expect(await readFile(storeFile(), "utf8")).toBe(before);

    // The next check of this workspace still announces both; they stay counted and pending until a decision.
    const announced = await suggestions();
    expect(announced.suggestions.map((s) => s.modelId)).toEqual(["ollama/qwen4:72b", "ollama/qwen5:32b"]);
    const afterAnnounced = await readFile(storeFile(), "utf8");
    expect(await summary()).toMatchObject({ count: 2, byProvider: { ollama: 2 } });
    expect(await readFile(storeFile(), "utf8")).toBe(afterAnnounced);
    expect((await suggestions()).suggestions.map((s) => s.modelId)).toEqual(["ollama/qwen4:72b", "ollama/qwen5:32b"]);
  });

  it("counts a snoozed suggestion again once the snooze ends, without hiding it in the meantime", async () => {
    await suggestions();
    tags.push({ name: "qwen4:72b", digest: "sha256:qwen4-a", context: 262144 });
    const [found] = (await suggestions()).suggestions;
    expect(found).toBeDefined();
    const until = new Date(Date.now() + 600).toISOString();
    expect((await call("POST", "/api/models/suggestions/snooze", { ...bodyOf(found!), until })).status).toBe(200);
    expect(await summary()).toMatchObject({ count: 0, byProvider: {} });
    expect((await suggestions()).suggestions).toEqual([]);

    // Once the snooze has ended the check asks again; the summary sees it and still does not consume it.
    let seen: SummaryAnswer | undefined;
    for (let tries = 0; tries < 60 && !(seen && seen.count > 0); tries++) {
      await sleep(50);
      seen = await summary();
    }
    expect(seen).toMatchObject({ count: 1, byProvider: { ollama: 1 }, baseline: false });
    const back = (await suggestions()).suggestions;
    expect(back.map((s) => s.modelId)).toEqual(["ollama/qwen4:72b"]);
    const beforeSummary = await readFile(storeFile(), "utf8");
    expect(await summary()).toMatchObject({ count: 1, byProvider: { ollama: 1 } });
    expect(await readFile(storeFile(), "utf8")).toBe(beforeSummary);
    expect((await call("POST", "/api/models/suggestions/dismiss", bodyOf(back[0]!))).status).toBe(200);
    expect(await summary()).toMatchObject({ count: 0 });
  });

  it("dismisses the listed suggestions in one call and leaves a model the user never saw waiting", async () => {
    await suggestions();
    tags.push({ name: "qwen4:72b", digest: "sha256:qwen4-a", context: 262144 });
    tags.push({ name: "qwen5:32b", digest: "sha256:qwen5-a", context: 131072 });
    const seen = (await suggestions()).suggestions;
    expect(seen.map((s) => s.modelId)).toEqual(["ollama/qwen4:72b", "ollama/qwen5:32b"]);
    // A third model appears after the user looked at the list.
    tags.push({ name: "qwen6:14b", digest: "sha256:qwen6-a", context: 65536 });

    // The list repeats one suggestion: each model is dismissed once, in one write.
    const answer = await call("POST", "/api/models/suggestions/dismiss-all", { suggestions: [...seen.map(bodyOf), bodyOf(seen[0]!)] });
    expect(answer.status).toBe(200);
    expect(answer.data.dismissed).toBe(2);
    expect(answer.data.state.decisions.ollama["ollama/qwen4:72b"]).toMatchObject({ status: "dismissed", fingerprint: seen[0]!.fingerprint });
    expect(answer.data.state.decisions.ollama["ollama/qwen5:32b"]).toMatchObject({ status: "dismissed", fingerprint: seen[1]!.fingerprint });
    // Only what the client named is quiet: the model it never saw is still announced.
    expect(await summary()).toMatchObject({ count: 1, byProvider: { ollama: 1 } });
    expect((await suggestions()).suggestions.map((s) => s.modelId)).toEqual(["ollama/qwen6:14b"]);
    // The third model is now pending too; summary counts it without consuming it.
    expect(await summary()).toMatchObject({ count: 1, byProvider: { ollama: 1 } });

    // Sending the same list again changes no decision and reports the same count.
    const repeat = await call("POST", "/api/models/suggestions/dismiss-all", { suggestions: seen.map(bodyOf) });
    expect(repeat.status).toBe(200);
    expect(repeat.data.dismissed).toBe(2);
    expect(repeat.data.state.decisions).toMatchObject({
      ollama: {
        "ollama/qwen4:72b": { status: "dismissed", fingerprint: seen[0]!.fingerprint },
        "ollama/qwen5:32b": { status: "dismissed", fingerprint: seen[1]!.fingerprint },
      },
    });
    expect(Object.keys(repeat.data.state.decisions)).toEqual(["ollama"]);
  });

  it("refuses a dismiss-all outside this workspace and rejects malformed lists", async () => {
    await suggestions();
    tags.push({ name: "qwen4:72b", digest: "sha256:qwen4-a", context: 262144 });
    const [found] = (await suggestions()).suggestions;
    expect(found).toBeDefined();
    const good = bodyOf(found!), before = JSON.parse(await readFile(storeFile(), "utf8"));
    expect((await call("POST", "/api/models/suggestions/dismiss-all", { suggestions: [good] }, null)).status).toBe(409);
    expect((await call("POST", "/api/models/suggestions/dismiss-all", { suggestions: [good] }, "another-workspace")).status).toBe(409);
    for (const body of [
      {},
      { suggestions: [] },
      { suggestions: "all" },
      { suggestions: ["ollama/qwen4:72b"] },
      { suggestions: [{ ...good, fingerprint: "not-a-fingerprint" }] },
      { suggestions: [{ ...good, modelId: "" }] },
      { suggestions: [{ ...good, provider: 7 }] },
      { suggestions: Array.from({ length: 201 }, () => good) },
    ] as unknown[]) {
      expect((await call("POST", "/api/models/suggestions/dismiss-all", body)).status, JSON.stringify(body).slice(0, 80)).toBe(400);
    }
    expect(JSON.parse(await readFile(storeFile(), "utf8")).state).toEqual(before.state);
  });

  it("reports detection off from the summary without reading any provider", async () => {
    expect((await call("PATCH", "/api/settings", { models: { newModelNotices: false } })).status).toBe(200);
    const hits = ollamaHits;
    expect(await summary()).toMatchObject({ count: 0, byProvider: {}, requiresConsent: 0, enabled: false, baseline: false });
    expect(ollamaHits).toBe(hits);
    expect(existsSync(storeFile())).toBe(false);
  });
});

type ComparedSuggestion = ModelUpdateSuggestion & {
  previousFingerprint?: string;
  changedFields?: ModelChangedField[];
  comparison: ModelDefaultComparison;
};

const compared = async () => (await suggestions()).suggestions as ComparedSuggestion[];

describe("suggestion comparison and change reason (#527 Slice 4)", () => {
  it("adds a verified comparison with the current manual default model and switches nothing", async () => {
    await suggestions();
    // Default is Solum Local, which the checked catalogs do not list: nothing to compare with, nothing guessed.
    expect((await call("PATCH", "/api/settings", { models: { defaultProvider: "solum-local" } })).status).toBe(200);
    tags.push({ name: "qwen4:72b", digest: "sha256:qwen4-a", context: 262144 });
    const [plain] = await compared();
    expect(plain!.comparison).toEqual({ defaultModel: "solum-local", comparison: null, unavailable: "default-not-in-catalog" });
    expect((await call("POST", "/api/models/suggestions/dismiss", bodyOf(plain!))).status).toBe(200);

    // Now the manual default is the baseline Ollama model: the suggestion is compared with it.
    expect((await call("PATCH", "/api/settings", { models: { defaultProvider: "ollama/qwen3:32b" } })).status).toBe(200);
    tags.push({ name: "qwen5:32b", digest: "sha256:qwen5-a", context: 524288 });
    const [found] = await compared();
    expect(found!.modelId).toBe("ollama/qwen5:32b");
    expect(found!.comparison).toEqual({
      defaultModel: "ollama/qwen3:32b",
      comparison: {
        fromModelId: "ollama/qwen3:32b", toModelId: "ollama/qwen5:32b",
        contextLength: { from: 8192, to: 524288, delta: 516096 },
        efforts: { from: [], to: [], added: [], removed: [] },
        fast: { from: null, to: null },
        learns: { from: false, to: false },
        pricingNote: { from: null, to: null },
        version: { from: "sha256:qwen3-a", to: "sha256:qwen5-a" },
      },
    });
    // Nothing was switched: the default and routing are what the user set. Re-opening returns the same pending card.
    expect(getSettings(ctx.db).models).toMatchObject({ routingMode: "manual", defaultProvider: "ollama/qwen3:32b" });
    const repeated = await compared();
    expect(repeated.map((s) => s.modelId)).toEqual(["ollama/qwen5:32b"]);
    expect(repeated[0]!.comparison).toEqual(found!.comparison);
  });

  it("reports why nothing can be compared: not manual, or the default model itself changed", async () => {
    await suggestions();
    expect((await call("PATCH", "/api/settings", { models: { routingMode: "quota" } })).status).toBe(200);
    tags.push({ name: "qwen4:72b", digest: "sha256:qwen4-a", context: 262144 });
    const [quota] = await compared();
    expect(quota!.comparison).toEqual({ defaultModel: "quota", comparison: null, unavailable: "not-manual" });
    expect(getSettings(ctx.db).models.routingMode).toBe("quota");

    expect((await call("PATCH", "/api/settings", { models: { routingMode: "manual", defaultProvider: "ollama/qwen3:32b" } })).status).toBe(200);
    tags[0]!.context = 16384;
    const both = await compared();
    expect(both.map((s) => s.modelId)).toEqual(["ollama/qwen4:72b", "ollama/qwen3:32b"]);
    const bumped = both.find((s) => s.modelId === "ollama/qwen3:32b");
    expect(bumped).toBeDefined();
    expect(bumped!.comparison).toEqual({ defaultModel: "ollama/qwen3:32b", comparison: null, unavailable: "same-as-default" });
    expect(bumped!.changedFields).toEqual([{ field: "contextLength", from: 8192, to: 16384 }]);
    // The pending qwen4 card recomputes its comparison against the new manual default instead of keeping stale data.
    expect(both[0]!.comparison.defaultModel).toBe("ollama/qwen3:32b");
  });

  it("names what changed since the previously seen version when a seen model changes again", async () => {
    await suggestions();
    tags.push({ name: "qwen4:72b", digest: "sha256:qwen4-a", context: 262144 });
    const [first] = await compared();
    expect(first!.previousFingerprint).toBeUndefined();
    expect(first!.changedFields).toBeUndefined();

    tags[1] = { name: "qwen4:72b", digest: "sha256:qwen4-b", context: 524288 };
    const [again] = await compared();
    expect(again!.modelId).toBe("ollama/qwen4:72b");
    expect(again!.previousFingerprint).toBe(first!.fingerprint);
    expect(again!.changedFields).toEqual([
      { field: "version", from: "sha256:qwen4-a", to: "sha256:qwen4-b" },
      { field: "contextLength", from: 262144, to: 524288 },
    ]);
    // The newer version replaced the old pending entry: one card, same fingerprint, no duplicate.
    const repeated = await compared();
    expect(repeated).toHaveLength(1);
    expect(repeated[0]!.fingerprint).toBe(again!.fingerprint);
    expect(repeated[0]!.previousFingerprint).toBe(first!.fingerprint);
    expect(readModelUpdatesFile(storeFile()).pending).toHaveLength(1);
  });

  it("keeps the summary a light non-consuming count and the suggestions response additive", async () => {
    await suggestions();
    tags.push({ name: "qwen4:72b", digest: "sha256:qwen4-a", context: 262144 });
    const before = await readFile(storeFile(), "utf8");
    const counted = await summary();
    expect(Object.keys(counted).sort()).toEqual(["baseline", "byProvider", "checkedAt", "count", "enabled", "mutedProviders", "requiresConsent"]);
    expect(counted).toMatchObject({ count: 1, byProvider: { ollama: 1 }, requiresConsent: 0 });
    expect(await readFile(storeFile(), "utf8")).toBe(before);

    const response = await call("GET", "/api/models/suggestions");
    expect(Object.keys(response.data).sort()).toEqual(["baseline", "checkedAt", "enabled", "mutedProviders", "stored", "suggestions"]);
    const [suggestion] = response.data.suggestions as ComparedSuggestion[];
    expect(Object.keys(suggestion!).sort()).toEqual([
      "actions", "autoSwitched", "comparison", "consent", "discoveredAt", "facts", "fingerprint", "id", "modelId",
      "options", "provider", "providerKind", "providerName", "requiresConsent",
    ]);
    const pendingBefore = await readFile(storeFile(), "utf8");
    expect(await summary()).toMatchObject({ count: 1, byProvider: { ollama: 1 } });
    expect(await readFile(storeFile(), "utf8")).toBe(pendingBefore);
  });
});

interface SuggestionStateEntry {
  provider: string; modelId: string; status: string; fingerprint: string; updatedAt: string;
  snoozedUntil?: string; expired: boolean;
}
interface SuggestionStateAnswer {
  entries: SuggestionStateEntry[]; mutedProviders: string[];
  counts: { ignored: number; dismissed: number; snoozed: number; expiredSnoozes: number };
}
const stateList = async (workspace: string | null = ctx.workspaceKey) => {
  const answer = await call("GET", "/api/models/suggestions/state", undefined, workspace);
  expect(answer.status).toBe(200);
  return answer.data as SuggestionStateAnswer;
};

describe("ignored and snoozed suggestion state (#527 Slice 5)", () => {
  it("lists ignored, dismissed and snoozed models with their snooze end, without checking a provider or writing", async () => {
    await suggestions();
    tags.push({ name: "qwen4:72b", digest: "sha256:qwen4-a", context: 262144 });
    tags.push({ name: "qwen5:32b", digest: "sha256:qwen5-a", context: 131072 });
    const [ignored, snoozedModel] = (await suggestions()).suggestions;
    expect(ignored).toBeDefined();
    expect(snoozedModel).toBeDefined();
    expect((await call("POST", "/api/models/suggestions/ignore", bodyOf(ignored!))).status).toBe(200);
    const past = new Date(Date.now() - 60_000).toISOString();
    expect((await call("POST", "/api/models/suggestions/snooze", { ...bodyOf(snoozedModel!), until: past })).status).toBe(200);

    const before = await readFile(storeFile(), "utf8"), hits = ollamaHits;
    // A plain read: no workspace key needed, no provider asked, nothing written.
    const view = await stateList(null);
    expect(ollamaHits).toBe(hits);
    expect(await readFile(storeFile(), "utf8")).toBe(before);
    expect(Object.keys(view).sort()).toEqual(["counts", "entries", "mutedProviders"]);
    expect(view.counts).toEqual({ ignored: 1, dismissed: 0, snoozed: 1, expiredSnoozes: 1 });
    expect(view.entries.map((entry) => `${entry.provider}/${entry.modelId}/${entry.status}`)).toEqual([
      "ollama/ollama/qwen4:72b/ignored",
      "ollama/ollama/qwen5:32b/snoozed",
    ]);
    expect(view.entries[0]).toMatchObject({ expired: false, fingerprint: ignored!.fingerprint });
    expect("snoozedUntil" in view.entries[0]!).toBe(false);
    expect(view.entries[1]).toMatchObject({ expired: true, snoozedUntil: past, fingerprint: snoozedModel!.fingerprint });

    // A muted provider is listed too, and the read still consumes no suggestion.
    expect((await call("POST", "/api/models/providers/ollama/mute")).status).toBe(200);
    expect(await stateList()).toMatchObject({ mutedProviders: ["ollama"] });
    expect(await summary()).toMatchObject({ count: 0, byProvider: {} });
  });

  it("drops an expired snooze on the next recorded check and asks again, while the summary stays non-consuming", async () => {
    await suggestions();
    tags.push({ name: "qwen4:72b", digest: "sha256:qwen4-a", context: 262144 });
    const [found] = (await suggestions()).suggestions;
    expect(found).toBeDefined();
    // Long enough for the two looks below, also on a busy computer.
    const until = new Date(Date.now() + 1500).toISOString();
    expect((await call("POST", "/api/models/suggestions/snooze", { ...bodyOf(found!), until })).status).toBe(200);

    // While the snooze runs, the summary counts nothing and the stored decision is the snooze.
    const countedWhileSnoozed = await summary();
    expect(Object.keys(countedWhileSnoozed).sort()).toEqual(["baseline", "byProvider", "checkedAt", "count", "enabled", "mutedProviders", "requiresConsent"]);
    expect(countedWhileSnoozed).toMatchObject({ count: 0 });
    expect(JSON.parse(await readFile(storeFile(), "utf8")).state.decisions.ollama["ollama/qwen4:72b"]).toMatchObject({ status: "snoozed", snoozedUntil: until });

    // After the end the summary counts the model again and still writes nothing.
    let seen: SummaryAnswer | undefined;
    for (let tries = 0; tries < 60 && !(seen && seen.count > 0); tries++) {
      await sleep(50);
      seen = await summary();
    }
    expect(seen).toMatchObject({ count: 1, byProvider: { ollama: 1 } });
    const beforeSummary = await readFile(storeFile(), "utf8");
    await summary();
    expect(await readFile(storeFile(), "utf8")).toBe(beforeSummary);
    // The state list still shows the expired snooze with its end until a recorded check prunes it.
    expect(await stateList()).toMatchObject({
      counts: { ignored: 0, dismissed: 0, snoozed: 1, expiredSnoozes: 1 },
      entries: [expect.objectContaining({ modelId: "ollama/qwen4:72b", status: "snoozed", snoozedUntil: until, expired: true })],
    });

    // A read without the workspace key announces the model but cannot write: the expired decision stays.
    const peek = await call("GET", "/api/models/suggestions", undefined, null);
    expect(peek.data).toMatchObject({ stored: false });
    expect(peek.data.suggestions.map((s: ModelUpdateSuggestion) => s.modelId)).toEqual(["ollama/qwen4:72b"]);
    expect(JSON.parse(await readFile(storeFile(), "utf8")).state.decisions.ollama["ollama/qwen4:72b"]).toBeDefined();

    // The recorded check announces it and drops the expired snooze in the same write.
    const back = await suggestions();
    expect(back.suggestions.map((s) => s.modelId)).toEqual(["ollama/qwen4:72b"]);
    expect(JSON.parse(await readFile(storeFile(), "utf8")).state.decisions.ollama?.["ollama/qwen4:72b"]).toBeUndefined();
    expect(await stateList()).toMatchObject({ entries: [], mutedProviders: [], counts: { ignored: 0, dismissed: 0, snoozed: 0, expiredSnoozes: 0 } });
    // The announced card is pending now: summary counts it without consuming it, and another read returns it once.
    expect(await summary()).toMatchObject({ count: 1, byProvider: { ollama: 1 } });
    expect((await suggestions()).suggestions.map((s) => s.modelId)).toEqual(["ollama/qwen4:72b"]);
    expect(readModelUpdatesFile(storeFile()).pending).toHaveLength(1);
  });

  it("reopens one ignored or snoozed model so the next check announces it again, audited as user_direct", async () => {
    await suggestions();
    // A manual default that the catalog lists, so the reopened suggestion carries a verified comparison.
    expect((await call("PATCH", "/api/settings", { models: { defaultProvider: "ollama/qwen3:32b" } })).status).toBe(200);
    tags.push({ name: "qwen4:72b", digest: "sha256:qwen4-a", context: 262144 });
    const [found] = (await suggestions()).suggestions;
    expect(found).toBeDefined();
    expect((await call("POST", "/api/models/suggestions/ignore", bodyOf(found!))).status).toBe(200);
    expect((await suggestions()).suggestions).toEqual([]);

    // Without the header X-Solum-Request: 1 the request is refused (403) before anything is read.
    const before = await readFile(storeFile(), "utf8"), auditBefore = ctx.db.listAudit({ limit: 500 }).length;
    const refused = await fetch(`http://127.0.0.1:${ctx.port}/api/models/suggestions/unignore`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Solum-Workspace": ctx.workspaceKey },
      body: JSON.stringify({ provider: "ollama", modelId: "ollama/qwen4:72b" }),
    });
    expect(refused.status).toBe(403);
    expect((await refused.json() as { error: string }).error).toMatch(/X-Solum-Request: 1/);
    expect(await readFile(storeFile(), "utf8")).toBe(before);
    expect(ctx.db.listAudit({ limit: 500 }).length).toBe(auditBefore);

    // A bad provider or modelId is 400, and another (or no) workspace key is 409; nothing changes or is audited.
    for (const bad of [
      {}, { provider: "", modelId: "ollama/qwen4:72b" }, { provider: "ollama", modelId: "  " },
      { provider: 7, modelId: "ollama/qwen4:72b" }, { provider: "ollama", modelId: "a".repeat(201) },
    ] as unknown[]) {
      expect((await call("POST", "/api/models/suggestions/unignore", bad)).status, JSON.stringify(bad).slice(0, 60)).toBe(400);
    }
    expect((await call("POST", "/api/models/suggestions/unignore", { provider: "ollama", modelId: "ollama/qwen4:72b" }, null)).status).toBe(409);
    expect((await call("POST", "/api/models/suggestions/unignore", { provider: "ollama", modelId: "ollama/qwen4:72b" }, "another-workspace")).status).toBe(409);
    expect(await readFile(storeFile(), "utf8")).toBe(before);
    expect(ctx.db.listAudit({ limit: 500 }).length).toBe(auditBefore);

    // Reopening clears the ignore and drops the seen record, records the change as the user's own, and asks no provider.
    const hits = ollamaHits;
    const reopened = await call("POST", "/api/models/suggestions/unignore", { provider: "ollama", modelId: "ollama/qwen4:72b" });
    expect(reopened.status).toBe(200);
    expect(reopened.data.reopened).toBe(true);
    expect(reopened.data.state.decisions.ollama?.["ollama/qwen4:72b"]).toBeUndefined();
    expect(ollamaHits).toBe(hits);
    const audit = ctx.db.listAudit({ limit: 500 });
    expect(audit.length).toBe(auditBefore + 1);
    expect(audit.some((entry) => entry.action === "settings_change" && entry.provenance === "user_direct" && entry.actor === "desktop_ui"
      && entry.allowed && entry.target.includes("ollama/qwen4:72b"))).toBe(true);

    // The next check announces it again with the verified comparison and no stale previousFingerprint.
    const [again] = await compared();
    expect(again!.modelId).toBe("ollama/qwen4:72b");
    expect(again!.previousFingerprint).toBeUndefined();
    expect(again!.comparison.defaultModel).toBe("ollama/qwen3:32b");
    expect(again!.comparison.comparison).toMatchObject({
      fromModelId: "ollama/qwen3:32b", toModelId: "ollama/qwen4:72b", contextLength: { from: 8192, to: 262144, delta: 253952 },
    });
    expect((await call("POST", "/api/models/suggestions/dismiss", bodyOf(again!))).status).toBe(200);
    expect((await suggestions()).suggestions).toEqual([]);
    // Clear the test's own dismissal so the later state counts contain only the snooze under test.
    expect((await call("POST", "/api/models/suggestions/clear", { provider: "ollama", modelId: "ollama/qwen4:72b" })).status).toBe(200);

    // A model with no decision changes nothing, answers reopened: false and leaves no audit entry.
    const noop = await call("POST", "/api/models/suggestions/unignore", { provider: "ollama", modelId: "ollama/qwen9:1b" });
    expect(noop.status).toBe(200);
    expect(noop.data.reopened).toBe(false);
    expect(ctx.db.listAudit({ limit: 500 }).length).toBe(auditBefore + 1);

    // A snoozed model comes back at once when it is reopened, before the snooze would end.
    tags.push({ name: "qwen5:32b", digest: "sha256:qwen5-a", context: 131072 });
    const [next] = (await suggestions()).suggestions;
    expect(next).toBeDefined();
    expect((await call("POST", "/api/models/suggestions/snooze", { ...bodyOf(next!), until: "2099-01-01T00:00:00.000Z" })).status).toBe(200);
    expect((await suggestions()).suggestions).toEqual([]);
    expect(await stateList()).toMatchObject({ counts: { ignored: 0, dismissed: 0, snoozed: 1, expiredSnoozes: 0 } });
    const fromSnooze = await call("POST", "/api/models/suggestions/unignore", bodyOf(next!));
    expect(fromSnooze.status).toBe(200);
    expect(fromSnooze.data.reopened).toBe(true);
    expect((await suggestions()).suggestions.map((s) => s.modelId)).toEqual(["ollama/qwen5:32b"]);

    // A provider that is still muted keeps the reopened model quiet: reopening does not unmute it.
    expect((await call("POST", "/api/models/suggestions/snooze", { ...bodyOf(next!), until: "2099-01-01T00:00:00.000Z" })).status).toBe(200);
    expect((await call("POST", "/api/models/providers/ollama/mute")).status).toBe(200);
    expect((await call("POST", "/api/models/suggestions/unignore", bodyOf(next!))).status).toBe(200);
    expect((await suggestions()).suggestions).toEqual([]);
    expect((await call("DELETE", "/api/models/providers/ollama/mute")).status).toBe(200);
    expect((await suggestions()).suggestions).toEqual([]);
    expect(await stateList()).toMatchObject({ entries: [], mutedProviders: [], counts: { ignored: 0, dismissed: 0, snoozed: 0, expiredSnoozes: 0 } });
  });
});

describe("pending suggestion durability across re-open and daemon restart (#527 Slice FQ)", () => {
  it("keeps the same undecided card across re-open and restart, replaces a newer version once, and clears it on dismiss", async () => {
    await suggestions();
    tags.push({ name: "qwen4:72b", digest: "sha256:qwen4-a", context: 262144 });
    const firstAnswer = await suggestions();
    expect(firstAnswer.suggestions).toHaveLength(1);
    const first = firstAnswer.suggestions[0] as ComparedSuggestion;
    expect(JSON.parse(await readFile(storeFile(), "utf8")).pending).toHaveLength(1);

    // Closing and re-opening Settings calls GET again: the undecided card is still there, with the same identity.
    const reopened = await suggestions();
    expect(reopened.suggestions).toHaveLength(1);
    expect(reopened.suggestions[0]).toMatchObject({
      id: first.id, fingerprint: first.fingerprint, discoveredAt: first.discoveredAt, comparison: first.comparison,
    });

    // A real daemon restart reloads model-updates.json and returns the very same card, not a fresh or duplicate one.
    await restartDaemon();
    const restarted = await suggestions();
    expect(restarted).toMatchObject({ baseline: false, enabled: true, stored: true });
    expect(restarted.suggestions).toHaveLength(1);
    expect(restarted.suggestions[0]).toMatchObject({
      id: first.id, fingerprint: first.fingerprint, discoveredAt: first.discoveredAt, comparison: first.comparison,
    });
    const afterRestart = await readFile(storeFile(), "utf8");
    expect(await summary()).toMatchObject({ count: 1, byProvider: { ollama: 1 } });
    expect(await readFile(storeFile(), "utf8")).toBe(afterRestart);

    // A newer version of the same provider + model replaces the pending entry instead of adding a second card.
    tags[1] = { name: "qwen4:72b", digest: "sha256:qwen4-b", context: 524288 };
    const updated = await suggestions();
    expect(updated.suggestions).toHaveLength(1);
    const bumped = updated.suggestions[0]!;
    expect(bumped).toMatchObject({ modelId: first.modelId, previousFingerprint: first.fingerprint });
    expect(bumped.fingerprint).not.toBe(first.fingerprint);
    expect(bumped.changedFields).toEqual([
      { field: "version", from: "sha256:qwen4-a", to: "sha256:qwen4-b" },
      { field: "contextLength", from: 262144, to: 524288 },
    ]);
    const rawUpdated = JSON.parse(await readFile(storeFile(), "utf8"));
    expect(rawUpdated.pending).toHaveLength(1);
    expect(rawUpdated.pending[0]).toMatchObject({ modelId: first.modelId, fingerprint: bumped.fingerprint });

    await restartDaemon();
    const bumpedAfterRestart = await suggestions();
    expect(bumpedAfterRestart.suggestions).toHaveLength(1);
    expect(bumpedAfterRestart.suggestions[0]).toMatchObject({
      id: bumped.id, fingerprint: bumped.fingerprint, previousFingerprint: first.fingerprint,
      changedFields: bumped.changedFields,
    });

    // Dismiss removes the pending entry; the empty state survives another restart and the summary stays at zero.
    const dismissed = await call("POST", "/api/models/suggestions/dismiss", bodyOf(bumpedAfterRestart.suggestions[0]!));
    expect(dismissed.status).toBe(200);
    expect(readModelUpdatesFile(storeFile()).pending).toEqual([]);
    await restartDaemon();
    expect((await suggestions()).suggestions).toEqual([]);
    expect(await summary()).toMatchObject({ count: 0, byProvider: {} });
  });

  it("clears pending on ignore, snooze, dismiss-all and mute, while summary never consumes a pending card", async () => {
    await suggestions();
    tags.push(
      { name: "qwen4:72b", digest: "sha256:qwen4-a", context: 262144 },
      { name: "qwen5:32b", digest: "sha256:qwen5-a", context: 131072 },
      { name: "qwen6:14b", digest: "sha256:qwen6-a", context: 65536 },
      { name: "qwen7:7b", digest: "sha256:qwen7-a", context: 32768 },
    );
    const queued = (await suggestions()).suggestions;
    expect(queued.map((s) => s.modelId)).toEqual([
      "ollama/qwen4:72b", "ollama/qwen5:32b", "ollama/qwen6:14b", "ollama/qwen7:7b",
    ]);
    const find = (modelId: string) => queued.find((s) => s.modelId === modelId)!;
    const pendingBefore = await readFile(storeFile(), "utf8");
    expect(await summary()).toMatchObject({ count: 4, byProvider: { ollama: 4 } });
    expect(await readFile(storeFile(), "utf8")).toBe(pendingBefore);

    expect((await call("POST", "/api/models/suggestions/ignore", bodyOf(find("ollama/qwen4:72b")))).status).toBe(200);
    expect((await suggestions()).suggestions.map((s) => s.modelId)).toEqual([
      "ollama/qwen5:32b", "ollama/qwen6:14b", "ollama/qwen7:7b",
    ]);

    expect((await call("POST", "/api/models/suggestions/snooze", {
      ...bodyOf(find("ollama/qwen5:32b")), until: "2099-01-01T00:00:00.000Z",
    })).status).toBe(200);
    expect((await suggestions()).suggestions.map((s) => s.modelId)).toEqual([
      "ollama/qwen6:14b", "ollama/qwen7:7b",
    ]);

    expect((await call("POST", "/api/models/suggestions/dismiss-all", {
      suggestions: [bodyOf(find("ollama/qwen6:14b")), bodyOf(find("ollama/qwen7:7b"))],
    })).status).toBe(200);
    expect(readModelUpdatesFile(storeFile()).pending).toEqual([]);
    expect((await suggestions()).suggestions).toEqual([]);
    expect(await summary()).toMatchObject({ count: 0, byProvider: {} });

    // Muting a provider drops its pending cards too; unmuting does not resurface the silently recorded models.
    tags.push(
      { name: "qwen8:7b", digest: "sha256:qwen8-a", context: 32768 },
      { name: "qwen9:3b", digest: "sha256:qwen9-a", context: 16384 },
    );
    expect((await suggestions()).suggestions.map((s) => s.modelId)).toEqual(["ollama/qwen8:7b", "ollama/qwen9:3b"]);
    expect((await call("POST", "/api/models/providers/ollama/mute")).status).toBe(200);
    expect(readModelUpdatesFile(storeFile()).pending).toEqual([]);
    expect((await suggestions()).suggestions).toEqual([]);
    expect((await call("DELETE", "/api/models/providers/ollama/mute")).status).toBe(200);
    expect((await suggestions()).suggestions).toEqual([]);
  });

  it("hides pending through an outage or model removal without deleting it, refreshes same-fingerprint facts, and restores it", async () => {
    await suggestions();
    tags.push({ name: "qwen4:72b", digest: "sha256:qwen4-a", context: 262144 });
    const first = (await suggestions()).suggestions[0]!;
    expect(first).toBeDefined();

    // Change only non-fingerprinted facts stored on the pending card; the current verified catalog refreshes them.
    const store = readModelUpdatesFile(storeFile());
    expect(store.pending).toHaveLength(1);
    store.pending[0]!.facts = { ...store.pending[0]!.facts, name: "Stale display name", pricingNote: "$0 stale" };
    writeModelUpdatesFile(storeFile(), store);
    const refreshed = await suggestions();
    expect(refreshed.suggestions).toHaveLength(1);
    expect(refreshed.suggestions[0]).toMatchObject({
      id: first.id, fingerprint: first.fingerprint, discoveredAt: first.discoveredAt,
      facts: { name: "qwen4:72b", pricingNote: null },
    });
    expect(readModelUpdatesFile(storeFile()).pending[0]!.facts).toMatchObject({ name: "qwen4:72b", pricingNote: null });

    // A temporary outage hides the card from active suggestions and the summary but leaves it on disk.
    process.env.OLLAMA_HOST = "127.0.0.1:1";
    expect((await suggestions()).suggestions).toEqual([]);
    expect(readModelUpdatesFile(storeFile()).pending).toHaveLength(1);
    expect(await summary()).toMatchObject({ count: 0, byProvider: {} });
    process.env.OLLAMA_HOST = `127.0.0.1:${ollamaPort}`;
    const afterOutage = await suggestions();
    expect(afterOutage.suggestions).toHaveLength(1);
    expect(afterOutage.suggestions[0]).toMatchObject({ id: first.id, fingerprint: first.fingerprint, discoveredAt: first.discoveredAt });

    // Removing the model hides it without deleting the durable entry; putting it back restores the same card.
    const saved = tags.find((tag) => tag.name === "qwen4:72b")!;
    tags = tags.filter((tag) => tag.name !== "qwen4:72b");
    expect((await suggestions()).suggestions).toEqual([]);
    expect(readModelUpdatesFile(storeFile()).pending).toHaveLength(1);
    tags.push(saved);
    const restored = await suggestions();
    expect(restored.suggestions).toHaveLength(1);
    expect(restored.suggestions[0]).toMatchObject({ id: first.id, fingerprint: first.fingerprint, discoveredAt: first.discoveredAt });
  });

  it("hides pending CLI cards under local-only or a removed CLI without deleting them, and restores them when eligible", async () => {
    await suggestions();
    const opencode = path.join(binDir, "opencode");
    let installed = "";
    const installOpenCode = async () => {
      installed = runnable(opencode, `#!${process.execPath}\n`);
    };
    await installOpenCode();

    const discovered = await suggestions();
    const open = discovered.suggestions.filter((s) => s.provider !== "ollama");
    expect(open.length).toBeGreaterThan(0);
    const one = open[0]!;
    expect(readModelUpdatesFile(storeFile()).pending.filter((s) => s.provider !== "ollama")).toHaveLength(open.length);

    // Local-only settings exclude the CLI catalog: its pending cards are hidden but retained on disk.
    expect((await call("PATCH", "/api/settings", { privacy: { homeLocalOnly: true } })).status).toBe(200);
    expect((await suggestions()).suggestions).toEqual([]);
    expect(readModelUpdatesFile(storeFile()).pending.filter((s) => s.provider !== "ollama")).toHaveLength(open.length);
    const localOnlyStore = await readFile(storeFile(), "utf8");
    expect(await summary()).toMatchObject({ count: 0, byProvider: {} });
    expect(await readFile(storeFile(), "utf8")).toBe(localOnlyStore);

    // Leaving local-only brings back the same cards with their original identity, without duplicates.
    expect((await call("PATCH", "/api/settings", { privacy: { homeLocalOnly: false } })).status).toBe(200);
    const restored = (await suggestions()).suggestions.filter((s) => s.provider !== "ollama");
    expect(restored.map((s) => s.id).sort()).toEqual(open.map((s) => s.id).sort());
    expect(restored.find((s) => s.id === one.id)).toMatchObject({ fingerprint: one.fingerprint, discoveredAt: one.discoveredAt });

    // Removing the CLI hides the cards and keeps them; installing it again restores them.
    removeProgram(installed);
    expect((await suggestions()).suggestions.filter((s) => s.provider !== "ollama")).toEqual([]);
    expect(readModelUpdatesFile(storeFile()).pending.filter((s) => s.provider !== "ollama")).toHaveLength(open.length);
    await installOpenCode();
    const backAgain = (await suggestions()).suggestions.filter((s) => s.provider !== "ollama");
    expect(backAgain.map((s) => s.id).sort()).toEqual(open.map((s) => s.id).sort());
  });
});

describe("a new-model check while Solum is incognito", () => {
  const enter = async () => {
    expect((await call("PUT", "/api/incognito", {})).status).toBe(200);
    return (await call("GET", "/api/incognito")).data.incognito.mark as string;
  };
  const leave = async (mark: string) => expect((await call("DELETE", "/api/incognito", { mark })).status).toBe(200);

  it("records no snapshot, decision or snooze, and records again once the session has ended", async () => {
    expect(existsSync(storeFile())).toBe(false);
    const mark = await enter();
    const during = await suggestions();
    // The answer still says what it would record; the workspace keeps nothing of it.
    expect(during).toMatchObject({ stored: false, baseline: true, enabled: true });
    expect(existsSync(storeFile())).toBe(false);
    // A decision list and a summary read the same way, and record nothing either.
    expect((await call("GET", "/api/models/suggestions/state")).status).toBe(200);
    expect((await call("GET", "/api/models/suggestions/summary")).status).toBe(200);
    expect(existsSync(storeFile())).toBe(false);
    await leave(mark);
    expect((await suggestions()).stored).toBe(true);
    expect(existsSync(storeFile())).toBe(true);
  });

  it("records nothing when the session begins while the provider check is still reading", async () => {
    let open: () => void = () => {};
    gate = new Promise<void>((resolve) => { open = resolve; });
    // The session is asked again after the asynchronous check, so a check that began before it records nothing either.
    const pending = suggestions();
    const mark = await enter();
    open();
    const answer = await pending;
    gate = undefined;
    expect(answer).toMatchObject({ stored: false, baseline: true });
    expect(existsSync(storeFile())).toBe(false);
    // The next check of the live workspace records what it sees, as before.
    await leave(mark);
    expect((await suggestions()).stored).toBe(true);
  });

  it("records nothing for a check that waited in the queue when the session began meanwhile", async () => {
    let open: () => void = () => {};
    gate = new Promise<void>((resolve) => { open = resolve; });
    // Two checks at once: the second waits for the first, and the session begins while both are still reading.
    const first = suggestions(), second = suggestions();
    const mark = await enter();
    open();
    const answers = await Promise.all([first, second]);
    gate = undefined;
    expect(answers.map((answer) => answer.stored)).toEqual([false, false]);
    expect(existsSync(storeFile())).toBe(false);
    // The next check of the live workspace records what it sees, once.
    await leave(mark);
    expect(await suggestions()).toMatchObject({ stored: true, baseline: true });
    expect(readModelUpdatesFile(storeFile()).snapshot.providers.ollama).toBeDefined();
  });
});

describe("in-flight model notice scope", () => {
  const ownerCall = (signal: AbortSignal = new AbortController().signal) => ({ ctx, params: ["ollama"], body: {}, signal, asked: true, workspaceSeen: ctx.workspaceKey });
  it("does not apply a queued provider decision after its caller aborts", async () => {
    await suggestions();
    const gate = holdNextTags(), controller = new AbortController();
    const reading = modelSuggestions(ownerCall());
    await gate.reached;
    const writing = muteModelProvider(ownerCall(controller.signal));
    const checked = expect(writing).rejects.toThrow();
    controller.abort(); gate.release();
    await reading; await checked;
    expect(readModelUpdatesFile(storeFile()).state.mutedProviders).toEqual([]);
  });
  it("does not apply a queued provider decision after the workspace generation changes", async () => {
    await suggestions();
    const gate = holdNextTags(), original = ctx.workspaceKey;
    const reading = modelSuggestions(ownerCall());
    const checkReading = expect(reading).rejects.toThrow();
    await gate.reached;
    const writing = muteModelProvider(ownerCall());
    const checkWriting = expect(writing).rejects.toThrow();
    try { ctx.workspaceKey = "replaced-workspace"; gate.release(); await Promise.all([checkReading, checkWriting]); }
    finally { ctx.workspaceKey = original; gate.release(); }
    expect(readModelUpdatesFile(storeFile()).state.mutedProviders).toEqual([]);
  });
  it("does not persist a metadata result after notices are disabled while it waits", async () => {
    await suggestions(); const before = await readFile(storeFile(), "utf8");
    tags.push({ name: "qwen4:72b", digest: "sha256:qwen4-a", context: 262144 });
    const gate = holdNextTags();
    const reading = modelSuggestions(ownerCall());
    const checked = expect(reading).rejects.toThrow();
    await gate.reached; ctx.db.setSetting("models.newModelNotices", false); gate.release();
    await checked; expect(await readFile(storeFile(), "utf8")).toBe(before);
  });
  it("does not return a stale summary after its policy changes during the catalog read", async () => {
    await suggestions(); const before = await readFile(storeFile(), "utf8");
    tags.push({ name: "qwen4:72b", digest: "sha256:qwen4-a", context: 262144 });
    const gate = holdNextTags();
    const reading = modelSuggestionSummary(ownerCall());
    const checked = expect(reading).rejects.toThrow();
    await gate.reached; ctx.db.setSetting("privacy.homeLocalOnly", true); gate.release();
    await checked; expect(await readFile(storeFile(), "utf8")).toBe(before);
  });
});


it("does not persist or return stale discovery when Incognito begins and detection is switched off during a read", async () => {
  const held = holdNextTags();
  const pending = call("GET", "/api/models/suggestions");
  await held.reached;
  try {
    expect((await call("PUT", "/api/incognito", {})).status).toBe(200);
    // Direct user settings edits remain available during a session.
    ctx.db.setSetting("models.newModelNotices", false);
  } finally { held.release(); }
  const refused = await pending;
  expect(refused.status).toBe(409);
  expect(refused.data.suggestions).toBeUndefined();
  expect(existsSync(storeFile())).toBe(false);
  const mark = (await call("GET", "/api/incognito")).data.incognito.mark;
  expect((await call("DELETE", "/api/incognito", {mark})).status).toBe(200);
  expect(await suggestions()).toMatchObject({enabled:false,stored:false,suggestions:[]});
});

it("does not record a read that spans a complete Incognito session", async () => {
  const held = holdNextTags(), pending = call("GET", "/api/models/suggestions");
  await held.reached;
  try {
    expect((await call("PUT", "/api/incognito", {})).status).toBe(200);
    const mark = (await call("GET", "/api/incognito")).data.incognito.mark;
    expect((await call("DELETE", "/api/incognito", {mark})).status).toBe(200);
  } finally { held.release(); }
  expect((await pending).data).toMatchObject({stored:false});
  expect(existsSync(storeFile())).toBe(false);
  expect((await suggestions()).stored).toBe(true);
});

it("does not record an in-flight model check once daemon shutdown starts", async () => {
  const held = holdNextTags();
  const pending = modelSuggestions({ctx,params:[],body:{},asked:true,workspaceSeen:ctx.workspaceKey,signal:new AbortController().signal});
  const rejected = expect(pending).rejects.toThrow();
  await held.reached;
  try { ctx.closing!.abort(); } finally { held.release(); }
  await rejected;
  expect(existsSync(storeFile())).toBe(false);
});
