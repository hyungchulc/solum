import { randomUUID } from "node:crypto";
import { hasExcludedWords } from "../captions/withheld.js";
import { forgetHomeLooks, homeLooks, pluginHomeLook } from "../connectors/homeLooks.js";
import { ChangeReceipts } from "../db/changeReceipts.js";
import { addColumn, type OneDb } from "../db/oneDb.js";
import { workspaceKey } from "../db/workspaceKey.js";
import { RecordSearch } from "../db/recordSearch.js";
import { assertNotIncognito, isIncognito } from "../incognito/session.js";
import { mayAnswerFrom } from "../models/chatRecords.js";
import { isSafeMode } from "../recovery/recovery.js";
import { PermissionStore } from "../security/permissions.js";
import type { SchedulerEngine } from "../scheduler/scheduler.js";
import { evaluateExecutionGate } from "../security/provenanceGate.js";
import { appPluginDir, appPluginSource, includedAppPlugins } from "../includedPlugins.js";
import { includedIn } from "../pluginSource.js";
import { textOf, told } from "../texts.js";
import type { ProtectedActionType, SchedulerJob } from "../types.js";
import { findGaps as tryOut, type FindGaps } from "./enforcement.js";
import { readPlugin, type CheckedManifest, type PluginCopy } from "./folder.js";
import { jobSchedule, PLUGIN_JOB, pluginJobId } from "./jobs.js";
import { PluginTextKept, StaleAppPluginError, toNote, type AppPluginNote } from "./note.js";
import { checkExport, checkFound, checkImport, checkRead, checkRecord, fetchPage as reachPage, isAt, isTime, type CheckedImport, type FetchPage } from "./points.js";
import { AppPluginError, PluginProcess, PluginRefused } from "./process.js";
import { PLUGIN_LIMITS, type PluginConnector, type PluginExportRecord, type PluginGap, type PluginJson, type PluginOutcome, type PluginPermission, type PluginQuestion, type PluginRead, type PluginRecordHit, type PluginRecordMade, type PluginRecordType, type PluginView } from "./sdk.js";
import { checkAction, checkOutcome, checkView, PluginShapeError } from "./view.js";

export { PluginTextKept, StaleAppPluginError, type AppPluginNote } from "./note.js";

const TABLES = `
CREATE TABLE IF NOT EXISTS app_plugins (
  id TEXT PRIMARY KEY,
  dir TEXT NOT NULL,
  -- Of the files that the user has said yes to. Nothing runs without it.
  digest TEXT,
  manifest TEXT NOT NULL,
  -- The permissions that count now, as JSON.
  granted TEXT NOT NULL,
  enabled INTEGER NOT NULL,
  -- Why it is off or was stopped, as JSON.
  note TEXT,
  -- What else the yes was for, as JSON. Null for one from before this was kept.
  terms TEXT,
  -- The last import with it that nobody has taken back, as JSON.
  imported TEXT
);
CREATE TABLE IF NOT EXISTS app_plugin_storage (
  plugin_id TEXT NOT NULL REFERENCES app_plugins(id) ON DELETE CASCADE,
  key TEXT NOT NULL,
  value TEXT NOT NULL,
  PRIMARY KEY (plugin_id, key)
) WITHOUT ROWID;`;

export type AppPluginInfo = Pick<CheckedManifest, "id" | "name" | "version" | "description" | "contributes"> & {
  dir: string;
  /** It came with Solum, and is updated with it. */
  included?: true;
  enabled: boolean;
  /** Its files are not those that the user has said yes to, so it needs another look before it can be on. */
  unread: boolean;
  permissions: { name: PluginPermission; allowed: boolean }[];
  /** What nothing keeps it from, as the user was told before the yes. */
  gaps: PluginGap[];
  /** Its jobs as the scheduler has them. `on` is the switch of each one there, whatever the plugin itself may do. */
  jobs: (Pick<SchedulerJob, "schedule" | "lastRunAt" | "lastStatus" | "lastSummary" | "lastProblems"> & { id: string; title: string; on: boolean })[];
  note?: AppPluginNote;
  /** Which of its connectors Home may look in, by their ids. It does only while the plugin is on and may look things up. */
  home: string[];
  /** The last import with it, which can be taken back as one. */
  imported?: Omit<LastImport, "receipt">;
};

interface LastImport { receipt: string; at: string; file: string; count: number }

/** What an import would do. Nothing is written yet. */
export interface PluginImportPreview {
  /** Goes back with the yes, which is for exactly these records. */
  receipt: string;
  file: string;
  /** Those that are here from an earlier import, and those that the user has deleted since, stay as they are. */
  counts: Record<ImportState, number>;
  /** The first of them, and of what the plugin has left out. */
  records: { type: "task" | "note"; title: string; done: boolean; dueAt?: string; state: ImportState }[];
  leftOut: CheckedImport["leftOut"];
  left: number;
}
type ImportState = "new" | "known" | "trash";

export type PluginConnectorHits = ReturnType<typeof checkFound> & { /** Found, and not shown because of what the user excludes. */ keptBack: number };

/** One that comes with Solum and is not added. Its folder goes to `preview` like any other. */
export type AppPluginOffer = Pick<CheckedManifest, "id" | "name" | "description"> & { dir: string };

export type AppPluginPreview = CheckedManifest & {
  dir: string;
  /** Goes back with the yes, which is for exactly these files. */
  digest: string;
  files: { path: string; size: number }[];
  /** What the Node of this computer does not keep it from. */
  gaps: PluginGap[];
  /** Goes back with the yes. It counts once, for a while, and only for the solumd and the workspace that have shown this. */
  look: string;
};

const UI_ACTOR = "desktop_ui";
/** Of what a job says about its run, this much goes into the history. */
const SAID = 500;
/** What one is called in the list of what the user has allowed. */
export const appPluginPermission = (id: string) => `app-plugin:${id}`;
const FOUND: readonly PluginRecordType[] = ["task", "note", "event", "project", "artifact"];
const MB = 1024 * 1024;
/** How much of an import is shown. */
const SHOWN = 200;
/** Who has put the records of an import that was taken back into the trash. The next import of the same file makes them again. */
export const IMPORT_UNDO = "import-undo";

