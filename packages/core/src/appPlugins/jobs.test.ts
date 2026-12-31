import { appendFileSync, cpSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OneDb } from "../db/oneDb.js";
import { beginIncognito, endIncognito } from "../incognito/session.js";
import { MemoryHub } from "../memory/memoryHub.js";
import { Notices } from "../notices.js";
import { setSafeMode } from "../recovery/recovery.js";
import { SchedulerEngine } from "../scheduler/scheduler.js";
import { updateSettings } from "../settings/settings.js";
import { AppPlugins } from "./appPlugins.js";
import { switchOffRestoredPlugins } from "./note.js";
import { PLUGIN_LIMITS } from "./sdk.js";

// Each run starts a program, and a busy computer takes its time for that.
vi.setConfig({ testTimeout: 40_000 });
const JOB = "app-plugin:test:tick", HOUR = 3_600_000;
let root: string, dir: string, db: OneDb, hub: MemoryHub, engine: SchedulerEngine, plugins: AppPlugins, began = 0;
beforeEach(async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "solum-plugin-jobs-")));
  dir = join(root, "plugin");
  mkdirSync(dir);
  vi.stubEnv("TMPDIR", join(root, "tmp")); vi.stubEnv("TEMP", join(root, "tmp"));
  mkdirSync(join(root, "tmp"));
  db = new OneDb({ workspaceDir: join(root, "workspace") });
  hub = new MemoryHub(join(root, "workspace"));
  await hub.init();
  engine = new SchedulerEngine(db);
  await engine.init();
  // Only the jobs of the plugin are of interest here.
  db.sqlite.exec("UPDATE scheduler_jobs SET enabled = 0");
  plugins = new AppPlugins(db, engine);
  began = Date.now();
});
afterEach(async () => {
  plugins.close();
  db.close();
  vi.unstubAllEnvs();
  await gone();
  rmSync(root, { recursive: true, force: true });
});

/** Every process is killed and its folder is removed. */
const gone = () => vi.waitFor(() => expect(readdirSync(join(root, "tmp"))).toEqual([]), 20_000);
/** A plugin with an hourly job of this code, and a command that says "Hi". */
function write(code: string, jobs: object[] = [{ id: "tick", title: "Tick", every: "hour" }]) {
  writeFileSync(join(dir, "solum-plugin.json"), JSON.stringify({
    apiVersion: 2, id: "test", name: "Test", version: "1.0", entry: "index.mjs", permissions: ["records.create", "jobs.run"], contributes: { commands: [{ id: "go", title: "Go" }], jobs },
  }));
  writeFileSync(join(dir, "index.mjs"), `const job = async (solum) => { ${code} }; export default { commands: { go: () => ({ message: "Hi" }) }, jobs: { tick: job, other: job } };`);
}
const yes = async () => { const added = await plugins.add(await plugins.preview(dir)); began = Date.now(); return added; };
const NOTE = "await solum.records.create({ type: 'note', title: 'Ticked' }); return { message: 'One note' }";
/** So many hours after the plugin was added, at the full hour, so that an hourly job is in time whenever this test runs, also when an hour ends in the middle of it. */
const due = (hours: number) => engine.runDue(hub, new Date(new Date(began + hours * HOUR).setMinutes(0, 0, 0)));
const problem = (promise: Promise<unknown>) => promise.then(() => { throw new Error("It worked."); }, (error: Error) => error.message);
const limit = (change: Partial<Record<keyof typeof PLUGIN_LIMITS, number>>) => {
  const before = { ...PLUGIN_LIMITS };
  Object.assign(PLUGIN_LIMITS, change);
  return { [Symbol.dispose]: () => { Object.assign(PLUGIN_LIMITS, before); } };
};

