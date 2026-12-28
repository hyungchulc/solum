import type { MemoryBackendPlugin, MemoryBackendSchema, MemoryExportEntry, MemoryProposal, ProvenanceTag } from "../types.js";

/** Independent reference implementation used to demonstrate a non-filesystem SDK consumer. */
export class InMemoryPlugin implements MemoryBackendPlugin {
  readonly kind = "in-memory";
  readonly schema: MemoryBackendSchema = { id: this.kind, name: "In memory", description: "Contract fixture",
    version: "1.0.0", builtIn: false, supportedLayers: ["mtm"], supportsHierarchy: false, supportsBacklinks: false, supportsMigration: true };
  private pages = new Map<string, MemoryExportEntry>();
  private proposals: MemoryProposal[] = [];
  private snapshots = new Map<string, { path: string; before?: MemoryExportEntry; after: string }>();
  private revision = 0;
  constructor(readonly rootDir: string) {}
  async init() {}
  async connectExisting(rootDir: string) { return new InMemoryPlugin(rootDir); }
  async status() {
    return { kind: this.kind, rootDir: this.rootDir, fileCount: this.pages.size,
      pendingProposals: this.proposals.filter(p => p.status === "pending").length, currentRevision: String(this.revision) };
  }
  async health() {
    const { kind: _kind, ...status } = await this.status();
    return { ...status, status: "healthy" as const, writable: true, lastCheckedAt: new Date().toISOString() };
  }
  async listPages() { return structuredClone([...this.pages.values()]); }
  async exportEntries() { return this.listPages(); }
  async read(path: string, lineStart?: number, lineEnd?: number) {
    const page = this.pages.get(path);
    if (!page) throw new Error("Unknown page");
    const lines = page.content.trimEnd().split("\n");
    return { path, content: lineStart === undefined && lineEnd === undefined ? page.content : lines.slice((lineStart ?? 1) - 1, lineEnd).join("\n"),
      totalLines: lines.length, revision: String(this.revision) };
  }
  async search(query: string, options: Parameters<MemoryBackendPlugin["search"]>[1] = {}) {
    if (!query.trim()) return [];
    return [...this.pages.values()].filter(page => (!options.layer || page.layer === options.layer) && page.content.toLowerCase().includes(query.toLowerCase()))
      .map(page => ({ path: page.path, title: page.title, layer: page.layer, line: 1, excerpt: page.content, score: 1, system: this.kind }))
      .slice(0, options.limit ?? 20);
  }
  async timeline(options: Parameters<MemoryBackendPlugin["timeline"]>[0] = {}) {
    return [...this.pages.values()].flatMap(page => page.content.split("\n").flatMap(line => {
      const date = line.match(/\d{4}-\d{2}-\d{2}/)?.[0];
      return date ? [{ date, path: page.path, title: page.title, layer: page.layer, excerpt: line }] : [];
    })).filter(entry => (!options.since || entry.date >= options.since) && (!options.until || entry.date <= options.until) &&
      (!options.subject || entry.excerpt.toLowerCase().includes(options.subject.toLowerCase())))
      .sort((a,b) => a.date.localeCompare(b.date)).slice(0, options.limit);
  }
  async proposeWrite(input: Parameters<MemoryBackendPlugin["proposeWrite"]>[0]) {
    if (input.baseRevision !== String(this.revision)) throw new Error("Stale baseRevision");
    const proposal: MemoryProposal = { ...structuredClone(input), id: String(this.proposals.length + 1), system: this.kind,
      mode: input.mode ?? "append", status: "pending", createdAt: new Date().toISOString() };
    this.proposals.push(proposal);
    return structuredClone(proposal);
  }
  async listProposals() { return structuredClone(this.proposals); }
  async commitWrite(id: string, _actor: string, provenance: ProvenanceTag) {
    if (provenance !== "user_direct" && provenance !== "approved_plan") throw new Error("Untrusted provenance");
    const p = this.proposals.find(p => p.id === id && p.status === "pending");
    if (!p) throw new Error("No pending proposal");
    if (p.baseRevision !== String(this.revision)) throw new Error("Stale baseRevision");
    const before = this.pages.get(p.path);
    const content = p.mode === "replace" ? p.content : (before?.content ?? "") + p.content;
    const revisionId = String(++this.revision);
    this.snapshots.set(revisionId, { path: p.path, before: before && structuredClone(before), after: content });
    this.pages.set(p.path, { path: p.path, title: p.path, layer: p.layer, content, updatedAt: new Date().toISOString() });
    p.status = "committed"; p.revisionId = revisionId;
    return { revisionId, path: p.path };
  }
  async rollback(revisionId: string, _actor: string, provenance: ProvenanceTag) {
    if (provenance !== "user_direct") throw new Error("Rollback requires user_direct");
    const snapshot = this.snapshots.get(revisionId);
    if (!snapshot || this.pages.get(snapshot.path)?.content !== snapshot.after) throw new Error("Unknown or changed revision");
    if (snapshot.before) this.pages.set(snapshot.path, structuredClone(snapshot.before));
    else this.pages.delete(snapshot.path);
    return { restoredRevision: String(++this.revision) };
  }
  async importEntries(entries: MemoryExportEntry[], _actor: string) {
    let imported = 0;
    for (const entry of entries) {
      let path = entry.path;
      for (let i = 2; this.pages.has(path) && this.pages.get(path)!.content !== entry.content; i++) path = entry.path.replace(/\.md$/, `-${i}.md`);
      if (this.pages.has(path)) continue;
      this.pages.set(path, { ...entry, path, layer: "mtm" }); imported++;
    }
    if (imported) this.revision++;
    return { imported };
  }
}