interface Running {
  digest: string;
  process: PluginProcess;
  /** What it is asked for at this moment that may write nothing, each with the servers that Solum fetches from for it. */
  asked: Set<{ hosts: readonly string[] }>;
  over: AbortController;
}

/** What a request to a plugin is for, beside a command or a panel that the user has opened. */
interface Purpose {
  /** Not the user wants it now, but one of its jobs. It ends with `over`. */
  job?: { id: string; over: AbortSignal };
  needs?: PluginPermission;
  /** It only gives something back, and makes no record itself. */
  asks?: { hosts: readonly string[] };
  /** Bytes of the answer. */
  most?: number;
  /** Whoever asked does not wait any longer. */
  signal?: AbortSignal;
}

/** The app plugins of a workspace. Only the user can add one or switch it on, and each runs only while the user wants something from it, or while one of its jobs is due that the user lets it do. */
export class AppPlugins {
  private readonly running = new Map<string, Running>();
  /** How often the user has decided about each one. A later word wins over one that is still being carried out. */
  private readonly words = new Map<string, number>();
  /** What the user has been shown and not said yes to, one for each plugin. Only in memory, so a restart or another workspace ends it. */
  private readonly looks = new Map<string, Pick<AppPluginPreview, "look" | "dir" | "digest" | "gaps"> & { until: number }>();
  /** The import that the user looks at. Only the last one, and only in memory. */
  private held?: CheckedImport & { receipt: string; plugin: string; digest: string; file: string; until: number };
  private closed = false;

  /** Without a scheduler, no job of a plugin ever runs. `ready` says whether Setup is done: until then, and when it is open again, none runs. */
  constructor(private readonly db: OneDb, private readonly scheduler?: SchedulerEngine, private readonly ready: () => boolean = () => true, private readonly findGaps: FindGaps = tryOut, private readonly fetchPage: FetchPage = reachPage) {
    db.sqlite.exec(TABLES);
    addColumn(db, "app_plugins", "terms", "TEXT");
    addColumn(db, "app_plugins", "imported", "TEXT");
    scheduler?.runPluginJobs((plugin, job, signal) => this.runJob(plugin, job, signal));
  }

  /** As it was when somebody last looked. */
  known(): AppPluginInfo[] {
    return this.db.sqlite.prepare("SELECT * FROM app_plugins").all().map((row) => this.info(toRow(row))).sort((a, b) => a.name.localeCompare(b.name) || (a.id < b.id ? -1 : 1));
  }

  /** Looks into the folders first. A plugin whose files have changed is off from then on. */
  async list(): Promise<AppPluginInfo[]> {
    for (const { id, unread } of this.known()) if (!unread) await this.look(id).catch(() => {});
    return this.known();
  }

  /** What comes with Solum and can be added. Not one whose id is taken, such as by a changed copy of the user: that one stays. */
  async offers(): Promise<AppPluginOffer[]> {
    const all = await Promise.all(includedAppPlugins().map((dir) => readPlugin(dir).catch((error: Error) => { console.error(`A plugin that comes with Solum cannot be read: ${error.message}`); return undefined; })));
    return all.flatMap((copy) => (copy && !this.row(copy.manifest.id) ? [{ id: copy.manifest.id, name: copy.manifest.name, description: copy.manifest.description, dir: copy.dir }] : []));
  }

  get(id: string): AppPluginInfo | null {
    const row = this.row(id);
    return row ? this.info(row) : null;
  }

  /** Reads the folder and runs nothing of it. */
  async preview(dir: string): Promise<AppPluginPreview> {
    const copy = await read(dir), gaps = await this.findGaps(), known = this.row(copy.manifest.id);
    if (known && known.dir !== copy.dir) throw told(TypeError, "There is a plugin with the id {id} from another folder already. Remove that one first.", { id: known.id });
    const look = { look: randomUUID(), dir: copy.dir, digest: copy.digest, gaps };
    this.looks.set(copy.manifest.id, { ...look, until: performance.now() + PLUGIN_LIMITS.lookMs });
    return { ...copy.manifest, ...look, files: [...copy.files].map(([path, { length }]) => ({ path, size: length })).sort((a, b) => (a.path < b.path ? -1 : 1)) };
  }

  /** The yes of the user to what `preview` has shown. It is on from then on, with the permissions that it asks for, but none that the user has taken back before. */
  async add({ dir, digest, look }: Pick<AppPluginPreview, "dir" | "digest" | "look">): Promise<AppPluginInfo> {
    this.mustBeReady();
    const copy = await read(dir), { id, permissions } = copy.manifest;
    if (copy.dir !== dir || copy.digest !== digest) throw told(StaleAppPluginError, "The plugin has changed since you looked at it, so nothing was switched on. Look at it again.");
    // After the reading, because the user can have taken it back meanwhile, or gone into safe mode.
    const seen = this.looks.get(id);
    if (seen?.look !== look || seen.dir !== dir || seen.digest !== digest || seen.until < performance.now() || this.closed) throw told(StaleAppPluginError, "What you looked at does not count any more, so nothing was switched on. Look at the plugin again.");
    this.looks.delete(id);
    this.db.transaction(() => {
      const known = this.row(id);
      if (known && known.dir !== dir) throw told(TypeError, "There is a plugin with the id {id} from another folder already. Remove that one first.", { id });
      const granted = permissions.filter((name) => !known?.manifest.permissions.includes(name) || known.granted.includes(name));
      this.db.sqlite.prepare(
        `INSERT INTO app_plugins (id, dir, digest, manifest, granted, enabled, terms) VALUES (?, ?, ?, ?, ?, 1, ?)
         ON CONFLICT (id) DO UPDATE SET digest = excluded.digest, manifest = excluded.manifest, granted = excluded.granted, enabled = 1, note = NULL, terms = excluded.terms`,
      ).run(id, appPluginSource(dir), digest, JSON.stringify(copy.manifest), JSON.stringify(granted), JSON.stringify({ workspace: workspaceKey(this.db), gaps: seen.gaps } satisfies Terms));
      // The yes for Home was for what the plugin could do and ask then. It lasts through new files only when those want no more.
      if (!known || known.terms?.workspace !== workspaceKey(this.db) || seen.gaps.some((gap) => !known.terms!.gaps.includes(gap)) || wantsMore(copy.manifest, known.manifest)) forgetHomeLooks(this.db, `plugin/${id}`);
      // At the times that the yes has shown. A job that the user has switched off in the scheduler stays off.
      this.scheduler?.followPlugin(id, mayRunJobs(this.row(id)), copy.manifest.contributes.jobs.map((job) => ({
        id: pluginJobId(id, job.id), name: `${copy.manifest.name}: ${job.title}`, schedule: jobSchedule(job), description: PLUGIN_JOB,
      })));
    });
    this.word(id);
    this.stop(id);
    return this.get(id)!;
  }

