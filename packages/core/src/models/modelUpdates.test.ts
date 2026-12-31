import { mkdtempSync, rmSync, symlinkSync, writeFileSync, existsSync, readdirSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_SNOOZE_MS, MODEL_UPDATES_FILE, canDetectProvider, canSwitchModel, changedModelFields, clearModelDecision,
  compareModels, compareWithDefaultModel, diffModelCatalogs, dismissModel, dismissModels, eligibleCatalogs,
  emptyModelUpdatesStore, forgetSeenModel, ignoreModel, listModelSuggestionState, mergePendingModelSuggestions,
  modelFingerprint, modelUpdateStatus, muteProvider, pruneExpiredSnoozes, readModelUpdatesFile,
  reconcilePendingModelSuggestions, reopenModelSuggestion, removePendingModelSuggestions,
  removePendingProviderSuggestions, snoozeModel, summarizeModelSuggestions, unmuteProvider, writeModelUpdatesFile,
  type CatalogModel, type ModelCatalogSnapshot, type ModelUpdateState, type ModelUpdateSuggestion, type ProviderCatalog,
} from "./modelUpdates.js";

const at = (iso = "2026-12-30T00:00:00.000Z") => new Date(iso);

const model = (id: string, extra: Partial<CatalogModel> = {}): CatalogModel => ({
  id, contextLength: 200_000, efforts: ["low", "medium", "high"], fast: true, ...extra,
});

const apiCatalog = (models: CatalogModel[] = [model("gpt-5.2")]): ProviderCatalog => ({
  provider: "openai", kind: "api", name: "OpenAI", models,
});
const cliCatalog = (models: CatalogModel[] = [model("claude-opus-4-6", { learns: false })]): ProviderCatalog => ({
  provider: "claude", kind: "cli", name: "Claude Code", models,
});
const localCatalog = (models: CatalogModel[] = [model("qwen3:32b", { fast: false })]): ProviderCatalog => ({
  provider: "ollama", kind: "local", name: "Ollama", models,
});

function baseline(catalogs: readonly ProviderCatalog[], now = at()) {
  return diffModelCatalogs({ catalogs, now }).snapshot;
}

