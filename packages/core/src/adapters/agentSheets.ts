import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { OneDb } from "../db/oneDb.js";
import { SentLog } from "../models/sentLog.js";
import { Credentials } from "../security/credentials.js";
import { textOf, told, type SolumText } from "../texts.js";
import { INBOX_LIMITS, InboxRefusal, type AgentInbox } from "./agentInbox.js";
import { deploymentId, SheetClient, sheetId, type SeenRow, type SheetAccess, type SheetHosts } from "./agentSheetClient.js";
import { sheetLink, webAppLink } from "./agentSheetScript.js";

/**
 * A Google Sheet of the user as the way for an agent, for people who want no public address. Solum writes a task into a row, the agent
 * writes its status and its answer into the same row, and Solum looks from time to time. The states are the ones of the inbox.
 *
 * Everybody with access can change every cell. So One DB stays the truth: a row is found by an ID that nobody can guess, each time that
 * a task is offered has a row and an ID of its own, and a cell counts only when it is what the agent may write there now. Anything else
 * is shown to the user and changes nothing. What stands in the sheet is untrusted, like all that an agent writes.
 */
const TABLES = `
CREATE TABLE IF NOT EXISTS inbox_sheets (
  agent_id TEXT PRIMARY KEY,
  -- The IDs in the two addresses. Nothing else of an address is kept.
  sheet TEXT NOT NULL UNIQUE,
  deployment TEXT UNIQUE,
  -- The name of the saved password. NULL when there is none, as after a restore.
  secret TEXT,
  enabled INTEGER NOT NULL DEFAULT 0,
  restored INTEGER NOT NULL DEFAULT 0,
  looked_at INTEGER,
  -- Rows that wait and are not from this Solum.
  strangers INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS inbox_sheet_rows (
  number INTEGER PRIMARY KEY AUTOINCREMENT,
  -- Stands in the sheet, and is the claim of the inbox once the agent has it.
  id TEXT NOT NULL UNIQUE,
  agent_id TEXT NOT NULL,
  sheet TEXT NOT NULL,
  task_id TEXT NOT NULL,
  made_at INTEGER NOT NULL,
  -- The entry in sent_requests of the last time that it was sent.
  sent_id TEXT NOT NULL,
  -- 1 once Google has said that it is there.
  there INTEGER NOT NULL DEFAULT 0,
  -- "stopped" or "cancelled", once Solum has written that.
  ended TEXT,
  -- Digests: the last progress, what was taken as the answer, and what did not look finished at the last look.
  progress TEXT NOT NULL DEFAULT '',
  answered TEXT,
  unsure TEXT,
  -- What the user should know of it, and the words that stand there.
  odd TEXT,
  odd_status TEXT,
  odd_text TEXT,
  -- 1 when the answer does not repeat the ID.
  no_id INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_inbox_sheet_rows_task ON inbox_sheet_rows(task_id);
CREATE INDEX IF NOT EXISTS idx_inbox_sheet_rows_agent ON inbox_sheet_rows(agent_id);`;

const MINUTE = 60_000, DAY = 86_400_000;
export const SHEET_TIMES = {
  /** While a task is open, and while only the rows of finished ones are watched for a late answer. */
  lookMs: MINUTE, restMs: 15 * MINUTE,
  /** How long finished rows are watched. */
  watchMs: DAY,
  /** The first wait after a failure. It doubles up to the other one. */
  failMs: MINUTE, mostFailMs: 30 * MINUTE,
  /** When Solum has not looked for so long, that time does not count against the agent. */
  awayMs: 3 * MINUTE,
  /** For the last request, which takes the tasks out of a sheet that is given up. */
  leaveMs: 25_000,
} as const;
/** More than the rows of all open tasks of one agent. */
const MOST_ROWS = INBOX_LIMITS.openTasks * INBOX_LIMITS.claims;

/**
 * `gone`, `twice`: the row. `status`, `empty`, `other_id`: it says that it is finished, but not as agreed, so nothing was taken.
 * `changed`: after the answer. `task`: the task is not what the user wrote. `cut`, `formula`, `no_id`: about the answer that was taken.
 * `still`: the task is over, but the sheet does not say so yet.
 */
export type SheetOddity = "gone" | "twice" | "status" | "empty" | "other_id" | "changed" | "task" | "cut" | "formula" | "no_id" | "still";
export interface SheetNote { kind: SheetOddity; /** What stands in Status. */ status?: string; /** What the agent has written. */ text?: string }

