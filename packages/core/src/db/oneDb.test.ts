import { chmodSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Worker } from "node:worker_threads";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { assertExecutionAllowed } from "../security/provenanceGate.js";
import type { DashboardWidgetSpec } from "../types.js";
import { DATA_FORMAT, NewerDataError, OneDb, type CreateRecordInput } from "./oneDb.js";
import { setPartOf } from "./recordLinks.js";

let dir: string;
let db: OneDb;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "solum-db-"));
  db = new OneDb({ workspaceDir: dir });
});

afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

const add = (input: Partial<CreateRecordInput> = {}) =>
  db.createRecord({ type: "task", title: "Task", provenance: "user_direct", ...input });

describe("schema", () => {
  it("uses WAL and creates every table", () => {
    expect(db.sqlite.prepare("PRAGMA journal_mode").get()).toEqual({ journal_mode: "wal" });
    const names = db.sqlite
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all()
      .map((row) => row.name);
    expect(names).toEqual(
      expect.arrayContaining([
        "records",
        "attachments",
        "dashboards",
        "scheduler_jobs",
        "scheduler_runs",
        "security_audit",
        "settings",
      ]),
    );
  });
});

describe("the form of the database", () => {
  /** As the app reads it, from the head of the file and without SQLite. */
  const inFile = () => readFileSync(join(dir, "solum.db")).readUInt32BE(60);

  it("is a number in the file itself, also while the database is open, and one from before gets it", () => {
    expect(inFile()).toBe(DATA_FORMAT);
    db.sqlite.exec("PRAGMA user_version = 0");
    db.close();
    db = new OneDb({ workspaceDir: dir });
    expect(inFile()).toBe(DATA_FORMAT);
  });

  it("that a newer Solum has made is not opened, and nothing in it changes", () => {
    db.sqlite.exec(`PRAGMA user_version = ${DATA_FORMAT + 1}`);
    db.close();
    const before = readFileSync(join(dir, "solum.db"));
    expect(() => new OneDb({ workspaceDir: dir })).toThrow(NewerDataError);
    expect(readFileSync(join(dir, "solum.db"))).toEqual(before);
    const file = new DatabaseSync(join(dir, "solum.db"));
    file.exec(`PRAGMA user_version = ${DATA_FORMAT}`);
    file.close();
    db = new OneDb({ workspaceDir: dir });
  });

  it("is waited for while another program has the database locked, as one does that opens or closes it", async () => {
    db.close();
    // A thread of its own, because an opening holds up the one that it is in.
    const other = new Worker(`
      const { DatabaseSync } = require("node:sqlite"), { parentPort, workerData } = require("node:worker_threads");
      const db = new DatabaseSync(workerData);
      db.exec("PRAGMA locking_mode = EXCLUSIVE; BEGIN EXCLUSIVE; CREATE TABLE held (id INTEGER)");
      parentPort.postMessage("held");
      setTimeout(() => { db.exec("ROLLBACK"); db.close(); }, 400);
    `, { eval: true, workerData: join(dir, "solum.db") });
    const ended = new Promise((done) => other.once("exit", done));
    try {
      await new Promise((done, failed) => { other.once("message", done); other.once("error", failed); });
      // The first question is about its form, and it has to wait too.
      db = new OneDb({ workspaceDir: dir });
      expect(db.sqlite.prepare("PRAGMA busy_timeout").get()).toEqual({ timeout: 5000 });
      expect(inFile()).toBe(DATA_FORMAT);
    } finally {
      await ended;
    }
  });
});

describe("rights", () => {
  // Windows has no file modes. Who may read a file there is #239.
  it.skipIf(process.platform === "win32")("keeps a new and an older database from other accounts", () => {
    const rights = () => readdirSync(dir).filter((name) => name.startsWith("solum.db")).map((name) => [name, statSync(join(dir, name)).mode & 0o777]);
    const all = [["solum.db", 0o600], ["solum.db-shm", 0o600], ["solum.db-wal", 0o600]];
    expect(rights()).toEqual(all);
    for (const [name] of all) chmodSync(join(dir, name as string), 0o644);
    const again = new OneDb({ workspaceDir: dir });
    expect(rights()).toEqual(all);
    again.close();
  });
});

