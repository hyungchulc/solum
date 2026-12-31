import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runnable } from "../../../../scripts/testing/stand-in.mjs";
import { DiskSpace } from "../db/diskSpace.js";
import { OneDb } from "../db/oneDb.js";
import { MemoryHub } from "../memory/memoryHub.js";
import { Notices } from "../notices.js";
import { updateSettings } from "../settings/settings.js";
import { lockJob } from "./jobLock.js";
import { jobWait, planSteps, taskPlaces } from "./lanes.js";
import { OwnJobs } from "./ownJobs.js";
import { SchedulerEngine, startScheduler } from "./scheduler.js";
import { STEPS, type PipelineStep, type StepCall, type StepKind, type StepResult } from "./steps.js";

// How many programs there may be goes by the memory of the computer, and the tests run on more than one.
const memory = vi.hoisted(() => ({ gib: 16 }));
vi.mock("node:os", async (real) => ({ ...await real<typeof import("node:os")>(), totalmem: () => memory.gib * 1024 ** 3 }));

const NIGHTLY = "nightly_maintenance", MINUTE = 60_000, fine: StepResult = { summary: "Done.", metrics: {} };
let dir: string, bin: string, db: OneDb, hub: MemoryHub, engine: SchedulerEngine;

async function start() {
  db = new OneDb({ workspaceDir: join(dir, "workspace") });
  hub = new MemoryHub(join(dir, "workspace"));
  engine = new SchedulerEngine(db);
  await engine.init(); await hub.init();
}
beforeEach(async () => {
  memory.gib = 16;
  dir = mkdtempSync(join(tmpdir(), "solum-beside-")); bin = join(dir, "bin"); mkdirSync(bin);
  vi.stubEnv("PATH", bin); vi.stubEnv("OLLAMA_HOST", "127.0.0.1:1");
  await start();
  updateSettings(db, { scheduler: { timeZone: "UTC" }, models: { providerPriority: ["claude", "codex"] } });
  // Each test says which jobs there are to be.
  db.sqlite.prepare("UPDATE scheduler_jobs SET enabled = 0").run();
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllEnvs(); db.close(); rmSync(dir, { recursive: true, force: true, maxRetries: 10 }); });

const at = (time: string, day = 2) => new Date(`2030-01-0${day}T${time}:00.000Z`);
/** Due at this time of the day, and not looked at since midnight. */
function due(id: string, schedule = "0 9 * * *") {
  db.sqlite.prepare("UPDATE scheduler_jobs SET enabled = 1, schedule = ? WHERE id = ?").run(schedule, id);
  db.sqlite.prepare("UPDATE scheduler_cursors SET handled_until = ? WHERE job_id = ?").run(at("00:00").toISOString(), id);
}
function own(name: string, modelId = "claude", { chat, onDevice = false }: { chat?: string; onDevice?: boolean } = {}): string {
  const id = `own-${name}`;
  db.sqlite.prepare("INSERT INTO scheduler_jobs (id, name, type, schedule, owner, enabled, description) VALUES (?, ?, 'own', '0 9 * * *', 'solum_daemon', 1, '')").run(id, name);
  db.sqlite.prepare("INSERT INTO scheduler_cursors (job_id, handled_until) VALUES (?, ?)").run(id, at("00:00").toISOString());
  new OwnJobs(db).write(id, 1, { name, prompt: `Say ${name}.`, modelId, onDevice, schedule: "0 9 * * *", timeZone: "", reads: { records: false, memory: false }, result: { note: true, notice: false, ...(chat && { chat }) } });
  return id;
}
const step = (kind: StepKind, more: Partial<PipelineStep> = {}): PipelineStep => ({ id: kind, kind, enabled: true, onFailure: "stop", ...more });
const words = (name: string, modelId = "claude") => step("prompt", { id: name, prompt: { name, prompt: `Say ${name}.`, modelId, onDevice: false } });
const store = (steps: PipelineStep[]) => db.sqlite.prepare("UPDATE scheduler_pipelines SET steps = ?").run(JSON.stringify(steps));
const answer = (kind: StepKind, work: (call: StepCall) => Promise<StepResult | null>) => vi.spyOn(STEPS[kind], "run").mockImplementation(work);
/** At work until the test lets it go. */
function hold(kind: StepKind) {
  let go!: () => void;
  const work = new Promise<StepResult>((resolve) => { go = () => resolve(fine); });
  return { go, calls: answer(kind, () => work) };
}
/** Prompts are at work until the test lets each one go, by its name. `most` is how many there have been at one time. */
function prompts() {
  const open = new Map<string, () => void>(), began: string[] = [], seen = { most: 0 };
  answer("prompt", ({ prompt, signal }) => new Promise((resolve, reject) => {
    const { name } = prompt!, end = (then: () => void) => () => { open.delete(name); then(); };
    began.push(name); open.set(name, end(() => resolve(fine))); seen.most = Math.max(seen.most, open.size);
    signal?.addEventListener("abort", end(() => reject(signal.reason as Error)));
  }));
  return { open, began, seen, go: (name: string) => open.get(name)!() };
}
const working = () => engine.runningJobs().map(({ id }) => id).sort();
const waits = (now = at("09:01")) => Object.fromEntries(engine.waitingJobs(now).map(({ id, waits }) => [id, waits]));