describe("new model catalog diff (#527)", () => {
  it("records a baseline on the first run without announcing every model that is already there", () => {
    const diff = diffModelCatalogs({ catalogs: [apiCatalog(), cliCatalog(), localCatalog()], now: at() });
    expect(diff.baseline).toBe(true);
    expect(diff.suggestions).toEqual([]);
    expect(Object.keys(diff.snapshot.providers).sort()).toEqual(["claude", "ollama", "openai"]);
    expect(diff.snapshot.providers.openai!.models["gpt-5.2"]!.firstSeenAt).toBe("2026-12-30T00:00:00.000Z");
  });

  it("announces a newly appeared model once across API, CLI and local providers, and not again after that", () => {
    const snapshot = baseline([apiCatalog(), cliCatalog(), localCatalog()]);
    const catalogs = [
      apiCatalog([model("gpt-5.2"), model("gpt-5.3", { contextLength: 400_000, efforts: ["medium", "high", "max"] })]),
      cliCatalog([model("claude-opus-4-6"), model("claude-sonnet-5")]),
      localCatalog([model("qwen3:32b", { fast: false }), model("qwen4:72b", { fast: false })]),
    ];
    const next = at("2026-12-30T01:00:00.000Z");
    const first = diffModelCatalogs({ catalogs, snapshot, now: next });
    expect(first.baseline).toBe(false);
    expect(first.suggestions.map((s) => `${s.provider}/${s.modelId}`)).toEqual([
      "openai/gpt-5.3", "claude/claude-sonnet-5", "ollama/qwen4:72b",
    ]);
    expect(first.suggestions.every((s) => s.autoSwitched === false)).toBe(true);
    expect(first.suggestions.map((s) => s.id)).toEqual([
      `model-update:openai:gpt-5.3:${modelFingerprint("openai", model("gpt-5.3", { contextLength: 400_000, efforts: ["medium", "high", "max"] }))}`,
      first.suggestions[1]!.id, first.suggestions[2]!.id,
    ]);

    // The returned snapshot already holds them: unchanged catalogs produce no notice.
    const second = diffModelCatalogs({ catalogs, snapshot: first.snapshot, now: at("2026-12-30T02:00:00.000Z") });
    expect(second.suggestions).toEqual([]);
  });

  it("does not repeat a model within one catalog or one check", () => {
    const snapshot = baseline([apiCatalog()]);
    const dup = diffModelCatalogs({
      catalogs: [apiCatalog([model("gpt-5.2"), model("gpt-5.3"), model("gpt-5.3")]), apiCatalog([model("gpt-5.4")])],
      snapshot, now: at(),
    });
    expect(dup.suggestions.map((s) => s.modelId)).toEqual(["gpt-5.3"]);
  });

  it("keeps a model that left the catalog in the snapshot, so it coming back is not news", () => {
    const snapshot = baseline([apiCatalog([model("gpt-5.2"), model("gpt-5.3")])]);
    const removed = diffModelCatalogs({ catalogs: [apiCatalog([model("gpt-5.2")])], snapshot, now: at() });
    expect(removed.suggestions).toEqual([]);
    expect(removed.snapshot.providers.openai!.models["gpt-5.3"]).toBeDefined();
    const back = diffModelCatalogs({ catalogs: [apiCatalog([model("gpt-5.2"), model("gpt-5.3")])], snapshot: removed.snapshot, now: at() });
    expect(back.suggestions).toEqual([]);
  });

  it("never mutates the snapshot or state it is given, and never switches a default on its own", () => {
    const snapshot = baseline([apiCatalog()]);
    const beforeSnapshot = JSON.stringify(snapshot);
    const state = muteProvider(emptyState(), "other");
    const beforeState = JSON.stringify(state);
    const diff = diffModelCatalogs({
      catalogs: [apiCatalog([model("gpt-5.2"), model("gpt-5.3")])], snapshot, state, now: at(),
    });
    expect(diff.suggestions).toHaveLength(1);
    expect(JSON.stringify(snapshot)).toBe(beforeSnapshot);
    expect(JSON.stringify(state)).toBe(beforeState);
    const [suggestion] = diff.suggestions;
    expect(suggestion).toMatchObject({ autoSwitched: false, requiresConsent: false, consent: null });
    expect(suggestion!.actions).toEqual(["use_default", "use_role", "try_in_chat", "ignore", "snooze", "mute_provider"]);
  });

  it("offers only verified capabilities, keeping unknown apart from false (#481)", () => {
    const snapshot = baseline([apiCatalog()]);
    const sparse: CatalogModel = { id: "gpt-5.3" };
    const explicitNo: CatalogModel = { id: "gpt-5.4", fast: false, efforts: [] };
    const diff = diffModelCatalogs({ catalogs: [apiCatalog([model("gpt-5.2"), sparse, explicitNo])], snapshot, now: at() });
    const [first, second] = diff.suggestions;
    expect(first!.facts).toMatchObject({ contextLength: null, fast: null, efforts: [], learns: false, pricingNote: null });
    expect(first!.options).toEqual({ reasoning: false, fast: false });
    expect(second!.facts).toMatchObject({ fast: false, efforts: [] });
    expect(second!.options).toEqual({ reasoning: false, fast: false });
  });

  it("flags models that learn or train and gates switching behind the #302 consent", () => {
    const snapshot = baseline([apiCatalog()]);
    const diff = diffModelCatalogs({
      catalogs: [apiCatalog([
        model("gpt-5.2"),
        model("free-learns", { learns: true }),
        model("free-training", { training: true }),
        model("paid-normal"),
      ])],
      snapshot, now: at(),
    });
    const byId = Object.fromEntries(diff.suggestions.map((s) => [s.modelId, s]));
    expect(byId["free-learns"]!.requiresConsent).toBe(true);
    expect(byId["free-learns"]!.consent).toBe("learns-training");
    expect(byId["free-training"]!.requiresConsent).toBe(true);
    expect(byId["paid-normal"]!.requiresConsent).toBe(false);
    expect(canSwitchModel(byId["paid-normal"]!)).toBe(true);
    expect(canSwitchModel(byId["free-learns"]!)).toBe(false);
    expect(canSwitchModel(byId["free-learns"]!, { trainingTermsAccepted: false })).toBe(false);
    expect(canSwitchModel(byId["free-learns"]!, { trainingTermsAccepted: true })).toBe(true);
  });

  it("keeps a dismissed or ignored model quiet for that version/capability", () => {
    const snapshot = baseline([apiCatalog()]);
    const catalogs = [apiCatalog([model("gpt-5.2"), model("gpt-5.3")])];
    const fp = modelFingerprint("openai", model("gpt-5.3"));
    const now = at();
    for (const decide of [ignoreModel, dismissModel]) {
      const state = decide(emptyState(), { provider: "openai", modelId: "gpt-5.3", fingerprint: fp, now });
      const diff = diffModelCatalogs({ catalogs, snapshot, state, now });
      expect(diff.suggestions).toEqual([]);
      // Recorded as seen, so it does not come back on the next check either.
      expect(diff.snapshot.providers.openai!.models["gpt-5.3"]!.fingerprint).toBe(fp);
      expect(diffModelCatalogs({ catalogs, snapshot: diff.snapshot, state, now }).suggestions).toEqual([]);
    }
  });

  it("announces a new version/capability of an ignored model again", () => {
    const snapshot = baseline([apiCatalog()]);
    const oldModel = model("gpt-5.3", { contextLength: 200_000 });
    const newModel = model("gpt-5.3", { contextLength: 1_000_000 });
    const state = ignoreModel(emptyState(), {
      provider: "openai", modelId: "gpt-5.3", fingerprint: modelFingerprint("openai", oldModel), now: at(),
    });
    const first = diffModelCatalogs({ catalogs: [apiCatalog([model("gpt-5.2"), oldModel])], snapshot, state, now: at() });
    expect(first.suggestions).toEqual([]);
    const bumped = diffModelCatalogs({ catalogs: [apiCatalog([model("gpt-5.2"), newModel])], snapshot: first.snapshot, state, now: at() });
    expect(bumped.suggestions.map((s) => s.modelId)).toEqual(["gpt-5.3"]);
  });

  it("snoozes a suggestion until the given time and then asks again", () => {
    const snapshot = baseline([apiCatalog()]);
    const catalogs = [apiCatalog([model("gpt-5.2"), model("gpt-5.3")])];
    const fp = modelFingerprint("openai", model("gpt-5.3"));
    const start = at("2026-12-30T00:00:00.000Z");
    const state = snoozeModel(emptyState(), {
      provider: "openai", modelId: "gpt-5.3", fingerprint: fp, now: start, until: "2027-01-01T00:00:00.000Z",
    });
    const during = diffModelCatalogs({ catalogs, snapshot, state, now: at("2026-12-31T23:59:59.000Z") });
    expect(during.suggestions).toEqual([]);
    // While snoozed the model is not written to the snapshot, so it can return after the snooze.
    expect(during.snapshot.providers.openai!.models["gpt-5.3"]).toBeUndefined();
    const after = diffModelCatalogs({ catalogs, snapshot: during.snapshot, state, now: at("2027-01-01T00:00:00.000Z") });
    expect(after.suggestions.map((s) => s.modelId)).toEqual(["gpt-5.3"]);
  });

  it("defaults a snooze to seven days and rejects an invalid end", () => {
    const state = snoozeModel(emptyState(), {
      provider: "openai", modelId: "gpt-5.3", fingerprint: "fp", now: at("2026-12-30T00:00:00.000Z"),
    });
    expect(state.decisions.openai!["gpt-5.3"]!.snoozedUntil).toBe(new Date(at("2026-12-30T00:00:00.000Z").getTime() + DEFAULT_SNOOZE_MS).toISOString());
    expect(() => snoozeModel(emptyState(), {
      provider: "openai", modelId: "gpt-5.3", fingerprint: "fp", now: at(), until: "not a date",
    })).toThrow(RangeError);
  });

  it("does not ask about a muted provider, and unmuting does not surface models already recorded silently", () => {
    const snapshot = baseline([apiCatalog()]);
    let state = muteProvider(emptyState(), "openai");
    state = muteProvider(state, "openai");
    expect(state.mutedProviders).toEqual(["openai"]);
    const silent = diffModelCatalogs({
      catalogs: [apiCatalog([model("gpt-5.2"), model("gpt-5.3")])], snapshot, state, now: at(),
    });
    expect(silent.suggestions).toEqual([]);
    expect(silent.snapshot.providers.openai!.models["gpt-5.3"]).toBeDefined();

    state = unmuteProvider(state, "openai");
    expect(state.mutedProviders).toEqual([]);
    const later = diffModelCatalogs({
      catalogs: [apiCatalog([model("gpt-5.2"), model("gpt-5.3"), model("gpt-5.4")])], snapshot: silent.snapshot, state, now: at(),
    });
    expect(later.suggestions.map((s) => s.modelId)).toEqual(["gpt-5.4"]);
  });

  it("respects offline / private / local-only modes and the global opt-out", () => {
    const snapshot = baseline([apiCatalog(), cliCatalog(), localCatalog()]);
    for (const mode of [{ offline: true }, { localOnly: true }]) {
      const diff = diffModelCatalogs({
        catalogs: [
          apiCatalog([model("gpt-5.2"), model("gpt-5.3")]),
          cliCatalog([model("claude-opus-4-6"), model("claude-sonnet-5")]),
          localCatalog([model("qwen3:32b", { fast: false }), model("qwen4:72b", { fast: false })]),
        ],
        snapshot, now: at(), policy: mode,
      });
      expect(diff.suggestions.map((s) => `${s.provider}/${s.modelId}`)).toEqual(["ollama/qwen4:72b"]);
      expect(diff.snapshot.providers.openai!.models["gpt-5.3"]).toBeUndefined();
      expect(diff.snapshot.providers.claude!.models["claude-sonnet-5"]).toBeUndefined();
    }
    const off = diffModelCatalogs({
      catalogs: [apiCatalog([model("gpt-5.2"), model("gpt-5.3")])], snapshot, now: at(), policy: { enabled: false },
    });
    expect(off.suggestions).toEqual([]);
    expect(off.snapshot).toEqual(snapshot);
    expect(canDetectProvider("api", { enabled: false })).toBe(false);
    expect(canDetectProvider("local", { offline: true })).toBe(true);
    expect(canDetectProvider("builtin", { localOnly: true })).toBe(true);
    expect(eligibleCatalogs([apiCatalog(), localCatalog()], { localOnly: true }).map((c) => c.provider)).toEqual(["ollama"]);
  });

  it("reports per-model status, including new, seen, snoozed, ignored, dismissed and muted", () => {
    const candidate = model("gpt-5.3");
    const snapshot = baseline([apiCatalog([model("gpt-5.2"), candidate])]);
    const fp = modelFingerprint("openai", candidate);
    expect(modelUpdateStatus({ snapshot, provider: "openai", model: candidate, now: at() })).toBe("seen");
    expect(modelUpdateStatus({ snapshot, provider: "openai", model: model("gpt-5.4"), now: at() })).toBe("new");
    expect(modelUpdateStatus({ state: ignoreModel(emptyState(), { provider: "openai", modelId: "gpt-5.3", fingerprint: fp, now: at() }), snapshot, provider: "openai", model: candidate, now: at() })).toBe("ignored");
    expect(modelUpdateStatus({ state: dismissModel(emptyState(), { provider: "openai", modelId: "gpt-5.3", fingerprint: fp, now: at() }), snapshot, provider: "openai", model: candidate, now: at() })).toBe("dismissed");
    const snoozed = snoozeModel(emptyState(), { provider: "openai", modelId: "gpt-5.3", fingerprint: fp, now: at(), until: "2027-01-01T00:00:00.000Z" });
    expect(modelUpdateStatus({ state: snoozed, snapshot, provider: "openai", model: candidate, now: at("2026-12-31T00:00:00.000Z") })).toBe("snoozed");
    expect(modelUpdateStatus({ state: snoozed, snapshot, provider: "openai", model: candidate, now: at("2027-01-02T00:00:00.000Z") })).toBe("seen");
    expect(modelUpdateStatus({ state: muteProvider(snoozed, "openai"), snapshot, provider: "openai", model: candidate, now: at() })).toBe("muted");
  });

  it("clears one decision without touching the others", () => {
    const state = ignoreModel(
      dismissModel(emptyState(), { provider: "openai", modelId: "a", fingerprint: "f1", now: at() }),
      { provider: "openai", modelId: "b", fingerprint: "f2", now: at() },
    );
    const cleared = clearModelDecision(state, "openai", "a");
    expect(cleared.decisions.openai).toEqual({ b: state.decisions.openai!.b });
    expect(clearModelDecision(cleared, "openai", "b").decisions).toEqual({});
  });
});