describe("records", () => {
  it("creates with defaults and persists across reopen", () => {
    const record = add({ tags: ["a"], properties: { nested: { n: 1 } }, dueAt: "2030-01-01" });
    expect(record).toMatchObject({ body: "", status: "inbox", priority: "medium", attachments: [] });
    expect(record).not.toHaveProperty("startAt");
    db.close();
    db = new OneDb({ workspaceDir: dir });
    expect(db.getRecord(record.id)).toEqual(record);
  });

  it("updates given fields, clears dates with null and keeps provenance", () => {
    const { id } = add({ body: "keep", dueAt: "2030-01-01", provenance: "web" });
    const patch = { title: "New", dueAt: null, provenance: "user_direct" };
    const updated = db.updateRecord(id, patch);
    expect(updated).toMatchObject({ title: "New", body: "keep", provenance: "web" });
    expect(updated).not.toHaveProperty("dueAt");
    expect(db.updateRecord("missing", { title: "x" })).toBeNull();
  });

  it("deletes", () => {
    const { id } = add();
    expect(db.deleteRecord(id)).toBe(true);
    expect(db.getRecord(id)).toBeNull();
    expect(db.deleteRecord(id)).toBe(false);
  });

  it("has at hand every record, but of the captures the newest and those with a star, a status or a link", () => {
    const add = (id: string, minute: number, type: "capture" | "note" = "capture") =>
      db.createRecord({ id, type, title: id, startAt: new Date(Date.UTC(2026, 11, 1, 9, minute)).toISOString(), provenance: "ocr" });
    for (const [i, id] of ["plain", "star", "part", "whole", "todo", "archived", "new", "newest"].entries()) add(id, i);
    add("note", 0, "note");
    db.setBookmark("star", true);
    setPartOf(db, "part", "whole", true);
    db.updateRecord("todo", { status: "todo" });
    db.updateRecord("archived", { status: "archived" });
    const { records, captures } = db.recordsAtHand(2);
    // The capture marked as work became an ordinary note of that status, linked to its moment (#957).
    expect(records.map(({ id }) => id).sort()).toEqual(["new", "newest", "note", "part", "star", "todo", "whole", "moment-note-todo"].sort());
    expect(captures).toEqual({ total: 8, listed: 6 });
    expect(records.find(({ id }) => id === "part")).toEqual(db.getRecord("part"));
    // One DB counts no capture of the screen (#957); they are counted or listed only when asked for by them.
    expect([db.countRecords(), db.countRecords({ captures: false }), db.countRecords({ ids: ["star", "note", "gone"] }), db.countRecords({ captures: true }), db.countRecords({ type: "capture" })]).toEqual([2, 2, 2, 10, 8]);
    expect(db.listRecords().map(({ id }) => id).sort()).toEqual(["note", "moment-note-todo"].sort());
    // No capture is a row of records: a moment lives in its own table and no insert into records can make one.
    expect(db.sqlite.prepare("SELECT COUNT(*) AS n FROM records WHERE type = 'capture'").get()!.n).toBe(0);
    expect(() => db.sqlite.prepare("INSERT INTO records (id, type, title, body, status, priority, tags, properties, provenance, created_at, updated_at) VALUES ('bad', 'capture', 't', 'b', 'inbox', 'medium', '[]', '{}', 'ocr', '2030-01-01', '2030-01-01')").run()).toThrow(/moment, not a record/);
  });

  it("filters by type, status, tag and search", () => {
    add({ title: "Alpha 100%", status: "todo", tags: ["work"] });
    add({ title: "Beta 1000", status: "done", tags: ["workshop"] });
    add({ title: "Gamma", type: "note", body: "alpha inside", tags: ["work"] });
    const titles = (filter: Parameters<OneDb["listRecords"]>[0]) =>
      db.listRecords(filter).map((r) => r.title).sort();

    expect(titles({ type: "note" })).toEqual(["Gamma"]);
    expect(titles({ status: "done" })).toEqual(["Beta 1000"]);
    expect(titles({ tag: "work" })).toEqual(["Alpha 100%", "Gamma"]);
    expect(titles({ search: "ALPHA" })).toEqual(["Alpha 100%", "Gamma"]);
    expect(titles({ search: "100%" })).toEqual(["Alpha 100%"]);
    expect(titles({ search: "shop" })).toEqual(["Beta 1000"]);
    expect(titles({ type: "task", tag: "work", search: "alpha" })).toEqual(["Alpha 100%"]);
    expect(db.listRecords({ limit: 2 })).toHaveLength(2);
  });

  it("finds Korean that came from the Finder, where each letter is kept in parts", () => {
    add({ title: "보고서 " + "한글.pdf".normalize("NFD"), body: "계획".normalize("NFD"), tags: ["회의".normalize("NFD")] });
    add({ title: "보고서 한글.pdf", body: "계획", tags: ["회의"] });
    for (const form of ["NFC", "NFD"]) {
      const count = (filter: { search?: string; tag?: string }) => db.countRecords(filter);
      expect(["보고서 한글", "계획", "회의"].map((text) => count({ search: text.normalize(form) }))).toEqual([2, 2, 2]);
      expect(count({ tag: "회의".normalize(form) })).toBe(2);
    }
  });
});

describe("attachments", () => {
  const bytes = new TextEncoder().encode("hello");

  it("saves bytes and attaches to the record", () => {
    const { id } = add();
    const meta = db.addAttachment({ name: "pic.png", mimeType: "image/png", bytes, recordId: id });
    expect(meta).toMatchObject({ name: "pic.png", kind: "image", sizeBytes: 5 });
    expect(readFileSync(join(dir, meta.relativePath), "utf8")).toBe("hello");
    expect(db.getRecord(id)?.attachments).toEqual([meta]);
    db.addAttachment({ name: "loose.txt", bytes });
    expect(db.listAttachments(id)).toEqual([meta]);
    expect(db.listAttachments()).toHaveLength(2);
  });

  it("moves a file that is in the workspace already, and leaves it there when it cannot be attached", () => {
    const from = join(dir, "large.mp4");
    writeFileSync(from, bytes);
    expect(() => db.addAttachment({ name: "a.mp4", bytes: { from }, recordId: "missing" })).toThrow(/not found/);
    const meta = db.addAttachment({ name: "a.mp4", mimeType: "video/mp4", bytes: { from } });
    expect(meta).toMatchObject({ sizeBytes: 5, kind: "file" });
    expect(existsSync(from)).toBe(false);
    db.removeDeletedFiles();
    expect(readFileSync(join(dir, meta.relativePath), "utf8")).toBe("hello");
  });

  it.each(["../../escape.txt", "..\\..\\escape.txt", "/abs/escape.txt", "..", "", `${"가".repeat(300)}.txt`])(
    "keeps %j inside uploads",
    (name) => {
      const meta = db.addAttachment({ name, bytes });
      const path = resolve(dir, meta.relativePath);
      expect(dirname(path)).toBe(join(dir, "uploads"));
      expect(existsSync(path)).toBe(true);
    },
  );

  it("writes nothing for an unknown record", () => {
    expect(() => db.addAttachment({ name: "a.txt", bytes, recordId: "missing" })).toThrow(/not found/);
    expect(existsSync(join(dir, "uploads"))).toBe(false);
  });

  it("removes files with their record", () => {
    const { id } = add();
    db.addAttachment({ name: "a.txt", bytes, recordId: id });
    db.deleteRecord(id);
    expect(db.listAttachments()).toEqual([]);
    expect(readdirSync(join(dir, "uploads"))).toEqual([]);
  });
});