describe("jobs that have nothing to do with each other", () => {
  it("run beside a slow one, also one that becomes due while that goes on", async () => {
    const slow = hold("retrieval_eval");
    answer("backup", async () => fine);
    due("retrieval_eval"); due("backup"); due("brief", "30 9 * * *");
    const first = engine.runDue(hub, at("09:00"));
    await vi.waitFor(async () => expect((await engine.listRuns()).map(({ jobId }) => jobId)).toEqual(["backup"]));
    expect(working()).toEqual(["retrieval_eval"]);
    // The next look, while the slow one still goes on.
    expect((await engine.runDue(hub, at("09:30"))).map(({ jobId, late }) => [jobId, late])).toEqual([["brief", undefined]]);
    expect(working()).toEqual(["retrieval_eval"]);
    slow.go();
    expect((await first).map(({ jobId, status }) => [jobId, status])).toEqual([["retrieval_eval", "ok"], ["backup", "ok"]]);
    expect(slow.calls).toHaveBeenCalledTimes(1);
  });

  it("are begun by the clock of the scheduler during a long run, and it waits for all of them at the end", async () => {
    const slow = hold("retrieval_eval");
    const quick = answer("backup", async () => fine);
    const past = (id: string) => { db.sqlite.prepare("UPDATE scheduler_jobs SET enabled = 1, schedule = '* * * * *' WHERE id = ?").run(id); db.sqlite.prepare("UPDATE scheduler_cursors SET handled_until = ? WHERE job_id = ?").run(new Date(Date.now() - 3 * MINUTE).toISOString(), id); };
    past("retrieval_eval");
    const stop = startScheduler(engine, () => hub, { intervalMs: 10 });
    await vi.waitFor(() => expect(slow.calls).toHaveBeenCalledTimes(1));
    past("backup");
    await vi.waitFor(() => expect(quick).toHaveBeenCalled());
    let ended = false;
    const end = stop().then(() => { ended = true; });
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect([ended, slow.calls.mock.calls.length]).toEqual([false, 1]);
    slow.go(); await end;
    expect((await engine.listRuns()).filter(({ jobId }) => jobId === "retrieval_eval")).toHaveLength(1);
  });

  it("answer on time with real programs, one of which takes its time", async () => {
    const program = (name: string, script: string) => runnable(join(bin, name), `#!${process.execPath}\nrequire("node:fs").readFileSync(0);\n${script}`);
    program("claude", `setTimeout(() => console.log(JSON.stringify({ type: "result", is_error: false, result: "Slow", usage: { input_tokens: 1, output_tokens: 1 } })), 3000);`);
    program("codex", `console.log(JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: "Quick" } })); console.log(JSON.stringify({ type: "turn.completed", usage: { input_tokens: 1, output_tokens: 1 } }));`);
    own("Slow"); own("Quick", "codex"); answer("backup", async () => fine); due("backup");
    const runs = await engine.runDue(hub, at("09:00")), took = (id: string) => { const run = runs.find(({ jobId }) => jobId === id)!; expect(run.status, run.summary).toBe("ok"); return [run.startedAt, run.finishedAt].map((time) => Date.parse(time)) as [number, number]; };
    const [slow, quick, copy] = [took("own-Slow"), took("own-Quick"), took("backup")];
    expect(slow[1] - slow[0]).toBeGreaterThanOrEqual(3000);
    expect(quick[1]).toBeLessThan(slow[1]); expect(copy[1]).toBeLessThan(slow[1]);
    expect(quick[0] - slow[0]).toBeLessThan(1500);
  }, 20_000);

  it("go on when one of them fails or cannot begin", async () => {
    answer("retrieval_eval", async () => { throw new Error("No such page"); });
    answer("backup", async () => fine);
    due("retrieval_eval"); due("backup");
    expect((await engine.runDue(hub, at("09:00"))).map(({ jobId, status }) => [jobId, status])).toEqual([["retrieval_eval", "error"], ["backup", "ok"]]);
  });
});

