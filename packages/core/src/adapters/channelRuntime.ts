import { createHash, randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import type { OneDb } from "../db/oneDb.js";
import { isIncognito } from "../incognito/session.js";
import { SentLog } from "../models/sentLog.js";
import { lockJob } from "../scheduler/jobLock.js";
import { assertExecutionAllowed } from "../security/provenanceGate.js";
import { PermissionStore } from "../security/permissions.js";
import { Credentials } from "../security/credentials.js";
import type { ChannelAdapterInfo, ConnectedChat } from "../types.js";
import { BlueBubbles } from "./blueBubbles.js";
import type { ChannelAttachment } from "./channelAttachments.js";
import { ChannelError, getDefaultChannelAdapters, type ChannelChat, type ChannelConnector, type ChannelMessage, type ChannelOther } from "./channels.js";
import { Slack } from "./slack.js";
import { Telegram } from "./telegram.js";
import { reasonOf, textOf, told, type SolumText } from "../texts.js";

export type ChannelId = ChannelAdapterInfo["id"];

/** One chat that the user connected. A messenger can have more than one, and each has its own yes, place, limits and problem. */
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
  chat: ChannelChat;
  /** When there are any, only messages that start with one of them are for Solum. */
  names: string[];
}

export interface ChannelLogin {
  url: string;
  password: string;
  /** What the user sent from the chat to show that it is theirs, where a messenger needs that. */
  code?: string;
  /** The ID of a chat that is connected already. Another one is looked for over its login, and nothing else is needed of it. */
  like?: string;
}

type Connect = (login: ChannelLogin) => ChannelConnector;
const CONNECTORS: Partial<Record<ChannelId, Connect>> = {
  imessage: ({ url, password }) => new BlueBubbles(url, password),
  telegram: (login) => new Telegram(login),
  slack: (login) => new Slack(login),
};

/**
 * `text` is what someone wrote in a chat, so it is untrusted. It may be answered, and nothing else may come of it.
 * `attachments` came with it, and nobody here can look into them. Without a text they came alone: then the reply is one fixed sentence,
 * and no model is asked. `problem` says for the user why the reply is only an apology.
 */
export type AnswerMessage = (message: { text: string; attachments?: ChannelAttachment[]; provenance: "message" }, signal: AbortSignal) => Promise<{ reply: string; problem?: SolumText }>;

const TOO_OLD_MS = 24 * 60 * 60 * 1000;
const KEPT_DAYS = 30;
/** How much later than its sending an answer can come back in a chat of the user with themselves. */
const ECHO_MS = 60_000;
/**
 * More answers than a person asks for in that time. Whatever makes Solum answer itself or another machine that fast ends there.
 * Something slower goes on, because it looks like a person who writes often.
 */
const MOST_ANSWERS = 12, ANSWERS_MS = 5 * 60_000;
/** How long and how often an answer waits when the service wants a pause. Other chats wait along. */
const MOST_WAIT_MS = 30_000, MOST_WAITS = 2;
/** Pictures that come one after the other get one sentence. It is said again once nothing came alone for this long. */
const BURST_MS = 10 * 60_000;
/** How many chats the user is asked about at once in a messenger, because anybody can write there, and how many times a no is remembered. */
const MOST_OTHERS = 5, MOST_NOES = 200;
/** How often is looked who else has written, where that is a request of its own. */
const LOOK_MS = 60_000;
/** For how long a code counts that somebody has sent to a messenger which hands it over only once. */
const CODE_MS = 15 * 60_000, MOST_CODES = 20;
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

const tooMany = () => told(ChannelError, "Solum has answered {count} messages here within {minutes} minutes, so it has paused, in case it answers itself or another program. Switch the chat off and on to go on.", { count: MOST_ANSWERS, minutes: ANSWERS_MS / 60_000 });
const digest = ({ id }: Connection, text: string) => createHash("sha256").update(`${id}\n${text.normalize("NFC").replace(/\s+/g, " ").trim()}`).digest("hex");
/** Of a chat, so that a no to it can be remembered without its address. */
const chatDigest = (channel: string, chatId: string) => createHash("sha256").update(`${channel}\n${chatId}`).digest("hex");
const normal = (address: string) => address.trim().toLowerCase();
const sameChat = (a: string[], b: string[]) => a.length === b.length && a.every((address) => b.some((other) => normal(other) === normal(address)));

