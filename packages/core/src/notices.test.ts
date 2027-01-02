import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OneDb } from "./db/oneDb.js";
import { ForestReadGrants } from "./memory/forestGrants.js";
import { MemoryHub } from "./memory/memoryHub.js";
import { diffModelCatalogs, emptyModelUpdateState, ignoreModel, MODEL_UPDATES_FILE, writeModelUpdatesFile, type CatalogModel } from "./models/modelUpdates.js";
import { UsageLog } from "./models/usage.js";
import { Notices } from "./notices.js";
import { SchedulerEngine } from "./scheduler/scheduler.js";
import { TaskAdmissions } from "./scheduler/taskAdmission.js";
import { TaskDispatch } from "./scheduler/taskDispatch.js";
import { installTaskLifecycleSchema } from "./scheduler/taskLifecycleSchema.js";
import { updateSettings } from "./settings/settings.js";
import type { RunLate, SchedulerRunRecord } from "./types.js";

let dir: string, db: OneDb, hub: MemoryHub, notices: Notices;
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "solum-notices-"));
  db = new OneDb({ workspaceDir: dir });
  hub = new MemoryHub(dir);
  await Promise.all([hub.init(), new SchedulerEngine(db).init()]);
  notices = new Notices(db, hub);
});
afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

let runs = 0;
function ran(job: string, status: "ok" | "error" | "stopped", metrics: SchedulerRunRecord["metrics"] = {}, { at = "2030-01-01T00:00:00Z", summary = "Why" } = {}) {
  const id = `r${++runs}`;
  db.sqlite.prepare(
    `INSERT INTO scheduler_runs (id, job_id, job_name, job_type, owner, started_at, finished_at, status, summary, metrics)
     VALUES (?, ?, ?, ?, 'solum_daemon', ?, ?, ?, ?, ?)`,
  ).run(id, job, job, job, at, at, status, summary, JSON.stringify(metrics));
  return id;
}
const list = async (now?: Date) => (await notices.list(now)).notices;
const kinds = async () => (await list()).map(({ id, seen }) => [id, seen]);

describe("new models", () => {
  const catalog = (kind: "cli" | "local", ...models: CatalogModel[]) => [{ provider: kind === "cli" ? "codex" : "ollama", kind, models }];
  const first = new Date("2030-01-01T00:00:00Z"), second = new Date("2030-01-02T00:00:00Z"), third = new Date("2030-01-03T00:00:00Z");
  const path = () => join(dir, MODEL_UPDATES_FILE);

  it("are one notice for each check that found some, until the user has decided about all of them", async () => {
    const { snapshot } = diffModelCatalogs({ catalogs: catalog("cli", { id: "codex/a", version: "1" }), now: first });
    const then = diffModelCatalogs({ catalogs: catalog("cli", { id: "codex/a", version: "2" }, { id: "codex/b", name: "B" }, { id: "codex/c" }), snapshot, now: second });
    let state = emptyModelUpdateState();
    const store = (more = {}) => writeModelUpdatesFile(path(), { snapshot: then.snapshot, state, pending: then.suggestions, look: { at: second.toISOString(), programs: "x" }, ...more });
    store();
    const id = `new-models:${second.toISOString()}`;
    // Another version of a model that was there is no new model.
    expect(await list()).toMatchObject([{ id, kind: "new_models", at: second.toISOString(), seen: false, models: [{ provider: "codex", name: "B" }, { provider: "codex", name: "codex/c" }] }]);
    await notices.markSeen([id]);
    const [, b, c] = then.suggestions;
    state = ignoreModel(state, { ...b!, now: second });
    store();
    expect(await list()).toMatchObject([{ id, seen: true, models: [{ name: "codex/c" }] }]);
    // The next check does not see it any more, such as after its program was removed.
    store({ look: { at: third.toISOString(), programs: "x" } });
    expect(await list()).toEqual([]);
    store();
    state = ignoreModel(state, { ...c!, now: second });
    store();
    expect(await list()).toEqual([]);
  });

  it("are quiet while they are switched off, and about what the settings do not allow now", async () => {
    const before = diffModelCatalogs({ catalogs: [...catalog("cli", { id: "codex/a" }), ...catalog("local", { id: "ollama/a" })], now: first });
    const then = diffModelCatalogs({ catalogs: [...catalog("cli", { id: "codex/b" }), ...catalog("local", { id: "ollama/b" })], snapshot: before.snapshot, now: second });
    writeModelUpdatesFile(path(), { snapshot: then.snapshot, state: emptyModelUpdateState(), pending: then.suggestions, look: { at: second.toISOString(), programs: "" } });
    const names = async () => (await list()).flatMap((notice) => notice.kind === "new_models" ? notice.models.map(({ name }) => name) : []);
    expect(await names()).toEqual(["codex/b", "ollama/b"]);
    updateSettings(db, { privacy: { homeLocalOnly: true } });
    expect(await names()).toEqual(["ollama/b"]);
    updateSettings(db, { models: { newModelNotices: false } });
    expect(await names()).toEqual([]);
    // A damaged file is no reason for the bell to fail.
    updateSettings(db, { models: { newModelNotices: true }, privacy: { homeLocalOnly: false } });
    writeFileSync(path(), "{");
    expect(await list()).toEqual([]);
  });
});