describe("jobs that work on the same things", () => {
  it("never do it at one time: the backup waits for the cleanups of the night, and for nothing else of it", async () => {
    const slow = hold("old_captures"), { began, go } = prompts(), copy = answer("backup", async () => fine);
    store([step("old_captures"), step("old_sound"), words("Long")]);
    const sound = hold("old_sound");
    due(NIGHTLY); due("backup");
    const pass = engine.runDue(hub, at("09:00"));
    await vi.waitFor(() => expect(began).toEqual(["Long"]));
    expect(waits()).toEqual({ backup: { why: "job", job: { id: NIGHTLY, type: NIGHTLY, name: "Nightly Memory Maintenance" } } });
    slow.go();
    // Only one of the two is over.
    await engine.runDue(hub, at("09:01"));
    expect(copy).not.toHaveBeenCalled();
    sound.go();
    await vi.waitFor(() => expect(engine.pipeline(NIGHTLY)!.running!.steps.map(({ state }) => state)).toEqual(["ok", "ok", "running"]));
    // The prompt of the night still goes on.
    expect((await engine.runDue(hub, at("09:02"))).map(({ jobId }) => jobId)).toEqual(["backup"]);
    go("Long");
    expect((await pass).map(({ jobId, status }) => [jobId, status])).toEqual([[NIGHTLY, "ok"]]);
    expect(copy).toHaveBeenCalledTimes(1);
  });

  it("holds a step of the night for a backup that has begun, with the reason, and lets the others go", async () => {
    const copy = hold("backup"), cleans = answer("old_captures", async () => fine), quick = answer("collect_notes", async () => fine);
    store([step("old_captures"), step("collect_notes")]);
    due("backup"); due(NIGHTLY, "1 9 * * *");
    const first = engine.runDue(hub, at("09:00"));
    await vi.waitFor(() => expect(copy.calls).toHaveBeenCalled());
    const night = engine.runDue(hub, at("09:01"));
    await vi.waitFor(() => expect(quick).toHaveBeenCalled());
    expect(engine.pipeline(NIGHTLY)!.running!.steps[0]).toMatchObject({ state: "waiting", waits: { why: "job", job: { id: "backup" } } });
    expect(cleans).not.toHaveBeenCalled();
    copy.go();
    expect([...await first, ...await night].map(({ status }) => status)).toEqual(["ok", "ok"]);
    expect(cleans).toHaveBeenCalledTimes(1);
  });

  it("refuses to begin one by hand beside the other, and has not used up anything then", async () => {
    const slow = hold("old_captures"), copy = answer("backup", async () => fine), check = vi.fn();
    store([step("old_captures"), step("old_trash")]);
    db.sqlite.prepare("UPDATE scheduler_jobs SET enabled = 1").run();
    const night = engine.runJobNow(NIGHTLY, hub);
    await vi.waitFor(() => expect(slow.calls).toHaveBeenCalled());
    await expect(engine.runJobNow("backup", hub, check)).rejects.toThrow("works on the same things");
    expect(copy).not.toHaveBeenCalled(); expect(working()).toEqual([NIGHTLY]);
    slow.go(); await night;
    expect((await engine.runJobNow("backup", hub)).status).toBe("ok");
  });

  it("sends one answer after another to one chat, and to two chats at one time", async () => {
    const { open, began, go } = prompts();
    own("One", "claude", { chat: "a" }); own("Two", "codex", { chat: "a" }); own("Three", "codex", { chat: "b" });
    const pass = engine.runDue(hub, at("09:00"));
    await vi.waitFor(() => expect([...open.keys()]).toEqual(["One", "Three"]));
    expect(waits()).toEqual({ "own-Two": { why: "job", job: { id: "own-One", type: "own", name: "One" } } });
    go("One"); await vi.waitFor(() => expect(began).toEqual(["One", "Three", "Two"]));
    go("Two"); go("Three"); expect(await pass).toHaveLength(3);
  });

  it("runs two jobs of one plugin after each other, and those of two plugins beside each other", async () => {
    const at9 = "0 9 * * *", open = new Map<string, () => void>();
    engine.runPluginJobs((plugin, job) => new Promise((resolve) => { open.set(`${plugin}:${job}`, () => { open.delete(`${plugin}:${job}`); resolve("Done."); }); }));
    for (const id of ["app-plugin:a:one", "app-plugin:a:two", "app-plugin:b:one"]) {
      await engine.registerJob({ id, name: id, type: "app_plugin", schedule: at9, owner: "solum_daemon", enabled: true, description: "" });
      due(id);
    }
    const pass = engine.runDue(hub, at("09:00"));
    await vi.waitFor(() => expect([...open.keys()]).toEqual(["a:one", "b:one"]));
    open.get("a:one")!(); await vi.waitFor(() => expect([...open.keys()]).toEqual(["b:one", "a:two"]));
    open.get("a:two")!(); open.get("b:one")!(); await pass;
  });
});