describe("suggestion summary and batch dismiss (#527 Slice 3)", () => {
  it("summarizes waiting suggestions by provider and consent need, counting a duplicate suggestion once", () => {
    const snapshot = baseline([apiCatalog(), cliCatalog(), localCatalog()]);
    const diff = diffModelCatalogs({
      catalogs: [
        apiCatalog([model("gpt-5.2"), model("gpt-5.3")]),
        cliCatalog([model("claude-opus-4-6"), model("claude-sonnet-5", { learns: true })]),
        localCatalog([model("qwen3:32b", { fast: false }), model("qwen4:72b", { fast: false })]),
      ],
      snapshot, now: at(),
    });
    expect(summarizeModelSuggestions([])).toEqual({ count: 0, byProvider: {}, requiresConsent: 0 });
    expect(summarizeModelSuggestions(diff.suggestions)).toEqual({
      count: 3, byProvider: { openai: 1, claude: 1, ollama: 1 }, requiresConsent: 1,
    });
    // The same suggestion passed twice is still one notice.
    expect(summarizeModelSuggestions([...diff.suggestions, ...diff.suggestions])).toEqual(summarizeModelSuggestions(diff.suggestions));
  });

  it("dismisses several suggestions at once, keeps other decisions and mutes, and never mutates what it is given", () => {
    const state = muteProvider(ignoreModel(emptyState(), { provider: "ollama", modelId: "qwen3:32b", fingerprint: "f0", now: at() }), "claude");
    const before = JSON.stringify(state);
    const next = dismissModels(state, [
      { provider: "openai", modelId: "gpt-5.3", fingerprint: "f1", now: at() },
      { provider: "ollama", modelId: "qwen4:72b", fingerprint: "f2", now: at() },
      // The last decision for the same provider and model wins.
      { provider: "openai", modelId: "gpt-5.3", fingerprint: "f3", now: at("2026-12-30T01:00:00.000Z") },
    ]);
    expect(JSON.stringify(state)).toBe(before);
    expect(next.decisions.openai!["gpt-5.3"]).toEqual({ status: "dismissed", fingerprint: "f3", updatedAt: "2026-12-30T01:00:00.000Z" });
    expect(next.decisions.ollama!["qwen4:72b"]).toMatchObject({ status: "dismissed", fingerprint: "f2" });
    expect(next.decisions.ollama!["qwen3:32b"]).toEqual(state.decisions.ollama!["qwen3:32b"]);
    expect(next.mutedProviders).toEqual(["claude"]);
    expect(dismissModels(state, [])).toEqual(state);
  });

  it("keeps a batch-dismissed suggestion quiet until its capability changes again", () => {
    const snapshot = baseline([apiCatalog()]);
    const candidates = [model("gpt-5.3"), model("gpt-5.4")];
    const found = diffModelCatalogs({ catalogs: [apiCatalog([model("gpt-5.2"), ...candidates])], snapshot, now: at() });
    expect(found.suggestions).toHaveLength(2);
    const state = dismissModels(emptyState(), found.suggestions.map((s) => ({
      provider: s.provider, modelId: s.modelId, fingerprint: s.fingerprint, now: at(),
    })));
    const quiet = diffModelCatalogs({
      catalogs: [apiCatalog([model("gpt-5.2"), ...candidates])], snapshot: found.snapshot, state, now: at("2026-12-31T00:00:00.000Z"),
    });
    expect(quiet.suggestions).toEqual([]);
    const bumped = diffModelCatalogs({
      catalogs: [apiCatalog([model("gpt-5.2"), model("gpt-5.3"), model("gpt-5.4", { contextLength: 1_000_000 })])],
      snapshot: found.snapshot, state, now: at("2026-12-31T00:00:00.000Z"),
    });
    expect(bumped.suggestions.map((s) => s.modelId)).toEqual(["gpt-5.4"]);
  });
});