describe("jobs", () => {
  it("are a notice while they fail, until they work again", async () => {
    expect(await list()).toEqual([]);
    const first = ran("nightly_maintenance", "error");
    expect(await list()).toMatchObject([{ kind: "job_failed", seen: false, job: { id: "nightly_maintenance", type: "nightly_maintenance" }, summary: "Why" }]);
    await notices.markSeen([`run:${first}`, "run:none"]);
    expect(await kinds()).toEqual([[`run:${first}`, true]]);
    expect(db.sqlite.prepare("SELECT COUNT(*) AS n FROM notices_seen").get()!.n).toBe(1);
    // The next night fails too, for the same reason. That is no news.
    ran("nightly_maintenance", "error");
    expect(await list()).toMatchObject([{ id: `run:${first}`, seen: true, runs: 2 }]);
    ran("nightly_maintenance", "ok");
    expect(await kinds()).toEqual([]);
  });

  it("are none while they are off, or the scheduler is paused", async () => {
    const id = `run:${ran("brief", "error")}`;
    updateSettings(db, { scheduler: { enabled: false } });
    expect(await kinds()).toEqual([]);
    updateSettings(db, { scheduler: { enabled: true } });
    expect(await kinds()).toEqual([[id, false]]);
    db.sqlite.exec("UPDATE scheduler_jobs SET enabled = 0 WHERE id = 'brief'");
    expect(await kinds()).toEqual([]);
  });

  it("are one when an eval scores below the user's mark, and had something to test", async () => {
    ran("retrieval_eval", "ok", { cases: 12, top1Pct: 40 });
    ran("answer_eval", "ok", { cases: 0, groundedPct: 0 });
    expect(await kinds()).toEqual([]);
    updateSettings(db, { scheduler: { evalAlertPct: 40 } });
    expect(await kinds()).toEqual([]);
    updateSettings(db, { scheduler: { evalAlertPct: 41 } });
    expect(await list()).toMatchObject([{ kind: "eval_low", score: 40, mark: 41, job: { type: "retrieval_eval" } }]);
  });

  it("are one when a case that the user saved fails, apart from the score, and not when it only got no answer", async () => {
    ran("answer_eval", "ok", { cases: 0, groundedPct: 0, savedCases: 2, savedPassed: 1, savedNotRun: 1 });
    expect(await kinds()).toEqual([]);
    ran("answer_eval", "ok", { cases: 4, groundedPct: 10, savedCases: 3, savedPassed: 1, savedNotRun: 1 });
    expect(await list()).toMatchObject([{ kind: "case_failed", failed: 1, cases: 3, job: { type: "answer_eval" } }]);
    updateSettings(db, { scheduler: { evalAlertPct: 50 } });
    expect((await list()).map(({ kind }) => kind).sort()).toEqual(["case_failed", "eval_low"]);
    ran("answer_eval", "ok", { cases: 4, groundedPct: 90, savedCases: 3, savedPassed: 3, savedNotRun: 0 });
    expect(await kinds()).toEqual([]);
  });
});