describe("dashboards", () => {
  const now = new Date(2030, 5, 15, 12);

  const evaluate = (widget: Omit<DashboardWidgetSpec, "id" | "title">) => {
    const { id } = db.createDashboard({ title: "D", widgets: [{ id: "w", title: "W", ...widget }] });
    return db.evaluateDashboard(id, now)!.widgets[0]!;
  };

  it("stores and lists specs", () => {
    const spec = db.createDashboard({ title: "D", prompt: "p", widgets: [] });
    expect(db.getDashboard(spec.id)).toEqual(spec);
    expect(db.listDashboards()).toEqual([spec]);
    expect(db.getDashboard("missing")).toBeNull();
    expect(db.evaluateDashboard("missing")).toBeNull();
  });

  it("computes KPI values, ignoring limit", () => {
    add({ status: "todo", dueAt: "2030-06-14" });
    add({ status: "todo", dueAt: "2030-06-15" }); // Due today is not overdue yet.
    add({ status: "done", dueAt: "2030-06-01" });
    add({ status: "archived", dueAt: "2030-06-01" });
    add({ type: "note" });
    const query = { type: "task", limit: 1 } as const;
    expect(evaluate({ kind: "kpi", query })).toMatchObject({ metric: "count", value: 4 });
    expect(evaluate({ kind: "kpi", query, metric: "overdue" })).toMatchObject({ value: 1 });
    expect(evaluate({ kind: "kpi", query, metric: "completed_pct" })).toMatchObject({ value: 33 });
  });

  it("reports 0% complete when nothing matches", () => {
    expect(evaluate({ kind: "kpi", query: {}, metric: "completed_pct" })).toMatchObject({ value: 0 });
  });

  it("computes the status bar", () => {
    add({ status: "todo" });
    add({ status: "done" });
    const widget = evaluate({ kind: "status_bar", query: {} });
    expect(widget).toMatchObject({ kind: "status_bar", total: 2 });
    expect(widget.kind === "status_bar" && widget.segments).toContainEqual({ status: "done", count: 1, percent: 50 });
  });

  it("limits record lists but reports the full total", () => {
    add({ title: "old", tags: ["x"] });
    add({ title: "new", tags: ["x"] });
    const widget = evaluate({ kind: "record_list", query: { tag: "x", limit: 1 } });
    expect(widget).toMatchObject({ total: 2, records: [{ title: "new" }] });
  });

  it("orders the timeline and prefers upcoming items when limited", () => {
    add({ type: "event", title: "later", startAt: "2030-06-20" });
    add({ type: "event", title: "past", startAt: "2030-06-01" });
    add({ type: "event", title: "soon", startAt: "2030-06-16" });
    const titles = (limit?: number) => {
      const widget = evaluate({ kind: "timeline", query: { type: "event", limit } });
      return widget.kind === "timeline" && widget.items.map((item) => item.title);
    };
    expect(titles()).toEqual(["past", "soon", "later"]);
    expect(titles(2)).toEqual(["soon", "later"]);
    expect(titles(1)).toEqual(["soon"]);
  });

  it("reflects record changes without being saved again", () => {
    const { id } = db.createDashboard({
      title: "D",
      widgets: [{ id: "w", title: "W", kind: "kpi", query: { status: "done" } }],
    });
    const record = add();
    expect(db.evaluateDashboard(id)?.widgets[0]).toMatchObject({ value: 0 });
    db.updateRecord(record.id, { status: "done" });
    expect(db.evaluateDashboard(id)?.widgets[0]).toMatchObject({ value: 1 });
  });
});

describe("audit and settings", () => {
  it("records gate decisions", () => {
    const base = { action: "shell_exec", target: "ls", actor: "agent" } as const;
    const onAudit = (d: Parameters<OneDb["recordAudit"]>[0]) => void db.recordAudit(d);
    assertExecutionAllowed({ ...base, provenance: "user_direct" }, onAudit);
    expect(() => assertExecutionAllowed({ ...base, provenance: "ocr" }, onAudit)).toThrow();
    expect(db.listAudit().map((entry) => entry.allowed)).toEqual([false, true]);
    expect(db.listAudit({ allowed: false })).toMatchObject([{ provenance: "ocr", target: "ls" }]);
  });

  it("round-trips settings", () => {
    expect(db.getSetting("k")).toBeNull();
    db.setSetting("k", { a: [1] });
    db.setSetting("k", { a: [2] });
    expect(db.getSetting("k")).toEqual({ a: [2] });
  });
});