describe("suggestion comparison and change reason (#527 Slice 4)", () => {
  const defaultCatalog = (defaultModel: CatalogModel, candidate: CatalogModel): ProviderCatalog => apiCatalog([defaultModel, candidate]);

  it("compares a suggestion with the current manual default model using verified facts only", () => {
    const current = model("gpt-5.2", { contextLength: 200_000, efforts: ["low", "high"], fast: true, pricingNote: "$1/$8", version: "1" });
    const candidate = model("gpt-5.3", {
      contextLength: 1_000_000, efforts: ["medium", "high", "max"], fast: null, pricingNote: "$2/$16", version: "2", learns: true,
    });
    const snapshot = baseline([apiCatalog([current])]);
    const catalogs = [defaultCatalog(current, candidate)];
    const [suggestion] = diffModelCatalogs({ catalogs, snapshot, now: at() }).suggestions;
    expect(suggestion!.changedFields).toBeUndefined();
    expect(suggestion!.previousFingerprint).toBeUndefined();

    const result = compareWithDefaultModel(suggestion!, { routingMode: "manual", defaultProvider: "gpt-5.2" }, catalogs);
    expect(result.defaultModel).toBe("gpt-5.2");
    expect(result.unavailable).toBeUndefined();
    expect(result.comparison).toEqual({
      fromModelId: "gpt-5.2", toModelId: "gpt-5.3",
      contextLength: { from: 200_000, to: 1_000_000, delta: 800_000 },
      efforts: { from: ["low", "high"], to: ["medium", "high", "max"], added: ["medium", "max"], removed: ["low"] },
      fast: { from: true, to: null },
      learns: { from: false, to: true },
      pricingNote: { from: "$1/$8", to: "$2/$16" },
      version: { from: "1", to: "2" },
    });
    // Nothing was switched by building the comparison.
    expect(suggestion!.autoSwitched).toBe(false);
  });

  it("keeps unknown values unknown when the default model's facts were not verified", () => {
    const snapshot = baseline([apiCatalog([{ id: "sparse-default" }])]);
    const catalogs = [apiCatalog([{ id: "sparse-default" }, model("gpt-5.3", { contextLength: 128_000, version: "2" })])];
    const [suggestion] = diffModelCatalogs({ catalogs, snapshot, now: at() }).suggestions;
    const result = compareWithDefaultModel(suggestion!, { routingMode: "manual", defaultProvider: "sparse-default" }, catalogs);
    expect(result.comparison).toEqual({
      fromModelId: "sparse-default", toModelId: "gpt-5.3",
      contextLength: { from: null, to: 128_000, delta: null },
      efforts: { from: [], to: ["low", "medium", "high"], added: ["low", "medium", "high"], removed: [] },
      fast: { from: null, to: true },
      learns: { from: false, to: false },
      pricingNote: { from: null, to: null },
      version: { from: null, to: "2" },
    });
  });

  it("reports why no comparison can be made instead of inventing one", () => {
    const snapshot = baseline([apiCatalog([model("gpt-5.2")])]);
    const catalogs = [apiCatalog([model("gpt-5.2"), model("gpt-5.3")])];
    const [suggestion] = diffModelCatalogs({ catalogs, snapshot, now: at() }).suggestions;
    const manual = (defaultProvider: string) => ({ routingMode: "manual" as const, defaultProvider });

    // A default that the checked catalogs do not list (Solum Local, a CLI account model): no facts are borrowed.
    expect(compareWithDefaultModel(suggestion!, manual("solum-local"), catalogs))
      .toEqual({ defaultModel: "solum-local", comparison: null, unavailable: "default-not-in-catalog" });
    // Auto, Quota and Auto+Quota pick a route, not one model.
    for (const routingMode of ["auto", "quota", "auto_quota"] as const) {
      expect(compareWithDefaultModel(suggestion!, { routingMode, defaultProvider: "gpt-5.2" }, catalogs))
        .toEqual({ defaultModel: routingMode, comparison: null, unavailable: "not-manual" });
    }
    // The suggestion is a new version of the default model itself: nothing else to compare with.
    expect(compareWithDefaultModel(suggestion!, manual("gpt-5.3"), catalogs))
      .toEqual({ defaultModel: "gpt-5.3", comparison: null, unavailable: "same-as-default" });

    const candidate = { modelId: "gpt-5.4", facts: suggestion!.facts };
    const disagreeing = [
      apiCatalog([model("gpt-5.3", { contextLength: 100_000 })]),
      { provider: "other", kind: "api" as const, models: [model("gpt-5.3", { contextLength: 200_000 })] },
    ];
    expect(compareWithDefaultModel(candidate, manual("gpt-5.3"), disagreeing))
      .toEqual({ defaultModel: "gpt-5.3", comparison: null, unavailable: "ambiguous" });
    const agreeing = [
      apiCatalog([model("gpt-5.3", { contextLength: 100_000 })]),
      { provider: "other", kind: "api" as const, models: [model("gpt-5.3", { contextLength: 100_000 })] },
    ];
    expect(compareWithDefaultModel(candidate, manual("gpt-5.3"), agreeing).comparison?.fromModelId).toBe("gpt-5.3");
  });

  it("names the verified fields that changed since the previously seen version, and no cosmetic ones", () => {
    const before = model("gpt-5.3", { version: "1", contextLength: 200_000, efforts: ["low", "high"], fast: true });
    const snapshot = baseline([apiCatalog([model("gpt-5.2"), before])]);
    const oldFingerprint = snapshot.providers.openai!.models["gpt-5.3"]!.fingerprint;
    expect(snapshot.providers.openai!.models["gpt-5.3"]!.facts).toMatchObject({ version: "1", contextLength: 200_000 });

    const after = model("gpt-5.3", {
      version: "2", contextLength: 400_000, efforts: ["high", "max"], fast: false, learns: true,
      name: "GPT-5.3", pricingNote: "$2/$16", releasedAt: "2026-12-02",
    });
    const diff = diffModelCatalogs({ catalogs: [apiCatalog([model("gpt-5.2"), after])], snapshot, now: at("2026-12-31T00:00:00.000Z") });
    expect(diff.suggestions).toHaveLength(1);
    const [suggestion] = diff.suggestions;
    expect(suggestion!.previousFingerprint).toBe(oldFingerprint);
    expect(suggestion!.changedFields).toEqual([
      { field: "version", from: "1", to: "2" },
      { field: "contextLength", from: 200_000, to: 400_000 },
      { field: "efforts", from: ["low", "high"], to: ["high", "max"] },
      { field: "fast", from: true, to: false },
      { field: "learns", from: false, to: true },
    ]);

    const facts = suggestion!.facts;
    expect(changedModelFields({ ...facts, name: "Renamed", pricingNote: "$9/$27", releasedAt: "2026-12-03" }, facts)).toEqual([]);
    expect(changedModelFields(null, facts)).toBeNull();
    expect(changedModelFields(undefined, facts)).toBeNull();
  });

  it("re-announces a changed model without naming fields when the previous facts are unknown", () => {
    const legacySnapshot: ModelCatalogSnapshot = {
      version: 1,
      providers: {
        openai: {
          kind: "api", lastCheckedAt: "2026-12-30T00:00:00.000Z",
          models: {
            "gpt-5.2": { fingerprint: modelFingerprint("openai", model("gpt-5.2")), firstSeenAt: "2026-12-30T00:00:00.000Z", lastSeenAt: "2026-12-30T00:00:00.000Z" },
            "gpt-5.3": { fingerprint: modelFingerprint("openai", model("gpt-5.3", { version: "1" })), firstSeenAt: "2026-12-30T00:00:00.000Z", lastSeenAt: "2026-12-30T00:00:00.000Z" },
          },
        },
      },
    };
    const oldFingerprint = legacySnapshot.providers.openai!.models["gpt-5.3"]!.fingerprint;
    const diff = diffModelCatalogs({
      catalogs: [apiCatalog([model("gpt-5.2"), model("gpt-5.3", { version: "2" })])], snapshot: legacySnapshot, now: at(),
    });
    const [suggestion] = diff.suggestions;
    expect(suggestion!.previousFingerprint).toBe(oldFingerprint);
    expect(suggestion!.changedFields).toBeUndefined();
    expect("changedFields" in suggestion!).toBe(false);
    // The facts of this version are recorded, so the next change can name its fields.
    expect(diff.snapshot.providers.openai!.models["gpt-5.3"]!.facts?.version).toBe("2");
    // An unchanged legacy record gains its facts on the next check.
    const backfilled = diffModelCatalogs({ catalogs: [apiCatalog([model("gpt-5.2")])], snapshot: legacySnapshot, now: at() });
    expect(backfilled.snapshot.providers.openai!.models["gpt-5.2"]!.facts).toMatchObject({ contextLength: 200_000 });
  });
});