describe("an outage", () => {
  const START = Date.parse("2030-01-01T09:00:00Z"), hour = (n: number) => new Date(START + n * 3_600_000).toISOString();
  const signedOut = (n: number) => `Claude: Not logged in · Please run /login (request 7f3a9c2e-${1000 + n}, ${hour(n)})`;
  const fails = (job: string, n: number, summary = signedOut(n)) => ran(job, "error", {}, { at: hour(n), summary });
  const works = (job: string, n: number) => ran(job, "ok", {}, { at: hour(n) });
  const failed = async () => (await list(new Date(hour(48)))).filter((notice) => notice.kind === "job_failed");
  const own = (...names: string[]) => names.forEach((name) => db.sqlite.prepare("INSERT INTO scheduler_jobs (id, name, type, schedule, owner, enabled, description) VALUES (?, ?, 'own', '0 * * * *', 'solum_daemon', 1, '')").run(name, name));

  it("is one notice with its start and its count, however often the job runs, and seen stays seen", async () => {
    const first = fails("brief", 0), id = `run:${first}`;
    await notices.markSeen([id]);
    for (let n = 1; n < 10; n++) {
      fails("brief", n);
      expect(await failed()).toMatchObject([{ id, seen: true, since: hour(0), runs: n + 1, at: hour(n), job: { id: "brief" } }]);
    }
    // Also after a new start of solumd, which reads it all from the database.
    db.close(); db = new OneDb({ workspaceDir: dir }); notices = new Notices(db, hub);
    fails("brief", 10);
    expect(await failed()).toMatchObject([{ id, seen: true, runs: 11 }]);
    // A run that the user has stopped says nothing about it.
    ran("brief", "stopped", {}, { at: hour(11) });
    expect(await failed()).toMatchObject([{ id, seen: true, runs: 11 }]);
    works("brief", 12);
    expect(await failed()).toEqual([]);
  });

  it("is not over after one good run, and is another one after the job has worked for a while", async () => {
    const id = `run:${fails("brief", 0)}`;
    works("brief", 1); fails("brief", 2);
    expect(await failed()).toMatchObject([{ id, since: hour(0), runs: 2 }]);
    works("brief", 3); works("brief", 5); fails("brief", 6);
    expect(await failed()).toMatchObject([{ id, runs: 3 }]);
    works("brief", 7); works("brief", 10);
    expect(await failed()).toMatchObject([]);
    const later = fails("brief", 11);
    expect(await failed()).toMatchObject([{ id: `run:${later}`, since: hour(11), runs: 1, seen: false }]);
    // A job that runs once a day worked for one run in between.
    const daily = fails("retrieval_eval", 0, "Out of reach"); works("retrieval_eval", 24); fails("retrieval_eval", 48, "Out of reach");
    expect((await failed()).map(({ id }) => id)).toContain(`run:${daily}`);
  });

  it("is another one for another cause, which a time or a number is not", async () => {
    const id = `run:${fails("brief", 0, "The folder of 2030-01-01T09:00:00Z is gone after 3 tries.")}`;
    fails("brief", 1, "The folder of 2030-01-01T10:00:00Z is gone after 14 tries.");
    expect(await failed()).toMatchObject([{ id, runs: 2 }]);
    const other = `run:${fails("brief", 2)}`;
    expect(await failed()).toMatchObject([{ id: other, runs: 1, since: hour(2) }]);
    // The two take turns within hours. Both are known by now.
    fails("brief", 3, "The folder of 2030-01-01T12:00:00Z is gone after 1 tries.");
    expect(await failed()).toMatchObject([{ id, runs: 3 }]);
    fails("brief", 4);
    expect(await failed()).toMatchObject([{ id: other, runs: 2 }]);
  });

  it("is one for all jobs that fail because one program is signed out, by whichever way they ask it", async () => {
    own("a", "b", "c");
    // As a step that Auto ran for: once by what the program said, and then by what Solum knew before it asked.
    const auto = (job: string, n: number, reason: unknown) => {
      const run = fails(job, n, `No model in your Auto list could answer. Something ${n}`);
      db.sqlite.prepare("INSERT INTO scheduler_run_steps (run_id, position, job_id, step_id, step, state, summary, problem) VALUES (?, 0, ?, 'prompt', ?, 'error', 'No model', ?)")
        .run(run, job, JSON.stringify({ kind: "prompt", prompt: { name: job } }), JSON.stringify({ key: "No model in your Auto list could answer. {reasons}", params: { reasons: [{ key: "{name}: {reason}", params: { name: "claude", reason } }] } }));
      return run;
    };
    // An earlier version called it by another name.
    const direct = (job: string, n: number, name = "Claude Code") => {
      const run = fails(job, n);
      db.sqlite.prepare("INSERT INTO scheduler_run_steps (run_id, position, job_id, step_id, step, state, summary, problem) VALUES (?, 0, ?, 'prompt', '{}', 'error', ?, ?)")
        .run(run, job, signedOut(n), JSON.stringify({ key: "{name}: {reason}", params: { name, reason: `Not logged in · Please run /login ${n}` } }));
      return run;
    };
    const id = `run:${direct("a", 0, "Claude")}`;
    auto("b", 1, { key: "{name}: {reason}", params: { name: "Claude", reason: "Invalid API key · Please run /login" } });
    await notices.markSeen([id]);
    auto("b", 2, { key: "It is not signed in." }); direct("c", 3);
    expect(await failed()).toEqual([expect.objectContaining({ id, seen: true, since: hour(0), runs: 4, job: { id: "c", type: "own", name: "c" }, others: [{ id: "b", type: "own", name: "b" }, { id: "a", type: "own", name: "a" }], signIn: ["Claude Code"] })]);
    // The one that failed first works again. It is still the same outage for the others.
    works("a", 4);
    expect(await failed()).toMatchObject([{ id, seen: true, since: hour(1), runs: 3, others: [{ id: "b" }] }]);
    works("b", 5); works("c", 5);
    expect(await failed()).toEqual([]);
    works("c", 10);
    // It worked for a while, so this is another one.
    const later = direct("c", 30);
    expect(await failed()).toMatchObject([{ id: `run:${later}`, seen: false }]);
  });

  it("is not hidden by a job that is off since then, and stays seen while that one is off", async () => {
    own("a", "b");
    const id = `run:${fails("a", 0)}`;
    await notices.markSeen([id]);
    db.sqlite.exec("UPDATE scheduler_jobs SET enabled = 0 WHERE id = 'a'");
    const now = new Date(hour(0)), later = new Date(now.getTime() + 200 * 86_400_000);
    expect(await list(now)).toEqual([]);
    expect(await list(later)).toEqual([]);
    const other = `run:${fails("b", 40)}`;
    expect(await failed()).toMatchObject([{ id: other, seen: false, job: { id: "b" } }]);
    works("b", 41);
    db.sqlite.exec("UPDATE scheduler_jobs SET enabled = 1 WHERE id = 'a'");
    expect(await list(later)).toMatchObject([{ id, seen: true }]);
  });

  it("is a score below the mark too, once", async () => {
    updateSettings(db, { scheduler: { evalAlertPct: 60 } });
    const scores = (n: number, top1Pct: number) => ran("retrieval_eval", "ok", { cases: 12, top1Pct }, { at: hour(n) });
    const id = `run:${scores(0, 40)}`;
    await notices.markSeen([id]);
    scores(24, 45); scores(48, 41);
    expect(await list()).toMatchObject([{ kind: "eval_low", id, seen: true, score: 41, mark: 60, at: hour(48) }]);
    scores(72, 80); scores(96, 80);
    expect(await list()).toEqual([]);
    const again = scores(120, 30);
    expect(await list()).toMatchObject([{ id: `run:${again}`, seen: false }]);
  });
});

