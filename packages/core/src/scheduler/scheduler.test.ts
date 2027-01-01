import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SHARE_ENV, Worker } from "node:worker_threads";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RecordTrash } from "../db/recordTrash.js";
import { OneDb } from "../db/oneDb.js";
import { MemoryHub } from "../memory/memoryHub.js";
import { WELCOME_NOTE } from "../memory/memoryForest.js";
import { searchFor } from "../models/likeHome.testProgram.js";
import { beginIncognito, endIncognito } from "../incognito/session.js";
import { setSafeMode } from "../recovery/recovery.js";
import { Notices } from "../notices.js";
import { resetSettings, updateSettings } from "../settings/settings.js";
import type { MemoryLayer, SchedulerJob } from "../types.js";
import { nextSlot, previousSlot } from "./cron.js";
import { ON_MEMORY_CHANGE, SchedulerEngine, startScheduler } from "./scheduler.js";

let dir: string;
let db: OneDb;
let engine: SchedulerEngine;
let hub: MemoryHub;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "solum-scheduler-"));
  db = new OneDb({ workspaceDir: dir });
  engine = new SchedulerEngine(db);
  hub = new MemoryHub(dir);
  await Promise.all([engine.init(), hub.init()]);
});

afterEach(() => {
  vi.restoreAllMocks();
  db.close();
  rmSync(dir, { recursive: true, force: true, maxRetries: 10 });
});

const job = (input: Partial<SchedulerJob> = {}): SchedulerJob => ({
  id: "extra", name: "Extra", type: "custom", schedule: "15 5 * * *", owner: "solum_daemon",
  enabled: true, description: "Test job", ...input,
});

