import { chmod, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { OneDb } from "../db/oneDb.js";
import type { CustomMemoryBackendManifest } from "../types.js";
import { MemoryForestAdapter } from "./memoryForest.js";
import { LlmWikiAdapter } from "./llmWiki.js";
import { MemoryHub } from "./memoryHub.js";
import { InMemoryPlugin } from "./inMemoryPlugin.testSupport.js";
import { runMemoryBackendContractSuite } from "./memoryPluginContract.js";
import { createMemoryBackendStarterTemplate, MarkdownFolderMemoryPlugin, validateMemoryPluginManifest } from "./memoryPluginSdk.js";

const manifest = (rootDir: string): CustomMemoryBackendManifest => ({ id: "my-notes", name: "My notes", description: "Personal memory",
  version: "1.0.0", rootDir, templateKind: "markdown-folder", createdAt: "2026-12-28T00:00:00.000Z" });
await runMemoryBackendContractSuite("Memory Forest", root => new MemoryForestAdapter(root));
await runMemoryBackendContractSuite("LLM Wiki", root => new LlmWikiAdapter(root));
await runMemoryBackendContractSuite("Markdown folder", root => new MarkdownFolderMemoryPlugin(manifest(root)));
await runMemoryBackendContractSuite("Flat notes", root => new MarkdownFolderMemoryPlugin({ ...manifest(root), templateKind: "flat-notes" }));
await runMemoryBackendContractSuite("Independent in-memory plugin", root => new InMemoryPlugin(root));

describe("memory plugin SDK", () => {
  let root: string;
  beforeEach(async () => { root = await mkdtemp(join(tmpdir(), "solum-plugins-")); });
  afterEach(async () => { await rm(root, { recursive: true, force: true }); });

  it.each(["markdown-folder", "flat-notes"] as const)("scaffolds an immediately usable %s backend without overwriting files", async templateKind => {
    const result = await createMemoryBackendStarterTemplate({ id: "personal", name: "Personal memory", rootDir: join(root, "notes"), templateKind });
    expect(JSON.parse(await readFile(result.manifestPath, "utf8"))).toEqual(result.manifest);
    expect(await readFile(result.readmePath, "utf8")).toContain("Personal memory");
    expect(await readFile(result.samplePagePath, "utf8")).toContain("Welcome");
    const plugin = new MarkdownFolderMemoryPlugin(result.manifest);
    await plugin.init();
    expect((await plugin.search("Welcome"))[0]?.path).toBe("welcome.md");
    await expect(createMemoryBackendStarterTemplate({ id: "personal", name: "Changed", rootDir: result.manifest.rootDir })).rejects.toThrow("already exists");
    expect(await readFile(result.samplePagePath, "utf8")).toContain("Personal memory");
  });

  it("validates every manifest field and returns an independent manifest", () => {
    const valid = manifest(root);
    expect(validateMemoryPluginManifest(valid)).toEqual(valid);
    expect(validateMemoryPluginManifest(valid)).not.toBe(valid);
    for (const raw of [null, [], {}, { ...valid, unexpected: true },
      ...["memory-forest", "llm-wiki", "a", "Upper", "../notes", "my_notes", "a".repeat(50), "notes\n"].map(id => ({ ...valid, id })),
      ...["name", "rootDir", "version"].flatMap(key => ["", " ", "bad\u0000value", "bad\u007fvalue", 12].map(value => ({ ...valid, [key]: value }))),
      { ...valid, description: "bad\nvalue" }, { ...valid, templateKind: "unknown" }, { ...valid, defaultLayer: "other" }, { ...valid, createdAt: "yesterday" },
    ]) expect(() => validateMemoryPluginManifest(raw), JSON.stringify(raw)).toThrow();
  });

  it("attaches nested folders and excludes nested notes for the flat template", async () => {
    await mkdir(join(root, "notes", "nested"), { recursive: true });
    await writeFile(join(root, "notes", "hello.md"), "# Root note");
    await writeFile(join(root, "notes", "nested", "other.md"), "# Nested note");
    const nested = new MarkdownFolderMemoryPlugin(manifest(join(root, "notes")));
    await nested.init();
    expect((await nested.listPages()).map(p => p.path)).toEqual(["hello.md", "nested/other.md"]);
    const flat = new MarkdownFolderMemoryPlugin({ ...manifest(join(root, "notes")), templateKind: "flat-notes" });
    await flat.init();
    expect((await flat.listPages()).map(p => p.path)).toEqual(["hello.md"]);
    await expect(flat.read("nested/other.md")).rejects.toThrow("Invalid memory page path");
  });

  it("confines page operations and metadata to the chosen root", async () => {
    const plugin = new MarkdownFolderMemoryPlugin(manifest(join(root, "notes")));
    await plugin.init();
    for (const path of ["../outside.md", "/absolute.md", "nested/../../outside.md", "nested/./note.md", "..\\outside.md", ".solum-meta/state.md"]) {
      await expect(plugin.read(path)).rejects.toThrow();
      await expect(plugin.proposeWrite({ path, layer: "wiki", content: "note", baseRevision: "0", authorModel: "test", provenance: "user_direct", evidenceRefs: [] })).rejects.toThrow();
      await expect(plugin.importEntries([{ path, title: "Note", layer: "wiki", content: "note", updatedAt: new Date().toISOString() }], "user")).rejects.toThrow();
    }
    await mkdir(join(root, "outside"));
    await symlink(join(root, "outside"), join(root, "notes", "linked"));
    await expect(plugin.read("linked/note.md")).rejects.toThrow("symlink");
    await expect(plugin.importEntries([{ path: "linked/note.md", title: "Note", layer: "wiki", content: "note", updatedAt: new Date().toISOString() }], "user")).rejects.toThrow("symlink");
    await symlink(join(root, "outside"), join(root, "linked-root"));
    await expect(new MarkdownFolderMemoryPlugin(manifest(join(root, "linked-root"))).init()).rejects.toThrow("symlink");
    await expect(createMemoryBackendStarterTemplate({ id: "new-notes", name: "Notes", rootDir: join(root, "linked-root", "child") })).rejects.toThrow("symlink");
  });

  it("preserves proposal provenance and rollback history across plugin reopen", async () => {
    const config = manifest(join(root, "persistent"));
    let plugin = new MarkdownFolderMemoryPlugin(config);
    await plugin.init();
    const proposal = await plugin.proposeWrite({ path: "note.md", layer: "wiki", content: "# Persistent note",
      baseRevision: "0", authorModel: "external", provenance: "agent_service", evidenceRefs: ["source:1"] });
    plugin = new MarkdownFolderMemoryPlugin(config); await plugin.init();
    expect((await plugin.listProposals())[0]).toMatchObject({ id: proposal.id, provenance: "agent_service", status: "pending" });
    await expect(plugin.commitWrite(proposal.id, "external", "tool_output")).rejects.toThrow("Untrusted provenance");
    const committed = await plugin.commitWrite(proposal.id, "owner", "user_direct");
    plugin = new MarkdownFolderMemoryPlugin(config); await plugin.init();
    expect((await plugin.read("note.md")).content).toBe("# Persistent note");
    await plugin.rollback(committed.revisionId, "owner", "user_direct");
    expect(await plugin.listPages()).toEqual([]);
  });

  it("reports degraded and unavailable health without throwing", async () => {
    const plugin = new MarkdownFolderMemoryPlugin(manifest(join(root, "notes")));
    expect((await plugin.health()).status).toBe("error");
    await plugin.init();
    await chmod(plugin.rootDir, 0o555);
    try { expect(await plugin.health()).toMatchObject({ status: "degraded", writable: false }); }
    finally { await chmod(plugin.rootDir, 0o755); }
    await rm(plugin.rootDir, { recursive: true });
    expect((await plugin.health()).status).toBe("error");
  });

  it("persists backend manifests across SQLite reopen and supports updates and deletion", () => {
    let db = new OneDb({ workspaceDir: root });
    const value = manifest(join(root, "notes"));
    try {
      db.saveMemoryBackend(value);
      db.close(); db = new OneDb({ workspaceDir: root });
      expect(db.getMemoryBackend(value.id)).toEqual(value);
      expect(db.listMemoryBackends()).toEqual([value]);
      db.saveMemoryBackend({ ...value, name: "Renamed", defaultLayer: "mtm" });
      expect(db.getMemoryBackend(value.id)).toMatchObject({ name: "Renamed", defaultLayer: "mtm" });
      expect(db.deleteMemoryBackend(value.id)).toBe(true);
      expect(db.getMemoryBackend(value.id)).toBeNull();
      expect(db.listMemoryBackends()).toEqual([]);
      expect(db.deleteMemoryBackend(value.id)).toBe(false);
    } finally { db.close(); }
  });

  it("registers plugins, reconnects them and migrates Forest → custom → Wiki", async () => {
    const hub = new MemoryHub(root); await hub.init();
    const custom = manifest(join(root, "custom"));
    await hub.registerCustomBackend(custom);
    await expect(hub.registerCustomBackend(custom)).rejects.toThrow("already registered");
    const proposal = await hub.proposeWrite({ path: "04-stm/contract.md", layer: "stm", content: "# Unique migration marker\n",
      baseRevision: (await hub.status()).currentRevision, authorModel: "user", provenance: "user_direct", evidenceRefs: [] });
    expect(proposal.status).toBe("committed");
    expect((await hub.migrate("memory-forest", custom.id, "user")).migrated).toBeGreaterThan(0);
    await hub.switchSystem(custom.id);
    expect(await hub.search("Unique migration marker")).toEqual(expect.arrayContaining([expect.objectContaining({ path: expect.stringContaining("contract.md") })]));
    await hub.migrate(custom.id, "llm-wiki", "user");
    await hub.switchSystem("llm-wiki");
    expect(await hub.search("Unique migration marker")).toEqual(expect.arrayContaining([expect.objectContaining({ path: expect.stringContaining("contract.md") })]));
    await hub.connectExisting(custom.id, join(root, "reconnected"));
    expect(hub.rootDir).toBe(join(root, "reconnected"));
    expect(() => hub.unregisterCustomBackend("memory-forest")).toThrow("built-in");
    hub.unregisterCustomBackend(custom.id);
    expect(hub.activeKind).toBe("memory-forest");
    const memory = new InMemoryPlugin("volatile"); hub.registerAdapter(memory);
    await hub.connectExisting(memory.kind, "new-volatile");
    expect(hub.rootDir).toBe("new-volatile");
    expect((await hub.listBackends()).map(b => b.id)).toEqual(["memory-forest", "llm-wiki", "in-memory"]);
  });
});