describe("seedDemoDataIfEmpty", () => {
  it("seeds once, with this week's events and a working dashboard", () => {
    const sunday = new Date(2030, 5, 16, 12);
    expect(db.seedDemoDataIfEmpty(sunday)).toBe(true);
    const count = db.listRecords().length;
    expect(new Set(db.listRecords().map((r) => r.type))).toEqual(new Set(["task", "event", "note", "project"]));
    for (const event of db.listRecords({ type: "event" })) {
      const start = new Date(event.startAt!).getTime();
      expect(start).toBeGreaterThanOrEqual(new Date(2030, 5, 10).getTime());
      expect(start).toBeLessThan(new Date(2030, 5, 17).getTime());
    }
    const [dashboard] = db.listDashboards();
    expect(db.evaluateDashboard(dashboard!.id, sunday)?.widgets).toHaveLength(6);
    expect(db.seedDemoDataIfEmpty(sunday)).toBe(false);
    expect(db.listRecords()).toHaveLength(count);
  });

  it("leaves existing data alone", () => {
    add();
    expect(db.seedDemoDataIfEmpty()).toBe(false);
    expect(db.listRecords()).toHaveLength(1);
  });
});

describe("legacy settings migration", () => {
  it("migrates legacy section/value_json settings and internal_preferences without data loss", async () => {
    const { DatabaseSync } = await import("node:sqlite");
    const { getSettings } = await import("../settings/settings.js");
    const legacyDir = mkdtempSync(join(tmpdir(), "solum-legacy-db-"));
    try {
      const legacyPath = join(legacyDir, "solum.db");
      const raw = new DatabaseSync(legacyPath);
      raw.exec(`
        CREATE TABLE settings (
          section TEXT PRIMARY KEY,
          value_json TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE TABLE internal_preferences (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
      `);
      raw.prepare("INSERT INTO settings (section, value_json, updated_at) VALUES (?, ?, ?)").run(
        "appearance",
        JSON.stringify({ theme: "dark", density: "compact" }),
        "2026-12-28T14:27:38.141Z",
      );
      raw.prepare("INSERT INTO settings (section, value_json, updated_at) VALUES (?, ?, ?)").run(
        "models",
        JSON.stringify({ defaultProvider: "claude", reasoningEffort: "high" }),
        "2026-12-28T14:27:38.141Z",
      );
      raw.prepare("INSERT INTO settings (section, value_json, updated_at) VALUES (?, ?, ?)").run(
        "broken",
        "not-valid-json",
        "2026-12-28T14:27:38.141Z",
      );
      raw.prepare("INSERT INTO internal_preferences (key, value, updated_at) VALUES (?, ?, ?)").run(
        "memory.active",
        JSON.stringify("memory-forest"),
        "2026-12-28T14:27:38.141Z",
      );
      raw.close();

      const migrated = new OneDb({ workspaceDir: legacyDir });
      try {
        const settings = getSettings(migrated);
        expect(settings.appearance.theme).toBe("dark");
        expect(settings.appearance.density).toBe("compact");
        expect(settings.models.defaultProvider).toBe("claude");
        expect(settings.models.reasoningEffort).toBe("high");
        expect(migrated.getSetting("memory.active")).toBe("memory-forest");
        const rawBroken = migrated.sqlite
          .prepare("SELECT value FROM settings WHERE key = ?")
          .get("legacy.broken") as { value: string } | undefined;
        expect(rawBroken?.value).toBe("not-valid-json");
        const backupRows = migrated.sqlite
          .prepare("SELECT section FROM settings_legacy_backup ORDER BY section")
          .all() as { section: string }[];
        expect(backupRows.map((r) => r.section)).toEqual(["appearance", "broken", "models"]);
      } finally {
        migrated.close();
      }

      // Reopening is idempotent and does not fail or duplicate backups.
      const reopened = new OneDb({ workspaceDir: legacyDir });
      try {
        expect(getSettings(reopened).appearance.theme).toBe("dark");
        const backups = reopened.sqlite
          .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'settings_legacy_backup%'")
          .all();
        expect(backups).toHaveLength(1);
      } finally {
        reopened.close();
      }
    } finally {
      rmSync(legacyDir, { recursive: true, force: true });
    }
  });

  it("tolerates an unknown legacy settings schema by backing it up and recreating settings", async () => {
    const { DatabaseSync } = await import("node:sqlite");
    const unknownDir = mkdtempSync(join(tmpdir(), "solum-unknown-db-"));
    try {
      const raw = new DatabaseSync(join(unknownDir, "solum.db"));
      raw.exec("CREATE TABLE settings (foo TEXT PRIMARY KEY, bar TEXT NOT NULL)");
      raw.prepare("INSERT INTO settings (foo, bar) VALUES (?, ?)").run("alpha", "beta");
      raw.close();

      const opened = new OneDb({ workspaceDir: unknownDir });
      try {
        opened.setSetting("appearance.theme", "light");
        expect(opened.getSetting("appearance.theme")).toBe("light");
        const preserved = opened.sqlite
          .prepare("SELECT foo, bar FROM settings_legacy_backup")
          .all();
        expect(preserved).toEqual([{ foo: "alpha", bar: "beta" }]);
      } finally {
        opened.close();
      }
    } finally {
      rmSync(unknownDir, { recursive: true, force: true });
    }
  });
});

