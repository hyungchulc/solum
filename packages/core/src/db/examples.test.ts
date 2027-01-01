import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { RecordSearch } from "./recordSearch.js";
import { RecordTrash } from "./recordTrash.js";
import { OneDb } from "./oneDb.js";
import { EXAMPLE_DASHBOARD_ID, examplesState, isExampleRecord, keepExamples, removeExamples, seedExamples, undoRemoveExamples } from "./examples.js";
import { exportAll } from "../transfer/exportAll.js";
import { MemoryHub } from "../memory/memoryHub.js";

let dir: string, db: OneDb;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "solum-examples-"));
  db = new OneDb({ workspaceDir: dir });
});
afterEach(() => {
  try { db.close(); } catch { /* Closed by a test. */ }
  rmSync(dir, { recursive: true, force: true });
});

const ownTask = () => db.createRecord({ type: "task", title: "My own task", provenance: "user_direct" });

describe("examples of a new workspace", () => {
  it("stay out until asked for, then come as 13 examples with the example dashboard", () => {
    expect(examplesState(db)).toEqual({ count: 0, ask: false });
    expect(seedExamples(db)).toBe(true);
    expect(db.listRecords()).toHaveLength(13);
    for (const record of db.listRecords()) expect(isExampleRecord(record)).toBe(true);
    expect(examplesState(db)).toEqual({ count: 13, ask: false });
    expect(db.listDashboards()).toMatchObject([{ id: EXAMPLE_DASHBOARD_ID }]);
    expect(seedExamples(db)).toBe(false);
    expect(db.listRecords()).toHaveLength(13);
  });

  it("leaves their numbers out of the dashboard while their rows are still shown", () => {
    seedExamples(db);
    const sample = db.evaluateDashboard(EXAMPLE_DASHBOARD_ID)!;
    const kpi = Object.fromEntries(sample.widgets.filter((w) => w.kind === "kpi").map((w) => [w.id, w.kind === "kpi" ? w.value : -1]));
    expect(kpi).toEqual({ "tasks-total": 0, "tasks-overdue": 0, "tasks-completed": 0 });
    const bar = sample.widgets.find((w) => w.kind === "status_bar")!;
    expect(bar.kind === "status_bar" && bar.total).toBe(0);
    const projects = sample.widgets.find((w) => w.id === "active-projects")!;
    expect(projects.kind === "record_list" && projects.records.map((r) => isExampleRecord(r))).toEqual([true]);
    const events = sample.widgets.find((w) => w.id === "upcoming-events")!;
    expect(events.kind === "timeline" && events.items.length).toBe(4);

    ownTask();
    const after = db.evaluateDashboard(EXAMPLE_DASHBOARD_ID)!;
    const total = after.widgets.find((w) => w.id === "tasks-total")!;
    expect(total.kind === "kpi" && total.value).toBe(1);
  });

  it("asks once with the first own record, and Keep is remembered", () => {
    seedExamples(db);
    expect(examplesState(db).ask).toBe(false);
    ownTask();
    expect(examplesState(db)).toEqual({ count: 13, ask: true });
    keepExamples(db);
    expect(examplesState(db)).toEqual({ count: 13, ask: false });
  });

  it("removes every untouched example and the example dashboard for good, and keeps a changed one", async () => {
    seedExamples(db);
    const changed = db.listRecords().find((r) => r.title === "Draft the landing page copy")!;
    await sleep(5);
    db.updateRecord(changed.id, { status: "todo" }, "you");
    ownTask();
    const search = new RecordSearch(db);
    expect((await search.search("landing")).length).toBeGreaterThan(0);

    const result = removeExamples(db);
    expect(result.removed).toBe(12);
    expect(result.undo).toBeTruthy();
    expect(db.listRecords().map((r) => r.title).sort()).toEqual(["Draft the landing page copy", "My own task"]);
    expect(isExampleRecord(db.getRecord(changed.id)!)).toBe(false);
    expect(db.listDashboards()).toEqual([]);
    expect(new RecordTrash(db).list().total).toBe(0);
    expect((await search.search("landing")).map((hit) => hit.title)).toEqual(["Draft the landing page copy"]);
    expect((await search.search("Weekly kickoff")).length).toBe(0);
    expect(examplesState(db)).toEqual({ count: 0, ask: false });

    // Nothing of them is in an export either.
    const folder = mkdtempSync(join(tmpdir(), "solum-examples-export-"));
    try {
      const hub = new MemoryHub(dir);
      await hub.init();
      const out = await exportAll(db, { folder });
      const records = readFileSync(join(out.folder, "data/records.json"), "utf8");
      expect(records).not.toContain("Website refresh");
      expect(records).not.toContain("Welcome to Solum");
      expect(readFileSync(join(out.folder, "data/dashboards.json"), "utf8")).not.toContain("This week");
      const files = readdirSync(join(out.folder, "notes"), { recursive: true }) as string[];
      expect(files.join("\n")).not.toMatch(/landing-page|welcome/i);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });

  it("undoes a removal with the same records, ids and dashboard", () => {
    seedExamples(db);
    const before = db.listRecords().map((r) => r.id).sort();
    const { undo } = removeExamples(db);
    expect(undo).toBeTruthy();
    expect(undoRemoveExamples(db, "not-a-token")).toBeNull();
    expect(undoRemoveExamples(db, undo!)).toBe(13);
    expect(db.listRecords().map((r) => r.id).sort()).toEqual(before);
    expect(db.listDashboards()).toMatchObject([{ id: EXAMPLE_DASHBOARD_ID }]);
    expect(undoRemoveExamples(db, undo!)).toBeNull();
  });
});