it("runs the job of the sample when its time has come, once for all the times that were missed", async () => {
  cpSync(join(import.meta.dirname, "../../../../examples/app-plugin"), dir, { recursive: true });
  expect((await yes()).jobs).toEqual([{ id: "morning", title: "Make a task from the next entry", schedule: "0 8 * * *", on: true }]);
  await plugins.openPanel("reading-list", "list", { id: "add", values: { title: "Dune" } });
  await plugins.openPanel("reading-list", "list", { id: "add", values: { title: "Emma" } });
  expect(await due(0)).toEqual([]);
  const [run, ...more] = await due(24 * 5);
  expect(more).toEqual([]);
  expect(run).toMatchObject({ jobId: "app-plugin:reading-list:morning", jobName: "Reading list: Make a task from the next entry", jobType: "app_plugin", status: "ok", summary: "Made a task: Read: Dune" });
  expect(await due(24 * 5)).toEqual([]);
  expect(db.listRecords({ type: "task" })).toMatchObject([{ title: "Read: Dune", provenance: "tool_output", properties: { plugin: "reading-list" } }]);
  expect((await engine.listRuns()).map(({ id }) => id)).toEqual([run!.id]);
  expect(plugins.get("reading-list")!.jobs).toMatchObject([{ lastRunAt: run!.finishedAt, lastStatus: "ok", lastSummary: "Made a task: Read: Dune" }]);
});

it("is started by the yes of the user to its files, and the logs say so", async () => {
  write(NOTE);
  const { digest } = await plugins.preview(dir);
  await yes();
  expect(await due(1)).toMatchObject([{ status: "ok", summary: "One note" }]);
  expect(db.listAudit()).toMatchObject([
    { action: "create_record", actor: "plugin:test", allowed: true },
    { target: "start the app plugin test", actor: "solum_daemon", provenance: "approved_plan", allowed: true, reason: expect.stringContaining(digest) as string },
  ]);
});

describe("no job is due", () => {
  it.each<[string, () => unknown, (() => unknown)?]>([
    ["when the plugin is off", () => plugins.setEnabled("test", false), () => plugins.setEnabled("test", true)],
    ["when the user has taken the permission back", () => plugins.setPermission("test", "jobs.run", false), () => plugins.setPermission("test", "jobs.run", true)],
    ["when the scheduler is paused", () => updateSettings(db, { scheduler: { enabled: false } }), () => updateSettings(db, { scheduler: { enabled: true } })],
    ["when the plugin is removed", () => plugins.remove("test")],
    ["after a backup was restored", () => switchOffRestoredPlugins(db.sqlite), yes],
  ])("%s, and none is made up for afterwards", async (_, off, on) => {
    write(NOTE);
    await yes();
    db.sqlite.prepare("UPDATE scheduler_cursors SET handled_until = ? WHERE job_id = ?").run(new Date(Date.now() - 5 * HOUR).toISOString(), JOB);
    await off();
    expect(await engine.nextRuns()).toEqual({});
    expect(await due(0)).toEqual([]);
    expect(await problem(engine.runJobNow(JOB, hub).then((run) => { if (run.status === "ok") throw new Error("Paused: only by hand."); }))).toMatch(/external owner|Unknown scheduler job|only by hand/);
    if (!on) return;
    await on();
    expect(await due(0)).toEqual([]);
    expect(await due(1)).toMatchObject([{ jobId: JOB, status: "ok" }]);
  });

  it.each([
    ["in safe mode", () => setSafeMode(db.workspaceDir, true), () => setSafeMode(db.workspaceDir, false), "Plugins do not run in safe mode."],
    ["while Solum is incognito", () => beginIncognito(db, true), () => endIncognito(db), "Solum is incognito, so no job runs. Leave that first."],
  ])("%s, and one run makes up for it afterwards", async (_, on, off, why) => {
    write(NOTE);
    await yes();
    on();
    expect(await due(3)).toEqual([]);
    expect(await problem(engine.runJobNow(JOB, hub))).toBe(why);
    expect(await engine.listRuns()).toEqual([]);
    off();
    expect(await due(3)).toHaveLength(1);
    expect(await due(3)).toEqual([]);
  });

  it("when its files have changed: the plugin is off, and the run says why", async () => {
    write(NOTE);
    await yes();
    appendFileSync(join(dir, "index.mjs"), "\n// new\n");
    const why = "The files of this plugin have changed, so it is off. Look at it again before you switch it on.";
    expect(await due(1)).toMatchObject([{ status: "error", summary: why }]);
    expect(plugins.get("test")).toMatchObject({ enabled: false, unread: true, note: { error: why }, jobs: [{ lastStatus: "error" }] });
    expect(await due(2)).toEqual([]);
    expect(db.listRecords()).toEqual([]);
    await yes();
    expect(await due(2)).toMatchObject([{ status: "ok" }]);
  });
});