describe("ignored and snoozed suggestion state (#527 Slice 5)", () => {
  it("lists ignored, dismissed and snoozed decisions with the end of each snooze and whether it has passed", () => {
    const now = at("2027-01-02T00:00:00.000Z");
    let state = emptyState();
    state = ignoreModel(state, { provider: "openai", modelId: "gpt-5.3", fingerprint: "fp-a", now: at("2026-12-30T00:00:00.000Z") });
    state = dismissModel(state, { provider: "ollama", modelId: "ollama/qwen4:72b", fingerprint: "fp-b", now: at("2026-12-30T01:00:00.000Z") });
    state = snoozeModel(state, { provider: "claude", modelId: "claude-sonnet-5", fingerprint: "fp-c", now: at("2026-12-30T02:00:00.000Z"), until: "2027-01-01T00:00:00.000Z" });
    state = snoozeModel(state, { provider: "claude", modelId: "claude-opus-4-6", fingerprint: "fp-d", now: at("2026-12-30T02:00:00.000Z"), until: "2027-02-01T00:00:00.000Z" });
    state = muteProvider(state, "gemini");
    const before = JSON.stringify(state);

    const view = listModelSuggestionState(state, now);
    expect(JSON.stringify(state)).toBe(before);
    expect(view.entries.map((entry) => `${entry.provider}/${entry.modelId}/${entry.status}/${entry.expired}`)).toEqual([
      "claude/claude-opus-4-6/snoozed/false",
      "claude/claude-sonnet-5/snoozed/true",
      "ollama/ollama/qwen4:72b/dismissed/false",
      "openai/gpt-5.3/ignored/false",
    ]);
    expect(view.entries[0]).toMatchObject({ snoozedUntil: "2027-02-01T00:00:00.000Z", fingerprint: "fp-d", updatedAt: "2026-12-30T02:00:00.000Z" });
    expect(view.entries[1]).toMatchObject({ snoozedUntil: "2027-01-01T00:00:00.000Z", expired: true });
    expect("snoozedUntil" in view.entries[3]!).toBe(false);
    expect(view.mutedProviders).toEqual(["gemini"]);
    expect(view.counts).toEqual({ ignored: 1, dismissed: 1, snoozed: 2, expiredSnoozes: 1 });
    // One millisecond before the end the snooze is still running.
    expect(listModelSuggestionState(state, at("2026-12-31T23:59:59.999Z")).counts).toMatchObject({ snoozed: 2, expiredSnoozes: 0 });
    // The muted list is a copy: changing it never changes the state.
    view.mutedProviders.push("other");
    expect(state.mutedProviders).toEqual(["gemini"]);
    expect(listModelSuggestionState(emptyState(), now)).toEqual({
      entries: [], mutedProviders: [], counts: { ignored: 0, dismissed: 0, snoozed: 0, expiredSnoozes: 0 },
    });
  });

  it("prunes only expired snoozes and the check after the end announces the model again", () => {
    const snapshot = baseline([apiCatalog()]);
    const catalogs = [apiCatalog([model("gpt-5.2"), model("gpt-5.3"), model("gpt-5.4")])];
    const fp53 = modelFingerprint("openai", model("gpt-5.3"));
    const fp54 = modelFingerprint("openai", model("gpt-5.4"));
    const start = at("2026-12-30T00:00:00.000Z");
    let state = emptyState();
    state = ignoreModel(state, { provider: "openai", modelId: "gpt-5.2", fingerprint: "fp-old", now: start });
    state = dismissModel(state, { provider: "openai", modelId: "gpt-5.4", fingerprint: fp54, now: start });
    state = snoozeModel(state, { provider: "openai", modelId: "gpt-5.3", fingerprint: fp53, now: start, until: "2027-01-01T00:00:00.000Z" });
    state = muteProvider(state, "gemini");
    // A snooze drops the model's seen record, as the snooze route does.
    const snoozedSnapshot = forgetSeenModel(snapshot, "openai", "gpt-5.3");
    const during = diffModelCatalogs({ catalogs, snapshot: snoozedSnapshot, state, now: at("2026-12-31T00:00:00.000Z") });
    expect(during.suggestions).toEqual([]);
    expect(listModelSuggestionState(state, at("2026-12-31T00:00:00.000Z")).counts.expiredSnoozes).toBe(0);

    const before = JSON.stringify(state);
    // Nothing has ended one millisecond before the snooze end: the state comes back as it was.
    expect(pruneExpiredSnoozes(state, at("2026-12-31T23:59:59.999Z"))).toEqual({ state, pruned: 0 });
    const after = at("2027-01-01T00:00:00.000Z");
    const pruned = pruneExpiredSnoozes(state, after);
    expect(JSON.stringify(state)).toBe(before); // never mutates its input
    expect(pruned.pruned).toBe(1);
    expect(pruned.state.decisions.openai!["gpt-5.3"]).toBeUndefined();
    expect(pruned.state.decisions.openai!["gpt-5.2"]).toBeDefined();
    expect(pruned.state.decisions.openai!["gpt-5.4"]).toBeDefined();
    expect(pruned.state.mutedProviders).toEqual(["gemini"]);

    // The check after the end announces the snoozed model again with the pruned state, and only that one.
    const back = diffModelCatalogs({ catalogs, snapshot: during.snapshot, state: pruned.state, now: after });
    expect(back.suggestions.map((s) => s.modelId)).toEqual(["gpt-5.3"]);
    expect(pruneExpiredSnoozes(emptyState(), after)).toEqual({ state: emptyState(), pruned: 0 });
  });

  it("reopens one model: clears its decision and drops its seen record so the next check announces it again", () => {
    const snapshot = baseline([apiCatalog([model("gpt-5.2"), model("gpt-5.3"), model("gpt-5.4")])]);
    const catalogs = [apiCatalog([model("gpt-5.2"), model("gpt-5.3"), model("gpt-5.4")])];
    const fp53 = modelFingerprint("openai", model("gpt-5.3"));
    const fp54 = modelFingerprint("openai", model("gpt-5.4"));
    let state = emptyState();
    state = ignoreModel(state, { provider: "openai", modelId: "gpt-5.3", fingerprint: fp53, now: at() });
    state = dismissModel(state, { provider: "openai", modelId: "gpt-5.4", fingerprint: fp54, now: at() });
    state = muteProvider(state, "claude");
    // Ignored and dismissed models are recorded as seen; a check with this state is quiet.
    const quiet = diffModelCatalogs({ catalogs, snapshot, state, now: at() });
    expect(quiet.suggestions).toEqual([]);
    expect(quiet.snapshot.providers.openai!.models["gpt-5.3"]).toBeDefined();

    const before = JSON.stringify({ state, snapshot: quiet.snapshot });
    const reopened = reopenModelSuggestion(state, quiet.snapshot, " openai ", " gpt-5.3 ");
    expect(JSON.stringify({ state, snapshot: quiet.snapshot })).toBe(before);
    expect(reopened.reopened).toBe(true);
    expect(reopened.state.decisions.openai?.["gpt-5.3"]).toBeUndefined();
    expect(reopened.state.decisions.openai?.["gpt-5.4"]).toBeDefined();
    expect(reopened.state.mutedProviders).toEqual(["claude"]);
    expect(reopened.snapshot.providers.openai!.models["gpt-5.3"]).toBeUndefined();
    expect(reopened.snapshot.providers.openai!.models["gpt-5.4"]).toBeDefined();

    // The next check announces exactly the reopened model; its seen record is gone, so it is not a "changed" version.
    const back = diffModelCatalogs({ catalogs, snapshot: reopened.snapshot, state: reopened.state, now: at("2026-12-31T00:00:00.000Z") });
    expect(back.suggestions.map((s) => s.modelId)).toEqual(["gpt-5.3"]);
    expect(back.suggestions[0]!.previousFingerprint).toBeUndefined();

    // A model with no decision is left alone: nothing is reopened and the snapshot stays as it was.
    const none = reopenModelSuggestion(emptyState(), quiet.snapshot, "openai", "gpt-5.2");
    expect(none.reopened).toBe(false);
    expect(none.snapshot).toBe(quiet.snapshot);
    expect(none.state.decisions).toEqual({});

    // A provider that is still muted keeps the reopened model quiet until it is unmuted.
    const reopenedMuted = reopenModelSuggestion(muteProvider(state, "openai"), quiet.snapshot, "openai", "gpt-5.4");
    expect(reopenedMuted.reopened).toBe(true);
    const whileMuted = diffModelCatalogs({ catalogs, snapshot: reopenedMuted.snapshot, state: reopenedMuted.state, now: at() });
    expect(whileMuted.suggestions).toEqual([]);
    expect(whileMuted.snapshot.providers.openai!.models["gpt-5.4"]).toBeDefined();
  });
});

