import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runnable } from "../../../../scripts/testing/stand-in.mjs";
import { OneDb } from "../db/oneDb.js";
import { beginIncognito } from "../incognito/session.js";
import { MemoryHub } from "../memory/memoryHub.js";
import { updateSettings } from "../settings/settings.js";
import { planSteps, programsAtOnce, taskPlaces, waitsFor, type PlannedStep } from "./lanes.js";
import { SchedulerEngine } from "./scheduler.js";
import { STEPS, type PipelineStep, type StepCall, type StepKind, type StepResult } from "./steps.js";

const NIGHTLY = "nightly_maintenance", GIB = 1024 ** 3, MINUTE = 60_000, TWO = Date.parse("2030-01-02T02:00:00.000Z");
let dir: string, bin: string, db: OneDb, hub: MemoryHub, engine: SchedulerEngine;

async function open() {
  db = new OneDb({ workspaceDir: join(dir, "workspace") });
  hub = new MemoryHub(join(dir, "workspace"));
  engine = new SchedulerEngine(db);
  await engine.init(); await hub.init();
}
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "solum-lanes-")); bin = join(dir, "bin"); mkdirSync(bin);
  vi.stubEnv("PATH", bin); vi.stubEnv("OLLAMA_HOST", "127.0.0.1:1");
  await open();
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllEnvs(); db.close(); rmSync(dir, { recursive: true, force: true, maxRetries: 10 }); });

const step = (kind: StepKind, more: Partial<PipelineStep> = {}): PipelineStep => ({ id: kind, kind, enabled: true, onFailure: "stop", ...more });
const words = (name: string, modelId = "claude", onDevice = false) => step("prompt", { id: name, prompt: { name, prompt: `Say ${name}.`, modelId, onDevice } });
/** As stored, so that a step has the id that the test gives it. */
const store = (steps: PipelineStep[]) => db.sqlite.prepare("UPDATE scheduler_pipelines SET steps = ?").run(JSON.stringify(steps));
const run = () => engine.runJobNow(NIGHTLY, hub);
const now = () => engine.pipeline(NIGHTLY)!.running!.steps;
const states = (steps: { stepId: string; state: string }[]) => Object.fromEntries(steps.map(({ stepId, state }) => [stepId, state]));
const stepsOf = ({ id }: { id: string }) => engine.runDetail(NIGHTLY, id)!.steps;
const fine: StepResult = { summary: "Done.", metrics: {} };
const answer = (kind: StepKind, work: (call: StepCall) => Promise<StepResult | null>) => vi.spyOn(STEPS[kind], "run").mockImplementation(work);
/** A step that is at work until the test lets it go. */
function hold(kind: StepKind) {
  let go!: (result?: StepResult) => void, fail!: (error: Error) => void;
  const work = new Promise<StepResult>((yes, no) => { go = (result = fine) => yes(result); fail = no; });
  const calls = answer(kind, () => work);
  return { go, fail, calls };
}
const planned = (steps: PipelineStep[], state: (index: number) => PlannedStep["state"] = () => "waiting"): PlannedStep[] => { const waits = waitsFor(steps); return steps.map((item, index) => ({ step: item, state: state(index), waitsFor: waits[index]! })); };

describe("which step waits for which", () => {
  const waits = (...kinds: StepKind[]) => waitsFor(kinds.map((kind) => step(kind)));
  it("goes by what they work on, and not by their order alone", () => {
    expect(waits("old_captures", "old_pictures", "old_sound", "old_trash", "collect_notes", "leave_out_repeats", "propose_highlights")).toEqual([[], [0], [], [0, 1, 2], [], [4], [4, 5]]);
    // Filing works with the days that the daily record has written, and all three write the same pages.
    expect(waits("forest_check", "forest_daily", "forest_filing", "forest_upkeep", "retrieval_eval")).toEqual([[], [0], [0, 1], [0, 1, 2], []]);
    expect(waitsFor(["forest_daily", "retrieval_eval"].map((kind) => step(kind as StepKind)), true)).toEqual([[], [0]]);
  });
  it("keeps the order around a backup for what it is made of, and for nothing else", () => {
    expect(waits("propose_highlights", "backup", "old_captures", "retrieval_eval")).toEqual([[], [0], [1], []]);
    expect(waitsFor([step("old_captures", { enabled: false }), step("backup")])).toEqual([[], []]);
  });
});

