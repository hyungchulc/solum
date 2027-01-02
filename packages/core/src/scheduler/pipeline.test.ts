import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createBackup } from "../backup/backup.js";
import { applyRestore, prepareRestore } from "../backup/restore.js";
import { OneDb } from "../db/oneDb.js";
import { FOREST_AGENT_KEY, ForestAgent } from "../memory/forestAgent.js";
import { changesBetween, ForestUndo, snapshot } from "../memory/forestCopy.js";
import { ForestPasses, yesTo } from "../memory/forestPasses.js";
import { MemoryHub } from "../memory/memoryHub.js";
import { AnswerEvalCases } from "../models/answerEvalCases.js";
import { likeHome, searchFor } from "../models/likeHome.testProgram.js";
import { EVERY_MODEL, Harness } from "../models/harness.js";
import { SentLog } from "../models/sentLog.js";
import { UsageLog } from "../models/usage.js";
import { Notices } from "../notices.js";
import { getSettings, updateSettings } from "../settings/settings.js";
import { lockJob } from "./jobLock.js";
import { hasSteps, Pipelines, pipelinesIn, restoredPipelines, type PipelineView } from "./pipeline.js";
import { SchedulerEngine } from "./scheduler.js";
import { defaultSteps, stepCatalog, STEPS, type PipelineStep, type PromptSettings, type StepKind } from "./steps.js";
import { runnable } from "../../../../scripts/testing/stand-in.mjs";

const NIGHTLY = "nightly_maintenance";
const DEFAULT: StepKind[] = ["old_captures", "old_pictures", "old_sound", "old_trash", "collect_notes", "leave_out_repeats", "propose_highlights"];
let dir: string, bin: string, workspace: string;
let db: OneDb;
let engine: SchedulerEngine;
let hub: MemoryHub;

async function open() {
  db = new OneDb({ workspaceDir: workspace });
  engine = new SchedulerEngine(db);
  hub = new MemoryHub(workspace);
  await engine.init();
  await hub.init();
  engine.askLikeHome = likeHome(db, hub);
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "solum-pipeline-"));
  bin = join(dir, "bin"); workspace = join(dir, "workspace");
  mkdirSync(bin);
  vi.stubEnv("PATH", bin); vi.stubEnv("OLLAMA_HOST", "127.0.0.1:1");
  await open();
  await searchFor(db, hub, "01-xltm/index.md", "enduring workspace principles");
});
afterEach(() => {
  vi.unstubAllEnvs();
  db.close();
  rmSync(dir, { recursive: true, force: true, maxRetries: 10 });
});

const view = () => engine.pipeline(NIGHTLY)!;
const save = (steps: unknown, version = view().version) => { engine.savePipeline(NIGHTLY, version, steps); return view(); };
const run = () => engine.runJobNow(NIGHTLY, hub);
const states = (id: string) => engine.runDetail(NIGHTLY, id)!.steps.map(({ kind, state }) => [kind, state]);
const step = (kind: StepKind, more: Partial<PipelineStep> = {}) => ({ kind, enabled: true, onFailure: "stop", ...more });
const mine = (more: Partial<PromptSettings> = {}, rest: Partial<PipelineStep> = {}) =>
  step("prompt", { onFailure: "continue", prompt: { name: "Morning words", prompt: "Write me one kind sentence.", modelId: "claude", onDevice: false, ...more }, ...rest });
const note = (text: string) => hub.importEntries([{ path: "05-daily/2030-01-02.md", layer: "daily", title: "x", content: text, updatedAt: "2030-01-02T00:00:00Z" }], "test");

/** Keeps what it was given, and answers. With a file `hold` it waits. */
function installClaude(text = "Have a good day.") {
  writeFileSync(join(bin, "claude"), `#!${process.execPath}
    if (process.argv[2] === "auth") process.exit(0);
    const fs = require("node:fs"), file = process.argv[process.argv.indexOf("--system-prompt-file") + 1], dir = ${JSON.stringify(bin)};
    fs.appendFileSync(dir + "/asked", JSON.stringify({ args: process.argv.slice(2), system: fs.readFileSync(file, "utf8"), input: fs.readFileSync(0, "utf8") }) + "\\n");
    while (fs.existsSync(dir + "/hold")) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
    console.log(JSON.stringify({ type: "result", is_error: false, result: ${JSON.stringify(text)}, usage: { input_tokens: 3, output_tokens: 4 } }));`);
  runnable(join(bin, "claude"));
}
const asked = () => (existsSync(join(bin, "asked")) ? readFileSync(join(bin, "asked"), "utf8").trim().split("\n").map((line) => JSON.parse(line) as { args: string[]; system: string; input: string }) : []);