  /** Off counts at once, also for what it is doing. On needs the files that the user has said yes to. */
  async setEnabled(id: string, on: boolean): Promise<AppPluginInfo | null> {
    const word = this.word(id);
    if (!on) {
      this.looks.delete(id);
      this.change(id, () => this.db.sqlite.prepare("UPDATE app_plugins SET enabled = 0 WHERE id = ?").run(id));
      this.stop(id);
      return this.get(id);
    }
    if (!this.row(id)) return null;
    const { digest } = await this.look(id);
    if (this.words.get(id) === word) this.change(id, () => this.db.sqlite.prepare("UPDATE app_plugins SET enabled = 1 WHERE id = ? AND digest = ?").run(id, digest));
    return this.get(id);
  }

  /** Counts from the next thing that the plugin asks for, also while it is at work. Without the one for its jobs, a job that runs is stopped. */
  setPermission(id: string, name: PluginPermission, allowed: boolean): AppPluginInfo | null {
    const info = this.db.transaction(() => {
      const row = this.row(id);
      if (!row) return null;
      if (!row.manifest.permissions.includes(name)) throw new TypeError("The plugin does not ask for this permission.");
      const granted = row.manifest.permissions.filter((one) => (one === name ? allowed : row.granted.includes(one)));
      this.change(id, () => this.db.sqlite.prepare("UPDATE app_plugins SET granted = ? WHERE id = ?").run(JSON.stringify(granted), id));
      return this.get(id);
    });
    if (info && name === "jobs.run" && !allowed) this.scheduler?.stopPluginJobs(id);
    if (name === "files.import" && !allowed && this.held?.plugin === id) this.held = undefined;
    return info;
  }

  /** With what it has stored. The records that it has made stay. */
  remove(id: string): boolean {
    this.looks.delete(id);
    const { changes } = this.db.transaction(() => {
      this.scheduler?.followPlugin(id, false, []);
      forgetHomeLooks(this.db, `plugin/${id}`);
      return this.db.sqlite.prepare("DELETE FROM app_plugins WHERE id = ?").run(id);
    });
    this.word(id);
    this.stop(id);
    return changes > 0;
  }

  /** Null when there is no such command, and nothing is asked then. */
  async runCommand(id: string, command: string): Promise<{ outcome: Exclude<PluginOutcome, void> | null } | null> {
    const contributes = this.row(id)?.manifest.contributes;
    if (!contributes?.commands.some((one) => one.id === command)) return null;
    return { outcome: await this.use(id, "command.run", { id: command }, (raw) => checkOutcome(raw, contributes.panels.map((panel) => panel.id))) };
  }

  /** Null when there is no such panel. With an action, what the user has pressed or sent in it. */
  async openPanel(id: string, panel: string, action?: { id: unknown; values: unknown }): Promise<PluginView | null> {
    if (!this.row(id)?.manifest.contributes.panels.some((one) => one.id === panel)) return null;
    if (!action) return this.use(id, "panel.open", { id: panel }, checkView);
    let given;
    try { given = checkAction(action.id, action.values); } catch (error) { throw new TypeError((error as Error).message); }
    return this.use(id, "panel.action", { id: panel, action: given }, checkView);
  }

  /** Gives a file that the user has picked to an importer, and shows what it makes of it. Null when there is no such importer. */
  async previewImport(id: string, importer: string, file: { name: string; bytes: Uint8Array }): Promise<PluginImportPreview | null> {
    const manifest = this.row(id)?.manifest, one = manifest?.contributes.importers.find((item) => item.id === importer);
    if (!manifest || !one) return null;
    // Only the name, also when an app sends a whole path.
    const name = file.name.split(/[\\/]/).at(-1)!.slice(0, 300);
    if (!one.files.some((ending) => name.toLowerCase().endsWith(ending))) throw told(TypeError, "{name} reads only files that end in {endings}.", { name: one.title, endings: one.files.join(", ") });
    if (file.bytes.byteLength > PLUGIN_LIMITS.fileBytes) throw told(TypeError, "This file is too large for a plugin. It can have {size} MB.", { size: PLUGIN_LIMITS.fileBytes / MB });
    this.held = undefined;
    const given = { name, base64: Buffer.from(file.bytes).toString("base64") };
    const found = await this.use(id, "file.import", { id: importer, file: given }, checkImport, { needs: "files.import", asks: { hosts: [] }, most: PLUGIN_LIMITS.fileMessageBytes });
    const { digest } = this.row(id) ?? {}, receipt = randomUUID(), before = this.importedBefore(id), counts = { new: 0, known: 0, trash: 0 };
    if (!digest) throw told(AppPluginError, "This plugin is off.");
    const records = found.records.map(({ id: key, type, title, done, dueAt }) => ({ type, title, done, ...(dueAt && { dueAt }), state: before.get(key) ?? "new" as const }));
    for (const { state } of records) counts[state]++;
    this.held = { ...found, receipt, plugin: id, digest, file: name, until: performance.now() + PLUGIN_LIMITS.lookMs };
    return { receipt, file: name, counts, records: records.slice(0, SHOWN), leftOut: found.leftOut.slice(0, SHOWN), left: found.leftOut.length };
  }