describe("how many models are at work at one time", () => {
  it("goes by the memory of the computer, also for a Task beside the night, and leaves one place to each", () => {
    expect([7, 8, 16, 64].map((gib) => programsAtOnce(gib * GIB))).toEqual([2, 2, 4, 4]);
    const many = planned(Array.from({ length: 12 }, (_, index) => words(`p${index}`)));
    expect(planSteps(db, many, { programs: 2 }).ready).toEqual([0, 1]);
    expect(planSteps(db, many, { programs: 4 }).ready).toEqual([0, 1]);
    expect(planSteps(db, many, { programs: 2 }).waits.get(5)).toEqual({ why: "room", most: 2 });
    // One on this computer counts, because it needs the most memory.
    expect(planSteps(db, planned([words("a"), words("b"), words("c", "ollama/x"), words("d", "auto", true)]), { programs: 2 }).ready).toEqual([0, 2]);
    db.sqlite.exec(`CREATE TABLE task_admissions (id TEXT, plan TEXT); CREATE TABLE task_dispatch_workers (state TEXT, lease_until INTEGER, run_id TEXT DEFAULT 'r', worker_id TEXT); INSERT INTO task_dispatch_workers (state, lease_until) VALUES ('sending', 5000), ('sending', 5000), ('sending', 5000), ('sending', 10), ('succeeded', 5000)`);
    expect(planSteps(db, many, { programs: 4, now: 1000 }).ready).toEqual([0]);
    // Its lease is over, so nobody has these at work any more.
    expect(planSteps(db, many, { programs: 4, now: 6000 }).ready).toEqual([0, 1]);
  });
  it("lets a Task have what the night leaves", async () => {
    const [eval1] = [hold("retrieval_eval")];
    store([step("retrieval_eval"), step("old_sound")]);
    const running = run();
    await vi.waitFor(() => expect(eval1.calls).toHaveBeenCalled());
    const room = (most: number, programs: number) => taskPlaces(db, "", [], most, { programs }).concurrent;
    expect([room(4, 4), room(4, 2), room(2, 4), room(4, 1)]).toEqual([3, 1, 2, 1]);
    eval1.go(); await running;
    expect(room(4, 4)).toBe(4);
  });
});

describe("a night with one slow and one failing step", () => {
  const all = [step("retrieval_eval"), step("old_captures"), step("old_pictures"), step("old_sound"), step("collect_notes"), step("leave_out_repeats"), step("propose_highlights"), step("answer_eval")];

  it("ends the others on time, by the clock of the test, and says why the rest waits", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: TWO });
    const slow = hold("retrieval_eval");
    answer("old_captures", async () => { throw new Error("No such folder"); });
    const held = answer("old_pictures", async () => fine); answer("old_sound", async () => fine); answer("answer_eval", async () => fine);
    store(all);
    const running = run();
    await vi.waitFor(() => expect(states(now())).toMatchObject({ propose_highlights: "ok", answer_eval: "ok", old_sound: "ok" }));
    expect(states(now())).toEqual({ retrieval_eval: "running", old_captures: "error", old_pictures: "not_run", old_sound: "ok", collect_notes: "ok", leave_out_repeats: "ok", propose_highlights: "ok", answer_eval: "ok" });
    vi.setSystemTime(TWO + 40 * MINUTE);
    slow.go();
    const ran = await running;
    expect(ran.status).toBe("error");
    // The slow one took forty minutes by this clock, and all others were over within the first.
    const took = stepsOf(ran).filter(({ state }) => state !== "not_run").map(({ stepId, finishedAt }) => [stepId, Date.parse(finishedAt!) - TWO] as const);
    expect(took).toHaveLength(7);
    for (const [id, ms] of took) if (id === "retrieval_eval") expect(ms).toBeGreaterThanOrEqual(40 * MINUTE); else expect(ms, id).toBeLessThan(MINUTE);
    expect(held).not.toHaveBeenCalled();
    expect(ran.summary).toMatch(/^No such folder\n/);
  });

  it("goes on with what works at the same place when the step says so", async () => {
    answer("old_captures", async () => { throw new Error("No such folder"); });
    answer("old_pictures", async () => fine);
    store([step("old_captures", { onFailure: "continue" }), step("old_pictures")]);
    expect(states(stepsOf(await run()))).toEqual({ old_captures: "error", old_pictures: "ok" });
  });

  it("makes a backup also after a cleanup that failed, and deletes nothing below a backup that failed", async () => {
    answer("old_captures", async () => { throw new Error("No such folder"); });
    const deletes = answer("old_sound", async () => fine), copies = answer("backup", async () => fine);
    store([step("old_captures"), step("backup"), step("old_sound")]);
    expect(states(stepsOf(await run()))).toEqual({ old_captures: "error", backup: "ok", old_sound: "ok" });
    copies.mockRejectedValue(new Error("The disk is away")); deletes.mockClear();
    expect(states(stepsOf(await run()))).toEqual({ old_captures: "error", backup: "error", old_sound: "not_run" });
    expect(deletes).not.toHaveBeenCalled();
  });

  it("names what a step waits for, and for a place how many there are", async () => {
    const slow = hold("old_captures"), asks = [hold("retrieval_eval"), hold("answer_eval")];
    store([step("old_captures"), step("old_trash"), step("retrieval_eval"), step("answer_eval"), words("Morning")]);
    const running = run();
    await vi.waitFor(() => expect(states(now())).toMatchObject({ old_captures: "running", answer_eval: "running" }));
    expect(now().map(({ stepId, waits }) => [stepId, waits])).toEqual([["old_captures", undefined], ["old_trash", { why: "after", names: ["Remove old captures"] }], ["retrieval_eval", undefined], ["answer_eval", undefined], ["Morning", { why: "room", most: 2 }]]);
    engine.stopRun(NIGHTLY);
    slow.go(); for (const one of asks) one.go();
    expect(states(stepsOf(await running))).toEqual({ old_captures: "ok", old_trash: "not_run", retrieval_eval: "ok", answer_eval: "ok", Morning: "not_run" });
    expect(stepsOf((await engine.listRuns(1))[0]!).some(({ waits }) => waits)).toBe(false);
  });
});