describe("independent disposable legacy settings migration",()=>{
  it("keeps explicit section capture-off rather than reviving conflicting obsolete internal capture preference",async()=>{
    const {DatabaseSync}=await import("node:sqlite");const {getSettings,moveOldSettings}=await import("../settings/settings.js");
    const root=mkdtempSync(join(tmpdir(),"solum-legacy-privacy-"));
    try {
      const raw=new DatabaseSync(join(root,"solum.db"));raw.exec("CREATE TABLE settings(section TEXT PRIMARY KEY,value_json TEXT NOT NULL,updated_at TEXT NOT NULL);CREATE TABLE internal_preferences(key TEXT PRIMARY KEY,value TEXT NOT NULL,updated_at TEXT NOT NULL)");
      raw.prepare("INSERT INTO settings VALUES (?,?,?)").run("connections",JSON.stringify({repriseCaptureEnabled:false}),"2026-12-29T00:00:00Z");
      raw.prepare("INSERT INTO internal_preferences VALUES (?,?,?)").run("reprise.enabled",JSON.stringify(true),"2026-12-28T00:00:00Z");raw.close();
      const migrated=new OneDb({workspaceDir:root});try{
        expect(getSettings(migrated).connections.repriseCaptureEnabled).toBe(false);
        moveOldSettings(migrated);
        expect(getSettings(migrated).connections.repriseCaptureEnabled).toBe(false);
      }finally{migrated.close();}
    }finally{rmSync(root,{recursive:true,force:true});}
  });
  it("handles a key/value schema missing updated_at and permits later settings writes",async()=>{
    const {DatabaseSync}=await import("node:sqlite");const root=mkdtempSync(join(tmpdir(),"solum-legacy-kv-"));
    try{
      const raw=new DatabaseSync(join(root,"solum.db"));raw.exec("CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT NOT NULL)");raw.prepare("INSERT INTO settings VALUES (?,?)").run("appearance.theme",JSON.stringify("dark"));raw.close();
      const migrated=new OneDb({workspaceDir:root});try{
        expect(migrated.getSetting("appearance.theme")).toBe("dark");
        migrated.setSetting("appearance.theme","light");expect(migrated.getSetting("appearance.theme")).toBe("light");
      }finally{migrated.close();}
    }finally{rmSync(root,{recursive:true,force:true});}
  });
  it("uses newest duplicate section instead of arbitrary insertion order when privacy choice differs",async()=>{
    const {DatabaseSync}=await import("node:sqlite");const {getSettings}=await import("../settings/settings.js");const root=mkdtempSync(join(tmpdir(),"solum-legacy-duplicates-"));
    try{
      const raw=new DatabaseSync(join(root,"solum.db"));raw.exec("CREATE TABLE settings(section TEXT,value_json TEXT,updated_at TEXT)");const insert=raw.prepare("INSERT INTO settings VALUES (?,?,?)");
      insert.run("privacy",JSON.stringify({keepSentText:true}),"2026-12-27T00:00:00Z");insert.run("privacy",JSON.stringify({keepSentText:false}),"2026-12-29T00:00:00Z");raw.close();
      const migrated=new OneDb({workspaceDir:root});try{
        expect(migrated.sqlite.prepare("SELECT count(*) AS n FROM settings_legacy_backup").get()?.n).toBe(2);
        expect(getSettings(migrated).privacy.keepSentText).toBe(false);
      }finally{migrated.close();}
    }finally{rmSync(root,{recursive:true,force:true});}
  });
});

it("independent: migration transaction rolls back after rename on a synthetic injected failure",async()=>{
  const {DatabaseSync}=await import("node:sqlite"),{migrateLegacySettingsTable}=await import("./oneDb.js"),{vi}=await import("vitest");
  const root=mkdtempSync(join(tmpdir(),"solum-legacy-rollback-"));
  const raw=new DatabaseSync(join(root,"solum.db"));
  try {
    raw.exec("CREATE TABLE settings(section TEXT PRIMARY KEY,value_json TEXT,updated_at TEXT)");raw.prepare("INSERT INTO settings VALUES (?,?,?)").run("appearance",JSON.stringify({theme:"dark"}),"2026-12-29T00:00:00Z");
    const exec=raw.exec.bind(raw);const spy=vi.spyOn(raw,"exec").mockImplementation(sql=>{if(sql.startsWith("CREATE TABLE settings ("))throw Error("synthetic interruption after rename");return exec(sql);});
    expect(()=>migrateLegacySettingsTable(raw)).toThrow("synthetic interruption after rename");spy.mockRestore();
    expect(raw.prepare("SELECT section,value_json FROM settings").all()).toEqual([{section:"appearance",value_json:JSON.stringify({theme:"dark"})}]);
    expect(raw.prepare("SELECT name FROM sqlite_master WHERE name LIKE 'settings_legacy_backup%'").all()).toEqual([]);
    migrateLegacySettingsTable(raw);migrateLegacySettingsTable(raw);
    expect(raw.prepare("SELECT value FROM settings WHERE key='appearance.theme'").get()?.value).toBe(JSON.stringify("dark"));
    expect(raw.prepare("SELECT name FROM sqlite_master WHERE name LIKE 'settings_legacy_backup%'").all()).toHaveLength(1);
  }finally{raw.close();rmSync(root,{recursive:true,force:true});}
});