export interface AgentSheet {
  /** The link of the sheet, and the address of the web app once the user has given it. */
  link: string;
  webApp?: string;
  /** Whether Solum has a secret for it. Never the secret. */
  secret: boolean;
  /** The secret is gone because a backup was restored. */
  restored: boolean;
  enabled: boolean;
  /** The last time that Google has answered. */
  lookedAt?: string;
  nextAt?: string;
  problem?: { error: string; text?: SolumText };
  /** Rows of tasks that are over, whose text still stands in the sheet. */
  finished: number;
  /** Rows that an agent would take, but that are not from this Solum. */
  strangers: number;
}

type Row = Record<string, unknown>;
/** Why a look was given up in the middle. Nobody hears of it. */
class Stopped extends Error {}
interface Work { abort: AbortController; done: Promise<void>; timer?: ReturnType<typeof setTimeout>; nextAt?: number; failures: number; problem?: Error; busy?: boolean; /** Wanted while one was running. */ again?: boolean; /** Read once from the safe place. */ secret?: string }

const digest = (...parts: string[]) => createHash("sha256").update(JSON.stringify(parts)).digest("hex");
/** A sheet can drop the apostrophe in front, and has only one kind of line break. */
const plain = (text: string) => text.replace(/\r\n?/g, "\n").replace(/^[\s']+/, "").trim();
const CONNECTED = "s.enabled = 1 AND s.secret IS NOT NULL AND s.deployment IS NOT NULL";
const isOpen = (task: Row | undefined) => task?.state === "waiting" || task?.state === "claimed";

export class AgentSheets {
  private readonly credentials: Credentials;
  private readonly sent: SentLog;
  private readonly client: SheetClient;
  private readonly work = new Map<string, Work>();
  private running = false;
  private readonly closing = new AbortController();

  constructor(
    private readonly db: OneDb, private readonly inbox: AgentInbox,
    /** Whether the user lets agents in at all. */ private readonly allowed: () => boolean,
    { hosts, now = Date.now }: { /** Only for a test. */ hosts?: SheetHosts; now?: () => number } = {},
  ) {
    db.sqlite.exec(TABLES);
    this.now = now;
    this.credentials = new Credentials(db.workspaceDir, "credentials-sheets");
    this.sent = new SentLog(db, () => new Date(now()));
    this.client = new SheetClient(hosts);
  }
  private readonly now: () => number;

  /** Only solumd calls this, when it starts. Before that, and in any other program, nothing goes to Google by itself. */
  start(): void {
    this.running = true;
    try {
      this.credentials.removeUnused(this.db.sqlite.prepare("SELECT secret FROM inbox_sheets WHERE secret IS NOT NULL").all().map(({ secret }) => secret as string));
    } catch (error) { console.error(`The secrets for the sheets of agents: ${(error as Error).message}`); }
    for (const { agent_id: agent } of this.db.sqlite.prepare(`SELECT agent_id FROM inbox_sheets s WHERE ${CONNECTED}`).all()) this.lookSoon(agent as string);
  }

  async close(): Promise<void> {
    this.running = false;
    this.closing.abort();
    await Promise.all([...this.work.keys()].map((agent) => this.stop(agent)));
  }

  // The user, in the app

  about(agentId: string): AgentSheet | undefined {
    const sheet = this.sheet(agentId), work = this.work.get(agentId);
    if (!sheet) return undefined;
    const text = textOf(work?.problem);
    return {
      link: sheetLink(sheet.sheet as string), ...(sheet.deployment !== null && { webApp: webAppLink(sheet.deployment as string) }), secret: sheet.secret !== null, restored: sheet.restored === 1, enabled: sheet.enabled === 1,
      ...(sheet.looked_at !== null && { lookedAt: new Date(sheet.looked_at as number).toISOString() }), ...(work?.nextAt !== undefined && { nextAt: new Date(work.nextAt).toISOString() }),
      ...(work?.problem && { problem: { error: work.problem.message, ...(text && { text }) } }),
      finished: this.finished(agentId).length, strangers: sheet.strangers as number,
    };
  }

  /** Rows that may still stand in a sheet that Solum has given up. */
  left(agentId: string): number {
    return this.leftRows(agentId).length;
  }

  /** The user has removed them. */
  forgetLeft(agentId: string): void { this.dropRows(this.leftRows(agentId)); }

  /** What the user should know about the rows of this task. */
  notes(taskId: string): SheetNote[] {
    const rows = this.db.sqlite.prepare("SELECT * FROM inbox_sheet_rows WHERE task_id = ? ORDER BY number").all(taskId), open = isOpen(this.task(taskId));
    // Somebody can tidy up the rows of tasks that are over.
    const shown = (row: Row) => row.odd !== null && !(row.odd === "gone" && !open) && !(row.odd === "twice" && row.answered !== null);
    return [
      ...rows.flatMap((row): SheetNote[] => [
        ...(row.no_id === 1 ? [{ kind: "no_id" as const }] : []),
        ...(shown(row) ? [{ kind: row.odd as SheetOddity, ...(row.odd_status !== null && { status: row.odd_status as string }), ...(row.odd_text !== null && { text: row.odd_text as string }) }] : []),
      ]),
      ...(!open && rows.some(({ sheet, ended, answered, odd }) => sheet !== "" && ended === null && answered === null && (odd === null || odd === "task" || odd === "twice")) ? [{ kind: "still" as const }] : []),
    ];
  }

  /** The user has deleted the task in Solum. Its rows are still to be cleared, but nothing that the agent has written is kept. */
  forgetTask(taskId: string): void {
    this.db.sqlite.prepare("UPDATE inbox_sheet_rows SET progress = '', odd = NULL, odd_status = NULL, odd_text = NULL, no_id = 0 WHERE task_id = ?").run(taskId);
    this.db.sqlite.prepare("DELETE FROM inbox_sheet_rows WHERE task_id = ? AND sheet = ''").run(taskId);
  }

  /** The secret is in this one answer and nowhere else. Nothing goes to Google yet. */
  choose(agentId: string, link: string): { secret: string } {
    const sheet = sheetId(link);
    if (this.sheet(agentId)) throw new TypeError("This agent has a sheet already.");
    if (this.db.sqlite.prepare("SELECT 1 FROM inbox_sheets WHERE sheet = ?").get(sheet)) throw told(TypeError, "Another agent uses this sheet already. Each agent needs one of its own.");
    return this.withSecret((name) => this.db.sqlite.prepare("INSERT INTO inbox_sheets (agent_id, sheet, secret) VALUES (?, ?, ?)").run(agentId, sheet, name));
  }

  /** The sheet is off until the user has put the new one into the script and switches it on again. */
  async renew(agentId: string): Promise<{ secret: string } | null> {
    if (!this.sheet(agentId)) return null;
    await this.off(agentId);
    const old = this.sheet(agentId)?.secret as string | null | undefined;
    if (old === undefined) return null;
    const made = this.withSecret((name) => this.db.sqlite.prepare("UPDATE inbox_sheets SET secret = ?, restored = 0 WHERE agent_id = ?").run(name, agentId));
    if (old !== null) this.credentials.delete(old);
    return made;
  }

  /** Asks the script first whether all is well, which also makes the tab. `webApp` is only needed when it is another one. */
  async connect(agentId: string, webApp?: string): Promise<void> {
    const before = this.sheet(agentId);
    if (!before) throw told(TypeError, "Give the link of a Google Sheet. It starts with https://docs.google.com/spreadsheets/d/.");
    const deployment = webApp === undefined ? before.deployment as string | null : deploymentId(webApp);
    if (deployment === null) throw told(TypeError, "Give the address of the web app that Google shows. It starts with https://script.google.com/macros/s/ and ends with /exec.");
    if (this.db.sqlite.prepare("SELECT 1 FROM inbox_sheets WHERE deployment = ? AND agent_id <> ?").get(deployment, agentId)) throw told(TypeError, "Another agent uses this web app already. Each sheet needs a script of its own.");
    const secret = before.secret === null ? undefined : this.credentials.get(before.secret as string);
    if (secret === undefined) throw told(TypeError, "Solum has no secret for this sheet. Make a new one, and put it into the script properties.");
    if (!this.allowed()) throw agentsOff();
    await this.off(agentId);
    // Kept also when the check fails, so that the user need not give it again.
    this.db.sqlite.prepare("UPDATE inbox_sheets SET deployment = ? WHERE agent_id = ?").run(deployment, agentId);
    const work = this.workOf(agentId);
    await this.client.ask({ sheet: before.sheet as string, deployment, secret }, { do: "hello" }, work.abort.signal).catch((error: Error) => { throw work.abort.signal.aborted ? told(Error, "This was changed in the meantime. Try again.") : error; });
    // An earlier look stays the last one, so that the time in between does not count against the agent.
    const changed = work.abort.signal.aborted || !this.db.sqlite.prepare("UPDATE inbox_sheets SET enabled = 1, looked_at = COALESCE(looked_at, ?) WHERE agent_id = ? AND secret = ? AND deployment = ?").run(this.now(), agentId, before.secret as string, deployment).changes;
    if (changed) throw told(Error, "This was changed in the meantime. Try again.");
    this.lookSoon(agentId);
  }

  /** What stands in the sheet stays there, and an agent can go on with it. */
  async off(agentId: string): Promise<void> {
    this.db.sqlite.prepare("UPDATE inbox_sheets SET enabled = 0 WHERE agent_id = ?").run(agentId);
    await this.stop(agentId);
  }

  /** Nothing when the sheet is off. After a change of the user, and when they ask for it. */
  lookSoon(agentId: string): void {
    if (!this.running || !this.connection(agentId)) return;
    const work = this.workOf(agentId);
    if (work.busy) work.again = true;
    else this.plan(agentId, work, 0);
  }

  /** After a task was cancelled. */
  lookSoonFor(taskId: string): void {
    const task = this.task(taskId);
    if (task) this.lookSoon(task.agent_id as string);
  }

  /**
   * Takes the texts of finished tasks out of the sheet. What was written since is looked at first, and a row that changes in between
   * stays.
   */
  async clear(agentId: string): Promise<number> {
    if (!this.finished(agentId).length) return 0;
    if (!this.connection(agentId)) throw told(TypeError, "The sheet is off. Switch it on first.");
    if (!this.allowed()) throw agentsOff();
    let cleared = 0;
    await this.alone(agentId, async (signal) => {
      const access = this.access(agentId);
      for (let left = this.finished(agentId); left.length; left = left.slice(MOST_ROWS)) {
        const { rows } = await this.client.look(access, left.slice(0, MOST_ROWS), signal);
        this.still(agentId, signal);
        for (const [id, seen] of rows) this.read(this.row(id)!, seen, false, true);
        // An agent can have gone on with one meanwhile.
        const over = new Set(this.finished(agentId)), seen = [...rows.values()].filter(({ id }) => over.has(id)), there = seen.filter(({ count }) => count);
        const done = await this.client.change(access, { do: "clear", rows: there.map(({ id, print }) => ({ id, print })) }, signal);
        this.dropRows([...done, ...seen.filter(({ count }) => !count).map(({ id }) => id)]);
        cleared += done.length;
        this.still(agentId, signal);
      }
    }).catch((error) => { throw error instanceof Stopped || (error as Error).name === "AbortError" ? told(TypeError, "The sheet is off. Switch it on first.") : error; });
    return cleared;
  }

  /**
   * Gives the sheet up: the tasks that are open are cancelled, and Solum tries once to take the text of every task out of the sheet.
   * What it could not reach is counted by `left`. The secret is gone afterwards in any case.
   */
  async leave(agentId: string): Promise<void> {
    const sheet = this.sheet(agentId);
    if (!sheet) return;
    const signal = AbortSignal.any([AbortSignal.timeout(SHEET_TIMES.leaveMs), this.closing.signal]);
    this.inbox.useSheet(agentId);
    this.db.sqlite.prepare("UPDATE inbox_sheets SET enabled = 0 WHERE agent_id = ?").run(agentId);
    // A row that is on its way would come into the sheet after the others have gone.
    await Promise.race([this.work.get(agentId)?.done, new Promise((resolve) => { signal.addEventListener("abort", resolve, { once: true }); })]);
    await this.stop(agentId);
    const rows = this.db.sqlite.prepare("SELECT id FROM inbox_sheet_rows WHERE agent_id = ? AND sheet = ? ORDER BY number DESC").all(agentId, sheet.sheet as string).map(({ id }) => id as string);
    try {
      const secret = sheet.secret === null ? undefined : this.credentials.get(sheet.secret as string);
      if (secret !== undefined && sheet.deployment !== null) for (let from = 0; from < rows.length; from += MOST_ROWS) {
        const access = { sheet: sheet.sheet as string, deployment: sheet.deployment as string, secret };
        // An answer that Solum has not seen yet would go too. So one that changes in between is looked at again.
        for (let ids = rows.slice(from, from + MOST_ROWS), look = 0; ids.length && look < 3; look++) {
          const seen = [...(await this.client.look(access, ids, signal)).rows.values()];
          for (const one of seen) { const row = this.row(one.id); if (row) this.read(row, one, false, true); }
          const done = new Set(await this.client.change(access, { do: "clear", rows: seen.map(({ id, print }) => ({ id, print })) }, signal));
          this.dropRows([...done]);
          ids = ids.filter((id) => !done.has(id));
        }
      }
    } catch { /* The user sees what is left. */ }
    await this.stop(agentId);
    this.db.sqlite.prepare("DELETE FROM inbox_sheets WHERE agent_id = ?").run(agentId);
    if (sheet.secret !== null) this.credentials.delete(sheet.secret as string);
  }

  /** With the agent itself. */
  forget(agentId: string): void {
    this.db.sqlite.prepare("DELETE FROM inbox_sheet_rows WHERE agent_id = ?").run(agentId);
  }

  // The work

  private sheet(agentId: string): Row | undefined { return this.db.sqlite.prepare("SELECT * FROM inbox_sheets WHERE agent_id = ?").get(agentId); }
  private row(id: string): Row | undefined { return this.db.sqlite.prepare("SELECT * FROM inbox_sheet_rows WHERE id = ?").get(id); }
  private task(id: unknown): Row | undefined { return this.db.sqlite.prepare("SELECT * FROM inbox_tasks WHERE id = ?").get(id as string); }

  /** While the user has it on. */
  private connection(agentId: string): Row | undefined {
    return this.db.sqlite.prepare(`SELECT * FROM inbox_sheets s WHERE agent_id = ? AND ${CONNECTED}`).get(agentId);
  }

  private access(agentId: string): SheetAccess {
    const { sheet, deployment, secret: name } = this.connection(agentId)!, work = this.workOf(agentId);
    const secret = work.secret ??= this.credentials.get(name as string);
    if (secret === undefined) throw told(TypeError, "Solum has no secret for this sheet. Make a new one, and put it into the script properties.");
    return { sheet: sheet as string, deployment: deployment as string, secret };
  }

  private withSecret(save: (name: string) => unknown): { secret: string } {
    const name = randomUUID(), secret = `solum_sheet_${randomBytes(32).toString("base64url")}`;
    this.credentials.add(name, secret);
    try { save(name); } catch (error) { this.credentials.delete(name); throw error; }
    return { secret };
  }

  private finished(agentId: string): string[] {
    return this.db.sqlite.prepare(`SELECT r.id FROM inbox_sheet_rows r JOIN inbox_sheets s ON s.agent_id = r.agent_id AND s.sheet = r.sheet LEFT JOIN inbox_tasks t ON t.id = r.task_id
      WHERE r.agent_id = ? AND r.there = 1 AND (t.id IS NULL OR t.state NOT IN ('waiting', 'claimed')) ORDER BY r.number`).all(agentId).map(({ id }) => id as string);
  }

  private leftRows(agentId: string): string[] {
    return this.db.sqlite.prepare("SELECT id FROM inbox_sheet_rows r WHERE agent_id = ? AND sheet <> '' AND NOT EXISTS (SELECT 1 FROM inbox_sheets s WHERE s.agent_id = r.agent_id AND s.sheet = r.sheet)").all(agentId).map(({ id }) => id as string);
  }

  /** They are out of the sheet. What was odd about one stays with its task. */
  private dropRows(ids: string[]) {
    const { sqlite } = this.db;
    for (const id of ids) {
      sqlite.prepare("UPDATE inbox_sheet_rows SET sheet = '' WHERE id = ?").run(id);
      sqlite.prepare("DELETE FROM inbox_sheet_rows WHERE id = ? AND (odd IS NULL AND no_id = 0 OR odd IN ('gone', 'twice') OR NOT EXISTS (SELECT 1 FROM inbox_tasks t WHERE t.id = task_id))").run(id);
    }
  }

  private workOf(agentId: string): Work {
    let work = this.work.get(agentId);
    if (!work) this.work.set(agentId, work = { abort: new AbortController(), done: Promise.resolve(), failures: 0 });
    return work;
  }

  /** Whatever is on its way ends, and nothing of it is taken any more. */
  private async stop(agentId: string) {
    const work = this.work.get(agentId);
    if (!work) return;
    this.work.delete(agentId);
    clearTimeout(work.timer);
    work.abort.abort();
    await work.done;
  }

  private plan(agentId: string, work: Work, wait: number) {
    clearTimeout(work.timer);
    work.nextAt = this.now() + wait;
    work.timer = setTimeout(() => { work.timer = undefined; void this.turn(agentId, work); }, wait);
    work.timer.unref();
  }

  private async turn(agentId: string, work: Work) {
    let wait: number | undefined;
    work.busy = true;
    try {
      wait = await this.alone(agentId, (signal) => this.sync(agentId, signal));
      work.failures = 0;
    } catch (error) {
      if (work.abort.signal.aborted) return;
      // Every agent is switched off in the settings, perhaps not for long.
      wait = error instanceof Stopped ? SHEET_TIMES.lookMs : Math.min(SHEET_TIMES.failMs * 2 ** work.failures++, SHEET_TIMES.mostFailMs);
    } finally { work.busy = false; }
    if (!this.running || this.work.get(agentId) !== work) return;
    if (work.again) { work.again = false; wait = 0; }
    if (wait === undefined) work.nextAt = undefined;
    else this.plan(agentId, work, wait);
  }

  /** One thing at a time for each sheet. */
  private alone<T>(agentId: string, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const mine = this.workOf(agentId), { signal } = mine.abort;
    const next = mine.done.then(async () => {
      this.still(agentId, signal);
      try {
        const result = await work(signal);
        mine.problem = undefined;
        return result;
      } catch (error) {
        if (!signal.aborted && !(error instanceof Stopped)) mine.problem = error as Error;
        throw error;
      }
    });
    mine.done = next.then(() => {}, () => {});
    return next;
  }

  /** After each wait. The user can have changed their mind meanwhile. */
  private still(agentId: string, signal: AbortSignal) {
    if (signal.aborted || !this.connection(agentId) || !this.allowed()) throw new Stopped();
  }

  /** Looks first and writes then, so that nothing of the agent is lost. Says when to look again, if at all. */
  private async sync(agentId: string, signal: AbortSignal): Promise<number | undefined> {
    const { sqlite } = this.db, access = this.access(agentId), { sheet } = access;
    // What has ended by now ends first.
    const waits = this.inbox.count(agentId) > 0, watched = this.watched(agentId, sheet);
    if (!waits && !watched.length) return undefined;
    const { rows, waiting } = await this.client.look(access, watched, signal);
    this.still(agentId, signal);
    const away = this.now() - (this.sheet(agentId)!.looked_at as number) > SHEET_TIMES.awayMs;
    for (const id of watched) this.read(this.row(id)!, rows.get(id)!, away);
    sqlite.prepare("UPDATE inbox_sheets SET looked_at = ?, strangers = ? WHERE agent_id = ?").run(this.now(), waiting.filter((id) => this.row(id)?.sheet !== sheet).length, agentId);

    const marks = watched.flatMap((id) => { const status = this.ending(id, rows.get(id)!); return status ? [{ id, status, print: rows.get(id)!.print }] : []; });
    if (marks.length) {
      const done = new Set(await this.client.change(access, { do: "mark", marks }, signal));
      for (const { id, status } of marks) if (done.has(id)) sqlite.prepare("UPDATE inbox_sheet_rows SET ended = ? WHERE id = ?").run(status, id);
      this.still(agentId, signal);
    }

    const puts = this.offers(agentId, sheet);
    if (puts.length) {
      const sent = puts.map(({ id }) => this.row(id)!.sent_id as string);
      let done: string[];
      try {
        done = await this.client.change(access, { do: "put", rows: puts }, signal);
      } catch (error) {
        // It can have got there all the same. The next look shows that.
        for (const id of sent) this.sent.end(id, signal.aborted ? "stopped" : "error");
        throw error;
      }
      for (const id of done) this.isThere(this.row(id)!);
      this.still(agentId, signal);
    }
    const agent = this.inbox.agent(agentId);
    return agent && agent.waiting + agent.claimed ? SHEET_TIMES.lookMs : this.watched(agentId, sheet).length ? SHEET_TIMES.restMs : undefined;
  }

  /** The rows of open tasks, those that Solum still has to end, and those of tasks that ended in the last day. The oldest first, because an old answer can spare a new try. */
  private watched(agentId: string, sheet: string): string[] {
    return this.db.sqlite.prepare(`SELECT id FROM (SELECT r.id, r.number FROM inbox_sheet_rows r LEFT JOIN inbox_tasks t ON t.id = r.task_id WHERE r.agent_id = ? AND r.sheet = ? AND (t.state IN ('waiting', 'claimed')
      OR t.finished_at > ? OR r.made_at > ? AND r.ended IS NULL AND r.answered IS NULL AND r.odd IS NOT 'gone') ORDER BY t.state IN ('waiting', 'claimed') DESC, r.ended IS NULL AND r.answered IS NULL DESC, r.number DESC LIMIT ?) ORDER BY number`)
      .all(agentId, sheet, this.now() - SHEET_TIMES.watchMs, this.now() - INBOX_LIMITS.waitMs - DAY, MOST_ROWS).map(({ id }) => id as string);
  }

  /** Whether the task has no newer row. */
  private isLatest(row: Row): boolean {
    return !this.db.sqlite.prepare("SELECT 1 FROM inbox_sheet_rows WHERE task_id = ? AND number > ?").get(row.task_id as string, row.number as number);
  }

  private isThere(row: Row) {
    if (row.there === 1) return;
    this.db.sqlite.prepare("UPDATE inbox_sheet_rows SET there = 1 WHERE id = ?").run(row.id as string);
    this.sent.end(row.sent_id as string, "ok");
  }

  /** Takes what the agent may have written there now. Anything else is only noted. `last`: the row is about to be cleared. */
  private read(row: Row, seen: SeenRow, away: boolean, last = false): void {
    const id = row.id as string, agentId = row.agent_id as string, task = this.task(row.task_id);
    const note = (odd: SheetOddity | null, status?: string, text?: string) => { this.db.sqlite.prepare("UPDATE inbox_sheet_rows SET odd = ?, odd_status = ?, odd_text = ? WHERE id = ?").run(odd, status ?? null, text?.trim() || null, id); };
    if (!seen.count) {
      if (row.there === 1) note("gone");
      // It never got there, and nobody needs it any more.
      else if (!isOpen(task)) this.dropRows([id]);
      return;
    }
    this.isThere(row);
    if (seen.count > 1) { note("twice"); return; }
    if (!task) return;
    const { progress, answer } = seen, status = seen.status.trim().toLowerCase(), answerId = seen.answerId.trim();
    const altered = plain(seen.task) !== plain(task.text as string);

    if (row.answered !== null) {
      // The first one stands. Somebody may also have emptied the row by hand.
      if (row.answered !== digest(status, answer) && answer.trim()) note("changed", seen.status, answer);
      else if (row.odd === "gone" || row.odd === "twice") note(null);
      return;
    }
    // An agent can write one cell after the other. What does not look finished has to be the same twice.
    const now = digest(status, progress, answer, answerId), twice = last || row.unsure === now;
    this.db.sqlite.prepare("UPDATE inbox_sheet_rows SET unsure = ? WHERE id = ?").run(now, id);

    if (status === "waiting" || status === "working") {
      note(altered ? "task" : null);
      if (status === "waiting" || !this.isLatest(row) || !isOpen(task) && task.reason !== "leases" && task.reason !== "not_picked_up") return;
      const began = !this.db.sqlite.prepare("SELECT 1 FROM inbox_claims WHERE id = ?").get(id), text = progress.slice(0, INBOX_LIMITS.note), says = text.trim() !== "" && digest(progress) !== row.progress;
      this.inbox.take(agentId, task.id as string, id, row.sent_id as string);
      if (says || away) this.inbox.hold(id);
      if (says) {
        try { this.inbox.progress(agentId, { claim: id, text }); } catch (error) { if (!(error instanceof InboxRefusal)) throw error; }
        this.db.sqlite.prepare("UPDATE inbox_sheet_rows SET progress = ? WHERE id = ?").run(digest(progress), id);
      }
      if (began || says) this.inbox.seen(agentId, "sheet");
    } else if (status === "done" || status === "failed") {
      if (answerId && answerId !== id) { if (twice) note("other_id", seen.status, answer); return; }
      const text = answer.slice(0, INBOX_LIMITS.answer);
      if (!text.trim()) { if (twice) note("empty", seen.status, progress); return; }
      if (!answerId && !twice) return;
      this.inbox.take(agentId, task.id as string, id, row.sent_id as string);
      // One that comes too late is refused, and kept for the user.
      try { this.inbox.reply(agentId, { claim: id, text, status }); } catch (error) { if (!(error instanceof InboxRefusal)) throw error; }
      this.db.sqlite.prepare("UPDATE inbox_sheet_rows SET answered = ?, no_id = ? WHERE id = ?").run(digest(status, answer), Number(!answerId), id);
      note(seen.formula ? "formula" : answer.length > INBOX_LIMITS.answer ? "cut" : altered ? "task" : null);
      this.inbox.seen(agentId, "sheet");
    } else if (status === "stopped" && this.due(row) || ["cancelled", "cleared"].includes(status) && (!isOpen(task) || !this.isLatest(row))) {
      // Solum's own words, whose confirmation was lost.
      if (status === "cleared") this.dropRows([id]);
      else this.db.sqlite.prepare("UPDATE inbox_sheet_rows SET ended = ? WHERE id = ?").run(status, id);
    } else if (twice) note("status", seen.status, answer.trim() || progress);
  }

  /** What a row has to say that no agent may take or go on with any more. */
  private due(row: Row): "stopped" | "cancelled" | undefined {
    const task = this.task(row.task_id);
    if (!isOpen(task)) return "cancelled";
    return !this.isLatest(row) || task!.state === "waiting" && task!.claim_id === row.id ? "stopped" : undefined;
  }

  /** What Solum has to write into Status, so that the agent stops. */
  private ending(id: string, seen: SeenRow): "stopped" | "cancelled" | undefined {
    const row = this.row(id), due = row && this.due(row);
    // Of one that is there more than once, nobody knows which one the agent has. So it is only taken back as a whole, and once.
    if (seen.count > 1) return due === "cancelled" && row!.ended === null ? due : undefined;
    return seen.count && ["waiting", "working"].includes(seen.status.trim().toLowerCase()) ? due : undefined;
  }

  /** Tasks that need a row, each written down as sent before it is. One whose row somebody has removed gets no other. */
  private offers(agentId: string, sheet: string): { id: string; task: string; attempt: number }[] {
    const { sqlite } = this.db, name = this.inbox.agent(agentId)!.name;
    return this.db.transaction(() => sqlite.prepare("SELECT * FROM inbox_tasks WHERE agent_id = ? AND state = 'waiting' ORDER BY number").all(agentId).flatMap((task) => {
      const last = sqlite.prepare("SELECT * FROM inbox_sheet_rows WHERE task_id = ? AND sheet = ? ORDER BY number DESC LIMIT 1").get(task.id as string, sheet);
      if (last && last.ended !== "stopped" && last.there === 1) return [];
      const sent = this.sent.begin({ usedFor: "agent_task", name, place: { at: "host", name: "Google Sheets" }, parts: [{ kind: "task", count: 1 }], text: { task: task.text } });
      const again = last && last.ended !== "stopped", id = again ? last.id as string : randomUUID();
      if (again) sqlite.prepare("UPDATE inbox_sheet_rows SET sent_id = ? WHERE id = ?").run(sent, id);
      else sqlite.prepare("INSERT INTO inbox_sheet_rows (id, agent_id, sheet, task_id, made_at, sent_id) VALUES (?, ?, ?, ?, ?, ?)").run(id, agentId, sheet, task.id as string, this.now(), sent);
      return [{ id, task: (task.text as string).replace(/\r\n?/g, "\n"), attempt: (task.claims as number) + 1 }];
    }));
  }
}

const agentsOff = () => told(TypeError, "The MCP server is off in Settings, under Connections. That shuts out every agent, also here.");

/** In a database that a restore has put in place. Solum writes nothing into a sheet until the user has made a new secret for it. */
export function closeRestoredSheets(sqlite: DatabaseSync): void {
  if (!sqlite.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'inbox_sheets'").get()) return;
  // The IDs go into the script that the user copies, and into an address. A backup can be from somebody else.
  sqlite.exec("DELETE FROM inbox_sheets WHERE sheet GLOB '*[^A-Za-z0-9_-]*' OR deployment GLOB '*[^A-Za-z0-9_-]*'; UPDATE inbox_sheets SET enabled = 0, secret = NULL, restored = 1");
}