describe("a night that is cut off", () => {
  it("tells of all that were at work, sends nothing again, and begins anew only at the next time", async () => {
    const slow = hold("retrieval_eval"), sound = hold("old_sound");
    store([step("retrieval_eval"), step("old_sound"), step("old_trash"), step("collect_notes")]);
    const lost = run().catch(() => undefined);
    await vi.waitFor(() => expect(states(now())).toMatchObject({ retrieval_eval: "running", old_sound: "running", collect_notes: "ok" }));
    const id = engine.pipeline(NIGHTLY)!.running!.id;
    // The program is gone, and with it the database and the lock of the job.
    db.close(); slow.go(); sound.go(); await lost;
    await open();
    expect(states(stepsOf({ id }))).toEqual({ retrieval_eval: "interrupted", old_sound: "interrupted", old_trash: "not_run", collect_notes: "ok" });
    expect([slow.calls.mock.calls.length, (await engine.listRuns()).length, engine.runningJobs()]).toEqual([1, 1, []]);
    await engine.init();
    expect(await engine.listRuns()).toHaveLength(1);
  });

  it("cannot be begun a second time while it goes on", async () => {
    const slow = hold("retrieval_eval");
    store([step("retrieval_eval"), step("old_sound")]);
    const running = run();
    await vi.waitFor(() => expect(slow.calls).toHaveBeenCalled());
    await expect(run()).rejects.toThrow("already running");
    slow.go(); await running;
    expect(slow.calls).toHaveBeenCalledTimes(1);
  });

  it("begins nothing more once Solum is incognito, also when another program has begun that", async () => {
    const slow = hold("old_captures"), next = answer("old_trash", async () => fine);
    store([step("old_captures"), step("old_trash"), step("old_sound", { onFailure: "continue" })]);
    const running = run();
    await vi.waitFor(() => expect(slow.calls).toHaveBeenCalled());
    const other = new OneDb({ workspaceDir: join(dir, "workspace") });
    try { beginIncognito(other, false); } finally { other.close(); }
    slow.go();
    const ran = await running;
    expect(ran).toMatchObject({ status: "stopped", summary: expect.stringMatching(/^Solum went incognito in the middle/) });
    expect(states(stepsOf(ran))).toMatchObject({ old_captures: "ok", old_trash: "not_run" });
    expect(next).not.toHaveBeenCalled();
  });
});