describe("memory proposals", () => {
  const propose = async (path: string, provenance: "agent_service" | "user_direct", more: Partial<Parameters<typeof hub.proposeWrite>[0]> = {}) => hub.proposeWrite({
    path, layer: "ltm", mode: "replace", content: "x", baseRevision: (await hub.status()).currentRevision, authorModel: "claude", provenance, evidenceRefs: [], ...more,
  });

  it("are a notice until they are decided, except the user's own", async () => {
    const { id } = await propose("02-ltm/a.md", "agent_service");
    await propose("02-ltm/b.md", "user_direct");
    expect(await list()).toMatchObject([{ kind: "proposal", title: "a", change: "new", authorModel: "claude", seen: false }]);
    await notices.markSeen((await list()).map((notice) => notice.id));
    // While the folder is away, nothing is known about it. What was seen stays seen.
    await hub.markUnavailable("memory-forest", "/gone");
    expect(await notices.list()).toEqual({ notices: [], unchecked: ["memory-forest"] });
    await hub.useFolder("memory-forest", join(dir, "memory-forest"));
    expect((await list()).map(({ seen }) => seen)).toEqual([true]);
    await hub.rejectWrite(id, "user_direct");
    expect(await list()).toEqual([]);
  });

  it("name the page as the user knows it, and say what would happen to it", async () => {
    const mine = await propose("02-ltm/trips.md", "user_direct", { content: "# Travel\n\nBy train.\n" });
    await hub.commitWrite(mine.id, "desktop_ui", "user_direct");
    const read = vi.spyOn(hub.active, "read");
    await propose("02-ltm/trips.md", "agent_service", { mode: "append", content: "- A window seat.", agent: "claude-code" });
    await propose("02-ltm/trips.md", "agent_service", { content: "# Trips\n" });
    await propose("02-ltm/boats.md", "agent_service", { mode: "append", content: "# Boats\n" });
    const said = async () => (await list()).map((notice) => notice.kind === "proposal" && [notice.title, notice.change, notice.agent]).sort();
    expect(await said()).toEqual([["Boats", "new", undefined], ["Travel", "add", "claude-code"], ["Travel", "change", undefined]]);
    // The bell looks every minute, and nothing of this can be another one by then.
    expect(read).toHaveBeenCalledTimes(3);
    await said();
    expect(read).toHaveBeenCalledTimes(3);
  });
});