  /** The yes of the user to what `previewImport` has shown. Solum writes that, and the plugin is not asked again. All of it, or nothing. */
  writeImport(id: string, receipt: string): AppPluginInfo {
    this.mayStart();
    const held = this.held, row = this.row(id);
    if (!held || held.receipt !== receipt || held.plugin !== id || held.until < performance.now() || !row?.enabled || row.digest !== held.digest || !row.granted.includes("files.import")) {
      throw told(StaleAppPluginError, "What you looked at does not count any more, so nothing was imported. Choose the file again.");
    }
    this.db.transaction(() => {
      assertNotIncognito(this.db);
      // Something can have come in since, such as from another device, so nothing is made twice.
      const before = this.importedBefore(id), made = held.records.filter((record) => !before.has(record.id)), receipts = new ChangeReceipts(this.db);
      // The newest is above in the app, so the first one is written last.
      for (const { id: key, done, ...record } of made.toReversed()) {
        const { id: recordId } = this.db.createRecord({ ...record, ...(done && { status: "done" }), provenance: "tool_output", properties: { plugin: id, pluginKey: key, pluginFile: held.file } });
        receipts.created(recordId, `plugin:${id}`, { by: "plugin", name: row.manifest.name }, receipt);
      }
      if (!made.length) return;
      this.db.sqlite.prepare("UPDATE app_plugins SET imported = ? WHERE id = ?").run(JSON.stringify({ receipt, at: new Date().toISOString(), file: held.file, count: made.length } satisfies LastImport), id);
      this.audit(id, "create_record", `${made.length} records from a file`, true, "Allowed by the permissions that the user gave this plugin.");
    });
    this.held = undefined;
    return this.get(id)!;
  }

  /** Takes the last import back as one. A record that was changed or used since stays, and so does one that is in the trash already. Null when there is none. */
  undoImport(id: string): { undone: number; kept: number } | null {
    return this.db.transaction(() => {
      const last = this.row(id)?.imported;
      if (!last) return null;
      const receipts = new ChangeReceipts(this.db), made = this.db.sqlite.prepare("SELECT record_id AS id FROM record_changes WHERE actor = ? AND action = 'create' AND json_extract(receipt, '$.id') = ?").all(`plugin:${id}`, last.receipt);
      let undone = 0;
      for (const { id: record } of made) if (receipts.undo(record as string, last.receipt, IMPORT_UNDO).state === "trash") undone++;
      this.db.sqlite.prepare("UPDATE app_plugins SET imported = NULL WHERE id = ?").run(id);
      return { undone, kept: made.length - undone };
    });
  }

  /** What an earlier import has made, by the ids of the plugin. What was taken back as a whole does not count. */
  private importedBefore(id: string): Map<string, "known" | "trash"> {
    const { sqlite } = this.db, keys = (state: "known" | "trash", rows: Record<string, unknown>[]) => rows.map(({ key }) => [key as string, state] as const);
    return new Map([
      ...keys("trash", sqlite.prepare(`SELECT json_extract(properties, '$.pluginKey') AS key FROM (SELECT json_extract(record, '$.properties') AS properties FROM trash WHERE deleted_by <> ?)
        WHERE json_extract(properties, '$.plugin') = ? AND key IS NOT NULL`).all(IMPORT_UNDO, id)),
      ...keys("known", sqlite.prepare("SELECT json_extract(properties, '$.pluginKey') AS key FROM records WHERE type <> 'capture' AND json_extract(properties, '$.plugin') = ? AND key IS NOT NULL").all(id)),
    ]);
  }

  /** Gives the records that the user has chosen to an exporter, but none that the user excludes. The file is only given back. Null when there is no such exporter. */
  async exportRecords(id: string, exporter: string, ids: string[]): Promise<{ name: string; bytes: Buffer; records: number; keptBack: number } | null> {
    const one = this.row(id)?.manifest.contributes.exporters.find((item) => item.id === exporter), { db } = this;
    if (!one) return null;
    const tooMany = () => told(TypeError, "This is too much for a plugin at once. It can get {count} records, and {size} MB of text.", { count: PLUGIN_LIMITS.exported, size: PLUGIN_LIMITS.fileMessageBytes / MB });
    if (ids.length > PLUGIN_LIMITS.exported) throw tooMany();
    const chosen = db.listRecords({ ids, captures: false }).filter(({ type }) => FOUND.includes(type as PluginRecordType));
    const records = chosen.filter((record) => mayAnswerFrom(db, record) && !hasExcludedWords(db, [record.title, record.body, record.tags]))
      .map(({ id, type, title, body, tags, status, priority, dueAt, startAt, endAt, createdAt, updatedAt }): PluginExportRecord =>
        ({ id, type: type as PluginRecordType, title, body, tags, status, priority, ...(dueAt && { dueAt }), ...(startAt && { startAt }), ...(endAt && { endAt }), createdAt, updatedAt }));
    if (!records.length) throw told(TypeError, "None of these records can go to a plugin, so no file was made. What you exclude stays out.");
    if (Buffer.byteLength(JSON.stringify(records)) > PLUGIN_LIMITS.fileMessageBytes) throw tooMany();
    const file = await this.use(id, "records.export", { id: exporter, records }, (raw) => checkExport(raw, one.file), { needs: "records.export", asks: { hosts: [] }, most: PLUGIN_LIMITS.fileMessageBytes });
    this.audit(id, "agent_service_call", `get ${records.length} records for a file`, true, "Allowed by the permissions that the user gave this plugin.");
    return { ...file, records: records.length, keptBack: chosen.length - records.length };
  }

  /** The connectors that can be asked at this moment, each with the plugin that it is from. */
  connectors(): { plugin: Pick<CheckedManifest, "id" | "name" | "description">; connector: PluginConnector }[] {
    if (isSafeMode(this.db.workspaceDir) || !this.ready() || this.closed) return [];
    return this.db.sqlite.prepare("SELECT * FROM app_plugins ORDER BY id").all().map(toRow).filter(({ enabled, granted }) => enabled && granted.includes("connectors.search"))
      .flatMap(({ manifest: { id, name, description, contributes } }) => contributes.connectors.map((connector) => ({ plugin: { id, name, description }, connector })));
  }

  /** Asks a connector. Nothing of the answer is kept. Null when there is no such connector. With `signal`, nobody waits for it after that, and nothing more is fetched for it. */
  async searchConnector(id: string, connector: string, { query, since, until }: Omit<PluginQuestion, "limit">, signal?: AbortSignal): Promise<PluginConnectorHits | null> {
    const one = this.row(id)?.manifest.contributes.connectors.find((item) => item.id === connector), { db } = this;
    if (!one) return null;
    if (query.length > 500 || since !== undefined && !isTime(since) || until !== undefined && !isTime(until)) throw new TypeError("query must have at most 500 characters, and since and until must be days or times in UTC.");
    if (hasExcludedWords(db, query)) throw told(TypeError, "Your search has words that you exclude, so the plugin did not get it. Nothing was looked up.");
    const question = { query, ...(since && { since }), ...(until && { until }), limit: PLUGIN_LIMITS.found };
    const { items, more } = await this.askConnector(id, one, "connector.search", { question }, (raw) => checkFound(raw, one), signal);
    const shown = items.filter(({ title, about, text, link }) => mayAnswerFrom(db, { type: "capture", title, body: [...about, text].join("\n"), properties: { url: link ?? `https://${one.hosts[0]}/` } }) && !hasExcludedWords(db, [title, about, text]));
    return { items: shown, more, keptBack: items.length - shown.length };
  }