describe("work that is out of date", () => {
  const note = (text: string) => hub.importEntries([{ path: "05-daily/2030-01-02.md", layer: "daily", title: "x", content: text, updatedAt: "2030-01-02T00:00:00Z" }], "test");
  it("reads notes again that were changed since, once, and proposes what they say now", async () => {
    await note("- From before");
    store([step("collect_notes"), step("leave_out_repeats"), step("propose_highlights")]);
    const real = STEPS.leave_out_repeats.run;
    answer("leave_out_repeats", async (call) => { await note("- Written meanwhile\n- written  MEANWHILE"); return real(call); });
    const ran = await run();
    expect(ran).toMatchObject({ status: "ok", summary: expect.stringContaining("The memory had changed since the notes were read, so they were read again.") });
    const [proposal, ...more] = await hub.listProposals();
    expect(more).toEqual([]);
    expect(proposal!.content.match(/meanwhile/gi)).toHaveLength(1);
  });

  it("reads anew for a job of the user, once, when what it had read was changed before it went out", async () => {
    let times = 0;
    const { told } = await import("../texts.js");
    const outdated = () => told(Error, "What the job had read was changed or deleted before it went out, so nothing was sent.");
    const calls = answer("collect_notes", async () => { if (++times === 1) throw outdated(); return fine; });
    store([step("collect_notes")]);
    expect(await run()).toMatchObject({ status: "ok", summary: "Done.\nWhat it had read was changed before it went out, so it was read again." });
    calls.mockImplementation(async () => { times++; throw outdated(); }); times = 0;
    expect((await run()).status).toBe("error");
    expect(times).toBe(2);
  });
});

describe("another model for a prompt of the night", () => {
  const program = (name: string, script: string) => runnable(join(bin, name), `#!${process.execPath}\nif (["auth", "login"].includes(process.argv[2])) process.exit(0);\nrequire("node:fs").appendFileSync(${JSON.stringify(join(bin, "asked"))}, ${JSON.stringify(name)} + "\\n");\n${script}`);
  const asked = () => (existsSync(join(bin, "asked")) ? readFileSync(join(bin, "asked"), "utf8").trim().split("\n") : []);
  const limit = `console.log(JSON.stringify({ type: "result", is_error: true, result: "You've hit your session limit" })); process.exit(1);`;
  const codex = `require("node:fs").readFileSync(0); console.log(JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: "Good morning" } })); console.log(JSON.stringify({ type: "turn.completed", usage: { input_tokens: 1, output_tokens: 1 } }));`;
  beforeEach(() => updateSettings(db, { models: { providerPriority: ["claude", "codex"] } }));

  it("is the next one of the user's list after a limit, and the run says which one failed and why", async () => {
    program("claude", limit); program("codex", codex);
    store([words("Morning", "auto")]);
    const ran = await run();
    expect(ran.summary).toMatch(/answered with 12 characters\.\nAnother model was asked instead of claude: Claude: Its 5-hour limit is used up\./);
    expect(ran.status).toBe("ok");
    expect(new Set(asked())).toEqual(new Set(["claude", "codex"]));
  });
  it("is nobody else when the user has picked one, or has switched that off", async () => {
    program("claude", limit); program("codex", codex);
    store([words("Morning", "claude")]);
    expect((await run()).status).toBe("error");
    updateSettings(db, { models: { autoFallbackOnRateLimit: false } });
    store([words("Morning", "auto")]);
    expect((await run()).status).toBe("error");
    expect(asked()).not.toContain("codex");
  });
});

describe("a job whose time has come", () => {
  const late = (at: string) => new Date(`2030-01-02T${at}:00.000Z`);
  it("says what holds it up, and nothing when it begins at the next look", async () => {
    updateSettings(db, { scheduler: { timeZone: "UTC" } });
    const slow = hold("retrieval_eval");
    store([step("retrieval_eval")]);
    db.sqlite.prepare("UPDATE scheduler_cursors SET handled_until = ?").run(late("01:00").toISOString());
    // 2:00 the night, 8:00 the brief. Only one of them has come at three.
    expect(engine.waitingJobs(late("03:00"))).toEqual([]);
    const pass = engine.runDue(hub, late("08:30"));
    await vi.waitFor(() => expect(slow.calls).toHaveBeenCalled());
    const night = { id: NIGHTLY, type: NIGHTLY, name: "Nightly Memory Maintenance" };
    const before = engine.waitingJobs(late("08:30"));
    // The brief comes before it in the list, so it is over. The two evals are not due before half past ten.
    expect(before).toEqual([]);
    expect(engine.waitingJobs(late("10:45"))).toEqual([{ id: "retrieval_eval", name: "Memory Retrieval Eval", since: late("10:30").toISOString(), waits: { why: "job", job: night } }]);
    slow.go(); await pass;
    expect(engine.waitingJobs(late("10:45"))).toEqual([]);
    beginIncognito(db, false);
    expect(engine.waitingJobs(late("10:45"))).toMatchObject([{ id: "retrieval_eval", waits: { why: "incognito" } }]);
  });
});