describe("a cleanup that comes after a backup in the night", () => {
  const states = () => engine.pipeline(NIGHTLY)!.running?.steps.map(({ state }) => state);
  const ended = async () => { const [run] = await engine.listRuns(1, NIGHTLY); return run && engine.runDetail(NIGHTLY, run.id)!.steps.map(({ state }) => state); };
  /** Due three minutes ago by the real clock, and not again before tomorrow. */
  const past = (id: string) => {
    const time = new Date(Date.now() - 3 * MINUTE);
    db.sqlite.prepare("UPDATE scheduler_jobs SET enabled = 1, schedule = ? WHERE id = ?").run(`${time.getUTCMinutes()} ${time.getUTCHours()} * * *`, id);
    db.sqlite.prepare("UPDATE scheduler_cursors SET handled_until = ? WHERE job_id = ?").run(new Date(time.getTime() - 2 * MINUTE).toISOString(), id);
  };

  it.each([["fails", 0, ["error", "not_run"]], ["is made", 1, ["ok", "ok"]]] as const)("goes by the backup of the night and not by the Backup job, which is still at work then and %s", async (end, cleanups, both) => {
    const over = async () => { if (end === "fails") throw new Error("The folder is not there."); return fine; };
    let go!: () => void;
    const first = new Promise<void>((resolve) => { go = resolve; }), copy = answer("backup", over).mockImplementationOnce(() => first.then(over)), cleans = answer("old_captures", async () => fine);
    store([step("backup"), step("old_captures")]);
    past("backup");
    const stop = startScheduler(engine, () => hub, { intervalMs: 10 });
    await vi.waitFor(() => expect(copy).toHaveBeenCalledTimes(1));
    past(NIGHTLY);
    await vi.waitFor(() => expect(states()).toBeDefined());
    await new Promise((resolve) => setTimeout(resolve, 30));
    const steps = engine.pipeline(NIGHTLY)!.running!.steps;
    go();
    await vi.waitFor(async () => expect(await ended()).toBeDefined(), 5000);
    await stop();
    expect({ copies: copy.mock.calls.length, cleanups: cleans.mock.calls.length, ended: await ended() }).toEqual({ copies: 2, cleanups, ended: both });
    expect(steps[0]).toMatchObject({ state: "waiting", waits: { why: "job", job: { id: "backup" } } });
  });

  // Whoever changes the job holds it for a moment, and so does a run that has just been written down as over.
  it("does not begin because somebody held the Backup job at the moment when the backup was to be made", async () => {
    const copy = answer("backup", async () => { throw new Error("The folder is not there."); }), cleans = answer("old_captures", async () => fine);
    store([step("backup"), step("old_captures")]); due(NIGHTLY);
    let unlock = lockJob(db, "backup")!;
    const night = engine.runDue(hub, at("09:00"));
    await vi.waitFor(() => expect(states()).toBeDefined());
    unlock();
    expect((await night).map(({ status, summary }) => [status, summary])).toEqual([["error", "The folder is not there."]]);
    expect([await ended(), copy.mock.calls.length, cleans.mock.calls.length]).toEqual([["error", "not_run"], 1, 0]);
    // A stop ends the wait too.
    unlock = lockJob(db, "backup")!;
    const next = engine.runDue(hub, at("09:00", 3));
    await vi.waitFor(() => expect(states()).toEqual(["running", "waiting"]));
    engine.stopRun(NIGHTLY);
    expect((await next).map(({ status }) => status)).toEqual(["stopped"]);
    unlock();
    expect([await ended(), copy.mock.calls.length, cleans.mock.calls.length]).toEqual([["stopped", "not_run"], 1, 0]);
  });

  it("does not begin either when the disk has no room for that backup, unless the step says that the others go on", async () => {
    await new DiskSpace(db, async () => ({ free: 1e9, total: 500e9 })).look();
    const copy = answer("backup", async () => fine), cleans = answer("old_captures", async () => fine);
    store([step("backup"), step("old_captures")]); due(NIGHTLY);
    expect((await engine.runDue(hub, at("09:00"))).map(({ summary }) => summary)).toEqual(["Skipped. The disk is almost full, so this waits until there is room."]);
    expect([await ended(), cleans.mock.calls.length]).toEqual([["skipped", "not_run"], 0]);
    store([step("backup", { onFailure: "continue" }), step("old_captures")]);
    await engine.runDue(hub, at("09:00", 3));
    expect([await ended(), cleans.mock.calls.length, copy.mock.calls.length]).toEqual([["skipped", "ok"], 1, 0]);
  });
});

