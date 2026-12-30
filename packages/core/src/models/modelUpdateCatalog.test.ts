import { describe, expect, it } from "vitest";
import type { ModelProviderInfo } from "../types.js";
import type { LocalModels } from "./localModels.js";
import {
  catalogsFromDetectedModels, catalogsFromLocalModels, modelUpdatePolicy, OLLAMA_PROVIDER,
} from "./modelUpdateCatalog.js";
import {
  diffModelCatalogs, emptyModelUpdateState, forgetSeenModel, modelFingerprint, snoozeModel,
} from "./modelUpdates.js";

const at = (iso = "2026-12-30T00:00:00.000Z") => new Date(iso);

const openCode = (model: string, name: string, extra: Partial<ModelProviderInfo> = {}): ModelProviderInfo => ({
  id: `opencode/${model}`, name: `${name} (OpenCode)`, kind: "cli", command: "opencode", model,
  available: true, note: "Runs through the opencode command.", ...extra,
});

const cli = (id: string, name: string, extra: Partial<ModelProviderInfo> = {}): ModelProviderInfo => ({
  id, name, kind: "cli", command: id, available: true, note: "Runs through the command.", efforts: ["low", "medium", "high"], takesModel: true, ...extra,
});

function localOllama(models: LocalModels["models"], extra: Partial<LocalModels> = {}): LocalModels {
  return {
    state: "ready", address: "127.0.0.1:11434", endpoint: "http://127.0.0.1:11434", elsewhere: false, commandFound: true,
    version: "0.9.0", models, loadedKnown: true, listedBytes: null, freeBytes: null, ...extra,
  };
}

const tag = (name: string, extra: Partial<LocalModels["models"][number]> = {}): LocalModels["models"][number] => ({
  name, location: "this-computer", sizeBytes: 1_000_000, digest: `sha256:${name}`, family: "llama",
  parameterSize: "8B", quantization: "Q4_K_M", modifiedAt: "2026-12-29T00:00:00.000Z", contextLength: 8192,
  capabilities: ["completion"], loaded: null, ...extra,
});