describe("another memory", () => {
  it("is looked at too, and named when it does not answer", async () => {
    await hub.getAdapter("llm-wiki").proposeWrite({
      path: "entities/a.md", layer: "wiki", mode: "replace", content: "x", baseRevision: (await hub.getAdapter("llm-wiki").status()).currentRevision,
      authorModel: "claude", provenance: "agent_service", evidenceRefs: [],
    });
    expect(hub.activeKind).toBe("memory-forest");
    expect(await notices.list()).toMatchObject({ notices: [{ kind: "proposal", system: "llm-wiki", title: "a" }], unchecked: [] });
    await hub.markUnavailable("llm-wiki", "/gone");
    expect(await notices.list()).toEqual({ notices: [], unchecked: ["llm-wiki"] });
  });
});

describe("the budget", () => {
  const now = new Date(2030, 0, 10, 12);
  const spend = (costUsd: number) => new UsageLog(db).record({
    at: now.toISOString(), model: "claude", task: "chat", reason: "", status: "ok", inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, usageSource: "measured", durationMs: 1, costUsd,
  });

  it("is a notice once at the warning mark and once at the limit, and again in the next period", async () => {
    spend(8);
    expect(await list(now)).toEqual([]);
    updateSettings(db, { models: { monthlyBudgetUsd: 10 } });
    const [warning] = await list(now);
    expect(warning).toMatchObject({ kind: "budget", usedUp: false, spentUsd: 8, limitUsd: 10, at: now.toISOString() });
    await notices.markSeen([warning!.id], now);
    spend(1);
    expect(await list(now)).toMatchObject([{ id: warning!.id, seen: true, spentUsd: 9 }]);
    spend(1);
    expect(await list(now)).toMatchObject([{ usedUp: true, seen: false }]);
    expect(await list(new Date(2030, 1, 10))).toEqual([]);
  });

  it("forgets what was seen only when it is long over", async () => {
    spend(10);
    updateSettings(db, { models: { monthlyBudgetUsd: 10 } });
    await notices.markSeen((await list(now)).map(({ id }) => id), now);
    const left = () => db.sqlite.prepare("SELECT COUNT(*) AS n FROM notices_seen").get()!.n;
    // It is over from the first look at which it is not there, however late that is.
    await list(new Date(2031, 1, 10));
    expect(left()).toBe(1);
    await list(new Date(2031, 4, 1));
    expect(left()).toBe(1);
    await list(new Date(2031, 5, 10));
    expect(left()).toBe(0);
  });

  it("does not take what it could not look at for over, also after Solum was closed for long", async () => {
    const day = (n: number) => new Date(2030, 0, 1 + n);
    const run = `run:${ran("brief", "error")}`;
    await hub.proposeWrite({
      path: "02-ltm/a.md", layer: "ltm", mode: "replace", content: "x", baseRevision: (await hub.status()).currentRevision, authorModel: "claude", provenance: "agent_service", evidenceRefs: [],
    });
    const ids = (await list(day(0))).map(({ id }) => id);
    expect(ids).toHaveLength(2);
    await notices.markSeen(ids, day(0));
    // Closed for half a year. The first looks after that find the folder away and the scheduler paused, and so do those a year later.
    await hub.markUnavailable("memory-forest", "/gone");
    updateSettings(db, { scheduler: { enabled: false } });
    for (const n of [180, 181, 600]) expect(await notices.list(day(n))).toEqual({ notices: [], unchecked: ["memory-forest"] });
    await hub.useFolder("memory-forest", join(dir, "memory-forest"));
    updateSettings(db, { scheduler: { enabled: true } });
    expect((await list(day(601))).map(({ id, seen }) => [id, seen]).sort()).toEqual(ids.map((id) => [id, true]).sort());
    // One that was away for a while and came back starts from nothing again.
    db.sqlite.exec("UPDATE scheduler_jobs SET enabled = 0 WHERE id = 'brief'");
    await list(day(800));
    db.sqlite.exec("UPDATE scheduler_jobs SET enabled = 1 WHERE id = 'brief'");
    expect((await list(day(801))).find(({ id }) => id === run)).toMatchObject({ seen: true });
  });
});

