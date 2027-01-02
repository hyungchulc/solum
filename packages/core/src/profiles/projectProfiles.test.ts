import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { OneDb } from "../db/oneDb.js";
import { DEFAULT_PROFILE_ID, ProjectProfileStore, settingsPatchFor, validateProfileOverrides } from "./projectProfiles.js";

let dir: string, db: OneDb, store: ProjectProfileStore;
const now = { at: new Date("2026-12-29T07:00:00.000Z") };
const clock = () => now.at;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "solum-profiles-"));
  db = new OneDb({ workspaceDir: join(dir, "workspace") });
  store = new ProjectProfileStore(db, clock);
});
afterEach(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });

describe("project profiles", () => {
  it("always has a default profile with no overrides", () => {
    expect(store.list().map((profile) => profile.id)).toEqual([DEFAULT_PROFILE_ID]);
    expect(store.get(DEFAULT_PROFILE_ID)).toMatchObject({ id: "default", name: "Default", createdAt: now.at.toISOString() });
    expect(store.resolve(DEFAULT_PROFILE_ID)).toEqual({ profileId: "default", chain: ["default"], values: {}, sources: {} });
  });

  it("creates, renames, updates, duplicates and deletes profiles, keeping IDs stable", () => {
    const work = store.createProfile({
      name: "Work",
      overrides: { models: { routingMode: "manual", defaultProvider: "claude" }, enabledSkills: ["summarize"] },
    });
    expect(work.extends).toBe(DEFAULT_PROFILE_ID);
    expect(work.name).toBe("Work");
    expect(store.get(work.id)!.overrides.models!.defaultProvider).toBe("claude");

    now.at = new Date("2026-12-29T07:05:00.000Z");
    const renamed = store.renameProfile(work.id, "Office");
    expect(renamed.name).toBe("Office");
    expect(renamed.updatedAt).toBe(now.at.toISOString());

    const copy = store.duplicateProfile(work.id);
    expect(copy.id).not.toBe(work.id);
    expect(copy.name).toBe("Office copy");
    expect(copy.overrides).toEqual(work.overrides);

    expect(store.deleteProfile(copy.id)).toBe(true);
    expect(store.deleteProfile(copy.id)).toBe(false);
    expect(() => store.deleteProfile(DEFAULT_PROFILE_ID)).toThrow(/default profile cannot be deleted/);
    expect(() => store.get("missing")).not.toThrow();
    expect(() => store.resolve("missing")).toThrow(/no profile missing/);
  });

  it("inherits from the default and overrides only what it sets, showing which profile set each value", () => {
    store.updateProfile(DEFAULT_PROFILE_ID, {
      overrides: {
        models: { routingMode: "quota", reasoningEffort: "medium", taskOverrides: { chat: "claude", coding: "codex" } },
        privacy: { gateStrictness: "standard", keepSentText: false },
        enabledMcpServers: ["notion", "github"],
        harness: { global: "Be brief." },
      },
    });
    const work = store.createProfile({
      name: "Work",
      overrides: {
        models: { taskOverrides: { coding: "cursor-agent" }, monthlyBudgetUsd: 25 },
        privacy: { gateStrictness: "strict" },
        enabledMcpServers: ["github"],
        harness: { global: "Use the company tone.", "task:coding": "Prefer TypeScript." },
      },
    });
    const resolved = store.resolve(work.id);
    expect(resolved.chain).toEqual([work.id, "default"]);
    expect(resolved.values).toEqual({
      models: { routingMode: "quota", reasoningEffort: "medium", taskOverrides: { chat: "claude", coding: "cursor-agent" }, monthlyBudgetUsd: 25 },
      privacy: { gateStrictness: "strict", keepSentText: false },
      enabledMcpServers: ["github"],
      harness: { global: "Use the company tone.", "task:coding": "Prefer TypeScript." },
    });
    expect(resolved.sources).toEqual({
      "models.routingMode": "default",
      "models.reasoningEffort": "default",
      "models.taskOverrides.chat": "default",
      "models.taskOverrides.coding": work.id,
      "models.monthlyBudgetUsd": work.id,
      "privacy.gateStrictness": work.id,
      "privacy.keepSentText": "default",
      enabledMcpServers: work.id,
      "harness.global": work.id,
      "harness.task:coding": work.id,
    });
  });

  it("resolves a chain of profiles, replaces arrays and scopes as units, and rejects cycles and missing parents", () => {
    store.updateProfile(DEFAULT_PROFILE_ID, { overrides: { memoryScope: { kind: "workspace" }, enabledSkills: ["a", "b"] } });
    const mid = store.createProfile({ name: "Mid", overrides: { memoryScope: { kind: "folder", folder: "C:\\Work\\Notes" }, enabledSkills: ["c"] } });
    const leaf = store.createProfile({ name: "Leaf", extends: mid.id, overrides: { memory: { retrievalMode: "keyword" } } });
    const resolved = store.resolve(leaf.id);
    expect(resolved.chain).toEqual([leaf.id, mid.id, "default"]);
    expect(resolved.values.memoryScope).toEqual({ kind: "folder", folder: "c:/work/notes" });
    expect(resolved.values.enabledSkills).toEqual(["c"]);
    expect(resolved.values.memory).toEqual({ retrievalMode: "keyword" });
    expect(resolved.sources.memoryScope).toBe(mid.id);
    expect(resolved.sources.enabledSkills).toBe(mid.id);

    // A cycle is refused when updating, before anything is written, and the old parent stays.
    expect(() => store.updateProfile(mid.id, { extends: leaf.id })).toThrow(/cannot inherit from itself/);
    expect(store.get(mid.id)!.extends).toBe(DEFAULT_PROFILE_ID);
    expect(store.resolve(leaf.id).chain).toEqual([leaf.id, mid.id, "default"]);
    expect(() => store.createProfile({ name: "Orphan", extends: "gone" })).toThrow(/no profile gone/);
    // Deleting a parent is refused and its bindings stay (one transaction).
    store.bindFolder("/Users/amy/mid", mid.id);
    expect(() => store.deleteProfile(mid.id)).toThrow(/inherited by Leaf/);
    expect(store.bindings().some((binding) => binding.profileId === mid.id)).toBe(true);
    expect(store.get(mid.id)).toBeDefined();
  });

  it("binds folders to profiles and picks the longest matching folder, never a sibling prefix", () => {
    const work = store.createProfile({ name: "Work" });
    const client = store.createProfile({ name: "Client", overrides: { models: { routingMode: "quota" } } });
    store.bindFolder("/Users/amy/work", work.id);
    store.bindFolder("/Users/amy/work/client-a", client.id);
    expect(store.profileForFolder("/Users/amy/work")).toBe(work.id);
    expect(store.profileForFolder("/Users/amy/work/project-x/src")).toBe(work.id);
    expect(store.profileForFolder("/Users/amy/work/client-a")).toBe(client.id);
    expect(store.profileForFolder("/Users/amy/work/client-a/notes")).toBe(client.id);
    expect(store.profileForFolder("/Users/amy/work/client-ab")).toBe(work.id);
    expect(store.profileForFolder("/Users/amy/workforce")).toBe(DEFAULT_PROFILE_ID);
    expect(store.profileForFolder("/Users/amy/personal")).toBe(DEFAULT_PROFILE_ID);
    expect(store.bindings().map((binding) => binding.folder)).toEqual(["/Users/amy/work/client-a", "/Users/amy/work"]);

    // Re-binding the same folder replaces the profile; backslashes and a Windows drive letter match.
    store.bindFolder("C:\\Work\\Solum", work.id);
    expect(store.profileForFolder("c:/work/solum/src")).toBe(work.id);
    store.bindFolder("/Users/amy/work", client.id);
    expect(store.profileForFolder("/Users/amy/work/project-x")).toBe(client.id);
    expect(store.unbindFolder("/Users/amy/work")).toBe(true);
    expect(store.unbindFolder("/Users/amy/work")).toBe(false);
    expect(store.profileForFolder("/Users/amy/work/project-x")).toBe(DEFAULT_PROFILE_ID);
    expect(() => store.bindFolder("/tmp/x", "missing")).toThrow(/no profile missing/);
    expect(() => store.bindFolder("  ", work.id)).toThrow(/whitespace|empty/);

    // Deleting a profile removes its bindings.
    store.deleteProfile(client.id);
    expect(store.bindings().some((binding) => binding.profileId === client.id)).toBe(false);
  });

  it("exports the effective profile and imports it as an independent portable snapshot", () => {
    store.updateProfile(DEFAULT_PROFILE_ID, { overrides: { privacy: { keepSentText: false }, models: { routingMode: "quota" } } });
    const work = store.createProfile({
      name: "Work",
      overrides: { privacy: { gateStrictness: "strict" }, enabledSkills: ["summarize"], memoryScope: { kind: "plugin", pluginId: "team-memory" } },
    });
    const effective = store.resolve(work.id).values;
    const file = store.exportProfile(work.id);
    const parsed = JSON.parse(file);
    expect(parsed).toMatchObject({ format: "solum-project-profile", version: 1, name: "Work" });
    expect(Object.keys(parsed)).toEqual(["format", "version", "name", "overrides"]);

    store.deleteProfile(work.id);
    // The destination default now holds broader settings that the exported snapshot never had.
    store.updateProfile(DEFAULT_PROFILE_ID, { overrides: { privacy: { keepSentText: false, flagSuspiciousDirectives: false }, models: { routingMode: "quota", defaultProvider: "claude" } } });
    const imported = store.importProfile(file);
    expect(imported.id).not.toBe(work.id);
    expect(imported.name).toBe("Work");
    expect(imported.extends).toBeUndefined();
    // Portable snapshot: exactly the exported effective values, with nothing picked up from the destination default.
    expect(store.resolve(imported.id).chain).toEqual([imported.id]);
    expect(store.resolve(imported.id).values).toEqual(effective);
    expect(store.resolve(imported.id).values.models!.defaultProvider).toBeUndefined();
    expect(store.resolve(imported.id).values.privacy!.flagSuspiciousDirectives).toBeUndefined();
    // With inheritDefault the imported profile is a child of this workspace's default instead.
    const inherited = store.importProfile(file, { name: "Work (inherited)", inheritDefault: true });
    expect(inherited.extends).toBe(DEFAULT_PROFILE_ID);
    expect(store.resolve(inherited.id).values.models!.defaultProvider).toBe("claude");
    expect(store.resolve(inherited.id).values.privacy!.flagSuspiciousDirectives).toBe(false);
    // Importing again under another name keeps both.
    expect(store.importProfile(file, { name: "Work (shared)" }).name).toBe("Work (shared)");
    expect(store.list().filter((profile) => profile.name.startsWith("Work"))).toHaveLength(3);

    expect(() => store.exportProfile("missing")).toThrow(/no profile missing/);
    expect(() => store.importProfile("not json")).toThrow(/not valid JSON/);
    expect(() => store.importProfile(JSON.stringify({ format: "other", version: 1, name: "X", overrides: {} }))).toThrow(/not a Solum project profile/);
    expect(() => store.importProfile(JSON.stringify({ format: "solum-project-profile", version: 1, overrides: {} }))).toThrow(/name/);
    expect(() => store.importProfile(JSON.stringify({ format: "solum-project-profile", version: 1, name: "X" }))).toThrow(/overrides object/);
    expect(() => store.importProfile(JSON.stringify({ format: "solum-project-profile", version: 1, name: "X", overrides: {}, extra: 1 })))
      .toThrow(/Unknown profile file field: extra/);
    expect(() => store.importProfile(JSON.stringify({ format: "solum-project-profile", version: 2, name: "X", overrides: {} })))
      .toThrow(/not a Solum project profile/);
    expect(() => store.importProfile(JSON.stringify({ format: "solum-project-profile", version: 1, name: "X", overrides: { models: { defaultProvider: "claude" }, unexpected: true } })))
      .toThrow(/Unknown profile setting: unexpected/);
    expect(() => store.importProfile(JSON.stringify({ format: "solum-project-profile", version: 1, name: "X", overrides: {} }).padEnd(5_000_001, " ")))
      .toThrow(/larger than 5 MB/);
  });

  it("turns models, memory and privacy into a settings patch and leaves the other fields in the resolved values", () => {
    const work = store.createProfile({
      name: "Work",
      overrides: {
        models: { routingMode: "manual", defaultProvider: "claude", taskOverrides: { chat: "claude" } },
        memory: { activeSystem: "llm-wiki" },
        privacy: { flagSuspiciousDirectives: false },
        allowedProviders: ["claude", "solum-local"],
        enabledMcpServers: ["github"],
        memoryScope: { kind: "folder", folder: "C:\\Work\\Notes" },
        harness: { global: "Be brief." },
      },
    });
    const resolved = store.resolve(work.id);
    expect(settingsPatchFor(resolved.values)).toEqual({
      models: { routingMode: "manual", defaultProvider: "claude", taskOverrides: { chat: "claude" } },
      memory: { activeSystem: "llm-wiki" },
      privacy: { flagSuspiciousDirectives: false },
    });
    expect(resolved.values.allowedProviders).toEqual(["claude", "solum-local"]);
    expect(resolved.values.enabledMcpServers).toEqual(["github"]);
    expect(resolved.values.memoryScope).toEqual({ kind: "folder", folder: "c:/work/notes" });
    expect(resolved.values.harness).toEqual({ global: "Be brief." });
  });

  it("keeps profiles and bindings across a restart", () => {
    const work = store.createProfile({ name: "Work", overrides: { enabledSkills: ["summarize"] } });
    store.bindFolder("/Users/amy/work", work.id);
    db.close();
    db = new OneDb({ workspaceDir: join(dir, "workspace") });
    const reopened = new ProjectProfileStore(db, clock);
    expect(reopened.list().map((profile) => profile.name)).toEqual(["Default", "Work"]);
    expect(reopened.resolve(work.id).values.enabledSkills).toEqual(["summarize"]);
    expect(reopened.profileForFolder("/Users/amy/work/a")).toBe(work.id);
  });

  it("rejects unknown settings, wrong types and out-of-range values", () => {
    expect(() => validateProfileOverrides({ theme: "dark" })).toThrow(/Unknown profile setting: theme/);
    expect(() => validateProfileOverrides({ models: { speed: "fast" } })).toThrow(/Unknown models setting: speed/);
    expect(() => validateProfileOverrides({ models: { routingMode: "sometimes" } })).toThrow(/routingMode/);
    expect(() => validateProfileOverrides({ models: { monthlyBudgetUsd: -1 } })).toThrow(/monthlyBudgetUsd/);
    expect(() => validateProfileOverrides({ models: { monthlyBudgetUsd: Infinity } })).toThrow(/monthlyBudgetUsd/);
    expect(() => validateProfileOverrides({ models: { taskOverrides: { surfing: "x" } } })).toThrow(/Unknown task/);
    expect(() => validateProfileOverrides({ enabledSkills: "summarize" })).toThrow(/must be a list/);
    expect(() => validateProfileOverrides({ enabledSkills: ["  "] })).toThrow(/must not be empty/);
    expect(() => validateProfileOverrides({ memory: { activeSystem: "notes" } })).toThrow(/activeSystem/);
    expect(() => validateProfileOverrides({ memoryScope: { kind: "cloud" } })).toThrow(/memoryScope.kind/);
    expect(() => validateProfileOverrides({ memoryScope: { kind: "folder" } })).toThrow(/must be text/);
    expect(() => validateProfileOverrides({ harness: { "bad scope!": "x" } })).toThrow(/not a harness scope/);
    expect(() => validateProfileOverrides({ harness: { "bad\nscope": "x" } })).toThrow(/control characters/);
    expect(() => validateProfileOverrides(JSON.parse('{"harness":{"__proto__":"x"}}'))).toThrow(/not a harness scope/);
    expect(() => validateProfileOverrides({ harness: { constructor: "x" } })).toThrow(/not a harness scope/);
    expect(() => validateProfileOverrides({ harness: { prototype: "x" } })).toThrow(/not a harness scope/);
    expect(() => validateProfileOverrides({ harness: { "task:surfing": "x" } })).toThrow(/not a harness scope/);
    expect(() => validateProfileOverrides({ harness: { "ollama/": "x" } })).toThrow(/not a harness scope/);
    expect(() => validateProfileOverrides({ harness: { global: "x".repeat(20_001) } })).toThrow(/at most 20000/);
    expect(() => validateProfileOverrides({ privacy: { gateStrictness: "loose" } })).toThrow(/gateStrictness/);
    expect(() => validateProfileOverrides({ privacy: { keepSentText: "yes" } })).toThrow(/true or false/);
    expect(() => store.createProfile({ name: "   " })).toThrow(/name must not be empty/);
    expect(() => store.createProfile({ name: "x".repeat(101) })).toThrow(/at most 100/);
    expect(() => store.updateProfile(DEFAULT_PROFILE_ID, { extends: DEFAULT_PROFILE_ID })).toThrow(/default profile cannot inherit/);
    // Valid overrides come back cleaned: duplicates in lists collapse and blank task routes are kept as "".
    expect(validateProfileOverrides({ models: { routingMode: "quota", reasoningEffort: "max" } })).toEqual({ models: { routingMode: "quota", reasoningEffort: "max" } });
    // What an older version called Auto.
    for (const routingMode of ["auto", "auto_quota"]) expect(validateProfileOverrides({ models: { routingMode } })).toEqual({ models: { routingMode: "quota" } });
    expect(validateProfileOverrides({ enabledSkills: ["a", "a", " b "], models: { taskOverrides: { chat: "" } } }))
      .toEqual({ enabledSkills: ["a", "b"], models: { taskOverrides: { chat: "" } } });
  });

  it("refuses ambiguous folder paths for bindings and memory scope instead of guessing", () => {
    const work = store.createProfile({ name: "Work" });
    for (const bad of [
      "work", "work/notes", "./work", "/Users/amy/../private", "/Users/amy/./work", "/Users//amy", "/Users/amy/*",
      "\\\\server\\share\\work", "/Users/amy\u0000x", "/Users/amy/notes\\file", "/Users/amy/notes ", " /Users/amy/notes",
      "C:/Work/CON", "C:/Work/nul.txt", "C:/Work/file.txt:stream", "C:/Work/trail.", "C:/Work/trail ", "C:Work",
    ]) {
      expect(() => store.bindFolder(bad, work.id)).toThrow(TypeError);
      expect(() => store.profileForFolder(bad)).toThrow(TypeError);
    }
    expect(() => validateProfileOverrides({ memoryScope: { kind: "folder", folder: "../notes" } })).toThrow(TypeError);
    expect(validateProfileOverrides({ memoryScope: { kind: "folder", folder: "/notes" } }))
      .toEqual({ memoryScope: { kind: "folder", folder: "/notes" } });
    expect(store.bindings()).toEqual([]);
    expect(store.profileForFolder("/Users/amy/work/x")).toBe(DEFAULT_PROFILE_ID);
    // A Windows drive root stays `c:/`, normalizing it again is a no-op, and it survives export/import as a memory scope.
    const root = validateProfileOverrides({ memoryScope: { kind: "folder", folder: "C:\\" } });
    expect(root.memoryScope).toEqual({ kind: "folder", folder: "c:/" });
    expect(validateProfileOverrides(root)).toEqual(root);
    store.updateProfile(work.id, { overrides: { memoryScope: { kind: "folder", folder: "C:/" } } });
    const file = store.exportProfile(work.id);
    expect(JSON.parse(file).overrides.memoryScope).toEqual({ kind: "folder", folder: "c:/" });
    expect(store.resolve(store.importProfile(file).id).values.memoryScope).toEqual({ kind: "folder", folder: "c:/" });
  });

  it("exports and re-imports a profile whose valid harness rules are larger than 1 MB", () => {
    const harness: Record<string, string> = {};
    // Valid scopes: one provider id / task scope per entry is not possible with unique keys, so one global scope at
    // the 20 000 character limit plus other scopes fill over 1 MB only through text; use one big valid global rule and
    // assert the import bound comfortably holds the largest valid profile (100 scopes × 20 000 characters).
    const big = "r".repeat(20_000);
    // `ollama:<model>` scopes are distinct valid scopes.
    for (let i = 0; i < 60; i += 1) harness[`ollama/model-${i}`] = big;
    const large = store.createProfile({ name: "Large", overrides: { harness } });
    const file = store.exportProfile(large.id);
    expect(file.length).toBeGreaterThan(1_000_000);
    store.deleteProfile(large.id);
    const imported = store.importProfile(file);
    expect(store.resolve(imported.id).values.harness!["ollama/model-0"]).toBe(big);
    expect(Object.keys(store.resolve(imported.id).values.harness!)).toHaveLength(60);
  });

  it("refuses to export a profile that would not re-import (too many flattened scopes or too large after escaping)", () => {
    // A parent with 60 scopes and a child with 60 different scopes flatten to 120 > 100: export is refused explicitly.
    const parentHarness: Record<string, string> = {};
    const childHarness: Record<string, string> = {};
    for (let i = 0; i < 60; i += 1) {
      parentHarness[`ollama/parent-${i}`] = "p";
      childHarness[`ollama/child-${i}`] = "c";
    }
    const parent = store.createProfile({ name: "Parent", overrides: { harness: parentHarness } });
    const child = store.createProfile({ name: "Child", extends: parent.id, overrides: { harness: childHarness } });
    expect(Object.keys(store.resolve(child.id).values.harness!)).toHaveLength(120);
    expect(() => store.exportProfile(child.id)).toThrow(/cannot be exported as one portable profile.*at most 100/);
    // The parent alone (60 scopes) still exports and re-imports.
    expect(store.importProfile(store.exportProfile(parent.id)).name).toBe("Parent");

    // Control characters are accepted in a rule (raw ≤ 20 000) but escape to 6 characters each in JSON: 7.2 MB > 5 MB.
    const escaped: Record<string, string> = {};
    for (let i = 0; i < 60; i += 1) escaped[`ollama/escaped-${i}`] = "\u0001".repeat(20_000);
    const big = store.createProfile({ name: "Escaped", overrides: { harness: escaped } });
    expect(() => store.exportProfile(big.id)).toThrow(/larger than 5 MB when written out/);
  });
});