describe("the steps of the nightly run", () => {
  it("begin as what the job did before, and its schedule, switch and history stay", async () => {
    await engine.setSchedule(NIGHTLY, "15 4 * * 1");
    const ran = await run();
    await engine.toggleJob(NIGHTLY, false);
    // As the version before left it.
    db.sqlite.exec("DROP TABLE scheduler_pipelines; DROP TABLE scheduler_open_runs; DROP TABLE scheduler_run_steps");
    const jobs = db.sqlite.prepare("SELECT * FROM scheduler_jobs").all();
    db.close();
    await open();
    expect(db.sqlite.prepare("SELECT * FROM scheduler_jobs").all()).toEqual(jobs);
    expect(await engine.getJob(NIGHTLY)).toMatchObject({ schedule: "15 4 * * 1", enabled: false, lastStatus: "ok", lastRunAt: ran.finishedAt });
    const { steps: _, ...before } = ran;
    expect(await engine.listRuns()).toEqual([before]);
    expect(engine.runDetail(NIGHTLY, ran.id)).toMatchObject({ steps: [], run: { id: ran.id } });
    expect(view()).toMatchObject({ version: 1, isDefault: true, warnings: [], last: {}, running: null });
    expect(view().steps).toEqual(DEFAULT.map((kind) => ({ id: kind, kind, enabled: true, onFailure: "stop" })));
    expect(["brief", "retrieval_eval", "missing"].map((id) => engine.pipeline(id))).toEqual([undefined, undefined, undefined]);
  });

  it("are written down for each run with what they did, and only with numbers that they counted", async () => {
    await note("- Ship the parser\n- ship   the PARSER\n- Call the plumber");
    db.createRecord({ id: "old", type: "capture", title: "old", provenance: "ocr", startAt: "2001-01-01T00:00:00Z" });
    updateSettings(db, { advanced: { dataRetentionDays: 365 } });
    const ran = await run();
    expect(ran).toMatchObject({ status: "ok", steps: 7, metrics: { capturesRemoved: 1, trashRemoved: 0, notesRead: 2, linesRead: 3, duplicatesRemoved: 1, facts: 2, proposalsCreated: 1 } });
    const { steps } = engine.runDetail(NIGHTLY, ran.id)!;
    expect(steps.map(({ kind, state, metrics }) => [kind, state, metrics])).toEqual([
      ["old_captures", "ok", { capturesRemoved: 1, capturesKept: 0 }], ["old_pictures", "skipped", {}], ["old_sound", "skipped", {}], ["old_trash", "ok", { trashRemoved: 0 }],
      ["collect_notes", "ok", { notesRead: 2, linesRead: 3 }], ["leave_out_repeats", "ok", { duplicatesRemoved: 1 }],
      ["propose_highlights", "ok", { facts: 2, proposalsCreated: 1, proposalId: expect.any(String) }],
    ]);
    expect(steps.every(({ startedAt, finishedAt }) => startedAt! <= finishedAt!)).toBe(true);
    expect(steps[1]!.summary).toBe("Skipped. Old capture pictures are only made smaller on a Mac and only when a number of days is set for them.");
    expect(steps[2]!.summary).toBe("Skipped. No number of days is set for this in Settings, Advanced, so nothing was removed.");
    expect(ran.summary).not.toContain("Skipped.");
    expect(view().last.propose_highlights).toMatchObject({ runId: ran.id, state: "ok", metrics: { facts: 2 } });
    expect(await engine.listRuns()).toEqual([ran]);
  });

  it("can be put in another order, switched, removed and added, which lasts and is what runs", async () => {
    const order: StepKind[] = ["retrieval_eval", "collect_notes", "propose_highlights", "old_trash", "old_captures"];
    const saved = save(order.map((kind) => step(kind, { enabled: kind !== "old_trash", onFailure: "continue" })));
    expect([saved.version, saved.isDefault]).toEqual([2, false]);
    db.close();
    await open();
    expect(view().steps.map(({ kind, enabled }) => [kind, enabled])).toEqual(order.map((kind) => [kind, kind !== "old_trash"]));
    await note("- One\n- one");
    const ran = await run();
    expect(states(ran.id)).toEqual([["retrieval_eval", "ok"], ["collect_notes", "ok"], ["propose_highlights", "ok"], ["old_trash", "off"], ["old_captures", "skipped"]]);
    // Without the step for it, repeated lines stay.
    expect(ran.metrics).toMatchObject({ facts: 2, top1Pct: expect.any(Number) });
    expect(ran.metrics).not.toHaveProperty("duplicatesRemoved");
    expect(view().last).not.toHaveProperty("old_trash");
  });

  it("are refused in an order in which one could not do its work, with the reason", () => {
    const refused = (steps: unknown, reason: RegExp) => { expect(() => save(steps)).toThrow(reason); expect(view()).toMatchObject({ version: 1, isDefault: true }); };
    refused([step("propose_highlights"), step("collect_notes")], /"Propose highlights" works with what "Collect daily notes" reads/);
    refused([step("collect_notes", { enabled: false }), step("propose_highlights")], /has to be on and come first/);
    refused([step("leave_out_repeats")], /"Leave out repeated lines" works with/);
    refused([step("collect_notes"), step("propose_highlights"), step("leave_out_repeats")], /changes nothing after "Propose highlights"/);
    refused([step("backup"), step("backup")], /only once/);
    refused([step("shell" as StepKind)], /Unknown kind/); refused([{ kind: "toString", enabled: true, onFailure: "stop" }], /Unknown kind/);
    refused([step("backup", { onFailure: "retry" as "stop" })], /onFailure/); refused("all", /list/); refused([null], /Unknown kind/);
    refused([mine({ prompt: " " })], /Write a prompt/); refused([mine({ name: "" })], /name/); refused([mine({ prompt: "x".repeat(20_001) })], /20000 characters/);
    refused([mine({ modelId: "solum-local" })], /Solum Local cannot/); refused([mine({ modelId: "" })], /cannot run/); refused([mine({}, { id: "theirs" })], /Unknown step/);
    expect(save([step("collect_notes", { enabled: false }), step("propose_highlights", { enabled: false })]).steps).toHaveLength(2);
  });

  it("warn when they work, but hardly as the user wants it", () => {
    expect(save([step("collect_notes"), step("backup")]).warnings.map(({ key }) => key)).toEqual(['Nothing comes of "{step}", because "{other}" is off or not there.']);
    expect(save([step("old_trash"), step("backup")]).warnings).toEqual([{ key: '"{step}" comes after "{other}", so the backup does not have what that has deleted.', params: { step: { key: "Workspace Backup" }, other: { key: "Empty the old trash" } } }]);
    expect(save([step("backup"), step("old_trash")]).warnings).toEqual([]);
  });

  it("change only from what the user has seen, and go back to the default without touching the history", async () => {
    const other = new OneDb({ workspaceDir: workspace }), window = new SchedulerEngine(other);
    try {
      const ran = await run(), seen = view().version;
      window.savePipeline(NIGHTLY, seen, [mine()]);
      expect(() => save([], seen)).toThrow(/^Stale/); expect(() => engine.resetPipeline(NIGHTLY, seen)).toThrow(/^Stale/);
      const { steps: [kept], version } = view();
      expect(kept).toMatchObject({ kind: "prompt", prompt: { name: "Morning words" } });
      // The same step with other words is still the same step.
      expect(save([mine({ prompt: "Another." }, { id: kept!.id }), mine()]).steps.map(({ id }) => id)).toEqual([kept!.id, expect.not.stringContaining(kept!.id)]);
      expect(() => engine.resetPipeline(NIGHTLY, version)).toThrow(/^Stale/);
      engine.resetPipeline(NIGHTLY, view().version);
      expect(view()).toMatchObject({ isDefault: true, steps: defaultSteps(), last: { collect_notes: { runId: ran.id } } });
      expect(await engine.listRuns()).toEqual([ran]);
    } finally { other.close(); }
  });

  it("each have one definition with everything that the app shows, and none of its code", () => {
    const catalog = stepCatalog();
    expect(catalog.map(({ kind }) => kind)).toEqual(Object.keys(STEPS));
    for (const info of catalog) {
      expect(info).not.toHaveProperty("run");
      expect([info.title, info.does, ...info.reads, ...info.writes].every(Boolean) && info.reads.length > 0 && info.writes.length > 0, info.kind).toBe(true);
    }
    expect(catalog.filter(({ twice }) => twice).map(({ kind }) => kind)).toEqual(["prompt"]);
    expect(catalog.filter(({ model }) => model === "chosen").map(({ kind }) => kind)).toEqual(["forest_daily", "forest_filing", "forest_upkeep", "prompt"]);
    expect(catalog.filter(({ pass }) => pass).map(({ pass }) => pass)).toEqual(["daily", "filing", "upkeep"]);
    // What a job of its own does is the same code.
    for (const { job } of catalog) if (job) expect(hasSteps({ type: job })).toBe(false);
  });
});