/** The brief looks at the notices, so this is what happens while it runs. */
const whileBrief = (work: () => unknown) => {
  const list = Notices.prototype.list;
  return vi.spyOn(Notices.prototype, "list").mockImplementation(async function (this: Notices, now) { await work(); return list.call(this, now); });
};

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
      ["backup", "backup", "30 3 * * *"],
    ]);
    // A backup needs a folder that only the user can choose.
    expect(jobs.filter(item => !item.enabled).map(({ id }) => id)).toEqual(["backup"]);
    expect(jobs.every(item => item.owner === "solum_daemon")).toBe(true);
    expect(await engine.listRuns()).toEqual([]);
  });

  it("enforces a single active owner", async () => {
    const brief = (await engine.getJob("brief"))!;
    await expect(engine.registerJob({ ...brief, owner: "external_mcp" })).rejects.toThrow("already registered");
    await expect(engine.upsertJob({ ...brief, owner: "external_mcp" })).rejects.toThrow("active owner");
    expect(await engine.getJob("brief")).toEqual(brief);
    expect(await engine.listJobs()).toHaveLength(5);

    await engine.setOwner("brief", "external_mcp");
    expect(await engine.getJob("brief")).toMatchObject({ owner: "external_mcp", enabled: true });
    await expect(engine.runJobNow("brief", hub)).rejects.toThrow("external owner");

    await engine.setOwner("brief", "disabled");
    expect(await engine.getJob("brief")).toMatchObject({ owner: "disabled", enabled: false });
    await expect(engine.toggleJob("brief", true)).rejects.toThrow("Assign an owner");
    expect(await engine.listRuns()).toEqual([]);
  });

  it("accepts only one of two concurrent registrations", async () => {
    const otherDb = new OneDb({ workspaceDir: dir });
    const other = new SchedulerEngine(otherDb);
    const results = await Promise.allSettled([
      engine.registerJob(job()), other.registerJob(job({ owner: "external_mcp" })),
    ]);
    expect(results.map(result => result.status)).toEqual(["fulfilled", "rejected"]);
    expect((await engine.listJobs()).filter(item => item.id === "extra")).toEqual([job()]);
    otherDb.close();
  });

  it("refuses a schedule it cannot run by", async () => {
    await expect(engine.registerJob(job({ schedule: "every night" }))).rejects.toThrow("Invalid schedule");
    await expect(engine.upsertJob(job({ schedule: "0 25 * * *" }))).rejects.toThrow("not a valid hour");
  });

  it("imports jobs and runs from the earlier file once", async () => {
    const workspaceDir = join(dir, "old");
    const old = new OneDb({ workspaceDir });
    const file = join(workspaceDir, "scheduler.json");
    const run = await engine.runJobNow("brief", hub);
    writeFileSync(file, JSON.stringify({
      jobs: [job({ id: "off", enabled: false }), job({ id: "bad", schedule: "whenever" })], runs: [run],
    }));
    const imported = new SchedulerEngine(old);
    await imported.init();
    await imported.init();
    expect((await imported.listJobs()).map(({ id, enabled }) => [id, enabled])).toEqual([["off", false], ["bad", false], ["backup", false]]);
    expect(await imported.listRuns()).toEqual([run]);
    expect([existsSync(file), existsSync(file + ".imported")]).toEqual([false, true]);
    old.close();
  });

  it("add the backup to a workspace from before, and make one only once a folder is chosen", async () => {
    db.sqlite.exec("DELETE FROM scheduler_jobs WHERE id = 'backup'");
    await engine.init();
    await engine.init();
    expect((await engine.listJobs()).filter(({ id }) => id === "backup")).toHaveLength(1);
    await engine.toggleJob("backup", true);
    expect(await engine.runJobNow("backup", hub)).toMatchObject({ status: "error", summary: "Choose a folder for backups first." });
    const folder = mkdtempSync(join(tmpdir(), "solum-backups-"));
    updateSettings(db, { advanced: { backupDir: folder, backupsKept: 1 } });
    // Also while the memory is away: its folder in the workspace is still there.
    await hub.markUnavailable("memory-forest", "/gone");
    expect((await engine.runJobNow("backup", hub)).status).toBe("ok");
    expect((await engine.runJobNow("backup", hub)).metrics).toMatchObject({ removed: 1 });
    expect(readdirSync(folder)).toHaveLength(1);
    rmSync(folder, { recursive: true, force: true });
  });

  it("can be switched off while the backup runs, which throws away what was copied", async () => {
    const folder = mkdtempSync(join(tmpdir(), "solum-backups-"));
    updateSettings(db, { advanced: { backupDir: folder } });
    await engine.toggleJob("backup", true);
    const running = engine.runJobNow("backup", hub);
    await expect(engine.toggleJob("backup", false)).rejects.toThrow("already running");
    engine.switchOff("backup");
    expect(await running).toMatchObject({ status: "error", summary: "The job was switched off while this backup was made, so it was thrown away." });
    expect([readdirSync(folder), (await engine.getJob("backup"))!.enabled]).toEqual([[], false]);
    rmSync(folder, { recursive: true, force: true });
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
  it("shows a job without steps as running, but does not pretend that it can be stopped", async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    const spy = whileBrief(() => held);
    try {
      const running = engine.runJobNow("brief", hub);
      await vi.waitFor(() => expect(engine.runningJobs()).toMatchObject([{ id: "brief", owned:true,stoppable:false,runId:expect.any(String) }]));
      expect(() => engine.stopRun("brief")).toThrow(/^Job is not running/);
      const runId=engine.runningJobs()[0]!.runId!;
      expect(engine.runDetail("brief",runId)).toMatchObject({id:runId,steps:[]});
      release();
      expect(await running).toMatchObject({id:runId,status:"ok"});
      expect(engine.activityRuns()).toMatchObject([{id:runId,status:"ok"}]);
      expect(engine.activityRuns(Date.now()+11*60_000)).toEqual([]);
      expect(engine.runningJobs()).toEqual([]);
    } finally { spy.mockRestore(); }
  });

  it("compacts daily notes into one pending proposal", async () => {
    await addPages("daily", {
      "05-daily/2001-01-01.md": "# Monday\n\n- Ship the parser\n- Water the plants\n",
      "05-daily/2001-01-02.md": "# Tuesday\n\n* ship   the PARSER\n- Call the plumber\n",
    });
    const run = await engine.runJobNow("nightly_maintenance", hub);
    expect(run).toMatchObject({
      status: "ok", jobId: "nightly_maintenance", jobType: "nightly_maintenance", owner: "solum_daemon",
      // The page that the hub begins with is read, and has nothing of the user.
      metrics: { notesRead: 3, duplicatesRemoved: 1, facts: 3, proposalsCreated: 1 },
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
    expect(proposal.content).toContain("- Water the plants ([[05-daily/2001-01-01]])");
    expect(proposal.content).toContain("- Call the plumber ([[05-daily/2001-01-02]])");
    await expect(hub.read(proposal.path)).rejects.toThrow("ENOENT");

    const again = await engine.runJobNow("nightly_maintenance", hub);
    expect(again).toMatchObject({ status: "ok", metrics: { proposalsCreated: 0, proposalId: proposal.id } });
    expect(await hub.listProposals()).toHaveLength(1);
  });

  describe("highlights of the nights", () => {
    // A new memory seeds today's daily page from the real clock; a fixture below may be for today, so take that page out
    // first and let the fixtures be the only notes of their days.
    beforeEach(() => {
      const daily = join(hub.active.rootDir, "05-daily");
      for (const name of readdirSync(daily)) if (readFileSync(join(daily, name), "utf8") === WELCOME_NOTE) rmSync(join(daily, name));
    });
    const night = async (day: number) => {
      vi.useFakeTimers({ now: Date.UTC(2027, 0, day, 2), toFake: ["Date"] });
      try { return await engine.runJobNow("nightly_maintenance", hub); } finally { vi.useRealTimers(); }
    };
    const pending = async () => (await hub.listProposals()).filter(({ status }) => status === "pending");
    const texts = (content: string) => content.split("\n").filter((line) => line.startsWith("- "));
    const write = (path: string, content: string) => writeFileSync(join(hub.active.rootDir, path), content);
    const approve = async () => { for (const { id } of await pending()) await hub.commitWrite(id, "desktop_ui", "user_direct"); };

    it("are none in a fresh workspace", async () => {
      for (const day of [1, 2, 3]) expect((await night(day)).metrics).toMatchObject({ proposalsCreated: 0 });
      expect(await hub.listProposals()).toEqual([]);
    });

    it("are proposed once, and not again after the user has decided", async () => {
      await addPages("daily", { "05-daily/2027-01-01.md": "# Friday\n\n- One\n- Two\n- Three" });
      const [first] = [await night(1), await night(2)];
      const [proposal, ...others] = await pending();
      expect([proposal!.id, others, texts(proposal!.content)]).toEqual([first!.metrics.proposalId, [], ["One", "Two", "Three"].map((line) => `- ${line} ([[05-daily/2027-01-01]])`)]);
      await hub.rejectWrite(proposal!.id, "user_direct");
      for (const day of [3, 4]) {
        const run = await night(day);
        expect([run.metrics.proposalsCreated, run.summary.split("\n").at(-1)]).toEqual([0, "Nothing new to keep."]);
      }
      expect(await pending()).toEqual([]);
      write("05-daily/2027-01-05.md", "- One\n- Four");
      await night(5);
      expect((await pending()).map(({ content }) => texts(content))).toEqual([["- Four ([[05-daily/2027-01-05]])"]]);
      await approve();
      await night(5); await night(6);
      expect(await pending()).toEqual([]);
    });

    it("wait on one page, to which new lines are added", async () => {
      await addPages("daily", { "05-daily/2027-01-01.md": "- One" });
      await night(1);
      const [first] = await pending();
      write("05-daily/2027-01-02.md", "- Two\n- one");
      expect(await night(2)).toMatchObject({ metrics: { proposalsCreated: 1, facts: 1 } });
      const [both, ...others] = await pending();
      expect([others, both!.path, texts(both!.content), both!.evidenceRefs]).toEqual([[], "03-mtm/nightly/2027-01-02.md", ["- One ([[05-daily/2027-01-01]])", "- Two ([[05-daily/2027-01-02]])"], ["05-daily/2027-01-01.md", "05-daily/2027-01-02.md"]]);
      // A yes to what was shown before is none to the new page.
      await expect(hub.commitWrite(first!.id, "desktop_ui", "user_direct")).rejects.toThrow("No pending proposal");
      // More of the same day does not take the place of what was approved on it.
      await approve();
      write("05-daily/2027-01-02.md", "- Two\n- Three");
      await night(2);
      expect((await pending()).map(({ content }) => texts(content).length)).toEqual([3]);
      expect(await night(3)).toMatchObject({ metrics: { proposalsCreated: 0 } });
    });

    it("leave out what a page has already, and what was only on the screen", async () => {
      await addPages("ltm", { "02-ltm/garden.md": "# Garden\n\n-  water   the PLANTS\n" });
      await addPages("daily", {
        "05-daily/2026-12-20.md": "- Water the plants\n- Call the plumber",
        ...Object.fromEntries(Array.from({ length: 50 }, (_, index) => [`05-daily/reprise/2026-12-31T10-${10 + index}.md`, `# Window\n\nReprise capture (ocr)\n\nMenu ${index}\n`])),
      });
      await night(1);
      expect((await pending()).map(({ content }) => texts(content))).toEqual([["- Call the plumber ([[05-daily/2026-12-20]])"]]);
    });

    it("are worked out anew when the user decides at that very moment", async () => {
      await addPages("daily", { "05-daily/2027-01-01.md": "- One" });
      await night(1);
      write("05-daily/2027-01-02.md", "- Two");
      const list = hub.listProposals.bind(hub), spy = vi.spyOn(hub, "listProposals").mockImplementationOnce(async () => { const now = await list(); await approve(); return now; });
      expect(await night(2)).toMatchObject({ status: "ok", metrics: { facts: 1 } });
      spy.mockRestore();
      expect((await pending()).map(({ content }) => texts(content))).toEqual([["- Two ([[05-daily/2027-01-02]])"]]);
    });
  });

  it("names the page of highlights by the day of the schedule, and not by the one in London", async () => {
    updateSettings(db, { scheduler: { timeZone: "Asia/Seoul" } });
    await addPages("daily", { "05-daily/2026-12-29.md": "- Ship the parser" });
    // Half past two at night on the 30th in Seoul.
    vi.useFakeTimers({ now: Date.UTC(2026, 11, 29, 17, 30), toFake: ["Date"] });
    try {
      await engine.runJobNow("nightly_maintenance", hub);
    } finally {
      vi.useRealTimers();
    }
    expect((await hub.listProposals()).map(({ path, content }) => [path, content.split("\n")[0]])).toEqual([["03-mtm/nightly/2026-12-30.md", "# Daily highlights 2026-12-30"]]);
  });

  it("scores perfect retrieval for distinct pages", async () => {
    await addPages("ltm", {
      "02-ltm/a.md": "# Birds\n\nHeron nesting season\n",
      "02-ltm/b.md": "# Metals\n\nTungsten melting point\n",
    });
    await searchFor(db, hub, "02-ltm/a.md", "When do herons nest?"); await searchFor(db, hub, "02-ltm/b.md", "At what point is tungsten melting?");
    const run = await engine.runJobNow("retrieval_eval", hub);
    expect(run).toMatchObject({
      status: "ok", jobType: "retrieval_eval", metrics: { cases: 2, top1Pct: 100, top3Pct: 100, hit5Pct: 100 },
    });
  });

  it("separates top 1, top 3 and hit at 5", async () => {
    // Identical pages tie and rank by path, so they land at ranks 1 to 6.
    await addPages("ltm", Object.fromEntries(
      ["a", "b", "c", "d", "e", "f"].map(name => ["02-ltm/" + name + ".md", "# Birds\n\nHeron nesting season\n"])));
    for (const name of ["a", "b", "c", "d", "e", "f"]) await searchFor(db, hub, `02-ltm/${name}.md`, "heron nesting season");
    const run = await engine.runJobNow("retrieval_eval", hub);
    expect(run).toMatchObject({
      status: "ok", metrics: { cases: 6, top1Pct: 16.67, top3Pct: 50, hit5Pct: 83.33 },
    });
    expect(run.summary).toContain("16.67%");
  });

  it("checks answer evidence and untrusted sources", async () => {
    await addPages("ltm", {
      "02-ltm/a.md": "# Birds\n\nHeron nesting season\n",
      "02-ltm/b.md": "# Metals\n\nTungsten melting point\n",
    });
    const run = await engine.runJobNow("answer_eval", hub);
    expect(run).toMatchObject({
      status: "ok", jobType: "answer_eval",
      metrics: { cases: 4, groundedPct: 100, untrustedRejected: 17, provenanceChecks: 17 },
    });
  });

  it("persists run history and job status", async () => {
    const first = await engine.runJobNow("brief", hub);
    const second = await engine.runJobNow("retrieval_eval", hub);
    expect(first).toMatchObject({ status: "ok", metrics: { told: 0 }, summary: "Nothing is due and nothing waits for you today." });

    const reopened = new SchedulerEngine(db);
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

describe("old captures", () => {
  const capture = (id: string, year: number) => db.createRecord({ id, type: "capture", title: id, provenance: "ocr", startAt: `${year}-01-01T00:00:00Z` });

  it("are removed by the nightly run only when the user has set how long to keep them, also when the memory is away", async () => {
    capture("old", 2001);
    capture("marked", 2001);
    db.setBookmark("marked", true);
    expect((await engine.runJobNow("nightly_maintenance", hub)).metrics).not.toHaveProperty("capturesRemoved");
    expect(db.getRecord("old")).not.toBeNull();
    updateSettings(db, { advanced: { dataRetentionDays: 365 } });
    await hub.markUnavailable("memory-forest", "/gone");
    const run = await engine.runJobNow("nightly_maintenance", hub);
    expect(run).toMatchObject({ status: "error", summary: expect.stringMatching(/cannot be reached.*Removed 1 capture/s) });
    expect([db.getRecord("old"), db.getRecord("marked")?.id]).toEqual([null, "marked"]);
    await hub.useFolder("memory-forest", join(dir, "memory-forest"));
    capture("old", 2001);
    expect((await engine.runJobNow("nightly_maintenance", hub)).metrics).toMatchObject({ capturesRemoved: 1, capturesKept: 1 });
  });
});

describe("the sound of old meetings", () => {
  it("is removed by the nightly run only when the user has set how long to keep it", async () => {
    db.createRecord({ id: "m", type: "event", title: "m", body: "## Transcript\n\n- Ana: Hello\n", startAt: "2001-01-01T00:00:00Z", provenance: "user_direct", properties: { kind: "meeting" } });
    db.addAttachment({ name: "a.wav", mimeType: "audio/wav", bytes: Buffer.alloc(50), recordId: "m" });
    updateSettings(db, { advanced: { dataRetentionDays: 365 } });
    expect((await engine.runJobNow("nightly_maintenance", hub)).metrics).not.toHaveProperty("soundRemoved");
    expect(db.getRecord("m")!.attachments).toHaveLength(1);
    updateSettings(db, { advanced: { soundRetentionDays: 30 } });
    const { summary, metrics } = await engine.runJobNow("nightly_maintenance", hub);
    expect([summary, metrics]).toEqual([expect.stringContaining("Removed the sound of 1 meetings older than 30 days."), expect.objectContaining({ soundRemoved: 1, soundBytes: 50, soundKept: 0 })]);
    expect(db.getRecord("m")!.attachments).toEqual([]);
  });
});

describe("the trash", () => {
  it("is emptied by the nightly run only of what has been there for longer than the user has set", async () => {
    const trash = new RecordTrash(db);
    // The capture is old and was deleted just now. The note is new and was deleted long ago.
    for (const [id, type] of [["note", "note"], ["shot", "capture"], ["new", "capture"]] as const) {
      db.createRecord({ id, type, title: id, provenance: "ocr", ...(id === "shot" && { startAt: "2001-01-01T00:00:00Z" }) });
      trash.put(id, "me");
    }
    db.sqlite.prepare("UPDATE trash SET deleted_at = '2001-01-01T00:00:00Z' WHERE json_extract(record, '$.id') = 'note'").run();
    const night = async () => {
      const { metrics } = await engine.runJobNow("nightly_maintenance", hub);
      return [metrics.trashRemoved, trash.list().items.map((item) => item.recordId)];
    };
    expect(await night()).toEqual([undefined, ["new", "shot", "note"]]);
    updateSettings(db, { advanced: { dataRetentionDays: 365 } });
    expect(await night()).toEqual([1, ["new", "note"]]);
    updateSettings(db, { advanced: { trashRetentionDays: 30 } });
    expect(await night()).toEqual([1, ["new"]]);
  });
});

describe("runDue", () => {
  const start = new Date(2030, 0, 10, 12, 0);
  const at = (day: number, hour: number, minute = 0) => new Date(2030, 0, day, hour, minute);
  const ran = async (now: Date, scheduler = engine) => (await scheduler.runDue(hub, now)).map((run) => run.jobId);

  // Jobs created at noon on the 10th, whatever today is.
  beforeEach(() => {
    db.sqlite.prepare("UPDATE scheduler_cursors SET handled_until = ?").run(start.toISOString());
  });

  it("runs each job once when its time comes", async () => {
    expect(await ran(start)).toEqual([]);
    expect(await ran(at(11, 1, 59))).toEqual([]);
    expect(await ran(at(11, 2))).toEqual(["nightly_maintenance"]);
    expect(await ran(at(11, 2, 1))).toEqual([]);
    expect(await ran(at(11, 8))).toEqual(["brief"]);
    expect((await engine.listRuns()).map((run) => run.jobId)).toEqual(["brief", "nightly_maintenance"]);
  });

  it("catches up once after several missed days, also after a restart", async () => {
    const reopened = new OneDb({ workspaceDir: dir });
    const later = new SchedulerEngine(reopened);
    await later.init();
    expect(await ran(at(15, 9), later)).toEqual(["brief", "nightly_maintenance", "retrieval_eval", "answer_eval"]);
    expect(await ran(at(15, 9, 1), later)).toEqual([]);
    expect(await ran(at(15, 10, 30), later)).toEqual(["retrieval_eval"]);
    reopened.close();
  });

  it("gives a slot to only one of two daemons", async () => {
    const otherDb = new OneDb({ workspaceDir: dir });
    const both = await Promise.all([ran(at(11, 2)), ran(at(11, 2), new SchedulerEngine(otherDb))]);
    expect(both.flat()).toEqual(["nightly_maintenance"]);
    otherDb.close();
  });

  it("leaves jobs alone that are off or owned elsewhere, without catching up later", async () => {
    await engine.toggleJob("brief", false);
    await engine.setOwner("nightly_maintenance", "external_mcp");
    expect(await ran(at(11, 9))).toEqual([]);
    expect(await engine.nextRuns(at(11, 9))).toEqual({
      retrieval_eval: at(11, 10, 30).toISOString(), answer_eval: at(11, 11).toISOString(),
    });

    vi.useFakeTimers({ now: at(11, 9), toFake: ["Date"] });
    try {
      await engine.toggleJob("brief", true);
    } finally {
      vi.useRealTimers();
    }
    expect(await ran(at(11, 9, 1))).toEqual([]);
    expect(await ran(at(12, 8))).toContain("brief");
  });

  it("keeps the slot open while the job is already running", async () => {
    const manual = engine.runJobNow("brief", hub);
    expect(await ran(at(11, 1))).not.toContain("brief");
    await manual;
    db.sqlite.prepare("UPDATE scheduler_cursors SET handled_until = ?").run(start.toISOString());
    const again = engine.runJobNow("nightly_maintenance", hub);
    expect(await ran(at(11, 2))).toEqual([]);
    await again;
    expect(await ran(at(11, 2, 1))).toEqual(["nightly_maintenance"]);
  });

  it("never overlaps a job with itself across daemons, also at the next slot", async () => {
    await engine.upsertJob({ ...(await engine.getJob("brief"))!, schedule: "* * * * *" });
    for (const id of ["nightly_maintenance", "retrieval_eval", "answer_eval"]) await engine.toggleJob(id, false);
    db.sqlite.prepare("UPDATE scheduler_cursors SET handled_until = ?").run(start.toISOString());
    const otherDb = new OneDb({ workspaceDir: dir });
    const other = new SchedulerEngine(otherDb);
    let resume = () => {};
    const held = new Promise<void>((resolve) => { resume = resolve; }), brief = whileBrief(() => held);

    const first = ran(at(10, 12, 1));
    await vi.waitFor(() => expect(brief).toHaveBeenCalled());
    expect(await ran(at(10, 12, 2), other)).toEqual([]);
    await expect(other.runJobNow("brief", hub)).rejects.toThrow("already running");
    await expect(other.toggleJob("brief", false)).rejects.toThrow("already running");
    await expect(other.setOwner("brief", "external_mcp")).rejects.toThrow("already running");
    resume();
    expect(await first).toEqual(["brief"]);
    expect(await ran(at(10, 12, 2), other)).toEqual(["brief"]);
    otherDb.close();
  });

  it("frees a job when the process running it is killed, without repeating its slot", async () => {
    await ran(at(11, 8)); // Creates the lock files the other process takes.
    db.sqlite.prepare("UPDATE scheduler_cursors SET handled_until = ? WHERE job_id = 'brief'").run(at(12, 8).toISOString());
    const child = spawn(process.execPath, ["--no-warnings", "-e", `
      const { DatabaseSync } = require("node:sqlite"), { readdirSync } = require("node:fs"), dir = process.argv[1];
      const held = readdirSync(dir).map((name) => new DatabaseSync(dir + "/" + name));
      for (const db of held) db.exec("BEGIN IMMEDIATE");
      console.log("locked");
      setInterval(() => held.length, 1000);
    `, join(dir, "locks")], { stdio: ["ignore", "pipe", "inherit"] });
    try {
      await once(child.stdout, "data");
      expect(await ran(at(13, 8))).toEqual([]);
      child.kill("SIGKILL");
      await once(child, "exit");
    } finally {
      child.kill("SIGKILL");
    }
    expect(await ran(at(12, 9))).not.toContain("brief");
    expect(await ran(at(13, 8))).toContain("brief");
  });

  describe("when the user changes the scheduler's settings", () => {
    const minutes = (count: number) => new Date(Date.now() + count * 60_000);
    let other: OneDb;

    // One job for every minute, which is an hour behind. The settings are changed by another process.
    beforeEach(async () => {
      other = new OneDb({ workspaceDir: dir });
      for (const id of ["nightly_maintenance", "retrieval_eval", "answer_eval"]) await engine.toggleJob(id, false);
      await engine.upsertJob({ ...(await engine.getJob("brief"))!, schedule: "* * * * *" });
      db.sqlite.prepare("UPDATE scheduler_cursors SET handled_until = ?").run(minutes(-60).toISOString());
    });

    afterEach(() => other.close());

    it("runs nothing by itself during a pause, and catches nothing up when nobody checked meanwhile", async () => {
      updateSettings(other, { scheduler: { enabled: false } });
      expect(await engine.nextRuns()).toEqual({});
      expect(await ran(minutes(5))).toEqual([]);
      expect((await engine.runJobNow("brief", hub)).status).toBe("ok");
      db.sqlite.prepare("UPDATE scheduler_cursors SET handled_until = ?").run(minutes(-60).toISOString());
      updateSettings(other, { scheduler: { enabled: true } });
      expect(await ran(new Date())).toEqual([]);
      expect(await ran(minutes(2))).toEqual(["brief"]);
    });

    it.each([
      ["another zone", () => updateSettings(other, { scheduler: { timeZone: "Asia/Kathmandu" } })],
      ["a reset", () => {
        updateSettings(other, { scheduler: { timeZone: "Asia/Kathmandu" } });
        db.sqlite.prepare("UPDATE scheduler_cursors SET handled_until = ?").run(minutes(-60).toISOString());
        resetSettings(other, "scheduler");
      }],
    ])("catches nothing up after %s, and keeps the first time that comes after it", async (_, change) => {
      change();
      expect(await ran(new Date())).toEqual([]);
      // The first check since the change, after the next time has passed.
      expect(await ran(minutes(2))).toEqual(["brief"]);
    });

    it("leaves the cursors alone when other settings change, or nothing does", async () => {
      updateSettings(other, { scheduler: { timeZone: "Asia/Seoul" } });
      db.sqlite.prepare("UPDATE scheduler_cursors SET handled_until = ?").run(minutes(-60).toISOString());
      // Also the first time that a value is stored which was the default all along.
      updateSettings(other, { scheduler: { enabled: true, timeZone: "Asia/Seoul" }, appearance: { theme: "dark" } });
      expect(await ran(new Date())).toEqual(["brief"]);
    });

    it("starts no further job when it is paused while one runs", async () => {
      await engine.registerJob(job({ type: "brief", schedule: "* * * * *" }));
      db.sqlite.prepare("UPDATE scheduler_cursors SET handled_until = ?").run(minutes(-60).toISOString());
      whileBrief(() => updateSettings(other, { scheduler: { enabled: false } }));
      expect(await ran(minutes(1))).toEqual(["brief"]);
    });

    it("starts no further job when safe mode is turned on while one runs, and keeps the missed slot for after", async () => {
      await engine.registerJob(job({ type: "brief", schedule: "* * * * *" }));
      db.sqlite.prepare("UPDATE scheduler_cursors SET handled_until = ?").run(minutes(-60).toISOString());
      whileBrief(() => setSafeMode(dir, true, new Date("2029-12-31T00:00:00Z")));
      expect(await ran(minutes(1))).toEqual(["brief"]);
      // The second due job did not claim its slot while safe mode was on.
      expect(await engine.listRuns()).toHaveLength(1);
      vi.restoreAllMocks();
      setSafeMode(dir, false);
      expect(await ran(minutes(1))).toEqual(["extra"]);
      // From then on both every-minute jobs run as usual.
      expect(await ran(minutes(2))).toEqual(["brief", "extra"]);
    });
  });

  it("runs by the user's time zone", async () => {
    updateSettings(db, { scheduler: { timeZone: "Asia/Seoul" } });
    const utc = (day: number, hour: number) => new Date(Date.UTC(2030, 0, day, hour));
    db.sqlite.prepare("UPDATE scheduler_cursors SET handled_until = ?").run(utc(10, 12).toISOString());
    expect((await engine.nextRuns(utc(10, 12))).nightly_maintenance).toBe(utc(10, 17).toISOString());
    expect(await ran(utc(10, 16))).toEqual([]);
    expect(await ran(utc(10, 17))).toEqual(["nightly_maintenance"]);
    expect(await ran(utc(10, 17))).toEqual([]);
    for (const timeZone of ["Mars/Base", "Seoul?"]) expect(() => updateSettings(db, { scheduler: { timeZone } })).toThrow("time zone");
  });

  it("goes on by the clock of now after the clock was far ahead", async () => {
    expect(await ran(new Date(2031, 0, 15, 9))).toContain("brief");
    // Set right again. What ran by the wrong clock is not made up for, and the next times come as the app shows them.
    expect(await ran(at(11, 9))).toEqual([]);
    expect((await engine.nextRuns(at(11, 9))).brief).toBe(at(12, 8).toISOString());
    expect(await ran(at(12, 2))).toContain("nightly_maintenance");
    expect(await ran(at(12, 8))).toEqual(["brief"]);
    expect(await ran(at(12, 8, 1))).toEqual([]);
  });

  it("runs nothing twice when the clock goes back for a while, and shows the time after that", async () => {
    expect(await ran(at(11, 2, 10))).toEqual(["nightly_maintenance"]);
    // First by an hour, then by nearly a day.
    for (const now of [at(11, 1, 10), at(11, 2), at(10, 3), at(11, 2, 11)]) {
      expect((await engine.nextRuns(now)).nightly_maintenance).toBe(at(12, 2).toISOString());
      expect(await ran(now)).toEqual([]);
    }
    expect(await ran(at(12, 2))).toContain("nightly_maintenance");
  });

  it("runs a time once that is there twice at the end of daylight saving", async () => {
    updateSettings(db, { scheduler: { timeZone: "Europe/Berlin" } });
    await engine.setSchedule("nightly_maintenance", "30 2 * * *");
    db.sqlite.prepare("UPDATE scheduler_cursors SET handled_until = ?").run("2030-10-26T12:00:00.000Z");
    // 2:30 in summer time, and 2:30 an hour later.
    expect(await ran(new Date("2030-10-27T00:30:00Z"))).toEqual(["nightly_maintenance"]);
    expect(await ran(new Date("2030-10-27T01:30:00Z"))).toEqual([]);
    expect((await engine.nextRuns(new Date("2030-10-27T01:30:00Z"))).nightly_maintenance).toBe("2030-10-28T01:30:00.000Z");
  });

  it("goes on with the next job after one fails", async () => {
    await engine.registerJob(job({ schedule: "0 2 * * *" }));
    db.sqlite.prepare("UPDATE scheduler_cursors SET handled_until = ?").run(start.toISOString());
    const runs = await engine.runDue(hub, at(11, 2));
    expect(runs.map((run) => [run.jobId, run.status])).toEqual([["nightly_maintenance", "ok"], ["extra", "error"]]);
  });

  it("keeps why a run failed with the key of what Solum wrote, and as it came otherwise", async () => {
    await engine.toggleJob("backup", true);
    const failed = await engine.runJobNow("backup", hub);
    expect(failed).toMatchObject({ status: "error", summary: "Choose a folder for backups first.", problems: [{ key: "Choose a folder for backups first." }] });
    expect((await engine.getJob("backup"))!.lastProblems).toEqual(failed.problems);
    // A restart reads the same.
    expect((await new SchedulerEngine(db).listJobs()).find(({ id }) => id === "backup")!.lastProblems).toEqual(failed.problems);
    vi.spyOn(MemoryHub.prototype, "requireReachable").mockImplementationOnce(() => { throw new Error("EIO: made up"); });
    expect(await engine.runJobNow("nightly_maintenance", hub)).toMatchObject({ status: "error", problems: expect.arrayContaining(["EIO: made up"]) });
    expect((await engine.runJobNow("retrieval_eval", hub)).problems).toBeUndefined();
  });

  it("runs nothing on its own while safe mode is on, though a job the user runs now still runs, and catches up once after", async () => {
    setSafeMode(dir, true, new Date("2029-12-31T00:00:00Z"));
    expect(await engine.nextRuns(at(11, 9))).toEqual({});
    expect(await ran(at(11, 2))).toEqual([]);
    expect(await ran(at(11, 8))).toEqual([]);
    expect(await engine.listRuns()).toEqual([]);
    expect((await engine.runJobNow("brief", hub)).status).toBe("ok");

    setSafeMode(dir, false);
    expect((await engine.nextRuns(at(11, 9))).brief).toBe(at(12, 8).toISOString());
    // The latest time that passed while safe mode was on runs once, like after a pause, and never twice.
    expect((await ran(at(11, 9))).sort()).toEqual(["brief", "nightly_maintenance"]);
    expect(await ran(at(11, 9, 1))).toEqual([]);
  });
});

describe("a job's own time zone", () => {
  const cursor = (jobId: string, at: string) => db.sqlite.prepare("UPDATE scheduler_cursors SET handled_until = ? WHERE job_id = ?").run(at, jobId);
  const until = (jobId: string) => (db.sqlite.prepare("SELECT handled_until FROM scheduler_cursors WHERE job_id = ?").get(jobId) as { handled_until: string }).handled_until;
  const ran = async (now: Date, scheduler = engine) => (await scheduler.runDue(hub, now)).map((run) => run.jobId);
  const quiet = async () => { for (const { id } of await engine.listJobs()) await engine.toggleJob(id, false); };

  it("keeps a job pinned to Europe/Stockholm and another on this computer across save, reopen and a move of the device", async () => {
    const zone = process.env.TZ;
    try {
      process.env.TZ = "Europe/Stockholm";
      const monday = new Date("2030-01-07T00:00:00.000Z"); // Monday 01:00 in Stockholm
      // Before anything is saved, the preview and the shared setting say which zone each job will run in.
      expect(engine.previewSchedule({ schedule: "0 8 * * 1-5", timeZone: "Europe/Stockholm" }, monday)).toEqual({
        schedule: "0 8 * * 1-5", timeZone: "Europe/Stockholm", timeZoneSource: "job", zoneName: "Europe/Stockholm", active: true,
        nextRuns: ["2030-01-07T07:00:00.000Z", "2030-01-08T07:00:00.000Z", "2030-01-09T07:00:00.000Z"],
      });
      expect(engine.previewSchedule({ schedule: "0 8 * * 1-5" }, monday)).toEqual({
        schedule: "0 8 * * 1-5", timeZone: "", timeZoneSource: "computer", zoneName: "Europe/Stockholm", active: true,
        nextRuns: ["2030-01-07T07:00:00.000Z", "2030-01-08T07:00:00.000Z", "2030-01-09T07:00:00.000Z"],
      });

      await quiet();
      await engine.registerJob(job({ id: "pinned", type: "brief", schedule: "0 8 * * 1-5", timeZone: "Europe/Stockholm" }));
      await engine.registerJob(job({ id: "follows", type: "brief", schedule: "0 8 * * 1-5" }));
      for (const id of ["pinned", "follows"]) cursor(id, monday.toISOString());

      // Saved and opened again: the jobs read back what the preview promised.
      const reopenedDb = new OneDb({ workspaceDir: dir });
      const reopened = new SchedulerEngine(reopenedDb);
      await reopened.init();
      try {
        expect((await reopened.getJob("pinned"))?.timeZone).toBe("Europe/Stockholm");
        expect(await reopened.getJob("follows")).not.toHaveProperty("timeZone");
        expect(reopened.previewJob("pinned", monday)).toEqual(engine.previewSchedule({ schedule: "0 8 * * 1-5", timeZone: "Europe/Stockholm" }, monday));
        expect(reopened.previewJob("follows", monday)).toEqual(engine.previewSchedule({ schedule: "0 8 * * 1-5" }, monday));
        expect(await reopened.nextRuns(monday)).toEqual({ pinned: "2030-01-07T07:00:00.000Z", follows: "2030-01-07T07:00:00.000Z" });

        // Monday 08:00 in Stockholm: both run once, and never a second time at that instant.
        expect(await ran(new Date("2030-01-07T06:59:00.000Z"), reopened)).toEqual([]);
        expect(await ran(new Date("2030-01-07T07:00:00.000Z"), reopened)).toEqual(["pinned", "follows"]);
        expect(await ran(new Date("2030-01-07T07:00:00.000Z"), reopened)).toEqual([]);

        // The device itself moves to Seoul. The pinned job stays at 08:00 Stockholm; the other follows to 08:00 Seoul.
        process.env.TZ = "Asia/Seoul";
        const moved = new Date("2030-01-07T09:00:00.000Z");
        expect(reopened.previewJob("pinned", moved)).toMatchObject({
          timeZone: "Europe/Stockholm", timeZoneSource: "job", zoneName: "Europe/Stockholm", active: true,
          nextRuns: ["2030-01-08T07:00:00.000Z", "2030-01-09T07:00:00.000Z", "2030-01-10T07:00:00.000Z"],
        });
        expect(reopened.previewJob("follows", moved)).toMatchObject({
          timeZone: "", timeZoneSource: "computer", zoneName: "Asia/Seoul", active: true,
          nextRuns: ["2030-01-07T23:00:00.000Z", "2030-01-08T23:00:00.000Z", "2030-01-09T23:00:00.000Z"],
        });
        expect(await reopened.nextRuns(moved)).toEqual({ pinned: "2030-01-08T07:00:00.000Z", follows: "2030-01-07T23:00:00.000Z" });

        // Tuesday 08:00 in Seoul, then Tuesday 08:00 in Stockholm: each once, nothing replayed.
        expect(await ran(new Date("2030-01-07T22:59:00.000Z"), reopened)).toEqual([]);
        expect(await ran(new Date("2030-01-07T23:00:00.000Z"), reopened)).toEqual(["follows"]);
        expect(await ran(new Date("2030-01-07T23:00:00.000Z"), reopened)).toEqual([]);
        expect(await ran(new Date("2030-01-08T06:59:00.000Z"), reopened)).toEqual([]);
        expect(await ran(new Date("2030-01-08T07:00:00.000Z"), reopened)).toEqual(["pinned"]);
        expect(await ran(new Date("2030-01-08T07:00:00.000Z"), reopened)).toEqual([]);
      } finally {
        reopenedDb.close();
      }
    } finally {
      if (zone === undefined) delete process.env.TZ;
      else process.env.TZ = zone;
    }
  });

  it("keeps a pinned job at 08:00 in its own zone over the spring change, whatever the device zone", async () => {
    const zone = process.env.TZ;
    try {
      process.env.TZ = "Asia/Seoul";
      await quiet();
      await engine.registerJob(job({ id: "dst", type: "brief", schedule: "0 8 * * 1-5", timeZone: "Europe/Stockholm" }));
      cursor("dst", "2030-03-29T00:00:00.000Z");
      // Friday 08:00 CET, then Monday 08:00 CEST after the clocks go forward on Sunday 31 March.
      expect(engine.previewJob("dst", new Date("2030-03-29T00:00:00.000Z"))?.nextRuns)
        .toEqual(["2030-03-29T07:00:00.000Z", "2030-04-01T06:00:00.000Z", "2030-04-02T06:00:00.000Z"]);
      expect(await ran(new Date("2030-03-29T06:59:00.000Z"))).toEqual([]);
      expect(await ran(new Date("2030-03-29T07:00:00.000Z"))).toEqual(["dst"]);
      expect(await ran(new Date("2030-03-29T07:00:00.000Z"))).toEqual([]);
      expect((await engine.nextRuns(new Date("2030-03-29T07:00:00.000Z"))).dst).toBe("2030-04-01T06:00:00.000Z");
      expect(await ran(new Date("2030-04-01T05:59:00.000Z"))).toEqual([]);
      expect(await ran(new Date("2030-04-01T06:00:00.000Z"))).toEqual(["dst"]);
      expect(await ran(new Date("2030-04-01T06:00:00.000Z"))).toEqual([]);
    } finally {
      if (zone === undefined) delete process.env.TZ;
      else process.env.TZ = zone;
    }
  });

  it("keeps a pinned job at 08:00 in its own zone over the autumn change, without running it twice", async () => {
    const zone = process.env.TZ;
    try {
      process.env.TZ = "Pacific/Kiritimati";
      await quiet();
      await engine.registerJob(job({ id: "dst", type: "brief", schedule: "0 8 * * 1-5", timeZone: "Europe/Stockholm" }));
      cursor("dst", "2030-10-25T00:00:00.000Z");
      // Friday 08:00 CEST, then Monday 08:00 CET after the clocks go back on Sunday 27 October.
      expect(engine.previewJob("dst", new Date("2030-10-25T00:00:00.000Z"))?.nextRuns)
        .toEqual(["2030-10-25T06:00:00.000Z", "2030-10-28T07:00:00.000Z", "2030-10-29T07:00:00.000Z"]);
      expect(await ran(new Date("2030-10-25T06:00:00.000Z"))).toEqual(["dst"]);
      expect(await ran(new Date("2030-10-25T06:00:00.000Z"))).toEqual([]);
      expect((await engine.nextRuns(new Date("2030-10-25T06:00:00.000Z"))).dst).toBe("2030-10-28T07:00:00.000Z");
      expect(await ran(new Date("2030-10-26T07:00:00.000Z"))).toEqual([]);
      expect(await ran(new Date("2030-10-28T06:00:00.000Z"))).toEqual([]);
      expect(await ran(new Date("2030-10-28T07:00:00.000Z"))).toEqual(["dst"]);
      expect(await ran(new Date("2030-10-28T07:00:00.000Z"))).toEqual([]);
    } finally {
      if (zone === undefined) delete process.env.TZ;
      else process.env.TZ = zone;
    }
  });

  it("refuses a zone it cannot keep, and reads back the one it stores", async () => {
    const brief = (await engine.getJob("brief"))!;
    expect(brief).not.toHaveProperty("timeZone");
    for (const timeZone of ["Mars/Base", "Stockholm?"]) {
      await expect(engine.setTimeZone("brief", timeZone)).rejects.toThrow("time zone");
      await expect(engine.registerJob(job({ id: "bad-zone", type: "brief", timeZone }))).rejects.toThrow("time zone");
    }
    expect(await engine.getJob("brief")).toEqual(brief);
    await engine.setTimeZone("brief", " Europe/Stockholm ");
    expect((await engine.getJob("brief"))?.timeZone).toBe("Europe/Stockholm");
    // An update that leaves the zone out keeps the one the job has; an empty zone makes it follow the shared setting again.
    await engine.upsertJob({ ...(await engine.getJob("brief"))!, schedule: "0 9 * * *", timeZone: undefined });
    expect(await engine.getJob("brief")).toMatchObject({ schedule: "0 9 * * *", timeZone: "Europe/Stockholm" });
    await engine.setTimeZone("brief", "");
    expect(await engine.getJob("brief")).not.toHaveProperty("timeZone");
  });

  it("waits for the next time in the new zone instead of catching up on what passed in it", async () => {
    await quiet();
    await engine.registerJob(job({ id: "mover", type: "brief", schedule: "0 8 * * *" }));
    cursor("mover", "2030-01-09T00:00:00.000Z");
    vi.useFakeTimers({ now: new Date("2030-01-10T12:00:00.000Z"), toFake: ["Date"] });
    try {
      await engine.setTimeZone("mover", "Asia/Seoul");
    } finally {
      vi.useRealTimers();
    }
    // The move itself waits for the next time in Seoul: 08:00 there on the 10th (23:00Z on the 9th) is not made up for.
    expect(until("mover")).toBe("2030-01-10T12:00:00.000Z");
    expect(await ran(new Date("2030-01-10T12:00:00.000Z"))).toEqual([]);
    expect(await engine.nextRuns(new Date("2030-01-10T12:00:00.000Z"))).toEqual({ mover: "2030-01-10T23:00:00.000Z" });
    expect(await ran(new Date("2030-01-10T23:00:00.000Z"))).toEqual(["mover"]);
    expect(await ran(new Date("2030-01-10T23:00:00.000Z"))).toEqual([]);
  });

  it("moves the cursor of a following job, but not of a pinned one, when the shared scheduler zone changes", async () => {
    const other = new OneDb({ workspaceDir: dir });
    try {
      await quiet();
      await engine.registerJob(job({ id: "pinned", type: "brief", schedule: "* * * * *", timeZone: "Europe/Stockholm" }));
      await engine.registerJob(job({ id: "follows", type: "brief", schedule: "* * * * *" }));
      const minutes = (count: number) => new Date(Date.now() + count * 60_000);
      const past = minutes(-60).toISOString();
      for (const id of ["pinned", "follows"]) cursor(id, past);

      updateSettings(other, { scheduler: { timeZone: "Asia/Kathmandu" } });
      expect(until("follows") > minutes(-1).toISOString()).toBe(true);
      expect(until("pinned")).toBe(past);

      // The pinned job runs for the latest minute that passed; the following job catches nothing up.
      expect(await ran(new Date())).toEqual(["pinned"]);
      expect(await ran(minutes(2))).toEqual(["pinned", "follows"]);

      // A reset of the shared setting also moves only the job that follows it.
      cursor("pinned", past);
      cursor("follows", past);
      resetSettings(other, "scheduler");
      expect(until("follows") > minutes(-1).toISOString()).toBe(true);
      expect(until("pinned")).toBe(past);
    } finally {
      other.close();
    }
  });

  it("makes the shared-zone triggers again in a workspace from before a job could have its own zone", async () => {
    const triggers = db.sqlite.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'trigger' AND name LIKE 'scheduler_timeZone_%'").all() as { name: string; sql: string }[];
    expect(triggers).toHaveLength(3);
    for (const { name, sql } of triggers) {
      // The body of the version before jobs had a zone, which moved every job's cursor.
      const older = sql.replace(/\n  AND job_id IN \(SELECT id FROM scheduler_jobs WHERE time_zone = ''\)/, "");
      expect(older).not.toBe(sql);
      db.sqlite.exec(`DROP TRIGGER ${name}`);
      db.sqlite.exec(older);
    }
    new SchedulerEngine(db);
    const made = db.sqlite.prepare("SELECT sql FROM sqlite_master WHERE type = 'trigger' AND name LIKE 'scheduler_timeZone_%'").all() as { sql: string }[];
    expect(made).toHaveLength(3);
    expect(made.every(({ sql }) => sql.includes("time_zone"))).toBe(true);

    // And the jobs that follow the shared setting move with it, while the pinned one stays.
    const other = new OneDb({ workspaceDir: dir });
    try {
      await quiet();
      await engine.registerJob(job({ id: "pinned", type: "brief", schedule: "* * * * *", timeZone: "Europe/Stockholm" }));
      await engine.registerJob(job({ id: "follows", type: "brief", schedule: "* * * * *" }));
      const past = new Date(Date.now() - 60 * 60_000).toISOString();
      for (const id of ["pinned", "follows"]) cursor(id, past);
      updateSettings(other, { scheduler: { timeZone: "Asia/Kathmandu" } });
      expect(until("follows") > past).toBe(true);
      expect(until("pinned")).toBe(past);
    } finally {
      other.close();
    }
  });

  it("previews a schedule without saving it, and tells the shared setting from a job's own zone", async () => {
    const now = new Date("2030-01-07T00:00:00.000Z"); // Monday 09:00 in Seoul
    const count = async () => (await engine.listJobs()).length;
    const before = await count();
    updateSettings(db, { scheduler: { timeZone: "Asia/Seoul" } });

    // Without a zone on the job it follows the shared setting, which is pinned to Asia/Seoul here.
    expect(engine.previewSchedule({ schedule: "0 8 * * 1-5" }, now)).toEqual({
      schedule: "0 8 * * 1-5", timeZone: "Asia/Seoul", timeZoneSource: "shared", zoneName: "Asia/Seoul", active: true,
      nextRuns: ["2030-01-07T23:00:00.000Z", "2030-01-08T23:00:00.000Z", "2030-01-09T23:00:00.000Z"],
    });
    // A zone on the job wins over the shared setting.
    expect(engine.previewSchedule({ schedule: "0 8 * * 1-5", timeZone: "Europe/Stockholm" }, now)).toMatchObject({
      timeZone: "Europe/Stockholm", timeZoneSource: "job",
      nextRuns: ["2030-01-07T07:00:00.000Z", "2030-01-08T07:00:00.000Z", "2030-01-09T07:00:00.000Z"],
    });
    // A job that waits for a change has no time to show, and a preview saves nothing.
    expect(engine.previewSchedule({ schedule: ON_MEMORY_CHANGE }, now)).toMatchObject({ active: true, nextRuns: [] });
    expect(await count()).toBe(before);

    // A paused scheduler runs nothing on its own, and the preview says so instead of listing times.
    updateSettings(db, { scheduler: { enabled: false } });
    expect(engine.previewSchedule({ schedule: "0 8 * * 1-5" }, now)).toMatchObject({ active: false, nextRuns: [] });
    expect(await engine.nextRuns(now)).toEqual({});
    updateSettings(db, { scheduler: { enabled: true } });

    // A job that is off, and one that is not there.
    await engine.toggleJob("brief", false);
    expect(engine.previewJob("brief", now)).toMatchObject({ active: false, nextRuns: [] });
    expect(engine.previewJob("missing", now)).toBeUndefined();

    for (const schedule of ["every morning", "0 25 * * *"]) expect(() => engine.previewSchedule({ schedule }, now)).toThrow("Invalid schedule");
    for (const timeZone of ["Mars/Base", "Seoul?"]) expect(() => engine.previewSchedule({ schedule: "0 8 * * 1-5", timeZone }, now)).toThrow("time zone");
  });
});

describe("a run that comes late", () => {
  const start = new Date(2030, 0, 10, 12, 0);
  const at = (day: number, hour: number, minute = 0) => new Date(2030, 0, day, hour, minute);
  const iso = (...time: Parameters<typeof at>) => at(...time).toISOString();
  const lateOf = async (now: Date, on = engine) => Object.fromEntries((await on.runDue(hub, now)).map(({ jobId, late }) => [jobId, late]));
  /** Looks as the scheduler does, every 20 seconds from one time to another, on a watch that starts at 0 with `start`. */
  const looks = (from: Date, to: Date, on = engine) => { for (let time = from.getTime(); time <= to.getTime(); time += 20_000) on.look(new Date(time), time - start.getTime()); };
  beforeEach(async () => {
    for (const id of ["nightly_maintenance", "answer_eval"]) await engine.toggleJob(id, false);
    db.sqlite.prepare("UPDATE scheduler_cursors SET handled_until = ?").run(start.toISOString());
  });

  it("says nothing about one that is in time, or that the user has started", async () => {
    looks(at(11, 7, 59), at(11, 8));
    expect(await lateOf(at(11, 8))).toEqual({ brief: undefined });
    db.sqlite.prepare("UPDATE scheduler_cursors SET handled_until = ? WHERE job_id = 'brief'").run(start.toISOString());
    expect(await lateOf(at(11, 8, 4))).toEqual({ brief: undefined });
    expect(await engine.runJobNow("brief", hub)).not.toHaveProperty("late");
    expect((await engine.listRuns()).every((run) => !("late" in run))).toBe(true);
  });

  it("knows that Solum began only after its time, how many times before had no run, and keeps that with the run", async () => {
    const later = new SchedulerEngine(db);
    looks(at(13, 9), at(13, 9), later);
    expect(await lateOf(at(13, 9), later)).toEqual({
      brief: { due: iso(13, 8), missed: 2, why: "started", until: iso(13, 9) },
      retrieval_eval: { due: iso(12, 10, 30), missed: 1, why: "started", until: iso(13, 9) },
    });
    expect((await new SchedulerEngine(db).listRuns(undefined, "brief"))[0]!.late).toEqual({ due: iso(13, 8), missed: 2, why: "started", until: iso(13, 9) });
  });

  it("knows that it did not go on at its time, and gives no reason when only the clock has moved", async () => {
    looks(at(11, 7), at(11, 7, 30));
    looks(at(11, 9), at(11, 9));
    expect(await lateOf(at(11, 9))).toEqual({ brief: { due: iso(11, 8), why: "asleep", since: iso(11, 7, 30), until: iso(11, 9) } });
    // The same two looks, but only a moment lies between them.
    const other = new SchedulerEngine(db);
    other.look(at(12, 7), 0); other.look(at(12, 9), 20_000);
    expect(await lateOf(at(12, 9), other)).toEqual({ brief: { due: iso(12, 8) }, retrieval_eval: { due: iso(11, 10, 30), why: "started", until: iso(12, 7) } });
    // Nobody has looked at all.
    expect(await lateOf(at(13, 9), new SchedulerEngine(db))).toMatchObject({ brief: { due: iso(13, 8) } });
    expect((await engine.listRuns(1, "brief"))[0]!.late).not.toHaveProperty("why");
  });

  it("says that times before it had no run also when it is in time itself, and counts no more than anybody needs", async () => {
    await engine.setSchedule("brief", "0 * * * *");
    db.sqlite.prepare("UPDATE scheduler_cursors SET handled_until = ?").run(at(11, 0).toISOString());
    looks(at(11, 0), at(11, 0, 30));
    looks(at(11, 7, 1), at(11, 7, 1));
    expect((await lateOf(at(11, 7, 1))).brief).toEqual({ due: iso(11, 7), missed: 6, why: "asleep", since: iso(11, 0, 30), until: iso(11, 7, 1) });
    await engine.setSchedule("brief", "* * * * *");
    db.sqlite.prepare("UPDATE scheduler_cursors SET handled_until = ?").run(at(11, 8).toISOString());
    expect((await lateOf(at(11, 10))).brief).toMatchObject({ missed: 20 });
  });

  it("knows that safe mode or incognito held it back, and that another job was running", async () => {
    setSafeMode(dir, true);
    looks(at(11, 7, 50), at(11, 8, 20));
    expect(await lateOf(at(11, 8, 20))).toEqual({});
    setSafeMode(dir, false);
    looks(at(11, 8, 20), at(11, 8, 21));
    expect(await lateOf(at(11, 8, 21))).toEqual({ brief: { due: iso(11, 8), why: "safe_mode" } });
    beginIncognito(db, false);
    looks(at(12, 7, 50), at(12, 8, 20));
    endIncognito(db);
    expect((await lateOf(at(12, 8, 20))).brief).toEqual({ due: iso(12, 8), why: "incognito" });

    let resume = () => {};
    const held = new Promise<void>((resolve) => { resume = resolve; }), brief = whileBrief(() => held);
    const running = engine.runJobNow("brief", hub);
    await vi.waitFor(() => expect(brief).toHaveBeenCalled());
    looks(at(12, 8, 21), at(12, 11));
    resume();
    await running;
    expect(await lateOf(at(12, 11))).toEqual({ retrieval_eval: { due: iso(12, 10, 30), why: "busy" } });
  });

  it("is seen by the scheduler itself, which looks at the clock with each check", () => {
    const look = vi.spyOn(engine, "look");
    const stop = startScheduler(engine, () => null, { intervalMs: 60_000 });
    expect(look).toHaveBeenCalledOnce();
    return stop();
  });
});

describe("startScheduler", () => {
  it("checks at once, survives an error and waits for a run when stopped", async () => {
    let finish = () => {};
    const runDue = vi.spyOn(engine, "runDue")
      .mockRejectedValueOnce(new Error("disk full"))
      .mockImplementationOnce(() => new Promise((resolve) => { finish = () => resolve([]); }))
      .mockResolvedValue([]);
    const onError = vi.fn();
    const getHub = vi.fn(() => hub);
    const stop = startScheduler(engine, getHub, { intervalMs: 5, onError });
    expect(getHub).toHaveBeenCalledTimes(1);
    // It goes on looking while a run takes long.
    await vi.waitFor(() => expect(runDue.mock.calls.length).toBeGreaterThan(3));
    expect(onError).toHaveBeenCalledTimes(1);

    let stopped = false;
    const stopping = stop().then(() => { stopped = true; }), looks = runDue.mock.calls.length;
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect([stopped, runDue.mock.calls.length]).toEqual([false, looks]);
    finish();
    await stopping;
  });

  // On Windows Node looks up the zone only once, and Solum asks Windows for it. That is tried in windowsZone.test.ts and scripts/windows-time-zone.test.mjs.
  it.skipIf(process.platform === "win32")("follows this computer into another time zone without a restart", async () => {
    const zone = process.env.TZ, brief = async () => (await engine.nextRuns()).brief;
    const { TZ: _, ...env } = process.env;
    const here = execFileSync(process.execPath, ["-p", "Intl.DateTimeFormat().resolvedOptions().timeZone"], { env, encoding: "utf8" }).trim();
    const at8 = (timeZone: string) => nextSlot("0 8 * * *", new Date(), timeZone)!.toISOString();
    const away = here === "Pacific/Kiritimati" ? "America/New_York" : "Pacific/Kiritimati";
    try {
      process.env.TZ = away;
      expect(await brief()).toBe(at8(away));
      // This thread is not told of what another one does, as it is not told when the system changes the zone.
      await once(new Worker("delete process.env.TZ", { eval: true, env: SHARE_ENV }), "exit");
      await startScheduler(engine, () => null)();
      expect(await brief()).toBe(at8(here));
      expect(new Date(2030, 0, 1).getTime()).toBe(previousSlot("0 0 1 1 *", new Date("2030-01-05T00:00:00Z"), here)!.getTime());

      // One that somebody has set stays.
      process.env.TZ = away;
      await startScheduler(engine, () => null)();
      expect(await brief()).toBe(at8(away));
    } finally {
      if (zone === undefined) delete process.env.TZ;
      else process.env.TZ = zone;
    }
  });
});

describe("jobs that wait for a change of the memory", () => {
  const later = (minutes: number) => new Date(Date.now() + minutes * 60_000);
  const ran = async (now = new Date(), on = engine, memory = hub) => (await on.runDue(memory, now)).map((run) => run.jobId);
  const approve = async () => {
    for (const proposal of await hub.listProposals()) {
      if (proposal.status === "pending") await hub.commitWrite(proposal.id, "test", "user_direct");
    }
  };

  beforeEach(async () => {
    for (const { id } of await engine.listJobs()) await engine.toggleJob(id, false);
    await engine.setSchedule("brief", ON_MEMORY_CHANGE);
    await engine.toggleJob("brief", true);
  });

  it("runs once for each change and not on the first look", async () => {
    await addPages("daily", { "05-daily/2030-01-01.md": "Before the first look" });
    expect(await ran()).toEqual([]);
    expect(await ran(later(60))).toEqual([]);
    await addPages("daily", { "05-daily/2030-01-02.md": "A change" });
    expect(await ran()).toEqual(["brief"]);
    expect(await ran(later(60))).toEqual([]);
    expect(await engine.nextRuns()).toEqual({});
  });

  it("waits 15 minutes between runs and does not miss the last change", async () => {
    await ran();
    await addPages("daily", { "05-daily/2030-01-02.md": "One" });
    expect(await ran()).toEqual(["brief"]);
    await addPages("daily", { "05-daily/2030-01-03.md": "Two" });
    expect(await ran(later(10))).toEqual([]);
    expect(await ran(later(16))).toEqual(["brief"]);
  });

  it("does not catch up on what changed while it was off or the scheduler paused", async () => {
    await ran();
    await engine.toggleJob("brief", false);
    await addPages("daily", { "05-daily/2030-01-02.md": "While off" });
    await engine.toggleJob("brief", true);
    expect(await ran()).toEqual([]);
    updateSettings(db, { scheduler: { enabled: false } });
    await addPages("daily", { "05-daily/2030-01-03.md": "While paused" });
    expect(await ran()).toEqual([]);
    updateSettings(db, { scheduler: { enabled: true } });
    expect(await ran()).toEqual([]);
    await addPages("daily", { "05-daily/2030-01-04.md": "After" });
    expect(await ran()).toEqual(["brief"]);
  });

  it("does not catch up on a pause that no check fell into, whoever paused it", async () => {
    await ran();
    const otherDb = new OneDb({ workspaceDir: dir });
    try {
      updateSettings(otherDb, { scheduler: { enabled: false } });
      await addPages("daily", { "05-daily/2030-01-02.md": "While paused" });
      updateSettings(otherDb, { scheduler: { enabled: true } });
      expect(await ran()).toEqual([]);
      updateSettings(otherDb, { scheduler: { enabled: false } });
      await addPages("daily", { "05-daily/2030-01-03.md": "While paused again" });
      resetSettings(otherDb, "scheduler");
      expect(await ran()).toEqual([]);
      await addPages("daily", { "05-daily/2030-01-04.md": "After" });
      expect(await ran()).toEqual(["brief"]);
    } finally {
      otherDb.close();
    }
  });

  it("waits while the connected folder is away and runs once for a change in it", async () => {
    const connected = join(dir, "connected");
    mkdirSync(connected);
    await hub.connectExisting("llm-wiki", connected);
    await ran();
    renameSync(connected, connected + "-away");
    await hub.markUnavailable("llm-wiki", connected);
    expect(await ran(later(60))).toEqual([]);
    expect(await engine.listRuns()).toEqual([]);
    renameSync(connected + "-away", connected);
    await hub.useFolder("llm-wiki", connected);
    expect(await ran(later(60))).toEqual([]);
    await addPages("daily", { "05-daily/2030-01-02.md": "A change" });
    expect(await ran(later(60))).toEqual(["brief"]);
  });

  it("goes by the schedule that a job has when its turn comes", async () => {
    await engine.registerJob(job({ id: "later", type: "brief", schedule: "* * * * *" }));
    await ran();
    await addPages("daily", { "05-daily/2030-01-02.md": "A change" });
    // While "brief" runs, the user moves the next job to another time.
    whileBrief(() => engine.setSchedule("later", "0 0 1 1 *"));
    expect(await ran(later(2))).toEqual(["brief"]);
  });

  it("runs one change once with two processes, also after a restart", async () => {
    await ran();
    await addPages("daily", { "05-daily/2030-01-02.md": "A change" });
    const otherDb = new OneDb({ workspaceDir: dir });
    const otherHub = new MemoryHub(dir);
    await otherHub.init();
    const other = new SchedulerEngine(otherDb);
    try {
      expect((await Promise.all([ran(), ran(new Date(), other, otherHub)])).flat()).toEqual(["brief"]);
      expect(await ran(later(60), other, otherHub)).toEqual([]);
    } finally {
      otherDb.close();
    }
  });

  it("skips a memory out of reach without holding up the other jobs", async () => {
    await ran();
    await engine.registerJob(job({ id: "timed", type: "brief", schedule: "* * * * *" }));
    // The same moment twice: the job is due again with the next minute.
    const away = vi.spyOn(hub, "status").mockRejectedValueOnce(new Error("Away")), then = later(2);
    expect(await ran(then)).toEqual(["timed"]);
    away.mockRestore();
    expect(await ran(then)).toEqual([]);
  });

  it("does not propose highlights again after they were approved", async () => {
    await engine.toggleJob("brief", false);
    await engine.setSchedule("nightly_maintenance", ON_MEMORY_CHANGE);
    await engine.toggleJob("nightly_maintenance", true);
    await ran();
    await addPages("daily", { "05-daily/2030-01-02.md": "- Shipped Heron" });
    expect(await ran()).toEqual(["nightly_maintenance"]);
    await approve();
    const [run] = await engine.runDue(hub, later(20));
    expect(run).toMatchObject({ status: "ok", metrics: { proposalsCreated: 0 } });
    expect((await hub.listProposals()).filter((proposal) => proposal.status === "pending")).toEqual([]);
    expect(await ran(later(60))).toEqual([]);
  });

  it("refuses an unknown event", async () => {
    await expect(engine.setSchedule("brief", "@reboot")).rejects.toThrow("Invalid schedule");
    expect((await engine.getJob("brief"))!.schedule).toBe(ON_MEMORY_CHANGE);
  });
});