export class ChannelRuntime {
  private readonly credentials: Credentials;
  /** By connection, like all that is about one chat. `reply` is why the last reply failed. It stays through an outage that hides it. */
  private readonly problems = new Map<string, { error: Error; reply?: Error }>();
  private readonly checked = new Map<string, string>();
  private readonly sent: SentLog;
  /** Connectors that go on between checks, one for all chats of a messenger. Each one belongs to the consents of exactly these. */
  private readonly live = new Map<ChannelId, { consents: string; connector: ChannelConnector }>();
  /** Chats whose messenger could not be reached. They are asked less and less often, until one answers or something says that it is worth a try. */
  private readonly resting = new Map<string, { until: number; tries: number }>();
  /** When somebody last looked who else has written, and codes that came from there. Neither is stored. */
  private readonly looked = new Map<ChannelId, number>();
  private codes: { channel: ChannelId; chat: ChannelChat; code: string; at: number }[] = [];

  constructor(
    private readonly db: OneDb,
    private readonly answer: AnswerMessage,
    private readonly connectors: Partial<Record<ChannelId, Connect>> = CONNECTORS,
    private readonly now: () => number = Date.now,
  ) {
    this.credentials = new Credentials(db.workspaceDir);
    this.sent = new SentLog(db, () => new Date(now()));
  }

  /** Whether this version can use the messenger at all. */
  isAvailable(id: string): id is ChannelId { return Object.hasOwn(this.connectors, id); }

  /** Whether any chat of the messenger is connected, or this one. */
  isConnected(id: ChannelId, connection?: string) { return this.connections(id).some((one) => connection === undefined || one.id === connection); }

  /** In the order in which the user connected them. */
  private connections(id: ChannelId): Connection[] {
    return this.db.sqlite.prepare("SELECT * FROM channel_connections WHERE channel = ? ORDER BY rowid").all(id).map((row) => ({
      id: row.id as string, consent: row.consent as string, enabled: row.enabled === 1, since: row.since as number, cursor: row.cursor as string, url: row.url as string,
      chat: JSON.parse(row.chat as string) as ChannelChat, names: JSON.parse(row.names as string) as string[],
    }));
  }

  private login(id: ChannelId, { like, ...login }: ChannelLogin): ChannelLogin {
    if (like === undefined) return login;
    const from = this.connections(id).find((one) => one.id === like), password = from && this.credentials.get(from.id);
    if (password === undefined) throw told(ChannelError, "The saved password is gone. Connect this chat again.", undefined, true);
    return { ...login, url: from!.url, password };
  }

  private open(id: ChannelId, login: ChannelLogin): ChannelConnector {
    const connect = this.connectors[id];
    if (!connect) throw new ChannelError("This version of Solum cannot use this messenger yet.");
    return connect(login);
  }

  /** Of the messenger as a whole, and of each chat. With one chat, both say the same. */
  status(id: ChannelId): Pick<ChannelAdapterInfo, "available" | "configured" | "enabled" | "chat" | "chats" | "others" | "problem" | "problemText" | "checkedAt"> {
    const chats = this.connections(id).map((connection): ConnectedChat => {
      const problem = this.problems.get(connection.id)?.error, problemText = textOf(problem);
      return {
        id: connection.id, name: connection.chat.name, people: connection.chat.people, names: connection.names, enabled: connection.enabled,
        ...(problem && { problem: problem.message }),
        ...(problemText && { problemText }),
        ...(this.checked.has(connection.id) && { checkedAt: this.checked.get(connection.id) }),
      };
    });
    const [first] = chats, shown = chats.find(({ enabled, problem }) => enabled && problem) ?? first, others = this.others(id);
    return {
      available: this.isAvailable(id),
      configured: !!first,
      enabled: chats.some(({ enabled }) => enabled),
      ...(first && { chat: { name: first.name, people: first.people, names: first.names }, chats }),
      ...(others.length && { others }),
      ...(shown?.problem && { problem: shown.problem }),
      ...(shown?.problemText && { problemText: shown.problemText }),
      ...(shown?.checkedAt && { checkedAt: shown.checkedAt }),
    };
  }