describe("a run", () => {
  it("make a backup without the job for it, and throw it away when the step is switched off meanwhile", async () => {
    const folder = join(dir, "backups");
    mkdirSync(folder); updateSettings(db, { advanced: { backupDir: folder } });
    save([step("backup")]);
    expect((await engine.getJob("backup"))!.enabled).toBe(false);
    const ran = await run();
    expect(ran).toMatchObject({ status: "ok", metrics: { memoryFiles: expect.any(Number) }, summary: expect.stringMatching(/^Saved solum-backup-/) });
    expect(readdirSync(folder)).toHaveLength(1);
    expect(engine.backupsByThemselves()).toEqual({ on: true, lastRunAt: view().last.backup!.finishedAt });

    await engine.toggleJob("backup", true);
    const running = run();
    engine.stopBackups();
    expect(await running).toMatchObject({ status: "error", summary: "The job was switched off while this backup was made, so it was thrown away." });
    expect(readdirSync(folder)).toHaveLength(1);
    expect([engine.backupsByThemselves().on, (await engine.getJob("backup"))!.enabled, view().version, view().steps]).toEqual([false, false, 3, [{ ...step("backup"), id: "backup", enabled: false }]]);

    // The nightly run does not go on by itself while its own switch is off.
    save([step("backup")]);
    await engine.toggleJob(NIGHTLY, false);
    expect(engine.backupsByThemselves().on).toBe(false);
  });

  it("ends at a failure or goes on, as the step says, and is one notice for each cause", async () => {
    const failed = async () => (await new Notices(db, hub).list()).notices.filter(({ kind }) => kind === "job_failed").map(({ id }) => id);
    save([step("old_trash"), step("backup"), step("old_captures"), step("retrieval_eval")]);
    const stopped = await run();
    expect(stopped).toMatchObject({ status: "error", summary: expect.stringMatching(/^Choose a folder for backups first\.\nTop 1 /) });
    expect(engine.runDetail(NIGHTLY, stopped.id)!.steps).toMatchObject([
      { state: "skipped" }, { state: "error", problem: { key: "Choose a folder for backups first." } }, { state: "not_run", summary: "Not run, because a step before it failed." },
      // It works on something else, so it is nobody's fault.
      { kind: "retrieval_eval", state: "ok" },
    ]);
    expect(await failed()).toEqual([`run:${stopped.id}`]);
    save([step("backup", { onFailure: "continue" }), mine({ name: "Words" }), step("retrieval_eval")]);
    const wentOn = await run();
    expect(wentOn.status).toBe("error");
    // What went well is still said.
    expect(wentOn.summary).toMatch(/^Choose a folder.*\nWords: Claude Code: The claude command was not found on PATH\.\nTop 1 /);
    expect(states(wentOn.id)).toEqual([["backup", "error"], ["prompt", "error"], ["retrieval_eval", "ok"]]);
    // With the keys, so that the app can say it in its own language: of the run, of the job and in the notice of the one cause.
    const missing = { key: "{name}: {reason}", params: { name: "Words", reason: { key: "{name}: {reason}", params: { name: "Claude Code", reason: { key: "The {command} command was not found on PATH." } } } } };
    expect(wentOn.problems).toMatchObject([{ key: "Choose a folder for backups first." }, missing]);
    expect((await engine.listRuns())[0]!.problems).toEqual(wentOn.problems); expect((await engine.getJob(NIGHTLY))!.lastProblems).toEqual(wentOn.problems);
    expect((await new Notices(db, hub).list()).notices.flatMap((notice) => notice.kind === "job_failed" ? [notice.problems] : [])).toEqual(expect.arrayContaining([wentOn.problems!.slice(1)]));
    // The missing folder is no news any more, and the missing program is.
    expect(await failed()).toEqual([`run:${stopped.id}`, `run:${wentOn.id}:${"x".repeat(12)}`].map((id) => expect.stringMatching(new RegExp(`^${id.replace(/x+$/, "[0-9a-f]{12}")}$`))));
    save([step("retrieval_eval")]);
    expect((await run()).status).toBe("ok");
    expect(await failed()).toEqual([]);
  });

  it("keeps the steps that it began with, whatever changes meanwhile", async () => {
    installClaude(); writeFileSync(join(bin, "hold"), "");
    save([mine(), step("old_trash")]);
    const running = run();
    await vi.waitFor(() => expect(asked()).toHaveLength(1), { timeout: 20_000 });
    const { running: now, steps: [first] } = view();
    expect(now!.steps.map(({ state }) => state)).toEqual(["running", "skipped"]);
    save([step("retrieval_eval"), mine({ prompt: "Something else." }, { id: first!.id, enabled: false })]);
    await expect(run()).rejects.toThrow("already running");
    rmSync(join(bin, "hold"));
    const ran = await running;
    expect(engine.runDetail(NIGHTLY, ran.id)!.steps).toMatchObject([{ state: "ok", prompt: { prompt: "Write me one kind sentence." } }, { kind: "old_trash", state: "skipped" }]);
    expect(states((await run()).id)).toEqual([["retrieval_eval", "ok"], ["prompt", "off"]]);
    expect(asked()).toHaveLength(1);
  });

  it("begins only when the check of the caller goes through, in the same step, and then does what that has seen", async () => {
    installClaude(); save([mine()]);
    const other = new OneDb({ workspaceDir: workspace }), elsewhere = new SchedulerEngine(other), { version } = view();
    other.sqlite.exec("PRAGMA busy_timeout = 0");
    const change = () => elsewhere.savePipeline(NIGHTLY, engine.jobNow(NIGHTLY)!.version!, [step("retrieval_eval")]);
    try {
      // Nobody can put other steps in between what the check has read and the start.
      const { id } = await engine.runJobNow(NIGHTLY, hub, () => { expect(engine.jobNow(NIGHTLY)).toMatchObject({ version, job: { id: NIGHTLY } }); expect(change).toThrow(/locked/); });
      expect(states(id)).toEqual([["prompt", "ok"]]);
      change();
      await expect(engine.runJobNow(NIGHTLY, hub, () => { if (engine.jobNow(NIGHTLY)!.version !== version) throw new Error("Another one"); })).rejects.toThrow("Another one");
    } finally { other.close(); }
    expect([await engine.listRuns(), view().running]).toMatchObject([[{ status: "ok" }], null]);
    engine.halt();
    await expect(engine.runJobNow(NIGHTLY, hub, () => {})).rejects.toThrow("because Solum is closing");
  });

  it("can be stopped in the middle, says what was done, and is no failure then", async () => {
    installClaude(); writeFileSync(join(bin, "hold"), "");
    expect(() => engine.stopRun(NIGHTLY)).toThrow(/^Job is not running/);
    save([step("retrieval_eval"), mine(), mine(), mine()]);
    const running = run();
    await vi.waitFor(() => expect(asked()).toHaveLength(2), { timeout: 20_000 });
    const other = new OneDb({ workspaceDir: workspace });
    try { expect(() => new SchedulerEngine(other).stopRun(NIGHTLY)).toThrow(/^Job is run by another program/); } finally { other.close(); }
    engine.stopRun(NIGHTLY);
    const ran = await running;
    expect(states(ran.id)).toEqual([["retrieval_eval", "ok"], ["prompt", "stopped"], ["prompt", "stopped"], ["prompt", "not_run"]]);
    expect(ran).toMatchObject({ status: "stopped", summary: expect.stringMatching(/^You stopped this run\.\nFinished steps: 1 of 4\.\nTop 1 /) });
    expect((await engine.getJob(NIGHTLY))!.lastStatus).toBe("stopped");
    expect((await new Notices(db, hub).list()).notices).toEqual([]);
    expect(new SentLog(db).list().entries).toMatchObject([{ usedFor: "scheduled_prompt", status: "stopped" }, { usedFor: "scheduled_prompt", status: "stopped" }]);
  });

  it("begins nothing more when Solum ends", async () => {
    installClaude(); writeFileSync(join(bin, "hold"), "");
    save([mine(), mine(), mine()]);
    const running = run();
    await vi.waitFor(() => expect(asked()).toHaveLength(2), { timeout: 20_000 });
    engine.halt();
    const ran = await running;
    expect(ran).toMatchObject({ status: "error", summary: "Solum was stopped in the middle of this run.\nFinished steps: 0 of 3." });
    expect(states(ran.id)).toEqual([["prompt", "interrupted"], ["prompt", "interrupted"], ["prompt", "not_run"]]);
  });

  it("that nobody lived to end is told by what is known, once, and not while somebody works on it", async () => {
    const died = new Pipelines(db), { runId } = died.begin(NIGHTLY, "2030-01-01T02:00:00.000Z");
    died.start(runId, 0); died.end(runId, 0, { state: "ok", metrics: { capturesRemoved: 2 } }); died.start(runId, 1);
    const lock = lockJob(db, NIGHTLY)!;
    await engine.init();
    expect([view().running!.steps[1]!.state, await engine.listRuns()]).toEqual(["running", []]);
    lock();
    await engine.init(); await engine.init();
    const [ran, ...more] = await engine.listRuns();
    expect(more).toEqual([]);
    expect(ran).toMatchObject({ id: runId, status: "error", startedAt: "2030-01-01T02:00:00.000Z", metrics: { capturesRemoved: 2 }, summary: expect.stringMatching(/in the middle of this run\.\nFinished steps: 1 of 7\./) });
    expect(states(runId).map(([, state]) => state)).toEqual(["ok", "interrupted", "not_run", "not_run", "not_run", "not_run", "not_run"]);
    expect(engine.runDetail(NIGHTLY, runId)!.steps[1]).not.toHaveProperty("finishedAt");
    expect((await new Notices(db, hub).list()).notices).toMatchObject([{ kind: "job_failed", id: `run:${runId}` }]);
    expect((await run()).status).toBe("ok");
  });

  it("proposes nothing from the notes of one memory in another one that was switched to meanwhile", async () => {
    await note("- Only in the first memory");
    save([step("collect_notes"), step("leave_out_repeats"), step("propose_highlights")]);
    const status = hub.status.bind(hub);
    let looks = 0;
    // Right before the notes are used. By itself it reads those of the memory in use then, once, and asks nobody.
    vi.spyOn(hub, "status").mockImplementation(async () => { if (++looks === 5) await hub.switchSystem("llm-wiki"); return status(); });
    const ran = await run();
    expect(ran).toMatchObject({ status: "ok", summary: expect.stringMatching(/No daily notes to compact\.\nThe memory had changed since the notes were read, so they were read again\.$/) });
    expect([await hub.listProposals(), await hub.getAdapter("memory-forest").listProposals()]).toEqual([[], []]);
  });

  it("checks each step itself, also when the stored order would skip that", async () => {
    db.sqlite.prepare("UPDATE scheduler_pipelines SET steps = ?").run(JSON.stringify([{ ...step("propose_highlights"), id: "propose_highlights" }, { ...step("collect_notes"), id: "collect_notes" }]));
    expect(states((await run()).id)).toEqual([["propose_highlights", "skipped"], ["collect_notes", "ok"]]);
    expect(await hub.listProposals()).toEqual([]);
  });

  it("waits while somebody holds the job that does the same, does its own work after that, and keeps numbers apart that two steps have counted", async () => {
    save([step("retrieval_eval"), step("answer_eval")]);
    const both = await run();
    expect(both.metrics).toMatchObject({ top1Pct: 100, groundedPct: 100 }); expect(both.metrics).not.toHaveProperty("cases");
    const lock = lockJob(db, "retrieval_eval")!, measured = vi.spyOn(STEPS.retrieval_eval, "run"), next = run();
    await vi.waitFor(() => expect(view().running!.steps.map(({ state }) => state)).toEqual(["running", "ok"]));
    expect(measured).not.toHaveBeenCalled();
    lock();
    const ran = await next;
    expect(states(ran.id)).toEqual([["retrieval_eval", "ok"], ["answer_eval", "ok"]]);
    expect(ran.metrics).toMatchObject({ top1Pct: 100, groundedPct: 100 });
  });

  it("leaves a memory alone that Solum does not keep", async () => {
    const status = hub.status.bind(hub);
    vi.spyOn(hub, "status").mockImplementation(async () => ({ ...(await status()), readOnly: true }));
    const ran = await run();
    expect(ran).toMatchObject({ status: "ok", summary: "Skipped. The connected memory is maintained outside Solum.", metrics: {} });
    expect(states(ran.id).every(([, state]) => state === "skipped")).toBe(true);
  });
});

