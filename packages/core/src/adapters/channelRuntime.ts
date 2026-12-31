import { createHash, randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import type { OneDb } from "../db/oneDb.js";
import { isIncognito } from "../incognito/session.js";
import { SentLog } from "../models/sentLog.js";
import { lockJob } from "../scheduler/jobLock.js";
import type { OwnJobChat } from "../scheduler/ownJobs.js";
import { assertExecutionAllowed } from "../security/provenanceGate.js";
import { PermissionStore } from "../security/permissions.js";
import { Credentials } from "../security/credentials.js";
import { lockedAs } from "../security/passwordGate.js";
import type { ChannelAdapterInfo } from "../types.js";
import { BlueBubbles } from "./blueBubbles.js";
import { channelWords, PAUSED_SENTENCES } from "./channelWords.js";
import { ChannelTalk, PROGRAM_TURNS, type EarlierTurn } from "./channelTalk.js";
import { ChannelError, getDefaultChannelAdapters, type ChannelChat, type ChannelConnector, type ChannelMessage } from "./channels.js";
import { Slack } from "./slack.js";
import { Telegram } from "./telegram.js";
import { plainMarkdown } from "../markdown.js";
import { reasonOf, textOf, told, type SolumText } from "../texts.js";
import { Outages } from "../connectors/outages.js";

export type ChannelId = ChannelAdapterInfo["id"];

/** One chat that the user connected. */
interface Connection {
  /** The same for as long as the chat stays connected. Its password is saved under this. */
  id: string;
  /** New each time the user connects the chat or switches it on or off. What began under an earlier one is dropped. */
  consent: string;
  enabled: boolean;
  /** When this consent began. Older messages are not answered. */
  since: number;
  cursor: string;
  url: string;
  /** `records` once the user has said that answers there may come from tasks, events and notes. A chat from before that has none. */
  chat: ChannelChat & { records?: boolean };
  /** When there are any, only messages that start with one of them are for Solum. */
  names: string[];
}

export interface ChannelLogin {
  url: string;
  password: string;
  /** What the user sent from the chat to show that it is theirs, where a messenger needs that. */
  code?: string;
}

type Connect = (login: ChannelLogin) => ChannelConnector;
const CONNECTORS: Partial<Record<ChannelId, Connect>> = {
  imessage: ({ url, password }) => new BlueBubbles(url, password),
  telegram: (login) => new Telegram(login),
  slack: (login) => new Slack(login),
};

export interface AskedInChat {
  /** All lines of the turn. It is what someone wrote in a chat, so it is untrusted: it may be answered, and nothing else may come of it. */
  text: string;
  /** The same lines, each with when it was written, in milliseconds. */
  lines: { text: string; sentAt: number }[];
  /** The last turns of the same chat, oldest first. They are in no database. */
  earlier: EarlierTurn[];
  /** Whether the user lets this chat read tasks, events and notes. */
  records: boolean;
  /** The present, in milliseconds. */
  now: number;
  provenance: "message";
}

/** `problem` says for the user why the reply is only an apology. `here` that a model on this computer wrote it. */
export type AnswerMessage = (message: AskedInChat, signal: AbortSignal) => Promise<{ reply: string; problem?: SolumText; here?: boolean }>;

const TOO_OLD_MS = 24 * 60 * 60 * 1000;
const KEPT_DAYS = 30;
/** How much later than its sending an answer can come back in a chat of the user with themselves. */
const ECHO_MS = 60_000;
/**
 * More answers than a person asks for in that time. Whatever makes Solum answer itself or another machine that fast ends there.
 * Something slower goes on, because it looks like a person who writes often.
 */
const MOST_ANSWERS = 12, ANSWERS_MS = 5 * 60_000;
/** Before a pause Solum says nothing for so long. A person goes on writing then, and a program that answers waits for its turn. */
const WATCH_MS = 45_000;
/** A turn is over when nothing more came for so long, and at the latest after the second one. */
const QUIET_MS = 4_000, MOST_QUIET_MS = 20_000;
/** What one turn holds. The rest is the next one. */
const MOST_LINES = 50, MOST_TURN_CHARS = 40_000;
/** How often an answer is made again, because more was written meanwhile. What comes after that is the next turn. */
const MOST_RESTARTS = 2;
/** How long and how often an answer waits when the service wants a pause. */
const MOST_WAIT_MS = 30_000, MOST_WAITS = 2;
const REST_MS = 5_000, LONGEST_REST_MS = 60_000;
/** What is left for Solum of a message, without its name. Undefined when the message is for someone else. */
export function calledText(text: string, names: string[]): string | undefined {
  if (!names.length) return text;
  const name = names.find((item) => text.slice(0, item.length).toLowerCase() === item.toLowerCase());
  if (name === undefined) return undefined;
  const rest = text.slice(name.length);
  // In Korean, a name that calls someone can end in 아 or 야. Any other letter makes it another word.
  const [ending] = /^[아야]?(?=[^\p{L}\p{N}]|$)/u.exec(rest) ?? [];
  return ending === undefined ? undefined : rest.slice(ending.length).replace(/^[\s,.:;!?~-]+/, "");
}

/** Of one connected chat, for the record of permissions. Another chat needs another yes, so it is another permission. */
export const channelPermission = (channel: string, connection: string) => `channel:${channel}:${connection}`;

const paused = () => told(ChannelError, "This chat went back and forth so often that Solum may be answering itself or another program, so it has paused. Write there again after a minute, or switch the chat off and on, to go on.");
const digest = ({ id }: Connection, text: string) => createHash("sha256").update(`${id}\n${text.normalize("NFC").replace(/\s+/g, " ").trim()}`).digest("hex");
const normal = (address: string) => address.trim().toLowerCase();
const sameChat = (a: string[], b: string[]) => a.length === b.length && a.every((address) => b.some((other) => normal(other) === normal(address)));

export class ChannelRuntime {
  private readonly credentials: Credentials;
  /** `reply` is why the last reply failed. It stays through an outage that hides it. */
  private readonly problems = new Map<ChannelId, { error: Error; reply?: Error }>();
  private readonly checked = new Map<ChannelId, string>();
  private readonly sent: SentLog;
  private readonly outages: Outages;
  /** Connections that stay open between checks. Each one belongs to one consent. */
  private readonly live = new Map<ChannelId, { consent: string; connector: ChannelConnector }>();
  /** Messengers that could not be reached. They are asked less and less often, until one answers or something says that it is worth a try. */
  private readonly resting = new Map<ChannelId, { until: number; tries: number }>();
  /** What Solum remembers of each chat, by messenger and chat. It is only here, and gone when Solum stops. */
  private readonly talks = new Map<string, ChannelTalk>();
  private readonly busy = new Set<ChannelId>();

  constructor(
    private readonly db: OneDb,
    private readonly answer: AnswerMessage,
    private readonly connectors: Partial<Record<ChannelId, Connect>> = CONNECTORS,
    private readonly now: () => number = Date.now,
    private readonly wait: (ms: number, signal: AbortSignal) => Promise<unknown> = (ms, signal) => sleep(ms, undefined, { signal }),
  ) {
    this.credentials = new Credentials(db.workspaceDir);
    this.sent = new SentLog(db, () => new Date(now()));
    this.outages = new Outages(db, now);
  }

  /** Whether this version can use the messenger at all. */
  isAvailable(id: string): id is ChannelId { return Object.hasOwn(this.connectors, id); }

  isConnected(id: ChannelId) { return !!this.connection(id); }

  private connection(id: ChannelId): Connection | null {
    const row = this.db.sqlite.prepare("SELECT * FROM channel_connections WHERE channel = ?").get(id);
    return row ? {
      id: row.id as string, consent: row.consent as string, enabled: row.enabled === 1, since: row.since as number, cursor: row.cursor as string, url: row.url as string,
      chat: JSON.parse(row.chat as string) as ChannelChat, names: JSON.parse(row.names as string) as string[],
    } : null;
  }

  private open(id: ChannelId, login: ChannelLogin): ChannelConnector {
    const connect = this.connectors[id];
    if (!connect) throw new ChannelError("This version of Solum cannot use this messenger yet.");
    return connect(login);
  }

  status(id: ChannelId): Pick<ChannelAdapterInfo, "available" | "configured" | "enabled" | "chat" | "problem" | "problemText" | "checkedAt"> {
    const connection = this.connection(id);
    const problem = this.problems.get(id)?.error, problemText = textOf(problem);
    return {
      available: this.isAvailable(id),
      configured: !!connection,
      enabled: !!connection?.enabled,
      ...(connection && { chat: { name: connection.chat.name, people: connection.chat.people, names: connection.names, records: !!connection.chat.records } }),
      ...(problem && { problem: problem.message }),
      ...(problemText && { problemText }),
      ...(this.checked.has(id) && { checkedAt: this.checked.get(id) }),
    };
  }

  async chats(id: ChannelId, login: ChannelLogin) {
    const connector = this.open(id, login);
    return this.alone(id, connector, () => connector.chats());
  }

  /** Where a service has one reader, nobody asks for messages while somebody else does. A chat is looked for only while none is connected. */
  private async alone<T>(id: ChannelId, { oneReader }: ChannelConnector, run: () => Promise<T>, connected = false): Promise<T> {
    if (!oneReader) return run();
    const release = lockJob(this.db, `channel ${id}`);
    if (!release) throw told(ChannelError, "Solum is still busy with this messenger. Try again in a moment.", undefined, true);
    try {
      if (!connected && this.isConnected(id)) throw told(ChannelError, "A chat is connected already. Disconnect it first.", undefined, true);
      return await run();
    } finally {
      release();
    }
  }

  /** `people` are the ones that the user saw and said may ask Solum, and `records` whether answers there may come from their records. */
  async connect(id: ChannelId, login: ChannelLogin, chatId: string, people: string[], names: string[] = [], records = false) {
    const connector = this.open(id, login);
    await this.alone(id, connector, () => this.store(id, connector, login.password, chatId, people, names, records));
  }

  /** A new consent, so an answer that is being made under the old one is dropped and made again, and what was said before is forgotten. */
  setRecords(id: ChannelId, records: boolean) {
    const connection = this.connection(id);
    if (!connection || !!connection.chat.records === records) return;
    this.db.sqlite.prepare("UPDATE channel_connections SET chat = ?, consent = ? WHERE channel = ? AND consent = ?")
      .run(JSON.stringify({ ...connection.chat, records }), randomUUID(), id, connection.consent);
  }

  private async store(id: ChannelId, connector: ChannelConnector, password: string, chatId: string, people: string[], names: string[], records: boolean) {
    const chat = (await connector.chats()).find((item) => item.id === chatId);
    if (!chat || !sameChat(chat.people, people)) {
      throw told(ChannelError, "The people in this chat have changed. Look at it again before you connect it.", undefined, true);
    }
    const cursor = await connector.start(chatId);
    const connection = randomUUID();
    // The password is there before anyone can see the connection, and the old one stays until the new connection is in place.
    await this.credentials.add(connection, password);
    let old: Connection | null;
    try {
      old = this.db.transaction(() => {
        const before = this.connection(id);
        this.goOn(id);
        this.db.sqlite.prepare("DELETE FROM channel_sent WHERE channel = ?").run(id);
        this.db.sqlite.prepare(`INSERT OR REPLACE INTO channel_connections (channel, id, consent, enabled, since, cursor, url, chat, names)
          VALUES (?, ?, ?, 1, ?, ?, ?, ?, ?)`)
          .run(id, connection, randomUUID(), this.now(), cursor, connector.url, JSON.stringify({ ...chat, records }), JSON.stringify(names));
        return before;
      });
    } catch (error) {
      await this.credentials.forget(connection);
      throw error;
    }
    this.problems.delete(id);
    this.resting.delete(id);
    if (old) await this.credentials.forget(old.id);
  }

  /** The password that belongs to exactly this connection. */
  private async connector(id: ChannelId, connection: Connection, signal?: AbortSignal): Promise<ChannelConnector> {
    let password: string | undefined;
    try {
      password = await this.credentials.get(connection.id, signal);
    } catch (error) {
      // The chat stays connected and waits, and nothing was sent or read.
      throw lockedAs(error, (key) => Object.assign(told(ChannelError, key, undefined, true), { unreached: true as const }));
    }
    if (password === undefined) throw told(ChannelError, "The saved password is gone. Connect this chat again.");
    return this.open(id, { url: connection.url, password });
  }

  /** The connector of a check. One that listens goes on for as long as the consent does, and only while its password is there. */
  private async listener(id: ChannelId, connection: Connection, signal: AbortSignal): Promise<ChannelConnector> {
    const connector = await this.connector(id, connection, signal), live = this.live.get(id);
    signal.throwIfAborted();
    if (live?.consent === connection.consent) return live.connector;
    this.hangUp(id);
    if (connector.close) this.live.set(id, { consent: connection.consent, connector });
    return connector;
  }

  private hangUp(id: ChannelId) {
    this.live.get(id)?.connector.close?.();
    this.live.delete(id);
  }

  /** Ends every connection. The next check opens them again. */
  close() {
    for (const id of [...this.live.keys()]) this.hangUp(id);
  }

  async disconnect(id: ChannelId): Promise<void> {
    this.hangUp(id);
    this.forget(id);
    const old = this.db.transaction(() => {
      const before = this.connection(id);
      this.db.sqlite.prepare("DELETE FROM channel_connections WHERE channel = ?").run(id);
      this.db.sqlite.prepare("DELETE FROM channel_messages WHERE channel = ?").run(id);
      this.db.sqlite.prepare("DELETE FROM channel_sent WHERE channel = ?").run(id);
      return before;
    });
    this.problems.delete(id);
    this.checked.delete(id);
    if (old) await this.credentials.forget(old.id);
  }

  /**
   * A switch and its new consent are one statement, so no other process sees one without the other. Switching on first asks the
   * service for its newest message. So what arrived during the pause is left out whatever the clocks say, and a service that
   * cannot be reached stays off. Switching off counts even when it is off already, because something may be switching it on.
   */
  async setEnabled(id: ChannelId, on: boolean) {
    if (!on) {
      this.hangUp(id);
      this.forget(id);
      this.db.sqlite.prepare("UPDATE channel_connections SET enabled = 0, consent = ? WHERE channel = ?").run(randomUUID(), id);
      this.problems.delete(id);
      return;
    }
    const connection = this.connection(id);
    if (!connection || connection.enabled) return;
    const connector = await this.connector(id, connection);
    await this.alone(id, connector, async () => {
      const cursor = await connector.start(connection.chat.id);
      const changes = this.db.transaction(() => {
        const { changes } = this.db.sqlite.prepare("UPDATE channel_connections SET enabled = 1, consent = ?, since = ?, cursor = ? WHERE channel = ? AND consent = ?")
          .run(randomUUID(), this.now(), cursor, id, connection.consent);
        if (changes) this.goOn(id);
        return changes;
      });
      if (!changes) throw told(ChannelError, "This chat was changed or switched off meanwhile, so it was not switched on.", undefined, true);
    }, true);
    this.problems.delete(id);
    this.resting.delete(id);
  }

  removeUnusedPasswords(): Promise<void> {
    return this.credentials.removeUnused(this.db.sqlite.prepare("SELECT id FROM channel_connections").all().map(({ id }) => id as string));
  }

  /** Nothing of a chat goes into a session or comes out of one. */
  forget(id?: ChannelId) {
    for (const key of [...this.talks.keys()]) if (id === undefined || key.startsWith(`${id}\n`)) this.talks.delete(key);
  }

  private talk(id: ChannelId, { chat, consent }: Connection): ChannelTalk {
    const key = `${id}\n${chat.id}`, known = this.talks.get(key);
    if (known?.consent === consent) return known;
    const talk = new ChannelTalk(consent, PAUSED_SENTENCES);
    this.talks.set(key, talk);
    return talk;
  }

  /** The connection may be back. */
  hint() { this.resting.clear(); }

  /**
   * Answers what is new in every connected chat, each messenger for itself, so that a slow one holds up no other. `byItself` is for
   * the check that comes back again and again: it lets a messenger rest, and waits until nothing more is being written.
   */
  async run(signal: AbortSignal, { byItself = false }: { byItself?: boolean } = {}) {
    // The messages wait at their service, like while Solum is closed.
    if (isIncognito(this.db)) return this.forget();
    await this.db.scrubbing;
    // Also for chats that are off. A pause stays, however long ago it began, and so does what it has held back.
    this.db.sqlite.prepare("DELETE FROM channel_messages WHERE received_at < ? AND state NOT IN ('halted', 'held')").run(new Date(this.now() - KEPT_DAYS * 86_400_000).toISOString());
    this.db.sqlite.prepare("DELETE FROM channel_sent WHERE began_at < ?").run(this.now() - TOO_OLD_MS);
    await Promise.all((Object.keys(this.connectors) as ChannelId[]).map((id) => this.visit(id, signal, byItself)));
  }

  private async visit(id: ChannelId, signal: AbortSignal, byItself: boolean) {
    if (signal.aborted || isIncognito(this.db)) return;
    if (!this.status(id).enabled) {
      // Another process may have switched it off.
      this.hangUp(id);
      this.resting.delete(id);
      return;
    }
    // The check before may still wait for a model.
    if (this.busy.has(id)) return;
    const rest = this.resting.get(id);
    // A clock that was set back must not make it longer.
    if (byItself && rest && this.now() < rest.until && rest.until - this.now() <= LONGEST_REST_MS) return;
    // Another Solum on this workspace may be answering already.
    const release = lockJob(this.db, `channel ${id}`);
    if (!release) return;
    this.busy.add(id);
    try {
      await this.check(id, signal, byItself);
      this.resting.delete(id);
      this.checked.set(id, new Date(this.now()).toISOString());
    } catch (error) {
      if (signal.aborted) return;
      const tries = (this.resting.get(id)?.tries ?? 0) + 1;
      if (error instanceof ChannelError && error.unreached) this.resting.set(id, { until: this.now() + Math.min(REST_MS * 2 ** tries, LONGEST_REST_MS), tries });
      else this.resting.delete(id);
      if (!(error instanceof ChannelError)) console.error(`${id}:`, error);
      this.problems.set(id, { ...this.problems.get(id), error: error instanceof ChannelError ? error : told(ChannelError, "Something went wrong in Solum. Its log says more.") });
    } finally {
      this.busy.delete(id);
      release();
    }
  }

  private async check(id: ChannelId, signal: AbortSignal, patient: boolean) {
    const connection = this.connection(id);
    if (!connection) return;
    let connector: ChannelConnector;
    try {
      connector = await this.listener(id, connection, signal);
    } catch (error) {
      this.hangUp(id);
      // Another process has just replaced or removed this connection.
      if (!this.isCurrent(id, connection)) return;
      // A keychain that does not answer says nothing about the messenger, and has a notice of its own.
      if (!(error as Partial<ChannelError>).unreached) this.outages.stopped(id, connection.id, "sign_in");
      throw error;
    }
    // The keychain can have taken its time. Switched off meanwhile, a connection that stays open must not begin.
    if (!this.isCurrent(id, connection)) return this.hangUp(id);
    const since = Math.max(connection.since, this.now() - TOO_OLD_MS), known = new Set<string>();
    let cursor: string | undefined, waiting: ChannelMessage[] = [];
    const over = () => !this.isCurrent(id, connection) || isIncognito(this.db);
    // From the saved place each time, which moves only once all of it is dealt with. Says whether there was something new.
    const look = async () => {
      const page = await this.outages.watch(id, connection.id, signal, () => connector.receive(connection.chat.id, connection.cursor, since, signal));
      if (over()) return false;
      const fresh = this.fresh(id, connection, connector, page.messages, since).filter((message) => !known.has(message.id));
      // Asked again from the old place, Slack gives one that is behind the first, so that one stays unless there is more.
      if (cursor === undefined || fresh.length) cursor = page.cursor;
      for (const message of fresh) known.add(message.id);
      waiting.push(...fresh);
      return !!fresh.length;
    };
    // Until the person has finished. What was written longer ago is finished.
    const settle = async () => {
      const began = this.now();
      while (patient && waiting.length && this.now() - began < MOST_QUIET_MS) {
        const left = QUIET_MS - (this.now() - Math.max(...waiting.map(({ sentAt }) => sentAt)));
        if (left <= 0) return;
        await this.wait(Math.min(left, QUIET_MS), signal);
        if (over() || !await look()) return;
      }
    };
    await look();
    await settle();
    if (over()) return;
    const talk = this.talk(id, connection), halted = this.haltedAt(id);
    let failed: ChannelError | undefined;
    if (halted !== undefined && waiting.length && talk.ownPace([...talk.held, ...waiting], halted, this.now())) {
      this.goOn(id, waiting[0]!.sentAt);
      talk.freed(this.now());
    }
    while (waiting.length && this.haltedAt(id) === undefined) {
      const [{ thread }] = waiting as [ChannelMessage];
      // Whatever is written in one thread is one turn, and what comes in meanwhile joins it.
      const turn: ChannelMessage[] = [];
      const take = () => {
        let room = MOST_TURN_CHARS - turn.reduce((sum, { text }) => sum + text.length, 0), took = 0;
        waiting = waiting.filter((message) => {
          if (message.thread !== thread || turn.length >= MOST_LINES || turn.length && message.text.length > room) return true;
          turn.push(message);
          took++;
          room -= message.text.length;
          return false;
        });
        return took > 0;
      };
      take();
      try {
        const more = async () => {
          try {
            if (!await look() || !waiting.some((message) => message.thread === thread)) return false;
            await settle();
          } catch (error) {
            signal.throwIfAborted();
            // The answer is there already, so a look that fails costs nothing.
            if (!(error instanceof ChannelError)) throw error;
          }
          return take();
        };
        if (await this.reply(id, connection, connector, talk, turn, more, patient, signal) === "watching") return;
      } catch (error) {
        // Nothing was sent yet, so the next check tries again.
        if (!(error instanceof ChannelError) || signal.aborted || this.state(id, turn.at(-1)!) === "received") throw error;
        failed = error;
      }
      if (over()) return;
    }
    if (waiting.length) this.hold(id, talk, waiting);
    // Whatever was not answered comes again after the session, so the place stays where it is.
    if (over()) return;
    this.db.sqlite.prepare("UPDATE channel_connections SET cursor = ? WHERE channel = ? AND consent = ?").run(cursor ?? connection.cursor, id, connection.consent);
    if (this.haltedAt(id) !== undefined) throw paused();
    if (failed) {
      this.problems.set(id, { error: failed, reply: failed });
      throw failed;
    }
    // The messenger has answered. A reply that failed stays on show until the next one works.
    const reply = this.problems.get(id)?.reply;
    if (reply && !known.size && this.lastReplyFailed(id)) this.problems.set(id, { error: reply, reply }); else this.problems.delete(id);
  }

  /** What is for Solum and was not dealt with yet. */
  private fresh(id: ChannelId, connection: Connection, connector: ChannelConnector, messages: ChannelMessage[], since: number): ChannelMessage[] {
    return messages.flatMap((message) => {
      const text = calledText(message.text, connection.names);
      if (!text || message.sentAt <= since) return [];
      if (!connection.chat.people.some((address) => normal(address) === normal(message.sender))) return [];
      if (connector.echoes && this.isOwn(id, connection, message)) return [];
      // What waited while Solum was closed came in when it was written, not all at once now.
      this.db.sqlite.prepare("INSERT OR IGNORE INTO channel_messages (channel, message_id, received_at, state) VALUES (?, ?, ?, 'received')")
        .run(id, message.id, new Date(Math.min(message.sentAt, this.now())).toISOString());
      const state = this.state(id, message);
      // Solum stopped while it was sending. The answer may have arrived, so it is not sent again.
      if (state === "sending") this.db.sqlite.prepare("UPDATE channel_messages SET state = 'unsure' WHERE channel = ? AND message_id = ?").run(id, message.id);
      return state === "received" ? [{ ...message, text }] : [];
    });
  }

  /** When the pause began that goes on until somebody writes at their own pace, or the user switches the chat off and on or connects it again. */
  private haltedAt(id: ChannelId): number | undefined {
    const at = this.db.sqlite.prepare("SELECT max(received_at) AS at FROM channel_messages WHERE channel = ? AND state = 'halted'").get(id)?.at;
    return at ? Date.parse(at as string) : undefined;
  }

  /** Answers count anew from `from` on. */
  private goOn(id: ChannelId, from = this.now()) {
    this.db.sqlite.prepare("UPDATE channel_messages SET state = 'over', received_at = ? WHERE channel = ? AND state = 'halted'").run(new Date(Math.min(from, this.now())).toISOString(), id);
  }

  /** Their text is only in memory. That there were so many stays, also after a restart. */
  private hold(id: ChannelId, talk: ChannelTalk, messages: ChannelMessage[]) {
    const held = this.db.sqlite.prepare("UPDATE channel_messages SET state = 'held' WHERE channel = ? AND message_id = ?");
    for (const message of messages) held.run(id, message.id);
    talk.hold(messages);
  }

  /**
   * An answer of Solum that has come back. It is known by its text and its time, because nothing else connects the two, so this is
   * not certain: one that comes later, changed or twice is taken for a message. MOST_ANSWERS ends what that could begin.
   */
  private isOwn(id: ChannelId, connection: Connection, message: ChannelMessage) {
    const { id: messageId, text, sentAt } = message, known = this.state(id, message);
    if (known) return known === "own";
    const sent = this.db.sqlite.prepare("SELECT id FROM channel_sent WHERE channel = ? AND digest = ? AND began_at - 1000 <= ? AND coalesce(ended_at, ?) + ? >= ? ORDER BY id LIMIT 1")
      .get(id, digest(connection, text), sentAt, this.now(), ECHO_MS, sentAt);
    if (!sent) return false;
    // Together, so that reading the same page again does not make it a message.
    this.db.transaction(() => {
      this.db.sqlite.prepare("DELETE FROM channel_sent WHERE id = ?").run(sent.id!);
      this.db.sqlite.prepare("INSERT INTO channel_messages (channel, message_id, received_at, state) VALUES (?, ?, ?, 'own')").run(id, messageId, new Date(this.now()).toISOString());
    });
    return true;
  }

  private state(id: ChannelId, message: ChannelMessage) {
    return this.db.sqlite.prepare("SELECT state FROM channel_messages WHERE channel = ? AND message_id = ?").get(id, message.id)?.state;
  }

  private lastReplyFailed(id: ChannelId) {
    const last = this.db.sqlite.prepare("SELECT state FROM channel_messages WHERE channel = ? AND state IN ('answered', 'failed', 'unsure', 'sending') ORDER BY rowid DESC LIMIT 1").get(id);
    return !!last && last.state !== "answered";
  }

  /** The user can switch the chat off and on, or connect another one, while a model is still answering. */
  private isCurrent(id: ChannelId, { consent }: Connection) {
    const now = this.connection(id);
    return now?.consent === consent && now.enabled;
  }

  private async requireSamePeople({ chat }: Connection, connector: ChannelConnector, mark: (state: "failed") => unknown, signal: AbortSignal) {
    if (!sameChat(await connector.people(chat.id, signal), chat.people)) {
      mark("failed");
      throw told(ChannelError, "The people in this chat have changed, so Solum answers nothing there. Connect the chat again if that is right.", undefined, true);
    }
  }

  /**
   * One answer to all of `turn`. `more` adds what was written since and says whether there was something. Watching means that nothing was
   * done, because it is not clear yet whether a person writes there.
   */
  private async reply(id: ChannelId, connection: Connection, connector: ChannelConnector, talk: ChannelTalk, turn: ChannelMessage[], more: () => Promise<boolean>, patient: boolean, signal: AbortSignal): Promise<"watching" | void> {
    const { sqlite } = this.db, set = sqlite.prepare("UPDATE channel_messages SET state = ? WHERE channel = ? AND message_id = ?");
    // The last one stands for the turn, so that it counts once.
    const mark = (state: "sending" | "answered" | "failed" | "unsure") => this.db.transaction(() => {
      for (const { id: message } of turn.slice(0, -1)) set.run("joined", id, message);
      set.run(state, id, turn.at(-1)!.id);
      sqlite.prepare("UPDATE channel_messages SET state = 'joined' WHERE channel = ? AND state = 'held'").run(id);
      talk.held = [];
    });
    const newest = () => Math.max(...turn.map(({ sentAt }) => sentAt)), arrived = Math.min(newest(), this.now());
    const signs = talk.signsWith(turn), over = sqlite.prepare("SELECT max(received_at) AS at FROM channel_messages WHERE channel = ? AND state = 'over'").get(id)?.at as string | null;
    const from = [connection.since, arrived - ANSWERS_MS].map((at) => new Date(at).toISOString()).concat(over ?? []).sort().at(-1)!;
    const { count } = sqlite.prepare("SELECT count(*) AS count FROM channel_messages WHERE channel = ? AND state IN ('answered', 'failed', 'unsure', 'sending') AND received_at >= ?").get(id, from) as { count: number };
    if (signs >= PROGRAM_TURNS || count >= MOST_ANSWERS) {
      if (signs < PROGRAM_TURNS && talk.ownPace(turn, talk.lastWords(turn), this.now())) {
        sqlite.prepare("INSERT INTO channel_messages (channel, message_id, received_at, state) VALUES (?, ?, ?, 'over')").run(id, `pace:${randomUUID()}`, new Date(arrived).toISOString());
        talk.freed(this.now());
      } else if (patient && signs < PROGRAM_TURNS && this.now() - newest() < WATCH_MS) return "watching";
      else return this.pause(id, connection, connector, talk, turn, signal);
    }

    let answer: Awaited<ReturnType<AnswerMessage>>, text = "";
    const held = talk.held;
    for (let made = 0; ; made++) {
      await this.requireSamePeople(connection, connector, mark, signal);
      if (!this.isCurrent(id, connection)) return;
      const lines = [...held, ...turn].sort((a, b) => a.sentAt - b.sentAt).map(({ text, sentAt }) => ({ text, sentAt }));
      text = lines.map((line) => line.text).join("\n");
      answer = await this.answer({ text, lines, earlier: talk.earlier(this.now()), records: !!connection.chat.records, now: this.now(), provenance: "message" }, signal).catch((error: unknown) => {
        signal.throwIfAborted();
        // Asking again at every check could cost money each time.
        mark("failed");
        console.error(`${id}:`, error);
        throw told(ChannelError, "Solum could not make an answer. Its log says more.");
      });
      signal.throwIfAborted();
      // An answer to half of what was written is not sent. After a few of them it goes out all the same, and the rest gets the next one.
      if (made >= MOST_RESTARTS || !this.isCurrent(id, connection) || isIncognito(this.db) || !await more()) break;
    }
    const { problem } = answer;
    // The answer can hold the user's notes, so who reads it is checked right before it goes out.
    await this.requireSamePeople(connection, connector, mark, signal);
    if (!this.isCurrent(id, connection) || isIncognito(this.db)) return;
    const waiting = sqlite.prepare("SELECT message_id AS id FROM channel_messages WHERE channel = ? AND state = 'held'").all(id).map((row) => row.id as string);
    const reply = plainMarkdown(answer.reply), missed = waiting.filter((one) => !held.some(({ id }) => id === one)).length;
    const back = () => this.db.transaction(() => {
      for (const message of turn) set.run("received", id, message.id);
      for (const message of waiting) set.run("held", id, message);
      talk.held = held;
    });
    const sent = await this.deliver(id, connection, connector, missed ? `${channelWords(this.db, text).left(missed)}\n\n${reply}` : reply, turn.at(-1)!.thread, mark, back, signal);
    if (!sent) return;
    talk.said(reply, this.now(), turn, signs);
    mark(problem ? "failed" : "answered");
    if (problem) throw told(ChannelError, problem.key, problem.params);
    // Not when a session began meanwhile, or when the chat was changed.
    if (this.talks.get(`${id}\n${connection.chat.id}`) === talk) talk.add({ at: this.now(), asked: text, answered: reply, here: !!answer.here });
  }

  /** The chats that a job of the user can write to. A connection that is made anew is another one, also for the same chat. */
  jobChats(): OwnJobChat[] {
    return getDefaultChannelAdapters().flatMap(({ id, name: messenger }) => {
      const connection = this.isAvailable(id) ? this.connection(id) : null;
      return connection ? [{ id: connection.id, messenger, name: connection.chat.name, people: connection.chat.people, on: connection.enabled }] : [];
    });
  }

  /**
   * Sends the answer of a job to the one chat that the user has picked for it. Nobody has written there, so nothing of the turns is touched.
   * `may` throws when it may not go out, and is asked again before each part. An error with `unclear` means that some of it may be there.
   */
  async post(chatId: string, text: string, { asked, here, may }: { asked: string; here: boolean; may: () => void }, signal = new AbortController().signal): Promise<void> {
    const row = this.db.sqlite.prepare("SELECT channel FROM channel_connections WHERE id = ?").get(chatId), id = row?.channel as ChannelId | undefined, connection = id && this.isAvailable(id) ? this.connection(id) : null;
    if (!id || !connection || connection.id !== chatId) throw told(ChannelError, "The chat of this job is not connected any more. Choose another one for it.", undefined, true);
    if (!connection.enabled) throw told(ChannelError, "The chat of this job is switched off in Connections.", undefined, true);
    if (this.haltedAt(id) !== undefined) throw paused();
    const connector = await this.connector(id, connection, signal), talk = this.talk(id, connection), reply = plainMarkdown(text);
    let state: "failed" | "sending" | "unsure" = "failed";
    may();
    try {
      await this.requireSamePeople(connection, connector, () => {}, signal);
      may();
      if (!this.isCurrent(id, connection)) throw told(ChannelError, "The chat of this job is switched off in Connections.", undefined, true);
      const sent = await this.deliver(id, connection, connector, reply, undefined, (now) => { state = now; }, () => { state = "failed"; }, signal, may);
      if (!sent) throw told(ChannelError, "The chat of this job is switched off in Connections.");
    } catch (error) {
      throw state === "failed" ? error : Object.assign(error as Error, { unclear: true });
    }
    talk.said(reply, this.now());
    // So that an answer there can be about it.
    if (this.talks.get(`${id}\n${connection.chat.id}`) === talk) talk.add({ at: this.now(), asked, answered: reply, here });
  }

  /** Says so in the chat once, whatever becomes of that, and answers nothing until somebody goes on. */
  private async pause(id: ChannelId, connection: Connection, connector: ChannelConnector, talk: ChannelTalk, turn: ChannelMessage[], signal: AbortSignal) {
    const sentence = channelWords(this.db, turn.map(({ text }) => text).join("\n")).paused;
    // First, so that a stop right after it does not say it twice.
    this.db.transaction(() => {
      this.db.sqlite.prepare("INSERT INTO channel_messages (channel, message_id, received_at, state) VALUES (?, ?, ?, 'halted')").run(id, `pause:${randomUUID()}`, new Date(this.now()).toISOString());
      this.hold(id, talk, turn);
    });
    try {
      await this.requireSamePeople(connection, connector, () => {}, signal);
      if (!this.isCurrent(id, connection) || isIncognito(this.db)) return;
      await this.deliver(id, connection, connector, sentence, turn.at(-1)!.thread, () => {}, () => {}, signal);
      talk.said(sentence, this.now());
    } catch (error) {
      signal.throwIfAborted();
      // The card and the notice in the app say it all the same.
      if (!(error instanceof ChannelError)) throw error;
    }
  }

  /** Sends one text to the one chat, and says whether all of it went out. It throws when the user has to know. `mark` says what became of it, and `back` that it can be done again from the start. */
  private async deliver(id: ChannelId, connection: Connection, connector: ChannelConnector, reply: string, thread: string | undefined, mark: (state: "sending" | "failed" | "unsure") => unknown, back: () => unknown, signal: AbortSignal, may: () => void = () => {}): Promise<boolean> {
    const { chat } = connection;
    const actor = `channel:${id}`;
    // The message itself allows nothing. What allows the answer is the user's choice of this one chat.
    assertExecutionAllowed({
      action: "send_message", target: chat.id, actor, summary: "Answer in the connected chat",
      provenance: "approved_plan", approvalId: connection.consent, approvedAction: "send_message", approvedTarget: this.connection(id)!.chat.id,
    }, (decision) => this.db.recordAudit({ ...decision, actor }));
    mark("sending");
    new PermissionStore(this.db).noteFeature("used", { id: channelPermission(id, connection.id), name: getDefaultChannelAdapters().find((known) => known.id === id)!.name }, "solum");
    const parts = connector.parts?.(reply) ?? [reply];
    const { name } = getDefaultChannelAdapters().find((adapter) => adapter.id === id)!;
    const entry = this.sent.begin({ usedFor: "channel", name, place: { at: "host", name }, parts: [{ kind: "answer", count: parts.length }], text: { answer: reply } });
    const partly = () => told(ChannelError, "Only the first part of an answer was sent. Solum does not send it again.");
    for (let index = 0, waits = 0; index < parts.length;) {
      const part = parts[index]!;
      if (index) {
        // What is out stays out. The rest goes only where the user still wants it, and to nobody else.
        const same = await connector.people(chat.id, signal).then((people) => sameChat(people, chat.people), () => false);
        let wanted = this.isCurrent(id, connection);
        try { may(); } catch { wanted = false; }
        if (!same || !wanted) {
          mark("unsure");
          this.sent.end(entry, "stopped");
          if (wanted) throw partly();
          return false;
        }
      }
      const sent = connector.echoes ? this.db.sqlite.prepare("INSERT INTO channel_sent (channel, digest, began_at) VALUES (?, ?, ?)").run(id, digest(connection, part), this.now()).lastInsertRowid : null;
      const ended = () => this.db.sqlite.prepare("UPDATE channel_sent SET ended_at = ? WHERE id = ?").run(this.now(), sent);
      try {
        await connector.send(chat.id, part, signal, thread);
        ended();
        index++;
      } catch (error) {
        const refused = error instanceof ChannelError && error.refused;
        // It may have gone out all the same, unless the service did nothing.
        if (refused) this.db.sqlite.prepare("DELETE FROM channel_sent WHERE id = ?").run(sent);
        else ended();
        if (refused && error.waitMs !== undefined && error.waitMs <= MOST_WAIT_MS && waits++ < MOST_WAITS) {
          try {
            await sleep(error.waitMs, undefined, { signal });
          } catch {
            // Solum stops. What is out already may not be sent again.
            this.sent.end(entry, index ? "stopped" : "unsent");
            if (index) mark("unsure");
            else back();
            throw error;
          }
          // The parts after the first look again by themselves.
          if (index) continue;
          try {
            await this.requireSamePeople(connection, connector, mark, signal);
          } catch (problem) {
            mark("failed");
            this.sent.end(entry, "unsent");
            throw problem;
          }
          let wanted = this.isCurrent(id, connection);
          try { may(); } catch { wanted = false; }
          if (wanted) continue;
          mark("failed");
          this.sent.end(entry, "unsent");
          return false;
        }
        mark(refused && !index ? "failed" : "unsure");
        this.sent.end(entry, refused && !index ? "unsent" : "error");
        if (index) throw partly();
        throw refused ? told(ChannelError, "An answer was not sent. {reason}", { reason: reasonOf(error) })
          : told(ChannelError, "Solum cannot tell whether its last answer arrived, so it did not send it again.");
      }
    }
    this.sent.end(entry, "ok");
    return true;
  }
}

export function startChannels(runtime: ChannelRuntime, { intervalMs = 5_000, mayRun=()=>true }: { intervalMs?: number; mayRun?:()=>boolean } = {}): () => Promise<void> {
  const stop = new AbortController();
  // A check that waits for one messenger keeps none of the others from their next one.
  const running = new Set<Promise<unknown>>();
  const check = () => {
    if(!mayRun())return;
    const run: Promise<unknown> = runtime.run(stop.signal, { byItself: true }).catch(console.error).finally(() => running.delete(run));
    running.add(run);
  };
  const timer = setInterval(check, intervalMs);
  timer.unref();
  void runtime.removeUnusedPasswords().catch((error: Error) => console.error(error.message));
  check();
  return async () => {
    clearInterval(timer);
    stop.abort();
    runtime.close();
    await Promise.all(running);
  };
}
