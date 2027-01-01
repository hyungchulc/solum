import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { getDefaultChannelAdapters, type ChannelError } from "../adapters/channels.js";
import type { OneDb } from "../db/oneDb.js";
import { connectorDefinition } from "./registry.js";

/**
 * Connections that have stopped working (#721), so that "stopped" never looks like "nothing new". One row is one outage of one
 * connection: since when, and what kind of reason. No address, no account name, no token and no words of an error are in it.
 *
 * What asks by itself again and again says how each try went (`watch`, or `works` and `stopped`). What is asked only when somebody
 * needs it, such as Google, has its state in a table of its own, and `WATCHED` reads that. Switched off or removed is no outage.
 */
const TABLE = `CREATE TABLE IF NOT EXISTS connection_outages (
  source TEXT NOT NULL,
  account TEXT NOT NULL,
  -- Another one for each outage, so that the next is news again.
  id TEXT NOT NULL,
  cause TEXT NOT NULL CHECK (cause IN ('sign_in', 'away')),
  since TEXT NOT NULL,
  -- The last try that failed, for how long tries have failed until then, and how soon the next one comes. In milliseconds.
  tried_at INTEGER NOT NULL,
  failed_ms INTEGER NOT NULL DEFAULT 0,
  again_ms INTEGER NOT NULL,
  -- When it worked again by itself.
  over_at INTEGER,
  PRIMARY KEY (source, account)
) WITHOUT ROWID;`;

/** `sign_in`: it lets Solum in no more, which only the person can mend. `away`: no answer, or none that is of use. */
export type OutageCause = "sign_in" | "away";
/** What stops with it: answers in a chat, events and tasks, what a service holds, or the tools of a server. */
export type OutageKind = "messages" | "calendar" | "service" | "tools";
export interface Outage {
  id: string; source: string; account: string; kind: OutageKind; cause: OutageCause; since: string;
  /** What the person calls it, or what it is called everywhere. The name of a chat can be a number or an address, so it is only shown, and no row has it. */
  name: string;
  /** What of it is out of reach, when that is only a part. */
  parts?: string[];
  /** When it was read last. Missing when nothing is read ahead there, or never was. */
  lastRead?: string;
}

/** Most of these end by themselves, so they are told only then. */
const TELL_AFTER_MS = 2 * 3_600_000;
/** The same reason within this time after it worked again is the same outage. Who has seen it is not told once more (#720). */
const SAME_FOR_MS = 3 * 3_600_000;
/** What a messenger needs at most from one try to the next, and how late a try can be before Solum must have been asleep. */
const AGAIN_MS = 60_000, LATE_MS = 5 * 60_000;

/** One that is switched on. `refused` is there where a table says whether the person has to sign in, with the time in `at`. */
interface Connected { account: string; name: string; parts?: string[]; lastRead?: string; refused?: boolean; at?: string }
interface Watched { kind: OutageKind; on(sqlite: DatabaseSync): Connected[] }
type Row = Record<string, string | number | null>;

const rows = (sqlite: DatabaseSync, table: string, sql: string, ...values: string[]): Row[] =>
  sqlite.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?").get(table) ? sqlite.prepare(sql).all(...values) as Row[] : [];

const messengerName = (channel: string) => getDefaultChannelAdapters().find((known) => known.id === channel)!.name;
const messenger = (channel: string): Watched => ({
  kind: "messages",
  // One row is one chat. Of more than one, the user has to know which.
  on: (sqlite) => rows(sqlite, "channel_connections", "SELECT id, chat, count(*) OVER () AS chats FROM channel_connections WHERE channel = ? AND enabled = 1 ORDER BY rowid", channel)
    .map(({ id, chat, chats }) => ({ account: id as string, name: Number(chats) > 1 ? `${messengerName(channel)}: ${(JSON.parse(chat as string) as { name: string }).name}` : messengerName(channel) })),
});

/** One of the registry, with its state where `ConnectorStore` keeps it. A service that was never read, or that the user has turned off, has not stopped. */
const registered = (connector: string): Watched => ({
  kind: "service",
  on(sqlite) {
    const { name, services } = connectorDefinition(connector)!, called = new Map(services.map((service) => [service.id, service.name]));
    const lost = rows(sqlite, "connector_services", `SELECT account_id, service_id, updated_at FROM connector_services
      WHERE connector_id = ? AND state = 'needs_reauth' AND connected_at IS NOT NULL AND enabled_read + enabled_write + enabled_send > 0 ORDER BY rowid`, connector);
    return rows(sqlite, "connector_accounts", "SELECT account_id, state, updated_at FROM connector_accounts WHERE connector_id = ? AND state IN ('authenticated', 'connected', 'error', 'needs_reauth')", connector).map((row) => {
      const mine = lost.filter(({ account_id: account }) => account === row.account_id);
      return {
        account: row.account_id as string, name, refused: row.state === "needs_reauth" || mine.length > 0, at: (row.state === "needs_reauth" ? row : mine[0] ?? row).updated_at as string,
        ...(mine.length && { parts: mine.map(({ service_id: id }) => called.get(id as string) ?? String(id)) }),
      };
    });
  },
});