describe("the places of the computer and of each program", () => {
  it("lets two ask one program and three ask at all, and says which limit holds the rest up", async () => {
    const { open, seen, go } = prompts();
    for (const name of ["A", "B", "C"]) own(name); for (const name of ["D", "E"]) own(name, "codex");
    const pass = engine.runDue(hub, at("09:00"));
    await vi.waitFor(() => expect([...open.keys()]).toEqual(["A", "B", "D"]));
    expect(waits()).toEqual({ "own-C": { why: "room", most: 3 }, "own-E": { why: "room", most: 3 } });
    go("D"); await vi.waitFor(() => expect([...open.keys()]).toEqual(["A", "B", "E"]));
    go("E"); await vi.waitFor(() => expect(waits()).toEqual({ "own-C": { why: "room", most: 2 } }));
    go("A"); await vi.waitFor(() => expect([...open.keys()]).toEqual(["B", "C"]));
    go("B"); go("C"); expect(await pass).toHaveLength(5);
    expect(seen.most).toBe(3);
  });

  it("is two for a computer with little memory, also for a night beside a job of the user", async () => {
    memory.gib = 8;
    const { open, seen, go } = prompts();
    own("Mine", "codex"); store([words("Night 1"), words("Night 2")]); due(NIGHTLY);
    const pass = engine.runDue(hub, at("09:00"));
    await vi.waitFor(() => expect(open.size).toBe(2));
    const later = ["Mine", "Night 1", "Night 2"].find((name) => !open.has(name))!;
    for (const name of [...open.keys()]) go(name);
    await vi.waitFor(() => expect([...open.keys()]).toEqual([later]));
    go(later); await pass;
    expect(seen.most).toBe(2);
  });

  it("has one model of this computer at work, whoever asks it", async () => {
    const { open, go } = prompts();
    own("Here", "ollama/small"); own("Also here", "auto", { onDevice: true }); own("Away", "codex");
    const pass = engine.runDue(hub, at("09:00"));
    await vi.waitFor(() => expect([...open.keys()]).toEqual(["Here", "Away"]));
    expect(waits()).toEqual({ "own-Also here": { why: "room", most: 1 } });
    // A Task does not load a second one either.
    expect(taskPlaces(db, "run", ["ollama/other", "claude"], 4).lanes).toEqual({ ollama: 0, claude: 2 });
    go("Here"); await vi.waitFor(() => expect(open.has("Also here")).toBe(true));
    go("Also here"); go("Away"); await pass;
  });

  it("holds between two programs on one workspace", async () => {
    const { open, seen, go } = prompts(), other = new OneDb({ workspaceDir: db.workspaceDir }), second = new SchedulerEngine(other);
    for (const name of ["A", "B", "C", "D"]) own(name, name < "C" ? "claude" : "codex");
    const both = Promise.all([engine.runDue(hub, at("09:00")), second.runDue(hub, at("09:00"))]);
    await vi.waitFor(() => expect(open.size).toBe(3));
    while (open.size) { go([...open.keys()][0]!); await new Promise((resolve) => setTimeout(resolve, 20)); }
    const [one, two] = await both, last = await engine.runDue(hub, at("09:01"));
    while (open.size) go([...open.keys()][0]!);
    expect([...one, ...two, ...last].map(({ jobId }) => jobId).sort()).toEqual(["own-A", "own-B", "own-C", "own-D"]);
    expect(seen.most).toBeLessThanOrEqual(3);
    other.close();
  });

  it("lets a message of the user go first: what begins by itself leaves it a place, and waits for a model of this computer that answers", async () => {
    const { open, go } = prompts();
    let chats: string[] = ["ollama/small", "auto"];
    engine.chatsFrom(() => chats);
    own("A"); own("Here", "ollama/small"); own("B"); own("C", "codex");
    const pass = engine.runDue(hub, at("09:00"));
    await vi.waitFor(() => expect([...open.keys()]).toEqual(["A", "B"]));
    expect(waits()).toEqual({ "own-Here": { why: "room", most: 4 }, "own-C": { why: "room", most: 4 } });
    // One that the user starts by hand waits for no place.
    const mine = engine.runJobNow("own-Here", hub);
    await vi.waitFor(() => expect(open.has("Here")).toBe(true));
    go("Here"); await mine;
    chats = [];
    go("A"); await vi.waitFor(() => expect(open.has("C")).toBe(true));
    go("B"); await vi.waitFor(() => expect(open.has("Here")).toBe(true));
    go("Here"); go("C"); await pass;
    // Nothing that runs by itself takes the last place of a Task that the user has started.
    own("D"); own("E", "codex");
    const again = engine.runDue(hub, at("09:00", 3));
    await vi.waitFor(() => expect(open.size).toBe(3));
    expect(taskPlaces(db, "run", ["claude", "codex"], 4).concurrent).toBe(1);
    while (open.size) { go([...open.keys()][0]!); await new Promise((resolve) => setTimeout(resolve, 5)); }
    await again;
  });

  it("counts Auto for the computer and for no program, and a night never has more than two", () => {
    own("Auto", "auto");
    const planned = (steps: PipelineStep[]) => steps.map((item) => ({ step: item, state: "waiting" as const, waitsFor: [] }));
    expect(planSteps(db, planned([words("a"), words("b"), words("c")]), { programs: 8 }).ready).toEqual([0, 1]);
    // Two of the same program in chats leave the night none of that, and one of another.
    const plan = planSteps(db, planned([words("a"), words("b", "codex")]), { programs: 8, chats: ["claude", "claude"] });
    expect([plan.ready, plan.waits.get(0)]).toEqual([[1], { why: "room", most: 2 }]);
    const job = { id: "own-Auto", type: "own" as const, name: "Auto" }, jobs = new OwnJobs(db);
    expect(jobWait(db, job, jobs, { programs: 4, chats: ["claude", "claude"] })).toBeUndefined();
    expect(jobWait(db, job, jobs, { programs: 4, chats: ["claude", "claude", "codex", "codex"] })).toEqual({ why: "room", most: 4 });
  });
});

