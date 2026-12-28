import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MemoryHub } from "../memory/memoryHub.js";
import type { MemoryLayer, SchedulerJob } from "../types.js";
import { SchedulerEngine } from "./scheduler.js";

let dir: string;
let engine: SchedulerEngine;
let hub: MemoryHub;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "solum-scheduler-"));
  engine = new SchedulerEngine(dir);
  hub = new MemoryHub(dir);
  await Promise.all([engine.init(), hub.init()]);
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const job = (input: Partial<SchedulerJob> = {}): SchedulerJob => ({
  id: "extra", name: "Extra", type: "custom", schedule: "15 5 * * *", owner: "solum_daemon",
  enabled: true, description: "Test job", ...input,
});

const addPages = (layer: MemoryLayer, pages: Record<string, string>) =>
  hub.importEntries(Object.entries(pages).map(([path, content]) =>
    ({ path, content, layer, title: path, updatedAt: "2001-01-01T00:00:00.000Z" })), "test");

describe("jobs", () => {
  it("registers the default jobs once", async () => {
    await engine.init();
    const jobs = await engine.listJobs();
    expect(jobs.map(({ id, type, schedule }) => [id, type, schedule])).toEqual([
      ["brief", "brief", "0 8 * * *"],
      ["nightly_maintenance", "nightly_maintenance", "0 2 * * *"],
      ["retrieval_eval", "retrieval_eval", "30 10 * * *"],
      ["answer_eval", "answer_eval", "0 11 * * *"],
    ]);
    expect(jobs.every(item => item.enabled && item.owner === "solum_daemon")).toBe(true);
    expect(await engine.listRuns()).toEqual([]);
  });

  it("enforces a single active owner", async () => {
    const brief = (await engine.getJob("brief"))!;
    await expect(engine.registerJob({ ...brief, owner: "external_mcp" })).rejects.toThrow("already registered");
    await expect(engine.upsertJob({ ...brief, owner: "external_mcp" })).rejects.toThrow("active owner");
    expect(await engine.getJob("brief")).toEqual(brief);
    expect(await engine.listJobs()).toHaveLength(4);

    await engine.setOwner("brief", "external_mcp");
    expect(await engine.getJob("brief")).toMatchObject({ owner: "external_mcp", enabled: true });
    await expect(engine.runJobNow("brief", hub)).rejects.toThrow("external owner");

    await engine.setOwner("brief", "disabled");
    expect(await engine.getJob("brief")).toMatchObject({ owner: "disabled", enabled: false });
    await expect(engine.toggleJob("brief", true)).rejects.toThrow("Assign an owner");
    expect(await engine.listRuns()).toEqual([]);
  });

  it("accepts only one of two concurrent registrations", async () => {
    const other = new SchedulerEngine(dir);
    const results = await Promise.allSettled([
      engine.registerJob(job()), other.registerJob(job({ owner: "external_mcp" })),
    ]);
    expect(results.map(result => result.status)).toEqual(["fulfilled", "rejected"]);
    expect((await engine.listJobs()).filter(item => item.id === "extra")).toEqual([job()]);
  });

  it("detects enabled jobs that share a schedule", async () => {
    expect(await engine.detectOverlaps()).toEqual([]);
    await engine.registerJob(job({ schedule: "0 8 * * *" }));
    expect(await engine.detectOverlaps()).toEqual([{ schedule: "0 8 * * *", jobIds: ["brief", "extra"] }]);
    await engine.toggleJob("extra", false);
    expect(await engine.detectOverlaps()).toEqual([]);
  });
});

