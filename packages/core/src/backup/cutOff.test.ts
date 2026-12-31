import { existsSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { OneDb } from "../db/oneDb.js";
import { MemoryHub } from "../memory/memoryHub.js";
import { SchedulerEngine } from "../scheduler/scheduler.js";
import { updateSettings } from "../settings/settings.js";
import { createBackup } from "./backup.js";
import { noteUnfinished, removeCutOff, unknownUnfinished } from "./cutOff.js";

let base: string, workspace: string, folder: string, db: OneDb;
beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), "solum-cut-off-"));
  workspace = join(base, "workspace"); folder = join(base, "disk", "backups");
  mkdirSync(folder, { recursive: true });
  db = new OneDb({ workspaceDir: workspace });
});
afterEach(() => {
  try { db.close(); } catch { /* Closed by the test. */ }
  rmSync(base, { recursive: true, force: true });
});

const NAME = (n: number) => `.solum-backup-20300101-00000${n}-0a1b2c3d.partial`;
/** What a backup has written when the process ends. */
const cut = (path: string, workspaceOf = db) => { const end = noteUnfinished(workspaceOf, path); mkdirSync(path); writeFileSync(join(path, "solum.db"), "all of it"); return end; };
const notes = () => readdirSync(join(workspace, "locks")).filter((name) => name.endsWith(".partial"));
const partial = () => readdirSync(folder).filter((name) => name.endsWith(".partial"));
/** Slow enough to do something in the middle. */
const fill = () => {
  db.createRecord({ id: "a", type: "note", title: "a", provenance: "user_direct" });
  for (let i = 0; i < 60; i++) db.addAttachment({ name: "a.txt", bytes: Buffer.from(`${i}`), recordId: "a" });
};
const begun = async () => { while (!partial().some((name) => existsSync(join(folder, name, "uploads")))) await new Promise(setImmediate); };

it("removes what a stop has left before the next backup, also in the folder from before, and nothing that is being written", async () => {
  const before = join(base, "disk", "before");
  mkdirSync(before);
  cut(join(folder, NAME(1)))(false);
  cut(join(before, NAME(2)))(false);
  const writing = cut(join(folder, NAME(3)));
  const { name } = await createBackup(db, folder);
  expect([readdirSync(folder).sort(), readdirSync(before), notes()]).toEqual([[NAME(3), name], [], [NAME(3).slice(1)]]);
  writing(false);
  await removeCutOff(db);
  expect([readdirSync(folder), notes()]).toEqual([[name], []]);
});

it("leaves one alone that this workspace did not write, and names it", async () => {
  // Another computer with a copy of the same workspace has the same id, but not its locks.
  const other = new OneDb({ workspaceDir: join(base, "other") });
  const writing = cut(join(folder, NAME(1)), other);
  cut(join(folder, NAME(2)))(false);
  mkdirSync(join(folder, ".solum-export-20300101-000000-0a1b2c3d.partial")); mkdirSync(join(folder, ".mine.partial"));
  expect(await unknownUnfinished(db, folder)).toEqual([NAME(1)]);
  await createBackup(db, folder);
  expect(partial().sort()).toEqual([".mine.partial", NAME(1), ".solum-export-20300101-000000-0a1b2c3d.partial"].sort());
  writing(false);
  other.close();
});

it("remembers one on a disk that is away, and removes it when the disk is back", async () => {
  cut(join(folder, NAME(1)))(false);
  renameSync(join(base, "disk"), join(base, "away"));
  await removeCutOff(db);
  expect(notes()).toHaveLength(1);
  renameSync(join(base, "away"), join(base, "disk"));
  await removeCutOff(db);
  expect([readdirSync(folder), notes()]).toEqual([[], []]);
});

it("ends at once when it is told to, and leaves nothing", async () => {
  fill();
  const stop = new AbortController(), making = createBackup(db, folder, { signal: stop.signal });
  await begun();
  stop.abort("halt");
  await expect(making).rejects.toThrow("Solum was stopped while this backup was made, so it was thrown away.");
  expect([readdirSync(folder), notes()]).toEqual([[], []]);
});

it("is in the history when Solum ends or the user stops the job, and also when nobody lived to write it down", async () => {
  fill();
  updateSettings(db, { advanced: { backupDir: folder } });
  const hub = new MemoryHub(workspace), engine = new SchedulerEngine(db);
  await Promise.all([hub.init(), engine.init()]);
  await engine.toggleJob("backup", true);
  let run = engine.runJobNow("backup", hub);
  await begun();
  engine.stopRun("backup");
  expect(await run).toMatchObject({ status: "stopped", summary: "You stopped this run." });
  run = engine.runJobNow("backup", hub);
  await begun();
  engine.halt();
  expect(await run).toMatchObject({ status: "error", summary: "Solum was stopped in the middle of this run.", problems: [{ key: "Solum was stopped in the middle of this run." }] });
  expect(readdirSync(folder)).toEqual([]);
  db.sqlite.prepare("INSERT INTO scheduler_open_runs (job_id, run_id, started_at) VALUES ('backup', 'killed', '2030-01-01T00:00:00.000Z')").run();
  await new SchedulerEngine(db).init();
  const [last] = await engine.listRuns(1, "backup");
  expect(last).toMatchObject({ id: "killed", status: "error", summary: "Solum was stopped or could not go on in the middle of this run." });
  expect(last).not.toHaveProperty("steps");
});