describe("verified model facts and fingerprints", () => {
  it("changes the fingerprint for version/capability changes, not for cosmetic ones", () => {
    const base = model("gpt-5.3", { name: "GPT-5.3", pricingNote: "$1/$8", releasedAt: "2026-12-01" });
    const cosmetic = model("gpt-5.3", { name: "GPT-5.3 Pro", pricingNote: "$2/$16", releasedAt: "2026-12-02" });
    expect(modelFingerprint("openai", base)).toBe(modelFingerprint("openai", cosmetic));
    expect(modelFingerprint("openai", base)).not.toBe(modelFingerprint("openai", { ...base, version: "2" }));
    expect(modelFingerprint("openai", base)).not.toBe(modelFingerprint("openai", { ...base, contextLength: 400_000 }));
    expect(modelFingerprint("openai", base)).not.toBe(modelFingerprint("openai", { ...base, efforts: ["low"] }));
    expect(modelFingerprint("openai", base)).not.toBe(modelFingerprint("openai", { ...base, fast: false }));
    expect(modelFingerprint("openai", base)).not.toBe(modelFingerprint("openai", { ...base, learns: true }));
    expect(modelFingerprint("openai", base)).not.toBe(modelFingerprint("other", base));
  });

  it("compares only verified facts and reports a delta only when both sides know", () => {
    const current = model("old", { contextLength: 200_000, efforts: ["low", "high"], fast: true, pricingNote: "$1/$8", version: "1" });
    const candidate = model("new", { contextLength: 1_000_000, efforts: ["medium", "high", "max"], fast: null, pricingNote: "$2/$16", version: "2", learns: true });
    const comparison = compareModels(current, candidate);
    expect(comparison.contextLength).toEqual({ from: 200_000, to: 1_000_000, delta: 800_000 });
    expect(comparison.efforts.added).toEqual(["medium", "max"]);
    expect(comparison.efforts.removed).toEqual(["low"]);
    expect(comparison.fast).toEqual({ from: true, to: null });
    expect(comparison.learns).toEqual({ from: false, to: true });
    expect(comparison.pricingNote).toEqual({ from: "$1/$8", to: "$2/$16" });
    expect(comparison.version).toEqual({ from: "1", to: "2" });
    const unknown = compareModels({ id: "a" }, { id: "b", contextLength: 128_000 });
    expect(unknown.contextLength).toEqual({ from: null, to: 128_000, delta: null });
    expect(unknown.fast).toEqual({ from: null, to: null });
  });

  it("does not invent facts from malformed metadata", () => {
    const snapshot = baseline([apiCatalog()]);
    const diff = diffModelCatalogs({
      catalogs: [apiCatalog([
        model("gpt-5.2"),
        { id: "gpt-5.3", contextLength: -1, efforts: ["extreme" as never, "high"], fast: "yes" as never, pricingNote: "  " },
      ])],
      snapshot, now: at(),
    });
    expect(diff.suggestions[0]!.facts).toMatchObject({ contextLength: null, efforts: ["high"], fast: null, pricingNote: null });
    expect(diff.suggestions[0]!.options).toEqual({ reasoning: true, fast: false });
  });
});