it("tells once when the list of a memory was damaged and what waited in it is gone", async () => {
  writeFileSync(join(hub.getAdapter("llm-wiki").rootDir, ".solum-meta/state.json"), "");
  await hub.init();
  const [notice] = await list();
  expect(notice).toMatchObject({ kind: "memory_list", system: "llm-wiki", seen: false, file: expect.stringContaining("state-damaged-") });
  await notices.markSeen([notice!.id]);
  await hub.init();
  expect(await list()).toEqual([{ ...notice, seen: true }]);
  // The file stays for good, and the notice does not.
  expect(await list(new Date(Date.now() + 31 * 86_400_000))).toEqual([]);
});

describe("runs that came late", () => {
  const now = new Date("2030-01-02T00:00:00Z");
  const late = (job: string, value: RunLate, status: "ok" | "error" = "ok") => {
    const id = ran(job, status);
    db.sqlite.prepare("UPDATE scheduler_runs SET late = ? WHERE id = ?").run(JSON.stringify(value), id);
    return id;
  };
  const due = "2029-12-31T08:00:00.000Z", until = "2029-12-31T23:00:00.000Z";

  it("are one notice for all that were held up by the same thing, for as long as they are the last ones", async () => {
    const brief = late("brief", { due, missed: 2, why: "asleep", since: "2029-12-30T20:00:00.000Z", until });
    const night = late("nightly_maintenance", { due: "2029-12-31T02:00:00.000Z", why: "asleep", since: "2029-12-30T20:00:00.000Z", until });
    const [notice, ...more] = await list(now);
    expect(more).toEqual([]);
    expect(notice).toMatchObject({ id: `late:asleep:${until}`, kind: "jobs_late", seen: false, why: "asleep", since: "2029-12-30T20:00:00.000Z", until });
    expect(notice).toHaveProperty("jobs", expect.arrayContaining([expect.objectContaining({ id: "brief", type: "brief", run: brief, due, missed: 2 }), expect.objectContaining({ id: "nightly_maintenance", run: night, due: "2029-12-31T02:00:00.000Z" })]));
    await notices.markSeen([notice!.id], now);
    // Another one that waited for the same thing is no new notice.
    late("retrieval_eval", { due, why: "asleep", since: "2029-12-30T20:00:00.000Z", until });
    expect(await list(now)).toMatchObject([{ id: notice!.id, seen: true, jobs: [{}, {}, {}] }]);
    for (const job of ["brief", "nightly_maintenance", "retrieval_eval"]) ran(job, "ok");
    expect(await list(now)).toEqual([]);
  });

  it("are told without a reason when there is none, not at all when Solum was at work, and for a week", async () => {
    const id = late("brief", { due });
    late("nightly_maintenance", { due, why: "busy" });
    const [notice, ...more] = await list(now);
    expect([notice!.id, more]).toEqual([`late:${id}`, []]);
    expect(notice).not.toHaveProperty("why");
    expect(await list(new Date("2030-01-09T00:00:00Z"))).toEqual([]);
    updateSettings(db, { scheduler: { enabled: false } });
    expect(await list(now)).toEqual([]);
  });

  it("stand beside the failure of the same run", async () => {
    late("brief", { due, why: "started", until }, "error");
    expect((await list(now)).map(({ kind }) => kind).sort()).toEqual(["job_failed", "jobs_late"]);
  });
});