  /** The text of one that a search has found. */
  async readConnector(id: string, connector: string, item: string, signal?: AbortSignal): Promise<Required<PluginRead> | null> {
    const one = this.row(id)?.manifest.contributes.connectors.find((other) => other.id === connector);
    if (!one) return null;
    const read = await this.askConnector(id, one, "connector.read", { item: item.slice(0, 500) }, checkRead, signal);
    if (hasExcludedWords(this.db, read.text)) throw told(PluginTextKept, "This text has words that you exclude, so it is not shown.");
    return read;
  }

  private askConnector<T>(id: string, { id: connector, hosts }: { id: string; hosts: readonly string[] }, method: string, params: object, check: (raw: unknown) => T, signal?: AbortSignal): Promise<T> {
    // It goes to a server that somebody else runs.
    if (isIncognito(this.db)) throw told(AppPluginError, "Solum is incognito, so no plugin looks anything up. Leave incognito first.");
    const asks = { hosts }, answer = this.use(id, method, { id: connector, ...params }, check, { needs: "connectors.search", asks, signal });
    if (!signal) return answer;
    // The plugin goes on until its own time is over, because somebody else can be waiting for it too. It only gets nothing more for this.
    answer.catch(() => {});
    return new Promise<T>((resolve, reject) => {
      const stop = () => { asks.hosts = []; reject(signal.reason); };
      if (signal.aborted) return stop();
      signal.addEventListener("abort", stop, { once: true });
      answer.then(resolve, reject).finally(() => signal.removeEventListener("abort", stop));
    });
  }