it("keeps restrictive choices when duplicate timestamp ties are ambiguous and preserves both originals",async()=>{
  const {DatabaseSync}=await import("node:sqlite"),{getSettings}=await import("../settings/settings.js");const root=mkdtempSync(join(tmpdir(),"solum-legacy-tie-"));
  try {
    const raw=new DatabaseSync(join(root,"solum.db"));raw.exec("CREATE TABLE settings(section TEXT,value_json TEXT,updated_at TEXT)");const insert=raw.prepare("INSERT INTO settings VALUES (?,?,?)");
    const at="2026-12-29T00:00:00Z";insert.run("privacy",JSON.stringify({keepSentText:true,skipSecureFields:false}),at);insert.run("privacy",JSON.stringify({keepSentText:false,skipSecureFields:true}),at);
    insert.run("connections",JSON.stringify({mcpServerEnabled:true,repriseCaptureEnabled:true}),at);insert.run("connections",JSON.stringify({mcpServerEnabled:false,repriseCaptureEnabled:false}),at);raw.close();
    const migrated=new OneDb({workspaceDir:root});try{
      const settings=getSettings(migrated);expect(settings.privacy).toMatchObject({keepSentText:false,skipSecureFields:true});expect(settings.connections).toMatchObject({mcpServerEnabled:false,repriseCaptureEnabled:false});
      expect(migrated.sqlite.prepare("SELECT count(*) AS n FROM settings_legacy_backup").get()?.n).toBe(4);
    }finally{migrated.close();}
  }finally{rmSync(root,{recursive:true,force:true});}
});

it("migrates key/value duplicates with no unique constraint, avoids a backup-name view collision, and keeps original rows",async()=>{
  const {DatabaseSync}=await import("node:sqlite");const root=mkdtempSync(join(tmpdir(),"solum-legacy-kv-dupes-"));
  try {
    const raw=new DatabaseSync(join(root,"solum.db"));raw.exec("CREATE TABLE settings(key TEXT,value TEXT,updated_at TEXT); CREATE VIEW settings_legacy_backup AS SELECT 1 AS marker");const insert=raw.prepare("INSERT INTO settings VALUES (?,?,?)");
    insert.run("appearance.theme",JSON.stringify("dark"),"2026-12-27T00:00:00Z");insert.run("appearance.theme",JSON.stringify("light"),"2026-12-29T00:00:00Z");raw.close();
    const migrated=new OneDb({workspaceDir:root});try{
      expect(migrated.getSetting("appearance.theme")).toBe("light");migrated.setSetting("appearance.theme","dark");expect(migrated.getSetting("appearance.theme")).toBe("dark");
      expect(migrated.sqlite.prepare("SELECT count(*) AS n FROM settings_legacy_backup_1").get()?.n).toBe(2);
      expect(migrated.sqlite.prepare("SELECT marker FROM settings_legacy_backup").get()?.marker).toBe(1);
    }finally{migrated.close();}
  }finally{rmSync(root,{recursive:true,force:true});}
});

it("does not activate malformed JSON inside an internal preference and preserves original data",async()=>{
  const {DatabaseSync}=await import("node:sqlite"),{moveOldSettings,getSettings}=await import("../settings/settings.js");const root=mkdtempSync(join(tmpdir(),"solum-legacy-invalid-pref-"));
  try{
    const raw=new DatabaseSync(join(root,"solum.db"));raw.exec("CREATE TABLE settings(section TEXT,value_json TEXT);CREATE TABLE internal_preferences(key TEXT,value TEXT)");raw.prepare("INSERT INTO internal_preferences VALUES (?,?)").run("reprise.enabled","not-json");raw.close();
    const migrated=new OneDb({workspaceDir:root});try{expect(migrated.getSetting("reprise.enabled")).toBeNull();moveOldSettings(migrated);expect(getSettings(migrated).connections.repriseCaptureEnabled).toBe(false);expect(migrated.sqlite.prepare("SELECT value FROM internal_preferences WHERE key='reprise.enabled'").get()?.value).toBe("not-json");}finally{migrated.close();}
  }finally{rmSync(root,{recursive:true,force:true});}
});