/**
 * Every connection that goes on for longer than one press, by the name that its outages have. A new connector needs a line here, and a
 * test (`outages.test.ts`) fails without one.
 */
export const WATCHED: Readonly<Record<string, Watched>> = {
  imessage: messenger("imessage"),
  telegram: messenger("telegram"),
  slack: messenger("slack"),
  // Accounts and subscriptions, with their lists of tasks and with what goes back to them. All of that is one pass and one password.
  calendar: {
    kind: "calendar",
    on: (sqlite) => rows(sqlite, "calendar_accounts", "SELECT id, name, last_ok, problem FROM calendar_accounts WHERE enabled = 1").map(({ id, name, last_ok: lastRead, problem }) => {
      const { signIn, at } = JSON.parse(String(problem ?? "{}")) as { signIn?: boolean; at?: string };
      return { account: id as string, name: name as string, ...(lastRead && { lastRead: lastRead as string }), refused: !!signIn, ...(at && { at }) };
    }),
  },
  google: registered("google"),
  // Servers with a sign-in of the user. One that was never signed in only waits for the first time.
  mcp: {
    kind: "tools",
    on: (sqlite) => rows(sqlite, "mcp_servers", "SELECT id, name, account FROM mcp_servers WHERE enabled = 1 AND account IS NOT NULL").map(({ id, name, account }) => {
      const { state, issuer } = JSON.parse(account as string) as { state?: string; issuer?: string };
      return { account: id as string, name: name as string, refused: state === "needed" && !!issuer };
    }),
  },
};

/** Connections that cannot stop without the person seeing it, and why. */
export const NOT_WATCHED: Readonly<Record<string, string>> = {
  "apple-notes": "Read only on a press, on this Mac and without a sign-in. The card says at once when macOS or the app refuses, and nothing is read ahead that could grow old unseen.",
  "apple-contacts": "Looked up only on a press, on this Mac and without a sign-in. Nothing of it is kept.",
  "apple-mail": "Searched only on a press, on this Mac and without a sign-in. Nothing of it is kept.",
  "apple-location": "Looked up only on a press or for one message after a yes, on this Mac and without a sign-in. Nothing of it is kept.",
  notion: "Read once for an import that the user has begun and watches. The token is only in memory, and nothing is read again later.",
  memory: "The memory adapter reports failure at connection and on use. An extra background check would contact the chosen server even when its memory is idle.",
  "model-keys": "A key for a model company is used only for a message or a job. The answer, or the notice of the job, says why it did not work.",
  devices: "The door for phones is on this computer. Its card in Connect says whether it is open and why not, and the phone says itself that it reaches nobody.",
  sync: "The sync folder is on this computer. Settings > Sync says itself when it cannot be reached.",
};

/** What an error of a connector says. One that needs the person has `signIn`. */
export const causeOf = (error: unknown): OutageCause => (error as { signIn?: boolean } | null)?.signIn ? "sign_in" : "away";

export class Outages {
  private readonly sqlite: DatabaseSync;
  constructor(db: OneDb, private readonly now: () => number = Date.now) {
    this.sqlite = db.sqlite;
    this.sqlite.exec(TABLE);
  }

  private row(source: string, account: string) { return this.sqlite.prepare("SELECT * FROM connection_outages WHERE source = ? AND account = ?").get(source, account) as Row | undefined; }

  /** One try, as it is. A stop, and a service that only asks for a pause, say nothing about the connection. */
  async watch<T>(source: string, account: string, signal: AbortSignal, read: () => Promise<T>): Promise<T> {
    try {
      const answer = await read();
      this.works(source, account);
      return answer;
    } catch (error) {
      if (!signal.aborted && (error as Partial<ChannelError>).waitMs === undefined) this.stopped(source, account, causeOf(error));
      throw error;
    }
  }

  works(source: string, account: string): void {
    // Most tries go well, and those write nothing.
    if (this.row(source, account)?.over_at === null) this.sqlite.prepare("UPDATE connection_outages SET over_at = ? WHERE source = ? AND account = ?").run(this.now(), source, account);
  }