describe("a job that is running", () => {
  const SLOW = "await solum.storage.set('began', 1); while (!await solum.storage.get('go')) await new Promise((done) => setTimeout(done, 100)); await solum.records.create({ type: 'note', title: 'Late' });";
  const began = () => vi.waitFor(() => expect(db.sqlite.prepare("SELECT count(*) AS n FROM app_plugin_storage").get()).toEqual({ n: 1 }), 20_000);
  const go = () => db.sqlite.exec("INSERT INTO app_plugin_storage VALUES ('test', 'go', '1')");
  const OFF = "The plugin was stopped in the middle of this run.";

  it.each<[string, () => unknown, string]>([
    ["switching the plugin off", () => plugins.setEnabled("test", false), OFF],
    ["removing the plugin", () => plugins.remove("test"), OFF],
    ["taking the permission back", () => plugins.setPermission("test", "jobs.run", false), OFF],
    ["safe mode", () => plugins.stopAll(), OFF],
    ["the end of Solum", () => plugins.close(), OFF],
    ["a look at files that have changed", async () => { appendFileSync(join(dir, "index.mjs"), "\n// new\n"); await plugins.list(); }, OFF],
    ["a yes to other files", async () => { appendFileSync(join(dir, "index.mjs"), "\n// new\n"); await yes(); }, OFF],
    ["pausing the scheduler", () => engine.stopPluginJobs(undefined, "user"), "You stopped this run."],
    ["the user", () => engine.stopRun(JOB), "You stopped this run."],
    ["incognito", () => engine.rest(), "Solum went incognito in the middle of this run."],
  ])("is ended at once by %s, which is no failure", async (_, stop, summary) => {
    write(SLOW);
    await yes();
    const running = due(1);
    await began();
    await stop();
    expect(await running).toMatchObject([{ jobId: JOB, status: "stopped", summary }]);
    await gone();
    expect(db.listRecords()).toEqual([]);
    expect(await due(1)).toEqual([]);
    expect((await new Notices(db, hub).list()).notices).toEqual([]);
  });

  it("is not begun when the plugin is switched off while its files are read", async () => {
    write(NOTE);
    await yes();
    const inside = plugins as unknown as { look(id: string): Promise<unknown> }, look = inside.look.bind(plugins);
    vi.spyOn(inside, "look").mockImplementationOnce(async (id) => { const copy = await look(id); await plugins.setEnabled("test", false); return copy; });
    expect(await due(1)).toMatchObject([{ status: "stopped" }]);
    expect(db.listAudit()).toEqual([]);
  });

  it("does not run twice at a time, and loses no time because of that", async () => {
    write(SLOW);
    await yes();
    const running = engine.runJobNow(JOB, hub);
    await began();
    expect(await problem(engine.runJobNow(JOB, hub))).toBe("Job is already running");
    expect(await due(1)).toEqual([]);
    go();
    expect(await running).toMatchObject({ status: "ok", summary: "The plugin says nothing about this run." });
    expect(await due(1)).toHaveLength(1);
  });

  it("is refused what the user has taken back meanwhile", async () => {
    write(SLOW);
    await yes();
    const running = due(1);
    await began();
    plugins.setPermission("test", "records.create", false);
    go();
    expect(await running).toMatchObject([{ status: "error", summary: 'Test: The user does not allow "records.create".' }]);
    expect(db.listRecords()).toEqual([]);
  });
});