describe("runJobNow", () => {
  it("compacts daily notes into one pending proposal", async () => {
    await addPages("daily", {
      "05-daily/2001-01-01.md": "# Monday\n\n- Ship the parser\n- Water the plants\n",
      "05-daily/2001-01-02.md": "# Tuesday\n\n* ship   the PARSER\n- Call the plumber\n",
    });
    const run = await engine.runJobNow("nightly_maintenance", hub);
    expect(run).toMatchObject({
      status: "ok", jobId: "nightly_maintenance", jobType: "nightly_maintenance", owner: "solum_daemon",
      // Includes the one-line note seeded by the hub.
      metrics: { notesRead: 3, duplicatesRemoved: 1, facts: 4, proposalsCreated: 1 },
    });

    const proposals = await hub.listProposals();
    expect(proposals).toHaveLength(1);
    const [proposal] = proposals;
    expect(proposal).toMatchObject({
      id: run.metrics.proposalId, status: "pending", layer: "mtm", mode: "replace", provenance: "tool_output",
    });
    expect(proposal.path).toMatch(/^03-mtm\/nightly\/\d{4}-\d{2}-\d{2}\.md$/);
    expect(proposal.evidenceRefs).toEqual(
      expect.arrayContaining(["05-daily/2001-01-01.md", "05-daily/2001-01-02.md"]));
    expect(proposal.content.match(/ship\s+the parser/gi)).toHaveLength(1);
    expect(proposal.content).toContain("- Water the plants");
    expect(proposal.content).toContain("- Call the plumber");
    await expect(hub.read(proposal.path)).rejects.toThrow("ENOENT");

    const again = await engine.runJobNow("nightly_maintenance", hub);
    expect(again).toMatchObject({ status: "ok", metrics: { proposalsCreated: 0, proposalId: proposal.id } });
    expect(await hub.listProposals()).toHaveLength(1);
  });

  it("scores perfect retrieval for distinct pages", async () => {
    await addPages("ltm", {
      "02-ltm/a.md": "# Birds\n\nHeron nesting season\n",
      "02-ltm/b.md": "# Metals\n\nTungsten melting point\n",
    });
    const run = await engine.runJobNow("retrieval_eval", hub);
    expect(run).toMatchObject({
      status: "ok", jobType: "retrieval_eval", metrics: { cases: 4, top1Pct: 100, top3Pct: 100, hit5Pct: 100 },
    });
  });

  it("separates top 1, top 3 and hit at 5", async () => {
    // Identical pages tie and rank by path, so they land at ranks 1 to 6.
    await addPages("ltm", Object.fromEntries(
      ["a", "b", "c", "d", "e", "f"].map(name => ["02-ltm/" + name + ".md", "# Birds\n\nHeron nesting season\n"])));
    const run = await engine.runJobNow("retrieval_eval", hub);
    // The two seeded pages rank first: 3/8, 5/8 and 7/8.
    expect(run).toMatchObject({
      status: "ok", metrics: { cases: 8, top1Pct: 37.5, top3Pct: 62.5, hit5Pct: 87.5 },
    });
    expect(run.summary).toContain("37.5%");
  });

  it("checks answer evidence and untrusted sources", async () => {
    await addPages("ltm", {
      "02-ltm/a.md": "# Birds\n\nHeron nesting season\n",
      "02-ltm/b.md": "# Metals\n\nTungsten melting point\n",
    });
    const run = await engine.runJobNow("answer_eval", hub);
    expect(run).toMatchObject({
      status: "ok", jobType: "answer_eval",
      metrics: { cases: 4, groundedPct: 100, untrustedRejected: 8, provenanceChecks: 8 },
    });
  });

  it("persists run history and job status", async () => {
    const first = await engine.runJobNow("brief", hub);
    const second = await engine.runJobNow("retrieval_eval", hub);
    expect(first).toMatchObject({ status: "ok", metrics: { fileCount: 2, pendingProposals: 0 } });

    const reopened = new SchedulerEngine(dir);
    expect(await reopened.listRuns()).toEqual([second, first]);
    expect(await reopened.listRuns(1)).toEqual([second]);
    expect(await reopened.getJob("brief")).toMatchObject({
      lastStatus: "ok", lastRunAt: first.finishedAt, lastSummary: first.summary,
    });
  });

  it("records handler errors and rejects jobs it cannot run", async () => {
    await engine.registerJob(job());
    expect(await engine.runJobNow("extra", hub)).toMatchObject({
      status: "error", summary: "No local handler for custom", metrics: {},
    });
    expect(await engine.getJob("extra")).toMatchObject({ lastStatus: "error" });

    await engine.toggleJob("extra", false);
    await expect(engine.runJobNow("extra", hub)).rejects.toThrow("disabled");
    await expect(engine.runJobNow("missing", hub)).rejects.toThrow("Unknown scheduler job");
    expect(await engine.listRuns()).toHaveLength(1);
  });
});