  /** `againMs`: how soon it is tried once more. */
  stopped(source: string, account: string, cause: OutageCause, againMs = AGAIN_MS, since?: string): void {
    const now = this.now(), known = this.row(source, account), going = known?.over_at === null ? known : undefined;
    // Without a connection of the computer nothing is reached. The password is still refused.
    if (going?.cause === "sign_in") return;
    if (going?.cause === cause) {
      // A messenger tries every few seconds. After the clock was put back, it counts from there.
      if (Math.abs(now - Number(going.tried_at)) >= AGAIN_MS) this.sqlite.prepare("UPDATE connection_outages SET tried_at = ?, failed_ms = ?, again_ms = ? WHERE source = ? AND account = ?").run(now, failedFor(going, now), againMs, source, account);
      return;
    }
    const same = known && !going && known.cause === cause && now - Number(known.over_at) < SAME_FOR_MS;
    this.sqlite.prepare("INSERT OR REPLACE INTO connection_outages (source, account, id, cause, since, tried_at, again_ms) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(source, account, same ? known.id! : randomUUID(), cause, going?.since ?? since ?? new Date(now).toISOString(), now, againMs);
  }

  /** The person has mended, switched off or removed it. Whatever comes then is another outage. */
  end(source: string, account: string): void { this.sqlite.prepare("DELETE FROM connection_outages WHERE source = ? AND account = ?").run(source, account); }

  /** The ones to tell now. A connection that is gone or off takes its outage along. */
  list(): Outage[] {
    const now = this.now(), found: Outage[] = [];
    for (const [source, { kind, on }] of Object.entries(WATCHED)) {
      const connected = on(this.sqlite), mine: Outage[] = [];
      for (const { account } of this.sqlite.prepare("SELECT account FROM connection_outages WHERE source = ?").all(source)) if (!connected.some((one) => one.account === account)) this.end(source, account as string);
      for (const { account, name, parts, lastRead, refused, at } of connected) {
        const known = this.row(source, account);
        if (refused) this.stopped(source, account, "sign_in", AGAIN_MS, at);
        else if (refused === false && known?.cause === "sign_in") this.end(source, account);
        const row = this.row(source, account);
        if (!row || row.over_at !== null || row.cause === "away" && failedFor(row, now) < TELL_AFTER_MS) continue;
        mine.push({ id: row.id as string, source, account, kind, cause: row.cause as OutageCause, since: row.since as string, name, ...(parts && { parts }), ...(lastRead && { lastRead }) });
      }
      // All chats of a messenger have one login, and stop together with it. That is one outage, and one thing to mend.
      const together = kind === "messages" && mine.length > 1 && mine.length === connected.length && mine.every(({ cause }) => cause === mine[0]!.cause);
      found.push(...(together ? [{ ...mine[0]!, name: messengerName(source) }] : mine));
    }
    return found;
  }

  /**
   * Of these records, the ones that came from a calendar or a list of tasks that has stopped, with when that was read last. They can
   * have changed there since. One calendar of an account can still be read while another is not.
   */
  lastReads(ids: readonly string[]): Map<string, string> {
    const found = new Map<string, string>(), stopped = ids.length ? this.list().filter(({ kind }) => kind === "calendar") : [];
    for (const { account, since } of stopped) for (const [table, sql] of FROM_CALENDARS) {
      for (const { id, read } of rows(this.sqlite, table, sql, account, since, JSON.stringify(ids))) found.set(id as string, read as string);
    }
    return found;
  }
}

const FROM_CALENDARS: readonly [table: string, sql: string][] = [
  ["calendar_events", `SELECT e.record_id AS id, c.synced_at AS read FROM calendar_events e JOIN calendars c ON c.id = e.calendar_id
    WHERE c.account_id = ? AND c.chosen AND NOT e.gone AND c.synced_at < ? AND e.record_id IN (SELECT value FROM json_each(?))`],
  ["calendar_tasks", `SELECT t.record_id AS id, l.synced_at AS read FROM calendar_tasks t JOIN calendar_task_lists l ON l.id = t.list_id
    WHERE l.account_id = ? AND l.chosen AND NOT t.gone AND l.synced_at < ? AND t.record_id IN (SELECT value FROM json_each(?))`],
];

/** For how long tries have failed. A night in which the computer slept or solumd was closed counts only up to when the next try was due. */
const failedFor = ({ tried_at: tried, failed_ms: before, again_ms: again }: Row, now: number) => Number(before) + Math.min(Math.max(0, now - Number(tried)), Number(again) + LATE_MS);

/** For a model or an agent that gets records with a `lastRead`. */
export const LAST_READ_NOTE = "“lastRead” on a record: it comes from a calendar or a task list that Solum cannot read now. It was read at that time and can have changed since. Say so when you use it.";

/** In a database that a restore has put in place: no connection is on again by itself, so none has stopped. */
export function clearRestoredOutages(sqlite: DatabaseSync): void {
  if (sqlite.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'connection_outages'").get()) sqlite.exec("DELETE FROM connection_outages");
}