describe("the user's own prompt", () => {
  it("goes alone to the model that was picked, and its answer stays with the run", async () => {
    installClaude("PRIVATE ANSWER");
    new Harness(db).save(EVERY_MODEL, "MY RULES"); await note("- MY NOTE");
    save([mine()]);
    const ran = await run();
    const [request, ...more] = asked();
    expect(more).toEqual([]);
    expect(request!.input).toBe("Write me one kind sentence.");
    expect(request!.system).toMatch(/You have no tools/); expect(JSON.stringify(request)).not.toMatch(/MY RULES|MY NOTE/);
    expect(request!.args[request!.args.indexOf("--tools") + 1]).toBe("");
    expect(ran).toMatchObject({ status: "ok", summary: "Claude Code answered with 14 characters.", metrics: { answerCharacters: 14 } });
    expect(engine.runDetail(NIGHTLY, ran.id)!.steps[0]).toMatchObject({ log: "PRIVATE ANSWER", hasLog: true, modelId: "claude" });
    expect(JSON.stringify([await engine.listRuns(), await engine.listJobs(), view()])).not.toContain("PRIVATE");
    expect([await hub.listProposals(), db.listRecords().some(({ body }) => body.includes("PRIVATE"))]).toEqual([[], false]);
    expect(new SentLog(db).list().entries).toMatchObject([{ usedFor: "scheduled_prompt", name: "claude", status: "ok", parts: [{ kind: "message" }], place: { at: "provider" } }]);
    expect(db.sqlite.prepare("SELECT model, status FROM model_usage").all()).toEqual([{ model: "claude", status: "ok" }]);
  });

  it("is not sent once the budget is used up, though its model was picked", async () => {
    installClaude();
    updateSettings(db, { models: { monthlyBudgetUsd: 1 } });
    new UsageLog(db).record({ at: new Date().toISOString(), model: "claude", task: "chat", reason: "", status: "ok", inputTokens: 1, cachedInputTokens: 0, outputTokens: 1, usageSource: "measured", costUsd: 2, durationMs: 1 });
    save([mine(), mine({ modelId: "auto" })]);
    updateSettings(db, { models: { providerPriority: ["claude", "solum-local"] } });
    const ran = await run();
    expect(ran.status).toBe("error"); expect(ran.summary).toMatch(/budget of \$1 is used up/);
    expect([asked(), new SentLog(db).list().entries]).toEqual([[], []]);
  });

  it("goes to no model elsewhere when the user wants it to stay here", async () => {
    installClaude();
    save([mine({ onDevice: true })]);
    expect(await run()).toMatchObject({ status: "error", summary: expect.stringContaining("only go to a model on this computer") });
    expect(asked()).toEqual([]);
  });
});

describe("the check of the forest", () => {
  it("only reads, keeps the report, and fails when the forest has a problem", async () => {
    save([step("forest_check")]);
    expect(states((await run()).id)).toEqual([["forest_check", "skipped"]]);
    const root = join(dir, "forest"), record = join(root, ".forest", "setup", "solum.json");
    mkdirSync(join(root, ".forest", "setup"), { recursive: true }); writeFileSync(record, "{}");
    db.setSetting(FOREST_AGENT_KEY, { dir: root, real: realpathSync(root), record: createHash("sha256").update("{}").digest("hex"), key: "k", id: "solum", name: "Solum", main: true, conversations: "none", keeper: "nobody", began: 0, after: 0 });
    const report = (state: string) => {
      writeFileSync(join(bin, "forest"), `#!${process.execPath}\nrequire("node:fs").appendFileSync(${JSON.stringify(join(bin, "calls"))}, process.argv.slice(2).join(" ") + "\\n");
        console.log(JSON.stringify({ result: "x", checks: [{ name: "index", state: "ok", evidence: "Built." }, { name: "timer", state: ${JSON.stringify(state)}, evidence: "Nobody files." }] })); process.exit(${state === "problem" ? 1 : 0});`);
      runnable(join(bin, "forest"));
    };
    report("todo");
    expect(await run()).toMatchObject({ status: "ok", metrics: { checksOk: 1, checksToDo: 1, checksFailed: 0 } });
    report("problem");
    const ran = await run();
    expect(ran).toMatchObject({ status: "error", summary: "The forest has found 1 problems. The log of this step has them.", metrics: { checksFailed: 1 } });
    expect(engine.runDetail(NIGHTLY, ran.id)!.steps[0]).toMatchObject({ state: "error", log: expect.stringContaining("timer: problem\nNobody files.") });
    const calls = readFileSync(join(bin, "calls"), "utf8").trim().split("\n");
    expect(calls.every((line) => line.startsWith("doctor ") && !line.includes("--phrase"))).toBe(true);
  });
});

const python = process.platform === "win32" ? "" : execFileSync("sh", ["-c", "command -v python3 || true"], { encoding: "utf8" }).trim();