describe("the end of one of several", () => {
  it("is of exactly the one that the user stops, also while its step waits for a place", async () => {
    const { open, go } = prompts();
    own("A"); own("B"); own("C", "codex"); store([words("Night", "codex")]); due(NIGHTLY, "1 9 * * *");
    const pass = engine.runDue(hub, at("09:00"));
    await vi.waitFor(() => expect(open.size).toBe(3));
    const night = engine.runDue(hub, at("09:01"));
    await vi.waitFor(() => expect(engine.pipeline(NIGHTLY)!.running?.steps[0]).toMatchObject({ state: "waiting", waits: { why: "room" } }));
    engine.stopRun(NIGHTLY);
    expect(await night).toMatchObject([{ jobId: NIGHTLY, status: "stopped" }]);
    engine.stopRun("own-B");
    await vi.waitFor(() => expect([...open.keys()]).toEqual(["A", "C"]));
    go("A"); go("C");
    expect((await pass).map(({ jobId, status }) => [jobId, status])).toEqual([["own-A", "ok"], ["own-B", "stopped"], ["own-C", "ok"]]);
  });

  it("begins nothing a second time after a crash with several at work, nor after a sleep", async () => {
    const { began, open, go } = prompts(), slow = hold("retrieval_eval");
    own("A"); own("B", "codex"); due("retrieval_eval");
    const lost = engine.runDue(hub, at("09:00")).catch(() => undefined);
    await vi.waitFor(() => expect([open.size, slow.calls.mock.calls.length]).toEqual([2, 1]));
    // The program is gone in the middle of all three.
    db.close(); go("A"); go("B"); slow.go(); await lost;
    await start();
    expect((await engine.listRuns()).map(({ jobId, status }) => [jobId, status]).sort()).toEqual([["own-A", "error"], ["own-B", "error"], ["retrieval_eval", "error"]]);
    expect(await engine.runDue(hub, at("09:01"))).toEqual([]);
    expect(began).toEqual(["A", "B"]);
    // Two days of sleep later, each of them runs once.
    slow.calls.mockResolvedValue(fine);
    const awake = engine.runDue(hub, at("10:00", 4));
    await vi.waitFor(() => expect(open.size).toBe(2)); go("A"); go("B");
    expect((await awake).map(({ jobId }) => jobId)).toEqual(["retrieval_eval", "own-A", "own-B"]);
    expect(await engine.runDue(hub, at("10:01", 4))).toEqual([]);
  });

  it("frees the place of a program that was killed at the next look", async () => {
    db.sqlite.prepare("INSERT INTO scheduler_open_runs (job_id, run_id, started_at) VALUES (?, 'gone', ?)").run(NIGHTLY, at("02:00").toISOString());
    db.sqlite.prepare("INSERT INTO scheduler_run_steps (run_id, position, job_id, step_id, step, state) VALUES ('gone', 0, ?, 'old_captures', ?, 'running')").run(NIGHTLY, JSON.stringify(step("old_captures")));
    answer("backup", async () => fine); due("backup");
    expect((await engine.runDue(hub, at("09:00"))).map(({ jobId }) => jobId)).toEqual(["backup"]);
    expect((await engine.listRuns()).find(({ id }) => id === "gone")).toMatchObject({ status: "error" });
  });
});