describe("pending suggestion durability (#527 Slice FQ)", () => {
  it("keeps announced suggestions, appends new models, replaces a newer version in place and skips decided or muted ones", () => {
    const snapshot = baseline([apiCatalog()]);
    const firstDiff = diffModelCatalogs({ catalogs: [apiCatalog([model("gpt-5.2"), model("gpt-5.3")])], snapshot, now: at() });
    const pending = mergePendingModelSuggestions([], firstDiff.suggestions, emptyState(), at());
    expect(pending).toEqual(firstDiff.suggestions);
    const before = JSON.stringify(pending);
    expect(mergePendingModelSuggestions(pending, [], emptyState(), at())).toEqual(pending);
    expect(JSON.stringify(pending)).toBe(before);

    const fresh = diffModelCatalogs({
      catalogs: [apiCatalog([model("gpt-5.2"), model("gpt-5.3"), model("gpt-5.4")])],
      snapshot: firstDiff.snapshot, now: at("2026-12-30T01:00:00.000Z"),
    });
    expect(fresh.suggestions.map((suggestion) => suggestion.modelId)).toEqual(["gpt-5.4"]);
    const both = mergePendingModelSuggestions(pending, fresh.suggestions, emptyState(), at());
    expect(both.map((suggestion) => suggestion.modelId)).toEqual(["gpt-5.3", "gpt-5.4"]);

    const changed = diffModelCatalogs({
      catalogs: [apiCatalog([model("gpt-5.2"), model("gpt-5.3", { contextLength: 400_000 }), model("gpt-5.4")])],
      snapshot: fresh.snapshot, now: at("2026-12-30T02:00:00.000Z"),
    });
    expect(changed.suggestions.map((suggestion) => suggestion.modelId)).toEqual(["gpt-5.3"]);
    const replaced = mergePendingModelSuggestions(both, changed.suggestions, emptyState(), at());
    expect(replaced.map((suggestion) => suggestion.modelId)).toEqual(["gpt-5.3", "gpt-5.4"]);
    expect(replaced[0]!.fingerprint).toBe(changed.suggestions[0]!.fingerprint);
    expect(replaced[0]!.changedFields).toEqual([{ field: "contextLength", from: 200_000, to: 400_000 }]);
    expect(replaced).toHaveLength(2);

    const fp = replaced[0]!.fingerprint;
    const ignored = ignoreModel(emptyState(), { provider: "openai", modelId: "gpt-5.3", fingerprint: fp, now: at() });
    expect(mergePendingModelSuggestions(replaced, [], ignored, at()).map((suggestion) => suggestion.modelId)).toEqual(["gpt-5.4"]);
    const snoozed = snoozeModel(emptyState(), {
      provider: "openai", modelId: "gpt-5.3", fingerprint: fp, now: at(), until: "2099-01-01T00:00:00.000Z",
    });
    expect(mergePendingModelSuggestions(replaced, [], snoozed, at()).map((suggestion) => suggestion.modelId)).toEqual(["gpt-5.4"]);
    expect(mergePendingModelSuggestions(replaced, [], muteProvider(emptyState(), "openai"), at())).toEqual([]);
  });

  it("removes a pending entry only for the decided fingerprint, and clears a whole provider when muted", () => {
    const snapshot = baseline([apiCatalog()]);
    const found = diffModelCatalogs({
      catalogs: [apiCatalog([model("gpt-5.2"), model("gpt-5.3"), model("gpt-5.4")])], snapshot, now: at(),
    }).suggestions;
    const [older, newer] = found as [ModelUpdateSuggestion, ModelUpdateSuggestion];
    expect(removePendingModelSuggestions(found, [
      { provider: "openai", modelId: "gpt-5.3", fingerprint: "older-fingerprint" },
    ])).toEqual(found);
    expect(removePendingModelSuggestions(found, [
      { provider: " openai ", modelId: " gpt-5.3 ", fingerprint: older.fingerprint },
    ]).map((suggestion) => suggestion.modelId)).toEqual(["gpt-5.4"]);
    expect(removePendingProviderSuggestions(found, " openai ")).toEqual([]);
    expect(newer.modelId).toBe("gpt-5.4");
  });

  it("shows pending suggestions only while eligible catalogs list the same fingerprint, refreshes non-fingerprinted facts, and keeps unavailable entries on disk", () => {
    const baseModels = [model("gpt-5.2")], localBase = [model("qwen3:32b", { fast: false })];
    const snapshot = baseline([apiCatalog(baseModels), localCatalog(localBase)]);
    const catalogs = [
      apiCatalog([...baseModels, model("gpt-5.3")]),
      localCatalog([...localBase, model("qwen4:72b", { fast: false })]),
    ];
    const discovered = diffModelCatalogs({ catalogs, snapshot, now: at() }).suggestions;
    const pending = mergePendingModelSuggestions([], discovered, emptyState(), at());
    expect(pending.map((suggestion) => suggestion.modelId)).toEqual(["gpt-5.3", "qwen4:72b"]);

    // Under local-only, the API-provider entry is kept for later but neither actionable nor counted as active.
    const localOnly = reconcilePendingModelSuggestions(pending, [catalogs[1]!], emptyState(), at());
    expect(localOnly.suggestions.map((suggestion) => suggestion.modelId)).toEqual(["qwen4:72b"]);
    expect(localOnly.pending.map((suggestion) => suggestion.modelId)).toEqual(["gpt-5.3", "qwen4:72b"]);

    // A temporary outage (no catalog for a provider) likewise keeps the entry on disk and hides it while unavailable.
    const outage = reconcilePendingModelSuggestions(pending, [catalogs[0]!], emptyState(), at());
    expect(outage.suggestions.map((suggestion) => suggestion.modelId)).toEqual(["gpt-5.3"]);
    expect(outage.pending.map((suggestion) => suggestion.modelId)).toEqual(["gpt-5.3", "qwen4:72b"]);

    // The same fingerprint with a changed display name/pricing note stays the same card and refreshes its verified facts.
    const renamed = reconcilePendingModelSuggestions(pending, [
      apiCatalog([...baseModels, model("gpt-5.3", { name: "GPT-5.3 Pro", pricingNote: "$9/$27", releasedAt: "2026-12-02" })]),
      localCatalog([...localBase, model("qwen4:72b", { fast: false })]),
    ], emptyState(), at());
    expect(renamed.suggestions).toHaveLength(2);
    expect(renamed.suggestions[0]).toMatchObject({
      id: pending[0]!.id, fingerprint: pending[0]!.fingerprint, discoveredAt: pending[0]!.discoveredAt,
      facts: { name: "GPT-5.3 Pro", pricingNote: "$9/$27", releasedAt: "2026-12-02T00:00:00.000Z" },
    });
    expect(renamed.pending[0]!.facts.pricingNote).toBe("$9/$27");

    // A confirmed newer fingerprint supersedes the old pending entry when no fresh announcement could replace it.
    const superseded = reconcilePendingModelSuggestions(pending, [
      apiCatalog([...baseModels, model("gpt-5.3", { contextLength: 400_000 })]),
      localCatalog([...localBase, model("qwen4:72b", { fast: false })]),
    ], emptyState(), at());
    expect(superseded.pending.map((suggestion) => suggestion.modelId)).toEqual(["qwen4:72b"]);
    expect(superseded.suggestions.map((suggestion) => suggestion.modelId)).toEqual(["qwen4:72b"]);
  });
});