describe.skipIf(!python)("a pass in the forest", { timeout: 20_000 }, () => {
  let root: string;
  // A day before the last good run counts as looked at then, so a new page of the daily record has to be one of today.
  const today = () => new Date().toISOString().slice(0, 10);
  const act = (script: string) => writeFileSync(join(bin, "act"), script);
  const info = () => new ForestAgent(db).info()!;
  const filing = (more: Partial<PipelineStep> = {}) => step("forest_filing", { pass: { modelId: "claude", yes: yesTo(info(), "filing", "claude") }, ...more });
  beforeEach(async () => {
    root = join(realpathSync(dir), "forest");
    for (const [name, fixture] of [["forest", "forest.cjs"], ["claude", "model.cjs"], ["codex", "model.cjs"]] as const) {
      writeFileSync(join(bin, name), `#!${process.execPath}\n` + readFileSync(join(import.meta.dirname, "../../fixtures", fixture), "utf8")); runnable(join(bin, name));
    }
    symlinkSync(python, join(bin, "python3"));
    for (const folder of [".forest/setup", "03 mtm", "04 stm", "05 daily"]) mkdirSync(join(root, folder), { recursive: true });
    writeFileSync(join(root, "forest.toml"), ""); writeFileSync(join(root, "04 stm/kiln.md"), "Blue.\n"); writeFileSync(join(root, ".forest/setup/solum.json"), JSON.stringify({ name: "Solum", answers: {} }));
    const agent = new ForestAgent(db), answers = { root, name: "Solum", main: true, conversations: "none", keeper: "nobody" } as const;
    await agent.apply(answers, (await agent.preview(answers)).digest); await agent.keep((await agent.previewKeeper()).digest);
  });

  it("is off until the user has said yes to exactly it, and is refused without that", () => {
    expect(view().steps.some(({ pass }) => pass)).toBe(false);
    const { pass } = filing(), other = yesTo(info(), "daily", "claude");
    for (const wrong of [undefined, { modelId: "claude" }, { modelId: "claude", yes: "yes" }]) expect(() => save([filing({ pass: wrong as never })])).toThrow("Say yes to what a pass does");
    for (const modelId of ["ollama/llama", "grok", "auto", "solum-local"]) expect(() => save([filing({ pass: { ...pass!, modelId } })])).toThrow("cannot run the model");
    for (const wrong of [{ ...pass!, yes: other }, { ...pass!, modelId: "codex" }]) expect(() => save([filing({ pass: wrong })])).toThrow("Stale yes");
    expect(() => save([filing(), step("forest_daily", { pass: { modelId: "claude", yes: other } })])).toThrow("changes nothing after");
    const { steps } = save([step("forest_daily", { pass: { modelId: "claude", yes: other } }), filing()]);
    expect(steps.map((item) => [item.id, item.pass])).toEqual([["forest_daily", { modelId: "claude", yes: other }], ["forest_filing", pass]]);
    // After another setup it can still be moved and switched off. It does nothing until there is a new yes.
    new ForestAgent(db).leave();
    expect(save([{ ...steps[1]!, enabled: false }, steps[0]!]).steps.map(({ enabled }) => enabled)).toEqual([false, true]);
  });

  it("shows with the run what became of each page, and the reason when nothing did", async () => {
    act('await write("04 stm/kiln.md", "Red.\\n"); end("Filed.");');
    save([filing()]);
    const done = await run();
    expect(done).toMatchObject({ status: "ok", summary: "Added 1 pages, changed 1 and took out 0.", metrics: { pagesAdded: 1, pagesChanged: 1, pagesRemoved: 0 } });
    expect(engine.runDetail(NIGHTLY, done.id)!.steps[0]).toMatchObject({ state: "ok", modelId: "claude", log: "Filed.", pages: [{ path: "03 mtm/board.md" }, { path: "04 stm/kiln.md", change: "changed", diff: "@ 1\n-Blue.\n+Red." }] });
    expect(view().last.forest_filing).not.toHaveProperty("pages");

    act('await write("04 stm/kiln.md", "BROKEN"); end("Filed.");'); writeFileSync(join(root, `05 daily/${today()}.md`), "x\n");
    const failed = await run();
    expect(failed).toMatchObject({ status: "error", summary: expect.stringContaining("made something in the forest worse") });
    expect(engine.runDetail(NIGHTLY, failed.id)!.steps[0]).toMatchObject({ state: "error", problem: { params: { count: 1 } }, log: expect.stringContaining("wikilink_not_up  04 stm/kiln.md") });
    expect(readFileSync(join(root, "04 stm/kiln.md"), "utf8")).toBe("Red.\n");
  });

  it("keeps saying what its finished parts have brought when a later one is stopped or cut off", async () => {
    // Eight days, so that there is a second part. The model hangs in it.
    const days = Array.from({ length: 8 }, (_, index) => `2027-01-0${index + 1}`);
    for (const day of days) writeFileSync(join(root, `05 daily/${day}.md`), `${day}\n`);
    act('if (fs.existsSync(dir + "/began")) { fs.writeFileSync(dir + "/again", ""); setInterval(() => {}, 1000); await new Promise(() => {}); } fs.writeFileSync(dir + "/began", ""); await write("04 stm/kiln.md", "Red.\\n"); end("Filed.");');
    save([filing()]);
    const running = run();
    await vi.waitFor(() => expect(existsSync(join(bin, "again"))).toBe(true), { timeout: 15_000 });
    engine.stopRun(NIGHTLY);
    const stopped = await running, first = { summary: "Added 1 pages, changed 1 and took out 0.\n7 of 8 days are done. It goes on the next time.", metrics: { pagesAdded: 1, pagesChanged: 1, pagesRemoved: 0, daysLeft: 1 } };
    expect(stopped.status).toBe("stopped");
    expect(engine.runDetail(NIGHTLY, stopped.id)!.steps[0]).toMatchObject({ state: "stopped", ...first, log: "Filed.", pages: [{ path: "03 mtm/board.md" }, { path: "04 stm/kiln.md" }] });
    // The last day alone is left. That part is cut off in the middle, and goes back by itself.
    act('await write("04 stm/kiln.md", "Green.\\n"); end("Filed.");');
    const real = join(root, "04 stm/kiln.md"), copy = join(dir, "copy"), undo = new ForestUndo(workspace);
    cpSync(root, copy, { recursive: true }); writeFileSync(join(copy, "04 stm/kiln.md"), "Green.\n");
    const changes = changesBetween(await snapshot(root), await snapshot(copy)), spy = vi.spyOn(undo as unknown as { end(): void }, "end").mockImplementation(() => {});
    undo.put(root, copy, changes, { runId: stopped.id, position: 0, before: first }, () => {});
    spy.mockRestore();
    expect(readFileSync(real, "utf8")).toBe("Green.\n");
    await new ForestPasses(db).recover();
    expect(readFileSync(real, "utf8")).toBe("Red.\n");
    expect(engine.runDetail(NIGHTLY, stopped.id)!.steps[0]).toMatchObject({ state: "interrupted", metrics: first.metrics, summary: `Earlier parts of this pass stayed.\n${first.summary}\nSolum was stopped while it put the pages into the forest. All of them are as they were before.` });
    expect((await run()).summary).toBe("Added 0 pages, changed 1 and took out 0.");
  });

  it("is told as cut off when Solum ends while the pages are put in place, and stopped by the user as no failure", async () => {
    act('await write("04 stm/kiln.md", "Red.\\n"); end("Filed.");');
    save([filing()]);
    const end = vi.spyOn(Pipelines.prototype, "end").mockImplementationOnce(function (this: Pipelines, ...args) {
      end.mockRestore();
      this.end(...args);
      // As it looks right after a crash at this place: the pages and the step are there, and so is what takes them back.
      cpSync(join(workspace, "forest/undo"), join(dir, "saved"), { recursive: true });
    });
    const done = await run();
    expect(readFileSync(join(root, "04 stm/kiln.md"), "utf8")).toBe("Red.\n");
    cpSync(join(dir, "saved"), join(workspace, "forest/undo"), { recursive: true });
    expect(await new ForestPasses(db).recover()).toMatchObject({ left: [], kept: [] });
    expect(readFileSync(join(root, "04 stm/kiln.md"), "utf8")).toBe("Blue.\n");
    expect(engine.runDetail(NIGHTLY, done.id)!.steps[0]).toMatchObject({ state: "interrupted", summary: "Solum was stopped while it put the pages into the forest. All of them are as they were before." });
    expect(engine.runDetail(NIGHTLY, done.id)!.steps[0]).not.toHaveProperty("pages");

    // The same, and somebody has gone on with one of the pages before Solum was there again.
    cpSync(join(dir, "saved"), join(workspace, "forest/undo"), { recursive: true }); writeFileSync(join(root, "04 stm/kiln.md"), "Red, and mine.\n");
    const [aside] = readdirSync(join(root, ".forest")).filter((name) => name.startsWith("solum-aside")), { id } = JSON.parse(readFileSync(join(workspace, "forest/undo/journal.json"), "utf8"));
    expect(aside).toBeUndefined();
    mkdirSync(join(root, ".forest", "solum-aside-" + id)); writeFileSync(join(root, ".forest", "solum-aside-" + id, "1"), "Blue.\n");
    const passes = new ForestPasses(db), { left, kept } = (await passes.recover())!;
    expect([left, kept.map(({ file }) => readFileSync(file, "utf8")), readFileSync(join(root, "04 stm/kiln.md"), "utf8")]).toEqual([["04 stm/kiln.md"], ["Blue.\n"], "Red, and mine.\n"]);
    expect(engine.runDetail(NIGHTLY, done.id)!.steps[0]).toMatchObject({ state: "interrupted", summary: expect.stringContaining("Somebody else has changed some of them since: 1. Those stayed"), log: `04 stm/kiln.md\n04 stm/kiln.md: ${kept[0]!.file}` });

    act('fs.writeFileSync(dir + "/began", ""); setInterval(() => {}, 1000);'); writeFileSync(join(root, `05 daily/${today()}.md`), "x\n");
    const running = run();
    await vi.waitFor(() => expect(existsSync(join(bin, "began"))).toBe(true), { timeout: 10_000 });
    engine.stopRun(NIGHTLY);
    expect(await running).toMatchObject({ status: "stopped" });
  });

  it("is off after a restore, and has nothing of the forest to go to", async () => {
    const folder = join(dir, "backups");
    mkdirSync(folder); updateSettings(db, { advanced: { backupDir: folder } }); save([filing(), step("old_trash")]);
    const { name } = await createBackup(db, folder);
    await prepareRestore(db, folder, name);
    db.close();
    expect(await applyRestore(workspace)).toMatchObject({ done: true, stepsOff: ["File the daily record of the forest"] });
    await open();
    expect(view().steps.map(({ enabled }) => enabled)).toEqual([false, true]);
    save([{ ...view().steps[0]!, enabled: true }]);
    expect(states((await run()).id)).toEqual([["forest_filing", "skipped"]]);
  });
});

