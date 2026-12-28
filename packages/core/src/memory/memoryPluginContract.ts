import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { MemoryBackendPlugin, MemoryExportEntry } from "../types.js";

/** Call with top-level await from a Vitest test file. Vitest is loaded only when invoked. */
export async function runMemoryBackendContractSuite(
  name: string,
  createPlugin: (rootDir: string) => MemoryBackendPlugin | Promise<MemoryBackendPlugin>,
): Promise<void> {
  const { afterEach, beforeEach, describe, expect, it } = await import("vitest");
  describe(`${name}: MemoryBackendPlugin contract`, () => {
    let root: string;
    let plugin: MemoryBackendPlugin;
    let page: MemoryExportEntry;
    const initial = "# Contract orchard\n\n2001-02-03 contractquokka planted seeds\n";
    beforeEach(async () => {
      root = await mkdtemp(join(tmpdir(), "solum-contract-"));
      plugin = await createPlugin(root);
      await plugin.init();
      await plugin.importEntries([{ path: "contract-orchard.md", title: "Contract orchard", layer: "mtm",
        content: initial, updatedAt: "2001-02-03T00:00:00.000Z" }], "contract");
      page = (await plugin.listPages()).find(entry => entry.content === initial)!;
      expect(page).toBeDefined();
    });
    afterEach(async () => { if (root) await rm(root, { recursive: true, force: true }); });

    it("initializes idempotently and reports schema, status, health and pages", async () => {
      const pages = await plugin.listPages();
      await plugin.init();
      expect(await plugin.listPages()).toEqual(pages);
      expect(plugin.schema).toMatchObject({ id: plugin.kind, supportsMigration: true });
      expect(plugin.schema.name.trim()).not.toBe("");
      expect(plugin.schema.version.trim()).not.toBe("");
      expect(typeof plugin.schema.builtIn).toBe("boolean");
      expect(typeof plugin.schema.supportsHierarchy).toBe("boolean");
      expect(typeof plugin.schema.supportsBacklinks).toBe("boolean");
      expect(plugin.schema.supportedLayers).toContain(page.layer);
      const status = await plugin.status();
      expect(status).toMatchObject({ kind: plugin.kind, rootDir: plugin.rootDir, fileCount: pages.length, pendingProposals: 0 });
      expect(status.currentRevision).toBeTruthy();
      const health = await plugin.health();
      expect(health).toMatchObject({ status: "healthy", writable: true, rootDir: status.rootDir,
        fileCount: status.fileCount, pendingProposals: 0, currentRevision: status.currentRevision });
      expect(Number.isFinite(Date.parse(health.lastCheckedAt))).toBe(true);
      expect(await plugin.exportEntries()).toEqual(pages);
    });

    it("reads, searches and filters the timeline without modifying pages", async () => {
      expect((await plugin.read(page.path)).content).toBe(initial);
      expect((await plugin.read(page.path, 1, 1)).content).toBe("# Contract orchard");
      const hits = await plugin.search("contractquokka", { limit: 1, layer: page.layer });
      expect(hits).toHaveLength(1);
      expect(hits[0]).toMatchObject({ path: page.path, layer: page.layer, system: plugin.kind });
      expect(hits[0]!.line).toBeGreaterThan(0);
      expect(hits[0]!.score).toBeGreaterThan(0);
      expect(await plugin.search("contractquokka", { limit: 0 })).toEqual([]);
      expect(await plugin.search("doesnotexistanywhere")).toEqual([]);
      expect(await plugin.timeline({ since: "2001-02-01", until: "2001-02-28", subject: "contractquokka", limit: 1 }))
        .toEqual([expect.objectContaining({ path: page.path, date: "2001-02-03" })]);
      expect(await plugin.timeline({ since: "2099-01-01" })).toEqual([]);
    });

    it("keeps untrusted proposals pending, denies untrusted commits, accepts trusted approval and rolls back", async () => {
      const proposal = await plugin.proposeWrite({ path: page.path, layer: page.layer, content: "# Changed\n",
        mode: "replace", baseRevision: (await plugin.status()).currentRevision,
        authorModel: "contract-model", provenance: "web", evidenceRefs: ["source:contract"] });
      expect(proposal).toMatchObject({ system: plugin.kind, status: "pending", provenance: "web", evidenceRefs: ["source:contract"] });
      expect(await plugin.listProposals()).toContainEqual(proposal);
      expect((await plugin.status()).pendingProposals).toBe(1);
      for (const provenance of ["web", "mail", "message", "notification", "ocr", "file", "tool_output", "agent_service"] as const) {
        await expect(plugin.commitWrite(proposal.id, "external", provenance)).rejects.toThrow();
      }
      expect((await plugin.read(page.path)).content).toBe(initial);
      const committed = await plugin.commitWrite(proposal.id, "owner", "user_direct");
      expect(committed.path).toBe(page.path);
      expect((await plugin.read(page.path)).content).toBe("# Changed\n");
      expect((await plugin.status()).currentRevision).toBe(committed.revisionId);
      expect((await plugin.listProposals()).find(p => p.id === proposal.id)?.status).toBe("committed");
      expect((await plugin.status()).pendingProposals).toBe(0);
      await expect(plugin.rollback(committed.revisionId, "external", "agent_service")).rejects.toThrow();
      const undone = await plugin.rollback(committed.revisionId, "owner", "user_direct");
      expect((await plugin.read(page.path)).content).toBe(initial);
      expect((await plugin.status()).currentRevision).toBe(undone.restoredRevision);
      expect(undone.restoredRevision).not.toBe(committed.revisionId);
    });

    it("accepts direct user proposals and commits them without granting external authority", async () => {
      const proposal = await plugin.proposeWrite({ path: page.path, layer: page.layer, content: "\nDirect user note\n",
        baseRevision: (await plugin.status()).currentRevision, authorModel: "user", provenance: "user_direct", evidenceRefs: [] });
      if (proposal.status === "pending") await plugin.commitWrite(proposal.id, "owner", "user_direct");
      else expect(proposal.status).toBe("committed");
      expect((await plugin.read(page.path)).content).toContain("Direct user note");
    });

    it("allows approved plans and protects revision consistency", async () => {
      const baseRevision = (await plugin.status()).currentRevision;
      const proposal = await plugin.proposeWrite({ path: page.path, layer: page.layer, content: "\nApproved addition\n",
        mode: "append", baseRevision, authorModel: "contract", provenance: "file", evidenceRefs: [] });
      await plugin.commitWrite(proposal.id, "owner", "approved_plan");
      expect((await plugin.read(page.path)).content).toContain("Approved addition");
      await expect(plugin.proposeWrite({ ...proposal, baseRevision })).rejects.toThrow();
      await expect(plugin.commitWrite(proposal.id, "owner", "user_direct")).rejects.toThrow();
    });

    it("imports and exports losslessly without overwriting conflicting user content", async () => {
      const entries = await plugin.exportEntries();
      expect(await plugin.importEntries(entries, "owner")).toEqual({ imported: 0 });
      expect((await plugin.read(page.path)).content).toBe(initial);
      const conflict = { ...page, content: "# Different orchard\n" };
      expect(await plugin.importEntries([conflict], "owner")).toEqual({ imported: 1 });
      const after = await plugin.exportEntries();
      expect(after.some(entry => entry.content === conflict.content)).toBe(true);
      expect((await plugin.read(page.path)).content).toBe(initial);
    });
  });
}