it("tells once for each agent that asks for the memory, until it is answered, and again when it asks anew", async () => {
  let at = new Date("2030-01-01T10:00:00Z");
  const grants = new ForestReadGrants(db, () => at), all = { scope: { kind: "all" } } as const;
  expect(await list()).toEqual([]);
  expect(db.sqlite.prepare("SELECT name FROM sqlite_schema WHERE name LIKE 'forest_read%'").all()).toEqual([]);
  grants.requestPrompt("claude-code", { agentName: "claude-code" }); grants.requestPrompt("claude-code", { agentName: "claude-code" }); grants.requestPrompt("codex");
  const asks = await list();
  expect(asks).toHaveLength(2);
  expect(asks).toContainEqual({ id: "forest-ask:claude-code:2030-01-01T10:00:00.000Z", kind: "forest_ask", at: at.toISOString(), agentId: "claude-code", agent: "claude-code", seen: false });
  await notices.markSeen(asks.map(({ id }) => id));
  expect((await list()).map(({ seen }) => seen)).toEqual([true, true]);
  grants.declinePrompt("codex"); grants.grant("claude-code", { ...all, expiresAt: "2030-01-02T00:00:00Z" });
  expect(await list()).toEqual([]);
  // Its permission has ended by itself, so what was seen before says nothing about this ask. One that got a no does not come back.
  at = new Date("2030-01-03T10:00:00Z"); grants.requestPrompt("claude-code"); grants.requestPrompt("codex");
  expect(await kinds()).toEqual([["forest-ask:claude-code:2030-01-03T10:00:00.000Z", false]]);
});

describe("Tasks", () => {
  const now = new Date("2030-01-02T00:00:00Z");
  function ended(title: string, state: "finished" | "uncertain" | "running", workers: string[], at: string | null = "2030-01-01T12:00:00.000Z", admission = "admitted") {
    const { id } = db.createRecord({ type: "task", title, provenance: "user_direct" }), run = `run-${title}`;
    db.sqlite.prepare("INSERT INTO task_admissions (id, submission_id, workspace_key, request_digest, record_id, policy_revision, state, created_at, updated_at) VALUES (?, ?, 'w', 'd', ?, 'p', ?, '2030-01-01', '2030-01-01')").run(run, run, id, admission);
    db.sqlite.prepare("INSERT INTO task_api_starts (run_id, workspace, state, reserved_cost, started_at, finished_at) VALUES (?, 'w', ?, 0, '2030-01-01', ?)").run(run, state, at);
    workers.forEach((worker, index) => db.sqlite.prepare("INSERT INTO task_dispatch_workers (run_id, worker_id, ordinal, state) VALUES (?, ?, ?, ?)").run(run, `${index}`, index, worker));
    return id;
  }
  const tasks = async (at = now) => (await list(at)).flatMap((notice) => notice.kind === "task_ended" ? [[notice.title, notice.outcome]] : []).sort();

  it("say once how they ended, and nothing while they run or after the user cancelled them", async () => {
    expect(await tasks()).toEqual([]);
    new TaskAdmissions(db); new TaskDispatch(db); installTaskLifecycleSchema(db);
    const good = ended("good", "finished", ["succeeded", "succeeded"]);
    ended("bad", "finished", ["failed", "failed"]); ended("half", "finished", ["succeeded", "failed"]);
    ended("cut", "finished", ["succeeded", "held"]);
    db.sqlite.exec("UPDATE task_api_starts SET cut_off = 1 WHERE run_id = 'run-cut'");
    ended("going", "running", ["sending"], null);
    ended("cancelled", "finished", ["succeeded", "cancelled"], undefined, "cancelled");
    // As an older version left them: one that it had not seen the end of, and one that the user had cancelled.
    ended("old", "uncertain", ["succeeded", "sending"]); ended("old cancelled", "uncertain", ["cancelled"], undefined, "cancelled");
    expect(await tasks()).toEqual([["bad", "failed"], ["cut", "interrupted"], ["good", "done"], ["half", "partly"], ["old", "interrupted"]]);
    expect(await list(now)).toContainEqual({ id: "task:run-good", kind: "task_ended", at: "2030-01-01T12:00:00.000Z", seen: false, recordId: good, title: "good", outcome: "done" });
    await notices.markSeen(["task:run-good"], now);
    expect((await list(now)).find(({ id }) => id === "task:run-good")!.seen).toBe(true);
    // One that was run again is told again when it ends.
    db.sqlite.exec("UPDATE task_api_starts SET again = 1, cut_off = 0 WHERE run_id = 'run-good'");
    expect((await list(now)).find((notice) => notice.kind === "task_ended" && notice.recordId === good)).toMatchObject({ id: "task:run-good:1", seen: false, outcome: "done" });
    db.deleteRecord(good);
    expect(await tasks()).toEqual([["bad", "failed"], ["cut", "interrupted"], ["half", "partly"], ["old", "interrupted"]]);
    expect(await tasks(new Date("2030-01-09T00:00:00Z"))).toEqual([]);
  });

  it("wait for the user only where a job has put them down, and not when they ordered them themselves", async () => {
    const admissions = new TaskAdmissions(db); new TaskDispatch(db); installTaskLifecycleSchema(db);
    const admit = (submissionId: string, place: { at: "here" } | { at: "provider"; name: string }) => {
      const route = { destination: { model: "fixture/model", place }, fallback: [], inputs: [{ kind: "direct_request" as const, id: submissionId }] };
      return admissions.admit({ submissionId, title: submissionId, request: "Do it", plan: { main: route, workers: [{ ...route, id: "w", role: "r", instruction: "i", dependsOn: [], deadlineMs: 1 }], maxConcurrent: 1, localOnly: place.at === "here" } });
    };
    admit("planner:chat", { at: "here" }); const out = admit("job:one:run", { at: "provider", name: "Fixture" }), here = admit("job:two:run", { at: "here" });
    const waiting = async () => (await list()).flatMap((notice) => notice.kind === "task_waiting" ? [notice.recordId] : []).sort();
    expect(await waiting()).toEqual([out.recordId, here.recordId].sort());
    updateSettings(db, { privacy: { homeLocalOnly: true } }); expect(await waiting()).toEqual([here.recordId]);
    admissions.cancel(here.id); updateSettings(db, { privacy: { homeLocalOnly: false } }); expect(await waiting()).toEqual([out.recordId]);
    db.updateRecord(out.recordId, { status: "done" }, "desktop_ui"); expect(await waiting()).toEqual([]);
  });
});

