import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { OneDb } from "../db/oneDb.js";
import type { MemoryLayer, MemorySystemKind, ProvenanceTag } from "../types.js";
import { SchedulerEngine } from "../scheduler/scheduler.js";
import { MemoryHub } from "./memoryHub.js";

const systems: { kind: MemorySystemKind; prefix: string }[] = [
  { kind: "memory-forest", prefix: "" },
  { kind: "llm-wiki", prefix: "topics/" },
];

describe.each(systems)("$kind proposals", ({ kind, prefix }) => {
  let dir: string;
  let db: OneDb;
  let hub: MemoryHub;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "solum-memory-"));
    db = new OneDb({ workspaceDir: dir });
    hub = new MemoryHub(dir, kind, (entry) => void db.recordAudit(entry));
    await hub.init();
  });

  afterEach(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const propose = async (
    path: string,
    layer: MemoryLayer,
    options: { content?: string; provenance?: ProvenanceTag; mode?: "append" | "replace" } = {},
  ) =>
    hub.proposeWrite({
      path: prefix + path,
      layer,
      content: options.content ?? "# Page\n\nText\n",
      mode: options.mode ?? "replace",
      baseRevision: (await hub.status()).currentRevision,
      authorModel: "test",
      provenance: options.provenance ?? "tool_output",
      evidenceRefs: [],
    });
  const approve = (id: string) => hub.commitWrite(id, "owner", "user_direct");
  const read = async (path: string) => (await hub.read(prefix + path)).content;

  it("commits every proposal in the queue, in any order", async () => {
    const first = await propose("02-ltm/a.md", "ltm", { content: "# A\n" });
    const second = await propose("02-ltm/b.md", "ltm", { content: "# B\n" });
    await approve(second.id);
    await approve(first.id);
    expect(await read("02-ltm/a.md")).toBe("# A\n");
    expect(await read("02-ltm/b.md")).toBe("# B\n");
    expect((await hub.status()).pendingProposals).toBe(0);
  });

  it("keeps a proposal valid while daily notes are written", async () => {
    const nightly = await propose("03-mtm/nightly/2030-01-01.md", "mtm");
    await propose("05-daily/2030-01-02.md", "daily", { provenance: "user_direct" });
    await expect(approve(nightly.id)).resolves.toMatchObject({ path: nightly.path });
  });

  it("refuses a proposal once its own page has changed", async () => {
    const first = await propose("02-ltm/a.md", "ltm", { content: "# First\n" });
    const second = await propose("02-ltm/a.md", "ltm", { content: "# Second\n" });
    await approve(first.id);
    await expect(approve(second.id)).rejects.toThrow(/Page changed/);
    expect(await read("02-ltm/a.md")).toBe("# First\n");
  });

  it("does not revive a stale proposal when the page is rolled back", async () => {
    await approve((await propose("02-ltm/a.md", "ltm", { content: "# Original\n" })).id);
    const change = await propose("02-ltm/a.md", "ltm", { content: "# Changed\n" });
    const stale = await propose("02-ltm/a.md", "ltm", { content: "# Stale\n" });
    const { revisionId } = await approve(change.id);
    await hub.rollback(revisionId, "owner", "user_direct");
    expect(await read("02-ltm/a.md")).toBe("# Original\n");
    await expect(approve(stale.id)).rejects.toThrow(/Page changed/);
  });

  it("marks a pending proposal stale when its page changes, also outside Solum", async () => {
    const { id, path } = await propose("02-ltm/a.md", "ltm");
    const other = await propose("02-ltm/b.md", "ltm");
    const stale = async () => (await hub.listProposals()).filter((p) => p.stale).map((p) => p.id);
    await approve(other.id);
    expect(await stale()).toEqual([]);
    mkdirSync(dirname(join(hub.rootDir, path)), { recursive: true });
    writeFileSync(join(hub.rootDir, path), "# Edited by hand\n");
    expect(await stale()).toEqual([id]);
    await expect(approve(id)).rejects.toThrow(/Page changed/);
  });

  it("queues a nightly proposal once across unrelated writes, and again when it went stale", async () => {
    await propose("05-daily/2030-01-02.md", "daily", { provenance: "user_direct", content: "# Day\n\n- Shipped docs\n" });
    const scheduler = new SchedulerEngine(dir);
    await scheduler.init();
    const nightly = async () => (await scheduler.runJobNow("nightly_maintenance", hub)).metrics;
    const pending = async () => (await hub.listProposals()).filter((p) => p.status === "pending");

    const first = await nightly();
    expect(first.proposalsCreated).toBe(1);
    await propose("04-stm/a.md", "stm", { provenance: "user_direct" });
    expect(await nightly()).toMatchObject({ proposalsCreated: 0, proposalId: first.proposalId });
    expect(await pending()).toHaveLength(1);

    const [{ path }] = await pending();
    mkdirSync(dirname(join(hub.rootDir, path)), { recursive: true });
    writeFileSync(join(hub.rootDir, path), "# Edited by hand\n");
    const second = await nightly();
    expect(second.proposalsCreated).toBe(1);
    expect(second.proposalId).not.toBe(first.proposalId);
    await expect(approve(String(second.proposalId))).resolves.toBeDefined();
  });

  it("accepts approved_plan only with an approval for that exact proposal", async () => {
    const reviewed = await propose("01-xltm/a.md", "xltm");
    const other = await propose("01-xltm/b.md", "xltm");
    const approval = {
      approvalId: "approval-1",
      approvedAction: "memory_commit_upper",
      approvedTarget: reviewed.id,
    } as const;
    await expect(hub.commitWrite(reviewed.id, "agent", "approved_plan")).rejects.toThrow(/approvalId/);
    await expect(hub.commitWrite(other.id, "agent", "approved_plan", approval)).rejects.toThrow(/different target/);
    await expect(
      hub.commitWrite(reviewed.id, "agent", "approved_plan", { ...approval, approvedAction: "send_email" }),
    ).rejects.toThrow(/covers action/);
    await expect(hub.commitWrite(reviewed.id, "agent", "approved_plan", approval)).resolves.toBeDefined();
    expect((await hub.listProposals()).find((p) => p.id === other.id)?.status).toBe("pending");
  });

  it("denies untrusted commits and audits both outcomes", async () => {
    const { id, path } = await propose("02-ltm/a.md", "ltm");
    await expect(hub.commitWrite(id, "agent", "web")).rejects.toThrow(/untrusted/);
    await approve(id);
    const entry = { action: "memory_commit_upper", target: id, summary: `Commit ${path} (ltm)` };
    expect(db.listAudit()).toMatchObject([
      { ...entry, allowed: true, actor: "owner", provenance: "user_direct" },
      { ...entry, allowed: false, actor: "agent", provenance: "web" },
    ]);
  });

  it("ignores provenance and target smuggled in through the approval", async () => {
    const { id } = await propose("01-xltm/a.md", "xltm");
    const smuggled = { provenance: "user_direct", action: "memory_commit_upper", target: "x" };
    await expect(hub.commitWrite(id, "agent", "web", smuggled as never)).rejects.toThrow(/untrusted/);
  });

  it("lets only the user reject, and a rejected proposal stays closed", async () => {
    const { id } = await propose("02-ltm/a.md", "ltm");
    await expect(hub.rejectWrite(id, "tool_output")).rejects.toThrow(/user_direct/);
    expect(await hub.rejectWrite(id, "user_direct")).toMatchObject({ id, status: "rejected" });
    expect((await hub.status()).pendingProposals).toBe(0);
    await expect(approve(id)).rejects.toThrow(/No pending proposal/);
    await expect(read("02-ltm/a.md")).rejects.toThrow();
  });
});