describe("model updates JSON store", () => {
  it("round-trips the snapshot, state and pending suggestions, and leaves no temporary file behind", () => {
    const dir = mkdtempSync(join(tmpdir(), "solum-model-updates-"));
    try {
      const path = join(dir, MODEL_UPDATES_FILE);
      const snapshot = baseline([apiCatalog()]);
      const state = ignoreModel(muteProvider(emptyState(), "claude"), {
        provider: "ollama", modelId: "qwen4:72b", fingerprint: "fp-1", now: at(),
      });
      const found = diffModelCatalogs({ catalogs: [apiCatalog([model("gpt-5.2"), model("gpt-5.3")])], snapshot, now: at() }).suggestions;
      writeModelUpdatesFile(path, { snapshot, state, pending: found });
      const read = readModelUpdatesFile(path);
      expect(read.snapshot).toEqual(snapshot);
      expect(read.state).toEqual(state);
      expect(read.pending).toEqual(found);
      expect(readdirSync(dir)).toEqual([MODEL_UPDATES_FILE]);
      if (process.platform !== "win32") expect(statSync(path).mode & 0o777).toBe(0o600); // Windows has no file modes.
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("returns empty defaults for a missing, damaged, unknown or symlinked file", () => {
    const dir = mkdtempSync(join(tmpdir(), "solum-model-updates-"));
    try {
      expect(readModelUpdatesFile(join(dir, "missing.json"))).toEqual(emptyModelUpdatesStore());
      const damaged = join(dir, "damaged.json");
      writeFileSync(damaged, "{ not json");
      expect(readModelUpdatesFile(damaged)).toEqual(emptyModelUpdatesStore());
      const future = join(dir, "future.json");
      writeFileSync(future, JSON.stringify({ version: 99, snapshot: { version: 99, providers: {} }, state: { version: 99 } }));
      expect(readModelUpdatesFile(future)).toEqual(emptyModelUpdatesStore());
      const target = join(dir, "target.json");
      writeModelUpdatesFile(target, { snapshot: baseline([apiCatalog()]), state: emptyState(), pending: [] });
      const link = join(dir, "link.json");
      symlinkSync(target, link);
      expect(readModelUpdatesFile(link)).toEqual(emptyModelUpdatesStore());
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("drops invalid entries but keeps the valid ones", () => {
    const dir = mkdtempSync(join(tmpdir(), "solum-model-updates-"));
    try {
      const path = join(dir, MODEL_UPDATES_FILE);
      writeFileSync(path, JSON.stringify({
        snapshot: {
          version: 1,
          providers: {
            openai: {
              kind: "api", lastCheckedAt: "2026-12-30T00:00:00.000Z",
              models: {
                good: { fingerprint: "fp", firstSeenAt: "2026-12-30T00:00:00.000Z", lastSeenAt: "2026-12-30T00:00:00.000Z" },
                bad: { fingerprint: "", firstSeenAt: "x", lastSeenAt: "y" },
              },
            },
            weird: { kind: "satellite", lastCheckedAt: "2026-12-30T00:00:00.000Z", models: {} },
          },
        },
        state: {
          version: 1,
          decisions: {
            openai: {
              good: { status: "ignored", fingerprint: "fp", updatedAt: "2026-12-30T00:00:00.000Z" },
              broken: { status: "snoozed", fingerprint: "fp", updatedAt: "2026-12-30T00:00:00.000Z" },
              invalid: { status: "maybe", fingerprint: "fp", updatedAt: "2026-12-30T00:00:00.000Z" },
            },
          },
          mutedProviders: ["claude", "", 7, "claude"],
        },
      }));
      const store = readModelUpdatesFile(path);
      expect(Object.keys(store.snapshot.providers)).toEqual(["openai"]);
      expect(Object.keys(store.snapshot.providers.openai!.models)).toEqual(["good"]);
      expect(Object.keys(store.state.decisions.openai!)).toEqual(["good"]);
      expect(store.state.mutedProviders).toEqual(["claude"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("keeps stored facts for the next change, and drops malformed ones instead of guessing", () => {
    const dir = mkdtempSync(join(tmpdir(), "solum-model-updates-"));
    try {
      const path = join(dir, MODEL_UPDATES_FILE);
      const snapshot = baseline([apiCatalog([model("gpt-5.3", { version: "1" })])]);
      writeModelUpdatesFile(path, { snapshot, state: emptyState(), pending: [] });
      expect(readModelUpdatesFile(path).snapshot.providers.openai!.models["gpt-5.3"]!.facts)
        .toEqual(snapshot.providers.openai!.models["gpt-5.3"]!.facts);
      writeFileSync(path, JSON.stringify({
        snapshot: {
          version: 1,
          providers: {
            openai: {
              kind: "api", lastCheckedAt: "2026-12-30T00:00:00.000Z",
              models: {
                bad: {
                  fingerprint: "fp", firstSeenAt: "2026-12-30T00:00:00.000Z", lastSeenAt: "2026-12-30T00:00:00.000Z",
                  facts: { name: null, version: "1", contextLength: 100, efforts: ["low"], fast: null, learns: "yes", pricingNote: null, releasedAt: null },
                },
              },
            },
          },
        },
        state: emptyState(),
      }));
      const record = readModelUpdatesFile(path).snapshot.providers.openai!.models.bad!;
      expect(record.fingerprint).toBe("fp");
      expect(record.facts).toBeUndefined();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("reads a legacy store without pending and drops malformed pending entries", () => {
    const dir = mkdtempSync(join(tmpdir(), "solum-model-updates-"));
    try {
      const path = join(dir, MODEL_UPDATES_FILE);
      writeFileSync(path, JSON.stringify({ snapshot: baseline([apiCatalog()]), state: emptyState() }));
      expect(readModelUpdatesFile(path).pending).toEqual([]);

      const snapshot = baseline([apiCatalog()]);
      const [valid] = diffModelCatalogs({
        catalogs: [apiCatalog([model("gpt-5.2"), model("gpt-5.3")])], snapshot, now: at(),
      }).suggestions;
      writeFileSync(path, JSON.stringify({
        snapshot,
        state: emptyState(),
        pending: [
          valid,
          { provider: "openai", modelId: "broken" },
          { ...valid, facts: { ...valid!.facts, contextLength: "huge" } },
          { ...valid, modelId: "gpt-5.3", fingerprint: "different", discoveredAt: "not-a-date" },
        ],
      }));
      expect(readModelUpdatesFile(path).pending).toEqual([valid]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("creates the parent folder when writing", () => {
    const dir = mkdtempSync(join(tmpdir(), "solum-model-updates-"));
    try {
      const path = join(dir, "nested", MODEL_UPDATES_FILE);
      writeModelUpdatesFile(path, emptyModelUpdatesStore());
      expect(existsSync(path)).toBe(true);
      expect(readModelUpdatesFile(path)).toEqual(emptyModelUpdatesStore());
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

function emptyState(): ModelUpdateState {
  return { version: 1, decisions: {}, mutedProviders: [] };
}