describe("What is due", () => {
  it("is one notice for all that came together, with the time of the next, and goes when it is done", async () => {
    const at = (minutes: number) => new Date(Date.now() + minutes * 60_000), task = (title: string, minutes: number) => db.createRecord({ type: "task", title, dueAt: at(minutes).toISOString(), provenance: "user_direct" });
    const one = task("One", 5), two = task("Two", 5); task("Three", 60);
    expect(await notices.list()).toMatchObject({ notices: [], nextAt: one.dueAt! < two.dueAt! ? one.dueAt : two.dueAt });
    const [notice] = await list(at(6));
    expect(notice).toMatchObject({ kind: "due", when: "now", seen: false, records: [{ id: one.id, title: "One", type: "task" }, { id: two.id }] });
    await notices.markSeen([notice!.id], at(6));
    db.updateRecord(one.id, { status: "done" }, "desktop_ui");
    expect(await list(at(7))).toMatchObject([{ id: notice!.id, seen: true, records: [{ id: two.id }] }]);
    db.updateRecord(two.id, { status: "done" }, "desktop_ui");
    expect(await list(at(7))).toEqual([]);
  });
});

it("says once for each network that devices cannot come in from there, while the user lets them in from another one", async () => {
  const home = { on: true, key: "k", salt: "s", networks: ["home"] }, set = (more: object) => db.setSetting("devices.home", { ...home, ...more });
  set({}); expect(await kinds()).toEqual([]);
  set({ away: { id: "cafe", since: "2030-01-01T00:00:00.000Z" } }); expect(await list()).toMatchObject([{ id: "devices-elsewhere:cafe", kind: "devices_elsewhere", at: "2030-01-01T00:00:00.000Z", seen: false }]);
  await notices.markSeen(["devices-elsewhere:cafe"]);
  set({}); expect(await kinds()).toEqual([]);
  set({ away: { id: "cafe", since: "2030-01-02T00:00:00.000Z" } }); expect(await kinds()).toEqual([["devices-elsewhere:cafe", true]]);
  set({ away: { id: "train", since: "2030-01-02T00:00:00.000Z" } }); expect(await kinds()).toEqual([["devices-elsewhere:train", false]]);
  set({ on: false, away: { id: "train", since: "2030-01-02T00:00:00.000Z" } }); expect(await kinds()).toEqual([]);
});