describe("provider catalogs for new model detection (#527)", () => {
  it("groups OpenCode's per-model entries into one provider and invents no model for a CLI that lists none", () => {
    const catalogs = catalogsFromDetectedModels([
      { id: "solum-local", name: "Solum Local", kind: "builtin", available: true, note: "Offline workspace search." },
      cli("claude", "Claude"),
      cli("codex", "Codex", { available: false }),
      openCode("mimo-v2.6-flash-free", "MiMo V2.6 Flash"),
      openCode("big-pickle", "Big Pickle", { learns: true }),
    ]);
    expect(catalogs).toHaveLength(1);
    expect(catalogs[0]).toMatchObject({ provider: "opencode", kind: "cli", name: "OpenCode" });
    expect(catalogs[0]!.models).toEqual([
      { id: "opencode/mimo-v2.6-flash-free", name: "MiMo V2.6 Flash" },
      { id: "opencode/big-pickle", name: "Big Pickle", learns: true },
    ]);
  });

  it("takes the models that an account CLI lists itself, with Fast as a fact of one and not as a model of its own", () => {
    const codex = cli("codex", "Codex"), claude = cli("claude", "Claude");
    const catalogs = catalogsFromDetectedModels([
      codex, claude,
      { ...codex, id: "codex/gpt-a", model: "gpt-a", name: "GPT A (Codex)" }, { ...codex, id: "codex/gpt-a/fast", model: "gpt-a", name: "GPT A (Codex) · Fast", serviceTier: "fast" },
      { ...codex, id: "codex/gpt-b", model: "gpt-b", name: "gpt-b (Codex)", efforts: [] },
      { ...claude, id: "claude/opus", model: "opus", name: "Claude Opus (latest)" },
    ]);
    expect(catalogs).toEqual([
      { provider: "codex", kind: "cli", name: "Codex", silentAtFirst: true, models: [{ id: "codex/gpt-a", name: "GPT A", fast: true, efforts: ["low", "medium", "high"] }, { id: "codex/gpt-b", name: "gpt-b" }] },
      { provider: "claude", kind: "cli", name: "Claude", silentAtFirst: true, models: [{ id: "claude/opus", name: "Claude Opus (latest)", efforts: ["low", "medium", "high"] }] },
    ]);
    // An account that is met for the first time is no news. What it gets later is.
    const before = diffModelCatalogs({ catalogs: catalogsFromLocalModels(localOllama([tag("a:1b")])), now: at() });
    const met = diffModelCatalogs({ catalogs, snapshot: before.snapshot, now: at() });
    expect([met.baseline, met.suggestions]).toEqual([false, []]);
    const more = [{ ...catalogs[0]!, models: [...catalogs[0]!.models, { id: "codex/gpt-c" }] }];
    expect(diffModelCatalogs({ catalogs: more, snapshot: met.snapshot, now: at() }).suggestions.map(({ modelId }) => modelId)).toEqual(["codex/gpt-c"]);
  });

  it("keeps verified capabilities of a detected model and drops duplicate entries", () => {
    const catalogs = catalogsFromDetectedModels([
      openCode("a", "A", { efforts: ["low", "high"] }),
      openCode("a", "A again"),
    ]);
    expect(catalogs[0]!.models).toEqual([{ id: "opencode/a", name: "A", efforts: ["low", "high"] }]);
  });

  it("builds the Ollama catalog from local tags: digest is the version, context length is kept, unknown placement is left out", () => {
    const catalogs = catalogsFromLocalModels(localOllama([
      tag("qwen3:32b"),
      tag("qwen3:32b"),
      tag("gemma3:4b", { digest: null, contextLength: null }),
      tag("mystery:1b", { location: "unknown" }),
    ]));
    expect(catalogs).toHaveLength(1);
    expect(catalogs[0]).toMatchObject({ provider: OLLAMA_PROVIDER, kind: "local", name: "Ollama" });
    expect(catalogs[0]!.models).toEqual([
      { id: "ollama/qwen3:32b", name: "qwen3:32b", version: "sha256:qwen3:32b", contextLength: 8192, learns: false },
      { id: "ollama/gemma3:4b", name: "gemma3:4b", learns: false },
    ]);
  });

  it("makes an Ollama at another computer an api provider, and an Ollama with nothing listed no catalog", () => {
    expect(catalogsFromLocalModels(localOllama([tag("qwen3:32b")], { elsewhere: true }))[0]).toMatchObject({ provider: "ollama", kind: "api" });
    expect(catalogsFromLocalModels(localOllama([]))).toEqual([]);
    expect(catalogsFromLocalModels(localOllama([], { state: "stopped" }))).toEqual([]);
  });

  it("announces a newly appeared Ollama tag once, and a re-pulled tag as a new version", () => {
    const before = catalogsFromLocalModels(localOllama([tag("qwen3:32b")]));
    const base = diffModelCatalogs({ catalogs: before, now: at() });
    expect(base.baseline).toBe(true);
    expect(base.suggestions).toEqual([]);

    const after = catalogsFromLocalModels(localOllama([
      tag("qwen3:32b"),
      tag("qwen4:72b", { contextLength: 262_144, digest: "sha256:qwen4-a" }),
    ]));
    const found = diffModelCatalogs({ catalogs: after, snapshot: base.snapshot, now: at("2026-12-30T01:00:00.000Z") });
    expect(found.suggestions).toHaveLength(1);
    expect(found.suggestions[0]).toMatchObject({
      provider: "ollama", providerName: "Ollama", providerKind: "local", modelId: "ollama/qwen4:72b",
      autoSwitched: false, requiresConsent: false,
      facts: { name: "qwen4:72b", version: "sha256:qwen4-a", contextLength: 262_144, efforts: [], fast: null, learns: false },
      options: { reasoning: false, fast: false },
    });
    expect(diffModelCatalogs({ catalogs: after, snapshot: found.snapshot, now: at("2026-12-30T02:00:00.000Z") }).suggestions).toEqual([]);

    const repulled = catalogsFromLocalModels(localOllama([
      tag("qwen3:32b", { digest: "sha256:qwen3-b" }),
      tag("qwen4:72b", { contextLength: 262_144, digest: "sha256:qwen4-a" }),
    ]));
    const bumped = diffModelCatalogs({ catalogs: repulled, snapshot: found.snapshot, now: at("2026-12-30T03:00:00.000Z") });
    expect(bumped.suggestions.map((s) => s.modelId)).toEqual(["ollama/qwen3:32b"]);
    expect(bumped.suggestions[0]!.fingerprint).not.toBe(modelFingerprint("ollama", after[0]!.models[0]!));
  });

  it("flags a new OpenCode model whose terms say it learns and gates the switch behind consent", () => {
    const base = diffModelCatalogs({ catalogs: catalogsFromDetectedModels([openCode("a", "A")]), now: at() });
    const next = diffModelCatalogs({
      catalogs: catalogsFromDetectedModels([openCode("a", "A"), openCode("big-pickle", "Big Pickle", { learns: true })]),
      snapshot: base.snapshot, now: at("2026-12-30T01:00:00.000Z"),
    });
    expect(next.suggestions.map((s) => s.modelId)).toEqual(["opencode/big-pickle"]);
    expect(next.suggestions[0]).toMatchObject({ requiresConsent: true, consent: "learns-training", providerKind: "cli" });
  });

  it("follows local-only settings: OpenCode is not checked, only the Ollama on this computer is", () => {
    const settings = (over: { models?: Record<string, unknown>; privacy?: Record<string, unknown> } = {}) => modelUpdatePolicy({
      models: { newModelNotices: true, ...over.models },
      privacy: { homeLocalOnly: false, privateMode: false, privateLocalOnly: false, ...over.privacy },
    } as never);
    expect(settings()).toEqual({ enabled: true, localOnly: false });
    expect(settings({ models: { newModelNotices: false } })).toEqual({ enabled: false, localOnly: false });
    expect(settings({ privacy: { homeLocalOnly: true } })).toEqual({ enabled: true, localOnly: true });
    expect(settings({ privacy: { privateMode: true, privateLocalOnly: true } })).toEqual({ enabled: true, localOnly: true });
    expect(settings({ privacy: { privateMode: true, privateLocalOnly: false } })).toEqual({ enabled: true, localOnly: false });

    const oldCatalogs = [
      ...catalogsFromDetectedModels([openCode("a", "A")]),
      ...catalogsFromLocalModels(localOllama([tag("qwen3:32b")])),
    ];
    const newCatalogs = [
      ...catalogsFromDetectedModels([openCode("a", "A"), openCode("new-one", "New One")]),
      ...catalogsFromLocalModels(localOllama([tag("qwen3:32b"), tag("qwen4:72b")])),
    ];
    const base = diffModelCatalogs({ catalogs: oldCatalogs, now: at() }).snapshot;
    const diff = diffModelCatalogs({ catalogs: newCatalogs, snapshot: base, now: at("2026-12-30T01:00:00.000Z"), policy: { enabled: true, localOnly: true } });
    expect(diff.suggestions.map((s) => s.modelId)).toEqual(["ollama/qwen4:72b"]);
    expect(diff.snapshot.providers.opencode!.models["opencode/new-one"]).toBeUndefined();
  });

  it("lets a snoozed suggestion come back after the snooze ends: the check records what it announced, and the snooze forgets it", () => {
    const before = catalogsFromLocalModels(localOllama([tag("qwen3:32b")]));
    const after = catalogsFromLocalModels(localOllama([tag("qwen3:32b"), tag("qwen4:72b")]));
    const base = diffModelCatalogs({ catalogs: before, now: at() }).snapshot;
    const announced = diffModelCatalogs({ catalogs: after, snapshot: base, now: at("2026-12-30T01:00:00.000Z") });
    const [suggestion] = announced.suggestions;
    expect(suggestion).toBeDefined();

    const state = snoozeModel(emptyModelUpdateState(), {
      provider: suggestion!.provider, modelId: suggestion!.modelId, fingerprint: suggestion!.fingerprint,
      now: at("2026-12-30T01:05:00.000Z"), until: "2027-01-06T00:00:00.000Z",
    });
    const snoozedSnapshot = forgetSeenModel(announced.snapshot, suggestion!.provider, suggestion!.modelId);
    expect(announced.snapshot.providers.ollama!.models["ollama/qwen4:72b"]).toBeDefined();
    expect(snoozedSnapshot.providers.ollama!.models["ollama/qwen4:72b"]).toBeUndefined();
    expect(snoozedSnapshot.providers.ollama!.models["ollama/qwen3:32b"]).toBeDefined();

    const during = diffModelCatalogs({ catalogs: after, snapshot: snoozedSnapshot, state, now: at("2027-01-05T23:59:59.000Z") });
    expect(during.suggestions).toEqual([]);
    expect(during.snapshot.providers.ollama!.models["ollama/qwen4:72b"]).toBeUndefined();
    const ended = diffModelCatalogs({ catalogs: after, snapshot: during.snapshot, state, now: at("2027-01-06T00:00:00.000Z") });
    expect(ended.suggestions.map((s) => s.modelId)).toEqual(["ollama/qwen4:72b"]);
  });

  it("forgetSeenModel leaves the snapshot it was given alone and ignores a provider or model that is not there", () => {
    const snapshot = diffModelCatalogs({ catalogs: catalogsFromLocalModels(localOllama([tag("qwen3:32b"), tag("gemma3:4b")])), now: at() }).snapshot;
    const before = JSON.stringify(snapshot);
    const next = forgetSeenModel(snapshot, " ollama ", " ollama/qwen3:32b ");
    expect(Object.keys(next.providers.ollama!.models)).toEqual(["ollama/gemma3:4b"]);
    expect(JSON.stringify(snapshot)).toBe(before);
    expect(forgetSeenModel(snapshot, "missing", "x")).toEqual(snapshot);
    expect(forgetSeenModel(snapshot, "ollama", "")).toEqual(snapshot);
  });
});