  async chats(id: ChannelId, login: ChannelLogin) {
    const connector = this.open(id, this.login(id, login)), more = login.like !== undefined;
    const have = new Set(more ? this.connections(id).map(({ chat }) => chat.id) : []);
    return this.alone(id, connector, async () => (await this.found(id, connector, login)).filter((chat) => !have.has(chat.id)), more);
  }

  /** What there is to choose from. A code that came while Solum was answering is known from there, because the messenger does not say it again. */
  private async found(id: ChannelId, connector: ChannelConnector, { like, code }: ChannelLogin): Promise<ChannelChat[]> {
    const sent = like === undefined ? [] : this.codes.filter((item) => item.channel === id && item.code === code?.trim() && this.now() - item.at < CODE_MS).map(({ chat }) => chat);
    return sent.length ? sent : connector.chats();
  }

  /** Where a service has one reader, nobody asks for messages while somebody else does. The first chat is looked for only while none is connected, and another one over the same login. */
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

  /** `people` are the ones that the user saw and said may ask Solum. */
  async connect(id: ChannelId, login: ChannelLogin, chatId: string, people: string[], names: string[] = []) {
    const full = this.login(id, login), connector = this.open(id, full);
    await this.alone(id, connector, () => this.store(id, connector, login, full.password, chatId, people, names), login.like !== undefined);
  }

  private async store(id: ChannelId, connector: ChannelConnector, login: ChannelLogin, password: string, chatId: string, people: string[], names: string[]) {
    const chat = (await this.found(id, connector, login)).find((item) => item.id === chatId);
    if (!chat || !sameChat(chat.people, people)) {
      throw told(ChannelError, "The people in this chat have changed. Look at it again before you connect it.", undefined, true);
    }
    const cursor = await connector.start(chatId, this.connections(id).some((one) => one.enabled && one.chat.id !== chatId));
    const connection = randomUUID();
    // The password is there before anyone can see the connection, and the old one stays until the new connection is in place.
    this.credentials.add(connection, password);
    let old: Connection | undefined;
    try {
      old = this.db.transaction(() => {
        // The same chat again takes the place of the connection before. What was answered in it stays known.
        const before = this.connections(id).find((one) => one.chat.id === chatId);
        if (before) {
          this.goOn(before);
          this.db.sqlite.prepare("DELETE FROM channel_sent WHERE connection = ?").run(before.id);
          this.db.sqlite.prepare("UPDATE channel_messages SET connection = ? WHERE connection = ?").run(connection, before.id);
          this.db.sqlite.prepare("DELETE FROM channel_connections WHERE channel = ? AND id = ?").run(id, before.id);
        }
        this.db.sqlite.prepare("DELETE FROM channel_others WHERE channel = ? AND digest = ?").run(id, chatDigest(id, chatId));
        this.db.sqlite.prepare(`INSERT INTO channel_connections (channel, id, consent, enabled, since, cursor, url, chat, names)
          VALUES (?, ?, ?, 1, ?, ?, ?, ?, ?)`)
          .run(id, connection, randomUUID(), this.now(), cursor, connector.url, JSON.stringify(chat), JSON.stringify(names));
        return before;
      });
    } catch (error) {
      this.credentials.delete(connection);
      throw error;
    }
    this.codes = this.codes.filter((item) => item.channel !== id || item.chat.id !== chatId);
    if (old) this.forget(old);
  }

  /** What was known here of a connection that is gone. */
  private forget({ id }: Connection) {
    this.credentials.delete(id);
    this.problems.delete(id);
    this.checked.delete(id);
    this.resting.delete(id);
  }

  /** The password that belongs to exactly this connection. */
  private connector(id: ChannelId, connection: Connection): ChannelConnector {
    const password = this.credentials.get(connection.id);
    if (password === undefined) throw told(ChannelError, "The saved password is gone. Connect this chat again.");
    return this.open(id, { url: connection.url, password });
  }

  private hasPassword({ id }: Connection) {
    try { return this.credentials.get(id) !== undefined; } catch { return false; }
  }