describe("a job that fails", () => {
  it("is written down, shown at the plugin and in the notices, and waits for its next time", async () => {
    write("throw new Error('No tea')");
    await yes();
    expect(await due(1)).toMatchObject([{ status: "error", summary: "Test: No tea" }]);
    expect(await due(1)).toEqual([]);
    expect(plugins.get("test")).toMatchObject({ enabled: true, note: { error: "Test: No tea" }, jobs: [{ lastStatus: "error", lastSummary: "Test: No tea" }] });
    expect((await new Notices(db, hub).list()).notices).toMatchObject([{ kind: "job_failed", summary: "Test: No tea" }]);
    // Something else that works does not hide it.
    await plugins.runCommand("test", "go");
    expect(plugins.get("test")).toMatchObject({ jobs: [{ lastStatus: "error", lastSummary: "Test: No tea" }] });
    await plugins.setEnabled("test", false);
    expect((await new Notices(db, hub).list()).notices).toEqual([]);
  });

  it("is stopped by the limits of every plugin when it hangs", async () => {
    using _ = limit({ answerMs: 3000 });
    write("await new Promise(() => {})");
    await yes();
    const why = "Test did not answer within 3 seconds, so it was stopped.";
    expect(await due(1)).toMatchObject([{ status: "error", summary: why }]);
    await gone();
    expect(plugins.get("test")!.note).toMatchObject({ error: why, text: { params: { name: "Test" } } });
    expect(await due(1)).toEqual([]);
  });

  it("does not hold up the scheduler when the disk of its folder does not answer", async () => {
    using _ = limit({ answerMs: 100 });
    write(NOTE);
    await yes();
    vi.spyOn(plugins as unknown as { look(): Promise<never> }, "look").mockReturnValue(new Promise(() => {}));
    expect(await due(1)).toMatchObject([{ status: "error", summary: "Test did not answer within 0.2 seconds, so it was stopped." }]);
  });

  it("opens no panel", async () => {
    write("return { panel: 'main' }");
    await yes();
    expect((await due(1))[0]).toMatchObject({ status: "error", summary: expect.stringMatching(/^Test gave Solum something that it cannot show/) as string });
  });
});

describe("what the user has set in the scheduler", () => {
  it("one job that is off stays off, whatever happens to the plugin, and a new yes brings the times that it shows", async () => {
    write(NOTE, [{ id: "tick", title: "Tick", every: "hour" }, { id: "other", title: "Other", every: "hour" }]);
    await yes();
    await engine.toggleJob(JOB, false);
    await engine.setSchedule("app-plugin:test:other", "30 * * * *");
    await plugins.setEnabled("test", false);
    expect(await problem(engine.toggleJob(JOB, true))).toMatch(/^Assign an owner/);
    await plugins.setEnabled("test", true);
    expect(plugins.get("test")!.jobs).toMatchObject([{ id: "tick", on: false }, { id: "other", on: true, schedule: "30 * * * *" }]);
    expect((await due(2)).map(({ jobId }) => jobId)).toEqual(["app-plugin:test:other"]);
    write(NOTE, [{ id: "tick", title: "Tick", every: "day", at: "07:30" }]);
    await yes();
    expect(plugins.get("test")!.jobs).toMatchObject([{ id: "tick", on: false, schedule: "30 7 * * *" }]);
    expect((await engine.listJobs()).filter(({ type }) => type === "app_plugin")).toHaveLength(1);
    // Other plugins and the jobs of Solum are not a part of it.
    expect(plugins.remove("tes")).toBe(false);
    expect(await engine.getJob(JOB)).toBeDefined();
    expect(await engine.detectOverlaps()).toEqual([]);
  });

  it("leaves a permission off that was taken back, also with other files", async () => {
    write(NOTE);
    await yes();
    plugins.setPermission("test", "jobs.run", false);
    write(NOTE + ";");
    await yes();
    expect(await due(1)).toEqual([]);
  });
});

it("goes on with a plugin from before there were jobs, which gets the version that it names", async () => {
  writeFileSync(join(dir, "solum-plugin.json"), JSON.stringify({ apiVersion: 1, id: "test", name: "Test", version: "1.0", entry: "index.mjs", contributes: { commands: [{ id: "go", title: "Go" }] } }));
  writeFileSync(join(dir, "index.mjs"), "export default { commands: { go: (solum) => ({ message: String(solum.apiVersion) }) } };");
  await yes();
  db.sqlite.exec("UPDATE app_plugins SET manifest = json_remove(manifest, '$.contributes.jobs')");
  expect(plugins.known()).toMatchObject([{ contributes: { jobs: [] }, jobs: [] }]);
  expect(await plugins.runCommand("test", "go")).toEqual({ outcome: { message: "1" } });
});