describe("a job that takes very long", () => {
  const bell = async () => (await new Notices(db, hub).list()).notices.filter(({ kind }) => kind === "job_long");
  it("is told once, by the time that it has worked, and is over with its run", async () => {
    const slow = hold("retrieval_eval");
    due("retrieval_eval");
    let clock = at("09:00").getTime(), watch = 0;
    const look = (minutes: number) => { for (let left = minutes; left > 0; left--) { clock += MINUTE; watch += MINUTE; engine.look(new Date(clock), watch); } };
    engine.look(new Date(clock), watch);
    const pass = engine.runDue(hub, new Date(clock));
    await vi.waitFor(() => expect(slow.calls).toHaveBeenCalled());
    look(30);
    // A night of sleep is no work.
    clock += 8 * 60 * MINUTE; watch += 8 * 60 * MINUTE; engine.look(new Date(clock), watch);
    look(29);
    expect(await bell()).toEqual([]);
    look(1);
    const [notice] = await bell();
    expect(notice).toMatchObject({ kind: "job_long", seen: false, job: { id: "retrieval_eval" } });
    await new Notices(db, hub).markSeen([notice!.id]);
    look(90);
    expect(await bell()).toMatchObject([{ id: notice!.id, seen: true }]);
    slow.go(); await pass;
    expect(await bell()).toEqual([]);
  });
});