it("unions ambiguous aggregate exclusion aliases, preserves malformed partial protections, and retains originals", async () => {
  const { DatabaseSync } = await import("node:sqlite");
  const { getSettings, moveOldSettings } = await import("../settings/settings.js");
  const root = mkdtempSync(join(tmpdir(), "solum-legacy-exclusions-"));
  try {
    const raw = new DatabaseSync(join(root, "solum.db"));
    raw.exec("CREATE TABLE settings(section TEXT,value_json TEXT); CREATE TABLE internal_preferences(key TEXT,value TEXT)");
    const insert = raw.prepare("INSERT INTO internal_preferences VALUES (?,?)");
    insert.run("security.exclusionRules", JSON.stringify({ excludeApps: ["Synthetic A"], excludeNotifications: { apps: ["Fixture A"], keywords: ["guard A"] } }));
    insert.run("security.exclusionRules", JSON.stringify({ excludeApps: ["Synthetic B"], excludeNotifications: { apps: ["Fixture B", 123], keywords: ["guard B"] } }));
    raw.close();
    for (let i = 0; i < 2; i++) {
      const db = new OneDb({ workspaceDir: root });
      try {
        moveOldSettings(db);
        const { privacy } = getSettings(db);
        expect(privacy.excludeApps).toEqual(["Synthetic A", "Synthetic B"]);
        expect(privacy.excludeNotificationApps).toEqual(expect.arrayContaining(["Fixture A", "Fixture B", "1Password"]));
        expect(privacy.excludeNotificationKeywords).toEqual(["guard A", "guard B"]);
        expect(db.sqlite.prepare("SELECT count(*) AS n FROM internal_preferences").get()?.n).toBe(2);
      } finally { db.close(); }
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

it("keeps an explicitly newer empty exclusion list but retains older readable values when the new field is damaged", async () => {
  const { DatabaseSync } = await import("node:sqlite");
  const { getSettings, moveOldSettings } = await import("../settings/settings.js");
  const root = mkdtempSync(join(tmpdir(), "solum-legacy-exclusions-dated-"));
  try {
    const raw = new DatabaseSync(join(root, "solum.db"));
    raw.exec("CREATE TABLE settings(section TEXT,value_json TEXT); CREATE TABLE internal_preferences(key TEXT,value TEXT,updated_at TEXT)");
    const insert = raw.prepare("INSERT INTO internal_preferences VALUES (?,?,?)");
    insert.run("security.exclusionRules", JSON.stringify({ excludeApps: ["Old App"], excludeNotifications: { apps: ["Old Notification"], keywords: ["old keyword"] } }), "2026-12-27T00:00:00Z");
    insert.run("security.exclusionRules", JSON.stringify({ excludeApps: [], excludeNotifications: { apps: null, keywords: [] } }), "2026-12-29T00:00:00Z");
    raw.close();
    const db = new OneDb({ workspaceDir: root });
    try {
      moveOldSettings(db);
      const { privacy } = getSettings(db);
      expect(privacy.excludeApps).toEqual([]);
      expect(privacy.excludeNotificationKeywords).toEqual([]);
      expect(privacy.excludeNotificationApps).toEqual(expect.arrayContaining(["Old Notification", "1Password"]));
    } finally { db.close(); }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

it("retains readable exclusions and defaults when a newer alias is unparseable, without changing modern settings from history", async () => {
  const { DatabaseSync } = await import("node:sqlite");
  const { getSettings, moveOldSettings, updateSettings } = await import("../settings/settings.js");
  const root = mkdtempSync(join(tmpdir(), "solum-legacy-exclusions-invalid-"));
  try {
    const raw = new DatabaseSync(join(root, "solum.db"));
    raw.exec("CREATE TABLE settings(section TEXT,value_json TEXT); CREATE TABLE internal_preferences(key TEXT,value TEXT,updated_at TEXT)");
    raw.prepare("INSERT INTO settings VALUES (?,?)").run("connections", JSON.stringify({ repriseCaptureEnabled: false }));
    const insert = raw.prepare("INSERT INTO internal_preferences VALUES (?,?,?)");
    insert.run("security.exclusionRules", JSON.stringify({ excludeApps: ["Protected App"], excludeNotifications: { apps: ["Protected Notice"], keywords: ["protected phrase"] } }), "2026-12-27T00:00:00Z");
    insert.run("security.exclusionRules", "not-json", "2026-12-29T00:00:00Z");
    raw.close();
    let db = new OneDb({ workspaceDir: root });
    try {
      moveOldSettings(db);
      const { privacy } = getSettings(db);
      expect(privacy.excludeApps).toEqual(expect.arrayContaining(["Protected App", "1Password"]));
      expect(privacy.excludeNotificationApps).toEqual(expect.arrayContaining(["Protected Notice", "1Password"]));
      expect(privacy.excludeNotificationKeywords).toEqual(expect.arrayContaining(["protected phrase", "OTP"]));
      updateSettings(db, { connections: { repriseCaptureEnabled: true }, privacy: { excludeApps: [] } });
      db.close(); db = new OneDb({ workspaceDir: root }); moveOldSettings(db);
      expect(getSettings(db)).toMatchObject({ connections: { repriseCaptureEnabled: true }, privacy: { excludeApps: [] } });
      expect(db.sqlite.prepare("SELECT count(*) AS n FROM settings_legacy_backup").get()?.n).toBe(1);
      expect(db.sqlite.prepare("SELECT count(*) AS n FROM internal_preferences").get()?.n).toBe(2);
    } finally { db.close(); }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

it("does not let a timezone-less timestamp void a legacy protected exclusion", async () => {
  const { DatabaseSync } = await import("node:sqlite");
  const { getSettings, moveOldSettings } = await import("../settings/settings.js");
  const root = mkdtempSync(join(tmpdir(), "solum-legacy-exclusions-no-zone-"));
  try {
    const raw = new DatabaseSync(join(root, "solum.db"));
    raw.exec("CREATE TABLE settings(section TEXT,value_json TEXT); CREATE TABLE internal_preferences(key TEXT,value TEXT,updated_at TEXT)");
    const insert = raw.prepare("INSERT INTO internal_preferences VALUES (?,?,?)");
    const rules = (apps: string[]) => JSON.stringify({ excludeApps: apps, excludeNotifications: { apps: [], keywords: [] } });
    insert.run("security.exclusionRules", rules(["Protected App"]), "2026-12-27T00:00:00Z");
    insert.run("security.exclusionRules", rules([]), "2026-12-29T00:00:00");
    raw.close();
    const db = new OneDb({ workspaceDir: root });
    try { moveOldSettings(db); expect(getSettings(db).privacy.excludeApps).toEqual(["Protected App"]); }
    finally { db.close(); }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

it("rejects normalized impossible dates and honors a genuinely newer zoned leap-day choice", async () => {
  const { DatabaseSync } = await import("node:sqlite");
  const { getSettings, moveOldSettings } = await import("../settings/settings.js");
  for (const [newTime, expected] of [["2027-02-30T00:00:00Z", ["Protected App"]], ["2027-02-29T01:00:00Z", ["Protected App"]], ["2027-03-01T00:00:00+01:00", ["Protected App"]], ["2028-02-29T02:00:00+01:00", []]] as const) {
    const root = mkdtempSync(join(tmpdir(), "solum-legacy-exclusions-date-"));
    try {
      const raw = new DatabaseSync(join(root, "solum.db"));
      raw.exec("CREATE TABLE settings(key TEXT,value TEXT,updated_at TEXT)");
      const insert = raw.prepare("INSERT INTO settings VALUES (?,?,?)");
      insert.run("privacy.excludeApps", JSON.stringify(["Protected App"]), "2027-02-28T23:00:00Z");
      insert.run("privacy.excludeApps", JSON.stringify([]), newTime);
      raw.close();
      const db = new OneDb({ workspaceDir: root });
      try { moveOldSettings(db); expect(getSettings(db).privacy.excludeApps).toEqual(expected); }
      finally { db.close(); }
    } finally { rmSync(root, { recursive: true, force: true }); }
  }
});

describe("the chats of messengers", () => {
  /** As a version before #753 left it, with one chat for each messenger. */
  const before = () => {
    db.sqlite.exec(`DROP TABLE channel_connections; DROP TABLE channel_messages; DROP TABLE channel_sent; DROP TABLE channel_others;
      CREATE TABLE channel_connections (channel TEXT PRIMARY KEY, id TEXT NOT NULL, consent TEXT NOT NULL, enabled INTEGER NOT NULL, since INTEGER NOT NULL, cursor TEXT NOT NULL, url TEXT NOT NULL, chat TEXT NOT NULL, names TEXT NOT NULL);
      CREATE TABLE channel_messages (channel TEXT NOT NULL, message_id TEXT NOT NULL, received_at TEXT NOT NULL, state TEXT NOT NULL, PRIMARY KEY (channel, message_id));
      CREATE TABLE channel_sent (id INTEGER PRIMARY KEY, channel TEXT NOT NULL, digest TEXT NOT NULL, began_at INTEGER NOT NULL, ended_at INTEGER);
      INSERT INTO channel_connections VALUES ('telegram', 'c1', 'yes', 1, 5, '7@8', '', '{"id":"7","records":true}', '[]'), ('imessage', 'c2', 'no', 0, 6, '9', 'http://127.0.0.1:1', '{"id":"x"}', '["Solum"]');
      INSERT INTO channel_messages VALUES ('telegram', 'm1', '2026-01-01', 'halted'), ('imessage', 'm2', '2026-01-01', 'answered'), ('slack', 'left', '2026-01-01', 'answered'), ('telegram', 'm3', '2026-01-01', 'held');
      INSERT INTO channel_sent VALUES (3, 'imessage', 'd', 1, 2);`);
  };
  const rows = (table: string) => db.sqlite.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all().map((row) => ({ ...row }));
  const again = () => { db.close(); db = new OneDb({ workspaceDir: dir }); };

  it("keep their yes, place and state when a messenger may have more than one, also when it is done twice", () => {
    before();
    const chats = rows("channel_connections");
    for (let i = 0; i < 2; i++) {
      again();
      expect(rows("channel_connections")).toEqual(chats);
      expect(rows("channel_messages").map(({ message_id, state, connection }) => [message_id, state, connection])).toEqual([["m1", "halted", "c1"], ["m2", "answered", "c2"], ["left", "answered", ""], ["m3", "held", "c1"]]);
      expect(rows("channel_sent")).toEqual([{ id: 3, channel: "imessage", digest: "d", began_at: 1, ended_at: 2, connection: "c2" }]);
    }
    db.sqlite.exec("INSERT INTO channel_connections VALUES ('telegram', 'c3', 'yes', 1, 5, '', '', '{}', '[]')");
    // What a version from before writes, which knows nothing of the new column, is of the chat that it answers in: the first one.
    db.sqlite.exec("INSERT INTO channel_messages (channel, message_id, received_at, state) VALUES ('telegram', 'later', '2026-01-02', 'answered')");
    expect(db.sqlite.prepare("SELECT id FROM channel_connections WHERE channel = 'telegram'").get()!.id).toBe("c1");
    again();
    expect(rows("channel_messages").at(-1)).toMatchObject({ message_id: "later", connection: "c1" });
    expect(db.sqlite.prepare("SELECT name FROM sqlite_master WHERE name LIKE 'channel_connections%'").all()).toHaveLength(1);
  });

  it("stay as they were when it cannot be finished", () => {
    before();
    db.sqlite.exec("CREATE TABLE channel_connections_before (x)");
    const chats = rows("channel_connections");
    db.close();
    expect(() => new OneDb({ workspaceDir: dir })).toThrow();
    db = new OneDb({ workspaceDir: mkdtempSync(join(dir, "other-")) });
    const raw = new DatabaseSync(join(dir, "solum.db"));
    expect(raw.prepare("SELECT * FROM channel_connections ORDER BY rowid").all().map((row) => ({ ...row }))).toEqual(chats);
    raw.close();
  });
});

it("takes back only the inner of two steps when that one fails, and both when the outer one does", () => {
  const titles = () => db.listRecords().map(({ title }) => title).sort(), fail = () => { throw new Error("no"); };
  db.transaction(() => {
    add({ title: "outer" });
    expect(() => db.transaction(() => { add({ title: "inner" }); fail(); })).toThrow("no");
    db.transaction(() => add({ title: "second" }));
  });
  expect(() => db.transaction(() => { db.transaction(() => add({ title: "lost" })); fail(); })).toThrow("no");
  expect(titles()).toEqual(["outer", "second"]);
});