describe("a restore", () => {
  it("switches on no step that this workspace did not have on in the same way, and rings no bell for a run in the middle of the backup", async () => {
    const folder = join(dir, "backups");
    mkdirSync(folder);
    const { steps } = save([step("collect_notes"), step("propose_highlights"), step("old_captures"), step("retrieval_eval", { enabled: false }), mine({ name: "Same" }), mine({ name: "Changed" }), mine({ name: "Gone" })]);
    updateSettings(db, { advanced: { backupDir: folder } });
    new Pipelines(db).begin(NIGHTLY, "2030-01-01T02:00:00.000Z");
    const { name } = await createBackup(db, folder);
    db.sqlite.exec("DELETE FROM scheduler_open_runs");
    save([...steps.slice(0, 2), { ...steps[2]!, enabled: false }, steps[4], { ...steps[5]!, prompt: { ...steps[5]!.prompt!, modelId: "codex" } }]);
    await prepareRestore(db, folder, name);
    db.close();
    expect(await applyRestore(workspace)).toMatchObject({ done: true, stepsOff: ["Remove old captures", "Changed", "Gone"] });
    await open();
    const after: PipelineView = view();
    expect(after.steps.map(({ kind, enabled, prompt }) => [prompt?.name ?? kind, enabled])).toEqual([
      ["collect_notes", true], ["propose_highlights", true], ["old_captures", false], ["retrieval_eval", false], ["Same", true], ["Changed", false], ["Gone", false]]);
    expect(await engine.listRuns()).toMatchObject([{ status: "stopped", summary: expect.stringContaining("when the backup was made") }]);
    expect((await new Notices(db, hub).list()).notices).toEqual([]);
    expect(readdirSync(folder)).toHaveLength(1);
  });

  /** Backs up, changes the workspace, restores, and says which steps are off by that. `wide`: if the settings of the backup came back as they were. */
  async function restoreAfter(change: () => void): Promise<{ off: string[]; wide: string[] }> {
    const folder = join(dir, "backups");
    mkdirSync(folder, { recursive: true });
    const { name } = await createBackup(db, folder);
    change();
    const copy = new DatabaseSync(join(folder, name, "solum.db"), { readOnly: true }), wide = restoredPipelines(copy, pipelinesIn(db.sqlite)).off;
    copy.close();
    await prepareRestore(db, folder, name);
    db.close();
    const done = await applyRestore(workspace);
    await open();
    expect(done).toMatchObject({ done: true });
    return { off: done!.stepsOff ?? [], wide };
  }
  const models = (patch: object) => { updateSettings(db, { models: patch }); };
  const raw = (key: string, value: string) => db.sqlite.prepare("INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES (?, ?, '')").run(key, value);
  const auto = () => mine({ modelId: "auto" });
  const allows = { providerPriority: ["claude", "solum-local"], taskOverrides: { chat: "", coding: "", analysis: "", quick_lookup: "", local_private: "" } };

  it.each<[string, { then?: object; steps?: () => unknown[]; change?: () => void; stays: boolean; /** The settings of now stay too, so the step can stay on. It asks Claude as often as it would have here. */ asks?: number }]>([
    ["nothing changed", { stays: true }],
    ["the list only has another order now", { then: { providerPriority: ["claude", "grok"] }, change: () => models({ providerPriority: ["grok", "claude"] }), stays: true }],
    ["the list has more now", { change: () => models({ providerPriority: ["claude", "codex"] }), stays: true }],
    ["Claude was switched off", { change: () => models({ providersOff: ["claude"] }), stays: false, asks: 0 }],
    ["Claude was the choice for short questions", { then: { providersOff: ["claude"], taskOverrides: { quick_lookup: "claude" } }, change: () => models({ taskOverrides: { quick_lookup: "" } }), stays: false, asks: 0 }],
    ["Claude was the choice for another kind of message", { then: { taskOverrides: { coding: "claude" } }, change: () => models({ taskOverrides: { coding: "" } }), stays: true }],
    ["the prompt was to stay on this computer since", { change: () => save(view().steps.map((item) => ({ ...item, prompt: { ...item.prompt!, onDevice: true } }))), stays: false }],
    ["the step was switched off since", { change: () => save(view().steps.map((item) => ({ ...item, enabled: false }))), stays: false }],
    ["the budget was made smaller", { then: { monthlyBudgetUsd: 20 }, change: () => models({ monthlyBudgetUsd: 5 }), stays: false, asks: 1 }],
    ["a budget was set", { change: () => models({ monthlyBudgetUsd: 5 }), stays: false, asks: 1 }],
    ["the budget was made bigger", { then: { monthlyBudgetUsd: 5 }, change: () => models({ monthlyBudgetUsd: 20 }), stays: true }],
    ["Claude got a limit", { change: () => models({ tokenLimits: { claude: 1 } }), stays: false, asks: 1 }],
    ["the choice of a role is another one", { then: { roles: { summary: { order: ["codex"] }, quick_lookup: { order: [] } } }, change: () => models({ roles: { quick_lookup: { order: ["codex"] } } }), stays: false, asks: 0 }],
    ["Claude got a limit for a day", { change: () => models({ dailyTokenLimits: { claude: 1 } }), stays: false, asks: 1 }],
    ["all of them got a limit for a day", { change: () => models({ tokenCapDay: 1 }), stays: false, asks: 1 }], ["all of them got a limit for a month", { change: () => models({ tokenCapMonth: 1 }), stays: false, asks: 1 }],
    ["the limit of all of them is only there in the backup", { then: { tokenCapDay: 1000 }, change: () => models({ tokenCapDay: 0 }), stays: true }],
    ["more of Claude is kept", { change: () => models({ reserves: { claude: 50 } }), stays: false, asks: 1 }], ["less of Claude is kept", { change: () => models({ reserves: { claude: 0 } }), stays: true }],
    ["a stronger model has no name any more", { then: { tierModels: { claude: { top: "opus" } } }, change: () => models({ tierModels: { claude: { top: "" } } }), stays: false, asks: 1 }],
    ["nothing strong is allowed any more", { change: () => models({ roles: { writing: { max: "standard" } } }), stays: false, asks: 1 }],
    ["Quota takes turns now", { steps: () => [mine({ modelId: "quota" })], change: () => models({ quotaTurns: true }), stays: true }],
    ["Quota lost Claude", { steps: () => [mine({ modelId: "quota" })], change: () => models({ providersOff: ["claude"] }), stays: false, asks: 0 }],
    ["the roles of now cannot be read", { change: () => raw("models.roles", "7"), stays: false }], ["the reserves of now cannot be read", { change: () => raw("models.reserves", "7"), stays: false }],
    ["another model got a limit", { change: () => models({ tokenLimits: { codex: 1 } }), stays: true }],
    ["going on after a limit was switched off", { change: () => models({ autoFallbackOnRateLimit: false }), stays: false, asks: 1 }],
    ["going on after a limit is only on now", { then: { autoFallbackOnRateLimit: false }, change: () => models({ autoFallbackOnRateLimit: true }), stays: true }],
    ["whether to go on after a limit cannot be read", { change: () => raw("models.autoFallbackOnRateLimit", "1"), stays: false }],
    ["the list of now cannot be read", { change: () => raw("models.providerPriority", '"claude"'), stays: false }],
    ["the choices of now are no JSON", { change: () => raw("models.taskOverrides", "{"), stays: false }],
    ["the budget of now cannot be read", { change: () => raw("models.monthlyBudgetUsd", "-1"), stays: false }],
    ["the steps of now cannot be read", { change: () => db.sqlite.exec("UPDATE scheduler_pipelines SET steps = '{'"), stays: false }],
    ["a model picked by name was switched off for the choice of Solum", { steps: () => [mine()], change: () => models({ providersOff: ["claude"] }), stays: true }],
    ["another model was picked by name since", { steps: () => [mine()], change: () => save(view().steps.map((item) => ({ ...item, prompt: { ...item.prompt!, modelId: "codex" } }))), stays: false }],
    ["a budget was set for a model picked by name", { steps: () => [mine()], change: () => models({ monthlyBudgetUsd: 5 }), stays: false, asks: 1 }],
  ])("asks Claude only as far as this workspace allowed just before: %s", async (_, { then, steps = () => [auto()], change = () => {}, stays, asks }) => {
    installClaude();
    models({ ...allows, ...then });
    save(steps());
    const on = stays || asks !== undefined, off = (is: boolean) => is ? [] : ["Morning words"];
    expect(await restoreAfter(change)).toEqual({ wide: off(stays), off: off(on) });
    expect(view().steps).toMatchObject([{ enabled: on, prompt: { prompt: "Write me one kind sentence." } }]);
    const ran = await run();
    expect(asked()).toHaveLength(asks ?? Number(stays));
    expect(states(ran.id)).toEqual([["prompt", asks === 0 ? "error" : on ? "ok" : "off"]]);
    // As it was here before the restore, too.
    if (asks === 0) expect(ran.summary).toMatch(/^Morning words: No program /);
    // A new yes is all that it needs.
    if (on) return;
    models({ monthlyBudgetUsd: 0, tokenLimits: { claude: 0 }, dailyTokenLimits: { claude: 0 }, tokenCapDay: 0, tokenCapMonth: 0, roles: { quick_lookup: { order: [] }, writing: { order: [] } }, providerPriority: ["claude"], providersOff: [] });
    save(view().steps.map((item) => ({ ...item, enabled: true })));
    await run();
    expect(asked()).toHaveLength(1);
  });

  it("counts a setting of the backup that cannot be read as more, because its default leaves every program on", async () => {
    installClaude(); models(allows); save([auto()]);
    raw("models.providerPriority", "[1]");
    expect(await restoreAfter(() => models({ providerPriority: ["claude", "codex", "grok", "agy", "cursor-agent", "ollama"] }))).toEqual({ wide: ["Morning words"], off: [] });
    expect(getSettings(db).models.providerPriority).toEqual([]);
    await run();
    expect(asked()).toEqual([]);
  });

  it("keeps a prompt for this computer on when only models elsewhere came back", async () => {
    models({ providerPriority: ["claude", "ollama/small"] }); save([mine({ modelId: "auto", onDevice: true }), mine({ name: "Anywhere", modelId: "auto" })]);
    expect(await restoreAfter(() => models({ providerPriority: ["ollama"] }))).toEqual({ wide: ["Anywhere"], off: [] });
    models({ providerPriority: ["claude", "ollama/small"] });
    expect(await restoreAfter(() => models({ providerPriority: ["claude"] }))).toEqual({ wide: ["Anywhere"], off: [] });
    expect(await restoreAfter(() => models({ providersOff: ["ollama"] }))).toEqual({ wide: ["Morning words", "Anywhere"], off: [] });
  });

  it("removes nothing that this workspace keeps, and keeps as many backups as now", async () => {
    const old = () => db.createRecord({ id: "old", type: "capture", title: "old", provenance: "ocr", startAt: "2001-01-01T00:00:00Z" });
    const days = (dataRetentionDays: number, soundRetentionDays: number, trashRetentionDays: number, backupsKept = 7) => updateSettings(db, { advanced: { dataRetentionDays, soundRetentionDays, trashRetentionDays, backupsKept } });
    old(); days(30, 30, 30, 1);
    expect(await restoreAfter(() => days(0, 30, 90, 50))).toEqual({ wide: ["Remove old captures", "Empty the old trash"], off: [] });
    expect(getSettings(db).advanced).toMatchObject({ dataRetentionDays: 0, trashRetentionDays: 90, backupsKept: 50 });
    await run();
    expect(db.getRecord("old")).not.toBeNull();
    // A shorter time of now is no reason.
    engine.resetPipeline(NIGHTLY, view().version);
    expect(await restoreAfter(() => days(10, 10, 10))).toEqual({ wide: [], off: [] });
    expect(view().isDefault).toBe(true);
  });

  it("counts a storage cap that only the backup has, or a smaller one, as reaching further than here, and keeps the larger cap of now", async () => {
    const cap = (captureStorageLimitGB: number) => updateSettings(db, { advanced: { captureStorageLimitGB } });
    const oldCapturesOn = () => view().steps.find(({ kind }) => kind === "old_captures")?.enabled;
    // A cap that only the backup has: a restore does not bring it in, so old captures stays on with no cap here.
    cap(10);
    expect(await restoreAfter(() => cap(0))).toEqual({ wide: ["Remove old captures"], off: [] });
    expect(getSettings(db).advanced.captureStorageLimitGB).toBe(0);
    expect(oldCapturesOn()).toBe(true);
    // A larger cap in the backup than here deletes no more: it comes back and the step stays on.
    cap(50);
    expect(await restoreAfter(() => cap(10))).toEqual({ wide: [], off: [] });
    expect(getSettings(db).advanced.captureStorageLimitGB).toBe(50);
    // A smaller cap in the backup than here reaches further: it is not brought back, and the larger cap of now stays.
    cap(10);
    expect(await restoreAfter(() => cap(50))).toEqual({ wide: ["Remove old captures"], off: [] });
    expect(getSettings(db).advanced.captureStorageLimitGB).toBe(50);
    expect(oldCapturesOn()).toBe(true);
  });

  it("goes by each step alone, and takes no change that was made for the steps from before", async () => {
    installClaude(); models(allows);
    const { steps: [kept] } = save([auto()]);
    // Nothing but a backup that somebody has changed has one step twice, or one under the id of another.
    const odd = [kept, kept, { ...kept!, id: "old_trash", kind: "backup", prompt: undefined }, { id: "toString", kind: "toString", enabled: true, onFailure: "stop" }];
    db.sqlite.prepare("UPDATE scheduler_pipelines SET steps = ?").run(JSON.stringify(odd));
    let seen = 0;
    const { off } = await restoreAfter(() => {
      db.sqlite.prepare("UPDATE scheduler_pipelines SET steps = ?").run(JSON.stringify([kept, step("old_trash", { id: "old_trash" })]));
      while (view().version < 9) save(view().steps);
      seen = view().version;
    });
    expect(off).toEqual(["Morning words", "Workspace Backup", "toString"]);
    expect(db.sqlite.prepare("SELECT steps FROM scheduler_pipelines").get()!.steps).toMatch(/^\[\{[^[]*"enabled":true.*"enabled":false.*"enabled":false.*"enabled":false/);
    expect(view().version).toBeGreaterThan(seen);
    expect(() => save([auto()], seen)).toThrow(/^Stale/);
  });

  it("starts with steps of a backup that cannot be read, runs none of them, and waits for a run in progress", async () => {
    installClaude(); models(allows); save([auto()]);
    const folder = join(dir, "backups");
    mkdirSync(folder);
    const { name } = await createBackup(db, folder);
    models({ providerPriority: ["claude"] }); writeFileSync(join(bin, "hold"), "");
    const running = run();
    await vi.waitFor(() => expect(asked()).toHaveLength(1), { timeout: 20_000 });
    await prepareRestore(db, folder, name);
    expect(await applyRestore(workspace)).toMatchObject({ done: false, problem: expect.stringContaining("Another program is using this workspace") });
    rmSync(join(bin, "hold"));
    expect((await running).status).toBe("ok");
    db.sqlite.exec("UPDATE scheduler_pipelines SET steps = '[null]'");
    expect(await restoreAfter(() => {})).toEqual({ wide: [], off: [] });
    await expect(run()).rejects.toThrow();
    expect(asked()).toHaveLength(1);
  });

  // A saved answer eval case is asked again by itself on each Answer Eval, with the model that it stores. A choice in a backup is no new yes to send it.
  const insertCase = (id: string, runWith = "claude", question = "When does the heron fly?") => db.sqlite.prepare(
    "INSERT INTO answer_eval_cases (id, created_at, updated_at, question, cited, model, task, rules, expectation, source, run_with, on_device) VALUES (?, '2030-01-01T00:00:00.000Z', '2030-01-01T00:00:00.000Z', ?, ?, 'claude', NULL, NULL, ?, ?, ?, 0)")
    .run(id, question, JSON.stringify({ recordIds: [], pageIds: [] }), JSON.stringify({ kind: "says-it-does-not-know" }), JSON.stringify({ feedbackId: "f", conversationId: "c", turnId: "t", rating: "down" }), runWith);
  const runnerOfCase = (id: string) => (db.sqlite.prepare("SELECT run_with FROM answer_eval_cases WHERE id = ?").get(id) as { run_with: string } | undefined)?.run_with;

  it("asks no model elsewhere for a saved case that this workspace deleted or set back to Solum Local, though Answer Eval stayed on", async () => {
    const folder = join(dir, "backups");
    mkdirSync(folder, { recursive: true });
    installClaude("The heron flies on Friday.");
    new AnswerEvalCases(db);
    save([step("answer_eval")]);
    insertCase("deleted"); insertCase("set-back");
    db.sqlite.prepare("INSERT INTO answer_eval_results (case_id, at, outcome, model, answer) VALUES ('set-back', '2030-01-01T00:00:00.000Z', 'pass', 'claude', 'It does not know.')").run();
    const { name } = await createBackup(db, folder);
    // Since the backup the owner deleted one case and set the other back to Solum Local, and left Answer Eval on.
    db.sqlite.prepare("DELETE FROM answer_eval_cases WHERE id = 'deleted'").run();
    db.sqlite.prepare("UPDATE answer_eval_cases SET run_with = 'solum-local' WHERE id = 'set-back'").run();
    await prepareRestore(db, folder, name);
    db.close();
    expect(await applyRestore(workspace)).toMatchObject({ done: true, casesHere: ["deleted", "set-back"] });
    await open();
    expect([runnerOfCase("deleted"), runnerOfCase("set-back"), view().steps.map(({ kind, enabled }) => [kind, enabled])])
      .toEqual(["solum-local", "solum-local", [["answer_eval", true]]]);
    // A result is only a record, and comes back as it was.
    expect(db.sqlite.prepare("SELECT case_id, outcome, model FROM answer_eval_results").all()).toEqual([{ case_id: "set-back", outcome: "pass", model: "claude" }]);
    const ran = await run();
    expect(ran).toMatchObject({ status: "ok", metrics: { savedCases: 2 } });
    expect(asked()).toEqual([]);
  });

  it("keeps the model of a saved case that this workspace had chosen the same way, and asks it", async () => {
    const folder = join(dir, "backups");
    mkdirSync(folder, { recursive: true });
    installClaude("The heron flies on Friday.");
    new AnswerEvalCases(db);
    save([step("answer_eval")]);
    insertCase("kept");
    const { name } = await createBackup(db, folder);
    await prepareRestore(db, folder, name);
    db.close();
    const done = await applyRestore(workspace);
    expect(done).toMatchObject({ done: true });
    expect(done!.casesHere).toBeUndefined();
    await open();
    expect(runnerOfCase("kept")).toBe("claude");
    const ran = await run();
    expect(ran).toMatchObject({ status: "ok", metrics: { savedCases: 1 } });
    expect(asked()).toHaveLength(1);
  });

  it("sends no question of the backup that this workspace has with other words, another right answer or another model by now", async () => {
    installClaude("The heron flies on Friday.");
    const cases = () => new AnswerEvalCases(db);
    cases();
    save([step("answer_eval")]);
    insertCase("kept", "claude", "Who feeds the heron?"); insertCase("and-back", "claude", "Where does the heron sleep?");
    insertCase("reworded", "claude", "What did the doctor say about the heron?"); insertCase("other-answer"); insertCase("other-model"); insertCase("local", "solum-local");
    const folder = join(dir, "backups");
    mkdirSync(folder, { recursive: true });
    const { name } = await createBackup(db, folder);
    // The owner took the private words out, and Claude was picked for what is there now.
    cases().update("reworded", { question: "What did the vet say?", runWith: "claude" });
    cases().update("other-answer", { expectation: { kind: "expected-answer", text: "On Friday" } });
    cases().update("other-model", { runWith: "codex" });
    cases().update("local", { question: "Is it cold?", runWith: "claude" });
    cases().update("and-back", { question: "Where?" }); cases().update("and-back", { question: "Where does the heron sleep?" });
    await prepareRestore(db, folder, name);
    db.close();
    const done = (await applyRestore(workspace))!;
    await open();
    expect(done.casesHere!.sort()).toEqual(["other-answer", "other-model", "reworded"]);
    expect(Object.fromEntries(cases().list().map(({ id, runWith }) => [id, runWith]))).toEqual({
      kept: "claude", "and-back": "claude", reworded: "solum-local", "other-answer": "solum-local", "other-model": "solum-local", local: "solum-local" });
    expect(cases().get("reworded")!.question).toBe("What did the doctor say about the heron?");
    expect(await run()).toMatchObject({ status: "ok", metrics: { savedCases: 6 } });
    expect(asked()).toHaveLength(2);
    expect(JSON.stringify(asked())).not.toContain("doctor");
    // A new yes for these words is all that it needs.
    cases().update("reworded", { runWith: "claude" });
    await run();
    expect(asked()).toHaveLength(5);
    expect(asked().filter(({ input }) => input.includes("doctor"))).toHaveLength(1);
  });

  it("runs a restored case on Solum Local when no state of before says what this workspace allows, also once Answer Eval is on again", async () => {
    const folder = join(dir, "backups");
    mkdirSync(folder, { recursive: true });
    installClaude("The heron flies on Friday.");
    new AnswerEvalCases(db);
    save([step("answer_eval")]);
    insertCase("from-backup");
    const { name } = await createBackup(db, folder);
    await prepareRestore(db, folder, name);
    db.close();
    // The database of before cannot say what it allowed.
    writeFileSync(join(workspace, "solum.db"), Buffer.alloc(8192, 7));
    expect(await applyRestore(workspace)).toMatchObject({ done: true, consentReset: true, casesHere: ["from-backup"] });
    await open();
    expect(runnerOfCase("from-backup")).toBe("solum-local");
    // The job and its step came back off with no state of before; turned on again they still send nothing elsewhere.
    expect(view().steps).toMatchObject([{ kind: "answer_eval", enabled: false }]);
    db.sqlite.prepare("UPDATE scheduler_jobs SET enabled = 1 WHERE type = 'nightly_maintenance'").run();
    save(view().steps.map((item) => ({ ...item, enabled: true })));
    const ran = await run();
    expect(ran).toMatchObject({ status: "ok", metrics: { savedCases: 1 } });
    expect(asked()).toEqual([]);
  });
});