  /**
   * For the scheduler, which holds the lock of the job and has the last word about when. It fails with what the user should read, or
   * when `signal` ends it. Reading the folder is a part of it, because a disk that does not answer must not hold up the other jobs.
   */
  private async runJob(id: string, job: string, signal: AbortSignal): Promise<string> {
    const manifest = this.row(id)?.manifest;
    if (!manifest?.contributes.jobs.some((one) => one.id === job)) throw told(AppPluginError, "This plugin is off.");
    const late = new AbortController(), over = AbortSignal.any([signal, late.signal]), ms = PLUGIN_LIMITS.answerMs * 2;
    const timer = setTimeout(() => late.abort(told(AppPluginError, "{name} did not answer within {seconds} seconds, so it was stopped.", { name: manifest.name, seconds: ms / 1000 })), ms);
    try {
      over.throwIfAborted();
      const outcome = await Promise.race([
        this.use(id, "job.run", { id: job }, (raw) => checkOutcome(raw, []), { job: { id: job, over }, needs: "jobs.run" }),
        new Promise<never>((_, reject) => over.addEventListener("abort", () => reject(over.reason), { once: true })),
      ]);
      return outcome && "message" in outcome ? outcome.message.slice(0, SAID) : "";
    } catch (error) {
      // Nobody has seen it, so the card says it. One whose files have changed says so already, and one that was stopped has done nothing wrong.
      if (!signal.aborted) this.db.sqlite.prepare("UPDATE app_plugins SET note = ? WHERE id = ? AND digest IS NOT NULL").run(JSON.stringify(toNote(error as Error)), id);
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  /** Kills every one that runs, such as in safe mode. What the user was looking at needs another look then. */
  stopAll(): void {
    this.looks.clear();
    this.held = undefined;
    this.scheduler?.stopPluginJobs();
    for (const id of [...this.running.keys()]) this.stop(id);
  }

  close(): void {
    this.closed = true;
    this.stopAll();
  }

  private row(id: string): Row | undefined {
    const row = this.db.sqlite.prepare("SELECT * FROM app_plugins WHERE id = ?").get(id);
    return row && toRow(row);
  }

  private word(id: string): number {
    const next = (this.words.get(id) ?? 0) + 1;
    this.words.set(id, next);
    return next;
  }

  /** The scheduler hears of it in the same step, so that no job is due for a plugin that may not run it. */
  private change<T>(id: string, write: () => T): T {
    return this.db.transaction(() => {
      const done = write();
      this.scheduler?.followPlugin(id, mayRunJobs(this.row(id)));
      return done;
    });
  }

  private info({ id, dir, included, digest, manifest: { name, version, description, permissions, contributes }, granted, enabled, note, terms, imported }: Row): AppPluginInfo {
    const looks = contributes.connectors.length ? homeLooks(this.db) : undefined, jobs = contributes.jobs.length ? this.scheduler?.pluginJobs(id) ?? [] : [];
    return {
      id, name, version, description, contributes, dir, ...(included && { included }), enabled, unread: digest === null, permissions: permissions.map((one) => ({ name: one, allowed: granted.includes(one) })), gaps: terms?.gaps ?? BEFORE,
      jobs: contributes.jobs.flatMap(({ id: job, title }) => jobs.filter((one) => one.id === pluginJobId(id, job)).map(({ schedule, enabled: on, lastRunAt, lastStatus, lastSummary, lastProblems }) => ({
        id: job, title, schedule, on, ...(lastRunAt && { lastRunAt, lastStatus, lastSummary, ...(lastProblems && { lastProblems }) }),
      }))),
      home: contributes.connectors.flatMap(({ id: connector }) => (looks!.has(pluginHomeLook(id, connector)) ? [connector] : [])),
      ...(note && { note }), ...(imported && { imported: { at: imported.at, file: imported.file, count: imported.count } }),
    };
  }

  private stop(id: string, except?: string): void {
    this.scheduler?.stopPluginJobs(id, "plugin", except);
    this.running.get(id)?.process.stop();
    if (this.held?.plugin === id) this.held = undefined;
  }

  /** The files as they are now, if they are the ones that the user has said yes to. Otherwise the plugin is off until the next yes. The job that looks says why itself, so it is not stopped. */
  private async look(id: string, job?: string): Promise<PluginCopy> {
    if (!this.row(id)?.digest) throw unread();
    // Before the row is read, because the first time takes a moment. Without an answer nothing runs, but the yes stays.
    const gaps = await this.findGaps(), row = this.row(id);
    if (!row?.digest) throw unread();
    let copy: PluginCopy | undefined, why: Error | undefined;
    try {
      copy = await read(row.dir);
    } catch (error) {
      why = told(StaleAppPluginError, "The files of this plugin cannot be used any more, so it is off. {reason}", { reason: textOf(error) ?? (error as Error).message });
    }
    // What the user was told before the yes has to be true now, and here.
    if (row.terms && row.terms.workspace !== workspaceKey(this.db)) why ??= told(StaleAppPluginError, "This plugin was switched on in another workspace, so it is off here. Look at it again before you switch it on.");
    else if (gaps.some((gap) => !(row.terms?.gaps ?? BEFORE).includes(gap))) why ??= told(StaleAppPluginError, "The Node.js of Solum keeps plugins from less than when you said yes, so this plugin is off. Look at it again before you switch it on.");
    if (!why && copy!.digest === row.digest) return copy!;
    // Who trusts Solum with a new version trusts what comes in it, but not with more than the yes was for.
    if (!why && row.included && !wantsMore(copy!.manifest, row.manifest)) return this.renew(row, copy!);
    why ??= told(StaleAppPluginError, "The files of this plugin have changed, so it is off. Look at it again before you switch it on.");
    // Not when the user has said yes to other files meanwhile.
    const { changes } = this.change(id, () => this.db.sqlite.prepare("UPDATE app_plugins SET enabled = 0, digest = NULL, note = ? WHERE id = ? AND digest = ?").run(JSON.stringify(toNote(why)), id, row.digest));
    if (changes) this.stop(id, job);
    throw why;
  }

  /** A plugin that came with Solum has the files of the Solum that runs now. The yes goes on, because they ask for no more than before. */
  private renew({ id, digest, granted }: Row, copy: PluginCopy): PluginCopy {
    const { manifest } = copy;
    const { changes } = this.change(id, () => this.db.sqlite.prepare("UPDATE app_plugins SET digest = ?, manifest = ?, granted = ? WHERE id = ? AND digest = ?")
      .run(copy.digest, JSON.stringify(manifest), JSON.stringify(granted.filter((name) => manifest.permissions.includes(name))), id, digest));
    if (!changes) throw unread();
    const action = "settings_change", target = `update the app plugin ${id} with Solum`, actor = "solum_daemon";
    this.db.recordAudit({ ...evaluateExecutionGate({ action, target, actor, provenance: "approved_plan", approvalId: `app-plugin ${id} ${digest}`, approvedAction: action, approvedTarget: target }), actor });
    return copy;
  }

  private async use<T>(id: string, method: string, params: object, check: (raw: unknown) => T, { job, needs, asks, most, signal }: Purpose = {}): Promise<T> {
    this.mayStart();
    const may = (row: Row | undefined) => !!row?.enabled && (!needs || row.granted.includes(needs)) && !job?.over.aborted;
    const off = () => told(AppPluginError, this.row(id)?.enabled && needs && !job ? "You do not let this plugin do that. You can change it on its card in Connections." : "This plugin is off.");
    if (!may(this.row(id))) throw off();
    const copy = await this.look(id, job?.id), row = this.row(id);
    // It could have been switched off or replaced while the files were read. From here to the call nothing waits.
    if (!row || !may(row) || row.digest !== copy.digest || this.closed) throw off();
    signal?.throwIfAborted();
    this.mayStart();
    const { process, asked } = this.start(id, copy, !!job), end = () => process.stop();
    job?.over.addEventListener("abort", end);
    if (asks) asked.add(asks);
    let answer: T;
    try {
      const raw = await process.call(method, params, most);
      answer = check(raw);
    } catch (error) {
      if (!(error instanceof PluginShapeError)) throw error;
      throw told(AppPluginError, "{name} gave Solum something that it cannot show: {reason}", { name: row.manifest.name, reason: error.message });
    } finally {
      job?.over.removeEventListener("abort", end);
      if (asks) asked.delete(asks);
    }
    if (process.ended) throw process.ended;
    // The user can have taken the permission back meanwhile.
    if (!may(this.row(id))) throw off();
    this.db.sqlite.prepare("UPDATE app_plugins SET note = NULL WHERE id = ? AND digest = ?").run(id, copy.digest);
    return answer;
  }

  private mayStart(): void {
    if (isSafeMode(this.db.workspaceDir)) throw told(AppPluginError, "Plugins do not run in safe mode.");
    this.mustBeReady();
  }
  private mustBeReady(): void {
    if (!this.ready()) throw told(AppPluginError, "Finish Setup first. Until then, no plugin runs.");
  }

  private start(id: string, copy: PluginCopy, byItself: boolean): Running {
    const now = this.running.get(id);
    if (now && !now.process.ended && now.digest === copy.digest) return now;
    now?.process.stop();
    const action = "shell_exec", target = `start the app plugin ${id}`, actor = byItself ? "solum_daemon" : UI_ACTOR;
    // For a job, the yes of the user to these files is what allows it.
    const because = byItself ? { provenance: "approved_plan", approvalId: `app-plugin ${id} ${copy.digest}`, approvedAction: action, approvedTarget: target } as const : { provenance: "user_direct" } as const;
    this.db.recordAudit({ ...evaluateExecutionGate({ action, target, actor, ...because }), actor });
    new PermissionStore(this.db).noteFeature("used", { id: appPluginPermission(id), name: copy.manifest.name }, byItself ? "solum" : "user");
    const { digest } = copy, denied = new Set<PluginPermission>();
    const entry: Running = { digest, process: undefined as unknown as PluginProcess, asked: new Set(), over: new AbortController() };
    entry.process = new PluginProcess(copy, (method, params) => this.answer(id, entry, denied, method, params), (fault) => {
      entry.over.abort();
      if (this.running.get(id) === entry) this.running.delete(id);
      // What it printed can hold what the user wrote into it just now. Whoever waits for it gets the error all the same.
      if (!fault || this.closed || isIncognito(this.db)) return;
      try {
        this.db.transaction(() => {
          this.db.sqlite.prepare("UPDATE app_plugins SET note = ? WHERE id = ? AND digest = ?").run(JSON.stringify(toNote(fault)), id, digest);
          this.audit(id, "shell_exec", `run the app plugin ${id}`, false, "Stopped: the plugin did not work as it should.", fault.message);
        });
      } catch (error) {
        // Nobody waits for this, so it would end solumd.
        console.error(error);
      }
    });
    if (!entry.process.ended) this.running.set(id, entry);
    return entry;
  }

  private audit(id: string, action: ProtectedActionType, target: string, allowed: boolean, reason: string, summary?: string) {
    this.db.recordAudit({ allowed, reason, provenance: "tool_output", action, target, checkedAt: new Date().toISOString(), actor: `plugin:${id}`, ...(summary && { summary }) });
  }

  /** Everything that a plugin can get from Solum goes through here, and is checked with what the user allows at this moment. */
  private async answer(id: string, { digest, process, asked, over }: Running, denied: Set<PluginPermission>, method: string, params: unknown): Promise<unknown> {
    const given = (typeof params === "object" && params !== null && !Array.isArray(params) ? params : {}) as Record<string, unknown>;
    const here = () => {
      const row = process.ended || !this.ready() ? undefined : this.row(id);
      if (!row?.enabled || row.digest !== digest) throw new PluginRefused("not_allowed", "The plugin is off.");
      return row;
    };
    const need = (permission: PluginPermission, action: ProtectedActionType, target: string) => {
      if (here().granted.includes(permission)) return;
      if (!denied.has(permission)) this.audit(id, action, target, false, "Denied: the user does not let this plugin do that.");
      denied.add(permission);
      throw new PluginRefused("not_allowed", `The user does not allow "${permission}".`);
    };
    // Asked in the transaction of each write. It is told no reason, because a plugin is not the user.
    const mayWrite = () => { if (isIncognito(this.db)) throw new PluginRefused("not_allowed", "Solum takes no changes from plugins at the moment. Try again later."); };
    switch (method) {
      case "records.search": {
        const allowed = () => need("records.search", "agent_service_call", "search records");
        allowed();
        const { query, type, limit = 10 } = fields(given, ["query", "type", "limit"]);
        if (typeof query !== "string" || query.length > 500) throw invalid("query must be a text with at most 500 characters.");
        if (type !== undefined && !FOUND.includes(type as PluginRecordType)) throw invalid(`type must be one of: ${FOUND.join(", ")}.`);
        if (!Number.isSafeInteger(limit) || (limit as number) < 1 || (limit as number) > 20) throw invalid("limit must be a whole number from 1 to 20.");
        const search = new RecordSearch(this.db), found = [];
        // One kind after the other, so that captures of the screen neither come out nor push the others off the list.
        for (const kind of type === undefined ? FOUND : [type as PluginRecordType]) found.push(...await search.search(query, { type: kind, limit: limit as number }));
        // The user may have withdrawn it meanwhile.
        allowed();
        return found.sort((a, b) => b.score - a.score).slice(0, limit as number)
          .map((hit): PluginRecordHit => ({ id: hit.recordId, type: hit.type as PluginRecordType, title: hit.title.slice(0, 1000), excerpt: hit.excerpt.slice(0, 1000), at: hit.at }));
      }
      case "records.create": {
        need("records.create", "create_record", "create a record");
        // The user has seen nothing of an import yet, and asks the others for nothing of this kind.
        if (asked.size) throw new PluginRefused("not_allowed", "An importer, an exporter or a connector makes no records itself. An importer gives them back.");
        const { key } = fields(given, ["type", "title", "body", "tags", "dueAt", "key"]), record = checkRecord(given, invalid);
        if (key !== undefined) {
          if (here().manifest.apiVersion < 3) throw invalid('key needs "apiVersion": 3 in the manifest.');
          if (typeof key !== "string" || !key.trim() || key.length > PLUGIN_LIMITS.recordKey) throw invalid(`key must be a text with at most ${PLUGIN_LIMITS.recordKey} characters.`);
          // From here to the new record nothing waits, so two requests at once cannot both find none.
          const made = this.madeBefore(id, key);
          if (made) return made;
        }
        if (process.created >= PLUGIN_LIMITS.created) throw new PluginRefused("too_much", `A plugin can make at most ${PLUGIN_LIMITS.created} records at a time.`);
        mayWrite();
        process.created++;
        return this.db.transaction(() => {
          mayWrite();
          const made = this.db.createRecord({ ...record, provenance: "tool_output", properties: { plugin: id, ...(key !== undefined && { pluginKey: key as string }) } });
          this.audit(id, "create_record", made.id, true, "Allowed by the permissions that the user gave this plugin.");
          return { id: made.id } satisfies PluginRecordMade;
        });
      }
      case "storage.get": case "storage.set": case "storage.delete": {
        here();
        const { key, value } = fields(given, method === "storage.set" ? ["key", "value"] : ["key"]);
        if (typeof key !== "string" || !key || key.length > PLUGIN_LIMITS.storageKeyLength) throw invalid(`key must be a text with at most ${PLUGIN_LIMITS.storageKeyLength} characters.`);
        if (method === "storage.get") {
          const row = this.db.sqlite.prepare("SELECT value FROM app_plugin_storage WHERE plugin_id = ? AND key = ?").get(id, key);
          return row ? JSON.parse(row.value as string) as PluginJson : null;
        }
        mayWrite();
        if (method === "storage.delete") return void this.db.sqlite.prepare("DELETE FROM app_plugin_storage WHERE plugin_id = ? AND key = ?").run(id, key);
        if (value === undefined) throw invalid("value must be something that JSON can hold.");
        return this.store(id, key, asJson(value));
      }
      case "storage.keys":
        here();
        return this.db.sqlite.prepare("SELECT key FROM app_plugin_storage WHERE plugin_id = ? ORDER BY key").all(id).map((row) => row.key);
      case "fetch": {
        const allowed = () => {
          need("connectors.search", "agent_service_call", "fetch from a server");
          if (isIncognito(this.db)) throw new PluginRefused("not_allowed", "Solum fetches nothing for plugins at the moment. Try again later.");
        };
        allowed();
        const { url, accept = "*/*" } = fields(given, ["url", "accept"]), hosts = [...asked].flatMap((one) => one.hosts);
        if (!hosts.length) throw new PluginRefused("not_allowed", "Solum fetches something only while a connector is asked.");
        if (!isAt(url, hosts)) throw new PluginRefused("not_allowed", `Solum fetches only with https from: ${hosts.join(", ")}.`);
        if (typeof accept !== "string" || !/^[\w.+*/;=, -]{1,200}$/.test(accept)) throw invalid("accept must be a short list of types, such as application/json.");
        if (process.fetched >= PLUGIN_LIMITS.fetches) throw new PluginRefused("too_much", `A connector can fetch at most ${PLUGIN_LIMITS.fetches} times for one question.`);
        process.fetched++;
        // What went wrong is no secret for the plugin, and has nothing of the user in it.
        const page = await this.fetchPage(url, accept, over.signal).catch((error: Error) => { throw new PluginRefused("unreachable", error.message.slice(0, 300)); });
        allowed();
        return page;
      }
      default: throw invalid("Solum has nothing with this name for plugins.");
    }
  }

  /** The record of a plugin for a key says so itself, so it takes that along into the trash, a backup and another device. One that was deleted for good is no more. */
  private madeBefore(id: string, key: string): PluginRecordMade | undefined {
    const { sqlite } = this.db;
    // The types come first, because they leave out the captures, which can be very many.
    const kept = sqlite.prepare("SELECT id FROM records WHERE type IN ('task', 'note') AND json_extract(properties, '$.plugin') = ? AND json_extract(properties, '$.pluginKey') = ? ORDER BY created_at, id LIMIT 1").get(id, key);
    if (kept) return { id: kept.id as string, existing: "kept" };
    const gone = sqlite.prepare(
      `SELECT json_extract(record, '$.id') AS id FROM (SELECT id AS place, record, json_extract(record, '$.properties') AS properties FROM trash)
       WHERE json_extract(properties, '$.plugin') = ? AND json_extract(properties, '$.pluginKey') = ? ORDER BY place DESC LIMIT 1`,
    ).get(id, key);
    return gone && { id: gone.id as string, existing: "trash" };
  }

  private store(id: string, key: string, value: string): void {
    this.db.transaction(() => {
      const others = this.db.sqlite.prepare("SELECT count(*) AS keys, coalesce(sum(length(CAST(key AS BLOB)) + length(CAST(value AS BLOB))), 0) AS bytes FROM app_plugin_storage WHERE plugin_id = ? AND key <> ?").get(id, key)!;
      if ((others.keys as number) >= PLUGIN_LIMITS.storageKeys || (others.bytes as number) + Buffer.byteLength(key) + Buffer.byteLength(value) > PLUGIN_LIMITS.storageBytes) {
        throw new PluginRefused("too_much", `The storage of a plugin holds at most ${PLUGIN_LIMITS.storageKeys} keys and ${PLUGIN_LIMITS.storageBytes} bytes.`);
      }
      this.db.sqlite.prepare("INSERT INTO app_plugin_storage VALUES (?, ?, ?) ON CONFLICT (plugin_id, key) DO UPDATE SET value = excluded.value").run(id, key, value);
    });
  }
}

const unread = () => told(StaleAppPluginError, "Look at this plugin again before you switch it on.");
const invalid = (message: string) => new PluginRefused("invalid", message);

/** One list in another, thousands of times, can be read but not written. */
function asJson(value: unknown): string {
  try { return JSON.stringify(value); } catch { throw invalid("value is nested too deeply."); }
}

function fields(given: Record<string, unknown>, known: string[]): Record<string, unknown> {
  const extra = Object.keys(given).find((key) => !known.includes(key));
  if (extra !== undefined) throw invalid(`There is no "${extra.slice(0, 40)}" here.`);
  return given;
}

/** An error of the file system is for the user, too. */
async function read(dir: string): Promise<PluginCopy> {
  try {
    return await readPlugin(dir);
  } catch (error) {
    if (textOf(error)) throw error;
    throw told(TypeError, "The plugin folder cannot be read: {reason}", { reason: (error as Error).message });
  }
}

interface Row { id: string; dir: string; included?: true; digest: string | null; manifest: CheckedManifest; granted: PluginPermission[]; enabled: boolean; note?: AppPluginNote; terms?: Terms; imported?: LastImport }

/** The yes counts in this workspace since its last restore, and while nothing more is open than the user was told. */
interface Terms { workspace: string; gaps: PluginGap[] }
/** What the app said before every yes, when it did not find out yet. */
const BEFORE: PluginGap[] = ["network"];

/** One that was added before there were jobs, or what came later, has none. */
const withAll = ({ contributes, ...manifest }: CheckedManifest): CheckedManifest => ({ ...manifest, contributes: { ...contributes, jobs: contributes.jobs ?? [], importers: contributes.importers ?? [], exporters: contributes.exporters ?? [], connectors: contributes.connectors ?? [] } });

/** Whether new files of a plugin ask for more than those before: another permission, a server that was not named, or something that it does by itself. */
const wantsMore = (next: CheckedManifest, before: CheckedManifest) => {
  const hosts = ({ contributes }: CheckedManifest) => contributes.connectors.flatMap((one) => one.hosts.map((host) => `${one.id} ${host}`)), known = new Set(hosts(before));
  return next.permissions.some((name) => !before.permissions.includes(name)) || hosts(next).some((one) => !known.has(one)) || JSON.stringify(next.contributes.jobs) !== JSON.stringify(before.contributes.jobs);
};

const mayRunJobs = (row: Row | undefined) => !!row?.enabled && row.granted.includes("jobs.run");

const toRow = (row: Record<string, unknown>): Row => ({
  id: row.id as string, dir: appPluginDir(row.dir as string), ...(includedIn(row.dir as string) && { included: true as const }), digest: row.digest as string | null, manifest: withAll(JSON.parse(row.manifest as string) as CheckedManifest),
  granted: JSON.parse(row.granted as string) as PluginPermission[], enabled: row.enabled === 1 && row.digest !== null, ...(row.note !== null && { note: JSON.parse(row.note as string) as AppPluginNote }),
  ...(row.terms !== null && { terms: JSON.parse(row.terms as string) as Terms }), ...(row.imported !== null && { imported: JSON.parse(row.imported as string) as LastImport }),
});