  /**
   * The connector of a check. One that listens goes on for as long as the consents do, and only while its password is there. One that
   * gets each message only once is for all `chats` of the messenger that are on, which came over one login, see `alone`.
   */
  private listener(id: ChannelId, connection: Connection, chats: Connection[]): ChannelConnector {
    const connector = this.connector(id, connection), live = this.live.get(id), consents = chats.map(({ consent }) => consent).join();
    if (live?.consents === consents) return live.connector;
    this.hangUp(id);
    if (connector.close || connector.oneReader) this.live.set(id, { consents, connector });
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

  /** Ends a connection that no chat needs any more. While another one does, the next check opens a new one, so that nothing of it is cut off. */
  private hangUpUnused(id: ChannelId) {
    if (!this.connections(id).some(({ enabled }) => enabled)) this.hangUp(id);
  }

  /** One chat, or all of the messenger. */
  disconnect(id: ChannelId, connection?: string) {
    const old = this.db.transaction(() => {
      const before = this.connections(id).filter((one) => connection === undefined || one.id === connection);
      for (const one of before) {
        this.db.sqlite.prepare("DELETE FROM channel_connections WHERE channel = ? AND id = ?").run(id, one.id);
        this.db.sqlite.prepare("DELETE FROM channel_messages WHERE connection = ?").run(one.id);
        this.db.sqlite.prepare("DELETE FROM channel_sent WHERE connection = ?").run(one.id);
      }
      // Whoever leaves one of several chats is not asked about it with the next message. Without any, there is nothing to remember.
      if (this.isConnected(id)) for (const { chat } of before) this.saidNo(id, chatDigest(id, chat.id));
      else for (const table of ["channel_others", "channel_messages", "channel_sent"]) this.db.sqlite.prepare(`DELETE FROM ${table} WHERE channel = ?`).run(id);
      return before;
    });
    this.hangUpUnused(id);
    for (const one of old) this.forget(one);
  }

  /** Chats that the user has not decided about yet, the first one first. */
  private others(id: ChannelId): NonNullable<ChannelAdapterInfo["others"]> {
    return this.db.sqlite.prepare("SELECT digest, chat FROM channel_others WHERE channel = ? AND chat IS NOT NULL ORDER BY seen_at, rowid").all(id)
      .map(({ digest, chat }) => ({ id: digest as string, chat: JSON.parse(chat as string) as ChannelChat }));
  }

  private saidNo(id: ChannelId, digest: string) {
    const { sqlite } = this.db;
    sqlite.prepare("INSERT OR REPLACE INTO channel_others (channel, digest, chat, seen_at) VALUES (?, ?, NULL, ?)").run(id, digest, new Date(this.now()).toISOString());
    sqlite.prepare("DELETE FROM channel_others WHERE channel = ?1 AND chat IS NULL AND rowid NOT IN (SELECT rowid FROM channel_others WHERE channel = ?1 AND chat IS NULL ORDER BY rowid DESC LIMIT ?2)").run(id, MOST_NOES);
  }

  /** The user does not want to be asked about this chat again. False when it is not on the list. */
  leaveOther(id: ChannelId, other: string): boolean {
    return this.db.transaction(() => {
      const there = this.others(id).some((one) => one.id === other);
      if (there) this.saidNo(id, other);
      return there;
    });
  }

  /** Writes down who else has written, for the card of the messenger. Nothing is sent there, and nobody hands on what was written. */
  private async lookAround(id: ChannelId, connector: ChannelConnector, chats: Connection[], signal: AbortSignal) {
    if (!connector.others) return;
    const last = this.looked.get(id), now = this.now();
    // One that has read all there is anyway is asked each time, because it does not have it again. A clock that was set back must not make it longer.
    if (!connector.oneReader && last !== undefined && now >= last && now - last < LOOK_MS) return;
    // Who wrote before the first yes is no news.
    const since = Math.max(Math.min(...chats.map((one) => one.since)), (last ?? 0) - LOOK_MS, now - TOO_OLD_MS);
    const known = (chatId: string) => this.connections(id).some(({ chat }) => chat.id === chatId)
      || !!this.db.sqlite.prepare("SELECT 1 FROM channel_others WHERE channel = ? AND digest = ?").get(id, chatDigest(id, chatId));
    let found: ChannelOther[];
    try {
      found = await connector.others(since, known, signal);
    } catch (error) {
      // The chats themselves are answered all the same.
      if (!(error instanceof ChannelError) && !signal.aborted) console.error(`${id}:`, error);
      return;
    }
    this.looked.set(id, now);
    if (isIncognito(this.db)) return;
    for (const { chat, code } of found) {
      if (code) this.codes = [...this.codes.filter((item) => now - item.at < CODE_MS && item.chat.id !== chat.id), { channel: id, chat, code, at: now }].slice(-MOST_CODES);
      this.db.transaction(() => {
        // Somebody who sends the code is about to be connected.
        if (code || known(chat.id) || this.others(id).length >= MOST_OTHERS || !this.isConnected(id)) return;
        this.db.sqlite.prepare("INSERT INTO channel_others (channel, digest, chat, seen_at) VALUES (?, ?, ?, ?)").run(id, chatDigest(id, chat.id), JSON.stringify(chat), new Date(now).toISOString());
      });
    }
  }

  /**
   * A switch and its new consent are one statement, so no other process sees one without the other. Switching on first asks the
   * service for its newest message. So what arrived during the pause is left out whatever the clocks say, and a service that
   * cannot be reached stays off. Switching off counts even when it is off already, because something may be switching it on.
   * It is about one chat, or about all of the messenger.
   */
  async setEnabled(id: ChannelId, on: boolean, only?: string) {
    const chats = this.connections(id).filter((one) => only === undefined || one.id === only);
    if (on) {
      for (const connection of chats) if (!connection.enabled) await this.switchOn(id, connection);
      return;
    }
    this.db.transaction(() => {
      for (const one of chats) this.db.sqlite.prepare("UPDATE channel_connections SET enabled = 0, consent = ? WHERE channel = ? AND id = ?").run(randomUUID(), id, one.id);
    });
    this.hangUpUnused(id);
    for (const one of chats) this.problems.delete(one.id);
  }

  private async switchOn(id: ChannelId, connection: Connection) {
    const connector = this.connector(id, connection);
    await this.alone(id, connector, async () => {
      const cursor = await connector.start(connection.chat.id, this.connections(id).some((one) => one.enabled && one.id !== connection.id));
      const changes = this.db.transaction(() => {
        const { changes } = this.db.sqlite.prepare("UPDATE channel_connections SET enabled = 1, consent = ?, since = ?, cursor = ? WHERE channel = ? AND consent = ?")
          .run(randomUUID(), this.now(), cursor, id, connection.consent);
        if (changes) this.goOn(connection);
        return changes;
      });
      if (!changes) throw told(ChannelError, "This chat was changed or switched off meanwhile, so it was not switched on.", undefined, true);
    }, true);
    this.problems.delete(connection.id);
    this.resting.delete(connection.id);
  }

  removeUnusedPasswords() {
    this.credentials.removeUnused(this.db.sqlite.prepare("SELECT id FROM channel_connections").all().map(({ id }) => id as string));
  }

  /** The connection may be back. */
  hint() { this.resting.clear(); }

  /** Answers what is new in every connected chat. `byItself` is for the check that comes back again and again, and lets a messenger rest. */
  async run(signal: AbortSignal, { byItself = false }: { byItself?: boolean } = {}) {
    // The messages wait at their service, like while Solum is closed.
    if (isIncognito(this.db)) return;
    await this.db.scrubbing;
    // Also for chats that are off. A pause stays, however long ago it began.
    this.db.sqlite.prepare("DELETE FROM channel_messages WHERE received_at < ? AND state <> 'halted'").run(new Date(this.now() - KEPT_DAYS * 86_400_000).toISOString());
    this.db.sqlite.prepare("DELETE FROM channel_sent WHERE began_at < ?").run(this.now() - TOO_OLD_MS);
    // A question that nobody has looked at for so long. A no stays.
    this.db.sqlite.prepare("DELETE FROM channel_others WHERE seen_at < ? AND chat IS NOT NULL").run(new Date(this.now() - KEPT_DAYS * 86_400_000).toISOString());
    for (const id of Object.keys(this.connectors) as ChannelId[]) {
      if (signal.aborted || isIncognito(this.db)) return;
      const chats = this.connections(id).filter(({ enabled }) => enabled);
      if (!chats.length) {
        // Another process may have switched it off.
        this.hangUp(id);
        continue;
      }
      const now = this.now();
      // A clock that was set back must not make it longer.
      const rests = ({ id: chat }: Connection) => { const rest = this.resting.get(chat); return byItself && !!rest && now < rest.until && rest.until - now <= LONGEST_REST_MS; };
      if (chats.every(rests)) continue;
      // Another Solum on this workspace may be answering already.
      const release = lockJob(this.db, `channel ${id}`);
      if (!release) continue;
      try {
        // One chat of a messenger does not keep the others from their answers, except that they wait for each other.
        let reached: ChannelConnector | undefined;
        for (const chat of chats) {
          if (signal.aborted || isIncognito(this.db)) return;
          if (!rests(chat)) reached = await this.checkOne(id, chat, chats, signal) ?? reached;
        }
        if (reached && !signal.aborted && !isIncognito(this.db)) await this.lookAround(id, reached, chats, signal);
      } finally {
        release();
      }
    }
  }

  /** The connector, when the messenger has answered. */
  private async checkOne(id: ChannelId, connection: Connection, chats: Connection[], signal: AbortSignal): Promise<ChannelConnector | undefined> {
    try {
      const connector = await this.check(id, connection, chats, signal);
      this.resting.delete(connection.id);
      this.checked.set(connection.id, new Date(this.now()).toISOString());
      return connector;
    } catch (error) {
      if (signal.aborted) return undefined;
      const tries = (this.resting.get(connection.id)?.tries ?? 0) + 1;
      if (error instanceof ChannelError && error.unreached) this.resting.set(connection.id, { until: this.now() + Math.min(REST_MS * 2 ** tries, LONGEST_REST_MS), tries });
      else this.resting.delete(connection.id);
      if (!(error instanceof ChannelError)) console.error(`${id}:`, error);
      this.problems.set(connection.id, { ...this.problems.get(connection.id), error: error instanceof ChannelError ? error : told(ChannelError, "Something went wrong in Solum. Its log says more.") });
      return undefined;
    }
  }

  /** `chats` are all of the messenger that are on, this one among them. */
  private async check(id: ChannelId, connection: Connection, chats: Connection[], signal: AbortSignal): Promise<ChannelConnector | undefined> {
    // It can have been switched off or removed while another chat was answered.
    if (!this.isCurrent(id, connection)) return undefined;
    let connector: ChannelConnector;
    try {
      connector = this.listener(id, connection, chats);
    } catch (error) {
      // Another process has just replaced or removed this connection.
      if (!this.isCurrent(id, connection)) return undefined;
      // Nothing listens without its password. The other chats have the same one, each under its own name.
      if (!chats.some((other) => this.hasPassword(other))) this.hangUp(id);
      throw error;
    }
    if (this.isHalted(connection)) throw tooMany();
    const since = Math.max(connection.since, this.now() - TOO_OLD_MS);
    const { messages, cursor } = await connector.receive(connection.chat.id, connection.cursor, since, signal,
      // A chat that is paused goes on at its newest message, so it holds nobody up.
      chats.filter((other) => other !== connection && !this.isHalted(other)).map((other) => other.cursor));
    let failed: ChannelError | undefined;
    for (const message of messages) {
      if (!this.isCurrent(id, connection) || isIncognito(this.db)) return undefined;
      const text = calledText(message.text, connection.names);
      if (text === undefined || (!text && !message.attachments?.length) || message.sentAt <= since) continue;
      if (!connection.chat.people.some((address) => normal(address) === normal(message.sender))) continue;
      if (connector.echoes && this.isOwn(id, connection, message)) continue;
      try {
        await this.reply(id, connection, connector, { ...message, text }, signal);
      } catch (error) {
        // Nothing was sent yet, so the next check tries again.
        if (!(error instanceof ChannelError) || signal.aborted || this.state(id, message) === "received") throw error;
        failed = error;
      }
    }
    // Whatever was not answered comes again after the session, so the place stays where it is.
    if (isIncognito(this.db)) return undefined;
    this.db.sqlite.prepare("UPDATE channel_connections SET cursor = ? WHERE channel = ? AND consent = ?").run(cursor, id, connection.consent);
    if (failed) {
      this.problems.set(connection.id, { error: failed, reply: failed });
      throw failed;
    }
    // The messenger has answered. A reply that failed stays on show until the next one works.
    const reply = this.problems.get(connection.id)?.reply;
    if (reply && !messages.length && this.lastReplyFailed(connection)) this.problems.set(connection.id, { error: reply, reply }); else this.problems.delete(connection.id);
    return connector;
  }

  /** Until the user switches the chat off and on, or connects it again. */
  private isHalted({ id }: Connection) {
    return !!this.db.sqlite.prepare("SELECT 1 FROM channel_messages WHERE connection = ? AND state = 'halted'").get(id);
  }

  private goOn({ id }: Connection) {
    this.db.sqlite.prepare("UPDATE channel_messages SET state = 'failed' WHERE connection = ? AND state = 'halted'").run(id);
  }

  /**
   * An answer of Solum that has come back. It is known by its text and its time, because nothing else connects the two, so this is
   * not certain: one that comes later, changed or twice is taken for a message. MOST_ANSWERS ends what that could begin.
   */
  private isOwn(id: ChannelId, connection: Connection, message: ChannelMessage) {
    const { id: messageId, text, sentAt } = message, known = this.state(id, message);
    if (known) return known === "own";
    const sent = this.db.sqlite.prepare("SELECT id FROM channel_sent WHERE connection = ? AND digest = ? AND began_at - 1000 <= ? AND coalesce(ended_at, ?) + ? >= ? ORDER BY id LIMIT 1")
      .get(connection.id, digest(connection, text), sentAt, this.now(), ECHO_MS, sentAt);
    if (!sent) return false;
    // Together, so that reading the same page again does not make it a message.
    this.db.transaction(() => {
      this.db.sqlite.prepare("DELETE FROM channel_sent WHERE id = ?").run(sent.id!);
      this.db.sqlite.prepare("INSERT INTO channel_messages (channel, message_id, received_at, state, connection) VALUES (?, ?, ?, 'own', ?)").run(id, messageId, new Date(this.now()).toISOString(), connection.id);
    });
    return true;
  }

  private state(id: ChannelId, message: ChannelMessage) {
    return this.db.sqlite.prepare("SELECT state FROM channel_messages WHERE channel = ? AND message_id = ?").get(id, message.id)?.state;
  }

  private lastReplyFailed({ id }: Connection) {
    const last = this.db.sqlite.prepare("SELECT state FROM channel_messages WHERE connection = ? AND state NOT IN ('own', 'noted') ORDER BY rowid DESC LIMIT 1").get(id);
    return !!last && last.state !== "answered";
  }

  /** Whether the chat was told not long before that Solum reads only text. */
  private saidLately({ id }: Connection, arrived: number) {
    return !!this.db.sqlite.prepare("SELECT 1 FROM channel_messages WHERE connection = ? AND state = 'noted' AND received_at >= ? LIMIT 1").get(id, new Date(arrived - BURST_MS).toISOString());
  }

  /** The user can switch the chat off and on, or connect another one, while a model is still answering. */
  private isCurrent(id: ChannelId, { consent }: Connection) {
    return this.connections(id).some((now) => now.consent === consent && now.enabled);
  }

  private async requireSamePeople({ chat }: Connection, connector: ChannelConnector, mark: (state: "failed") => unknown, signal: AbortSignal) {
    if (!sameChat(await connector.people(chat.id, signal), chat.people)) {
      mark("failed");
      throw told(ChannelError, "The people in this chat have changed, so Solum answers nothing there. Connect the chat again if that is right.", undefined, true);
    }
  }

  private async reply(id: ChannelId, connection: Connection, connector: ChannelConnector, message: ChannelMessage, signal: AbortSignal) {
    const { chat } = connection;
    // What waited while Solum was closed came in when it was written, not all at once now.
    const arrived = Math.min(message.sentAt, this.now());
    const mark = (state: "sending" | "answered" | "failed" | "unsure" | "halted" | "noted") =>
      this.db.sqlite.prepare("UPDATE channel_messages SET state = ? WHERE channel = ? AND message_id = ?").run(state, id, message.id);
    this.db.sqlite.prepare("INSERT OR IGNORE INTO channel_messages (channel, message_id, received_at, state, connection) VALUES (?, ?, ?, 'received', ?)")
      .run(id, message.id, new Date(arrived).toISOString(), connection.id);
    const state = this.state(id, message);
    // Solum stopped while it was sending. The answer may have arrived, so it is not sent again.
    if (state === "sending") mark("unsure");
    if (state !== "received") return;
    // Only something attached, and nothing that has to be answered by a model. `noted` is for the sentence about it and for all that needs none.
    if (!message.text && this.saidLately(connection, arrived)) {
      mark("noted");
      return;
    }
    const { count } = this.db.sqlite.prepare("SELECT count(*) AS count FROM channel_messages WHERE connection = ? AND state NOT IN ('received', 'own', 'noted') AND received_at >= ?")
      .get(connection.id, new Date(Math.max(connection.since, arrived - ANSWERS_MS)).toISOString()) as { count: number };
    if (count >= MOST_ANSWERS) {
      mark("halted");
      throw tooMany();
    }

    await this.requireSamePeople(connection, connector, mark, signal);
    if (!this.isCurrent(id, connection)) return;
    const { reply, problem } = await this.answer({ text: message.text, ...(message.attachments && { attachments: message.attachments }), provenance: "message" }, signal).catch((error: unknown) => {
      signal.throwIfAborted();
      // Asking again at every check could cost money each time.
      mark("failed");
      console.error(`${id}:`, error);
      throw told(ChannelError, "Solum could not make an answer. Its log says more.");
    });
    signal.throwIfAborted();
    // The answer can hold the user's notes, so who reads it is checked right before it goes out.
    await this.requireSamePeople(connection, connector, mark, signal);
    if (!this.isCurrent(id, connection) || isIncognito(this.db)) return;
    const actor = `channel:${id}`;
    // The message itself allows nothing. What allows the answer is the user's choice of this one chat.
    assertExecutionAllowed({
      action: "send_message", target: chat.id, actor, summary: "Answer in the connected chat",
      provenance: "approved_plan", approvalId: connection.consent, approvedAction: "send_message", approvedTarget: this.connections(id).find(({ consent }) => consent === connection.consent)!.chat.id,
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
        const wanted = this.isCurrent(id, connection);
        if (!same || !wanted) {
          mark("unsure");
          this.sent.end(entry, "stopped");
          if (wanted) throw partly();
          return;
        }
      }
      const sent = connector.echoes ? this.db.sqlite.prepare("INSERT INTO channel_sent (channel, digest, began_at, connection) VALUES (?, ?, ?, ?)").run(id, digest(connection, part), this.now(), connection.id).lastInsertRowid : null;
      const ended = () => this.db.sqlite.prepare("UPDATE channel_sent SET ended_at = ? WHERE id = ?").run(this.now(), sent);
      try {
        await connector.send(chat.id, part, signal, message.thread);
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
            else this.db.sqlite.prepare("UPDATE channel_messages SET state = 'received' WHERE channel = ? AND message_id = ?").run(id, message.id);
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
          if (this.isCurrent(id, connection)) continue;
          mark("failed");
          this.sent.end(entry, "unsent");
          return;
        }
        mark(refused && !index ? "failed" : "unsure");
        this.sent.end(entry, refused && !index ? "unsent" : "error");
        if (index) throw partly();
        throw refused ? told(ChannelError, "An answer was not sent. {reason}", { reason: reasonOf(error) })
          : told(ChannelError, "Solum cannot tell whether its last answer arrived, so it did not send it again.");
      }
    }
    this.sent.end(entry, "ok");
    mark(problem ? "failed" : message.text ? "answered" : "noted");
    if (problem) throw told(ChannelError, problem.key, problem.params);
  }
}

export function startChannels(runtime: ChannelRuntime, { intervalMs = 5_000, mayRun=()=>true }: { intervalMs?: number; mayRun?:()=>boolean } = {}): () => Promise<void> {
  const stop = new AbortController();
  let current: Promise<unknown> | undefined;
  const check = () => {
    if(!mayRun())return;
    current ??= runtime.run(stop.signal, { byItself: true }).catch(console.error).finally(() => { current = undefined; });
  };
  const timer = setInterval(check, intervalMs);
  timer.unref();
  runtime.removeUnusedPasswords();
  check();
  return async () => {
    clearInterval(timer);
    stop.abort();
    runtime.close();
    await current;
  };
}
