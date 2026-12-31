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
import type { ChannelAdapterInfo, ConnectedChat } from "../types.js";
import { BlueBubbles } from "./blueBubbles.js";
import { attachmentLine, type ChannelAttachment } from "./channelAttachments.js";
import { channelWords, PAUSED_SENTENCES } from "./channelWords.js";
import { ChannelTalk, ChatTurns, PROGRAM_TURNS, type EarlierTurn } from "./channelTalk.js";
import { ChannelError, getDefaultChannelAdapters, type ChannelChat, type ChannelConnector, type ChannelMessage, type ChannelOther } from "./channels.js";
import { Slack } from "./slack.js";
import { Telegram } from "./telegram.js";
import { plainMarkdown } from "../markdown.js";
import { reasonOf, textOf, told, type SolumText } from "../texts.js";
import { Outages } from "../connectors/outages.js";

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
  /**
   * `records` once the user has said that answers there may come from tasks, events and notes. A chat from before that has none.
   * `joined` once they have said that they are the one person in this chat and in all others with it.
   */
  chat: ChannelChat & { records?: boolean; joined?: true };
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

export interface AskedInChat {
  /**
   * All lines of the turn. It is what someone wrote in a chat, so it is untrusted: it may be answered, and nothing else may come of it.
   * Empty when only `attachments` came. Then the reply is one fixed sentence, and no model is asked.
   */
  text: string;
  /** The same lines, without those that have no text, each with when it was written, in milliseconds. */
  lines: { text: string; sentAt: number }[];
  /** What came with any of them and is not text. Nobody here can look into it. */
  attachments?: ChannelAttachment[];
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
/** Pictures that come one after the other get one sentence. It is said again once nothing came alone for this long. */
const BURST_MS = 10 * 60_000;
/** How many chats the user is asked about at once in a messenger, because anybody can write there, and how many times a no is remembered. */
const MOST_OTHERS = 5, MOST_NOES = 200;
/** How often is looked who else has written, where that is a request of its own. */
const LOOK_MS = 60_000;
/** For how long a code counts that somebody has sent to a messenger which hands it over only once. */
const CODE_MS = 15 * 60_000, MOST_CODES = 20;
/** How long the answer of a job waits for a messenger that cannot be reached. The network needs a moment after the computer has woken up. */
const JOB_WAITS_MS = [2_000, 5_000, 10_000, 20_000, 40_000, 60_000];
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
/** Of a chat, so that a no to it can be remembered without its address. */
const chatDigest = (channel: string, chatId: string) => createHash("sha256").update(`${channel}\n${chatId}`).digest("hex");
const consentsOf = (chats: Connection[]) => chats.map(({ consent }) => consent).join();
const normal = (address: string) => address.trim().toLowerCase();
const sameChat = (a: string[], b: string[]) => a.length === b.length && a.every((address) => b.some((other) => normal(other) === normal(address)));

export class ChannelRuntime {
  private readonly credentials: Credentials;
  /** By connection, like all that is about one chat. `reply` is why the last reply failed. It stays through an outage that hides it. */
  private readonly problems = new Map<string, { error: Error; reply?: Error }>();
  private readonly checked = new Map<string, string>();
  private readonly sent: SentLog;
  private readonly outages: Outages;
  /** Connectors that go on between checks, one for all chats of a messenger. Each one belongs to the consents of exactly these. */
  private readonly live = new Map<ChannelId, { consents: string; connector: ChannelConnector }>();
  /** Chats whose messenger could not be reached. They are asked less and less often, until one answers or something says that it is worth a try. */
  private readonly resting = new Map<string, { until: number; tries: number }>();
  /** What Solum remembers of each chat, by connection. It is only here, and gone when Solum stops. */
  private readonly talks = new Map<string, ChannelTalk>();
  /** The last turns of the chats that the user has put together, for as long as the consents of all of them last. Only here too. */
  private shared?: { consents: string; turns: ChatTurns };
  private readonly busy = new Set<ChannelId>();
  /** When somebody last looked who else has written, and codes that came from there. Neither is stored. */
  private readonly looked = new Map<ChannelId, number>();
  private codes: { channel: ChannelId; chat: ChannelChat; code: string; at: number }[] = [];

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

  /** Whether any chat of the messenger is connected, or this one. */
  isConnected(id: ChannelId, connection?: string) { return this.connections(id).some((one) => connection === undefined || one.id === connection); }

  /** In the order in which the user connected them. */
  private connections(id: ChannelId): Connection[] {
    return this.db.sqlite.prepare("SELECT * FROM channel_connections WHERE channel = ? ORDER BY rowid").all(id).map((row) => ({
      id: row.id as string, consent: row.consent as string, enabled: row.enabled === 1, since: row.since as number, cursor: row.cursor as string, url: row.url as string,
      chat: JSON.parse(row.chat as string) as Connection["chat"], names: JSON.parse(row.names as string) as string[],
    }));
  }

  private async login(id: ChannelId, { like, ...login }: ChannelLogin): Promise<ChannelLogin> {
    if (like === undefined) return login;
    const from = this.connections(id).find((one) => one.id === like), password = from && await this.credentials.get(from.id);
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
        id: connection.id, name: connection.chat.name, people: connection.chat.people, names: connection.names, records: !!connection.chat.records, enabled: connection.enabled,
        ...(connection.chat.joined && { joined: true as const }),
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
      ...(first && { chat: { name: first.name, people: first.people, names: first.names, records: first.records }, chats }),
      ...(others.length && { others }),
      ...(shown?.problem && { problem: shown.problem }),
      ...(shown?.problemText && { problemText: shown.problemText }),
      ...(shown?.checkedAt && { checkedAt: shown.checkedAt }),
    };
  }

  async chats(id: ChannelId, login: ChannelLogin) {
    const connector = this.open(id, await this.login(id, login)), more = login.like !== undefined;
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

  /** `people` are the ones that the user saw and said may ask Solum, and `records` whether answers there may come from their records. */
  async connect(id: ChannelId, login: ChannelLogin, chatId: string, people: string[], names: string[] = [], records = false) {
    const full = await this.login(id, login), connector = this.open(id, full);
    await this.alone(id, connector, () => this.store(id, connector, login, full.password, chatId, people, names, records), login.like !== undefined);
  }

  /**
   * Of one chat, or of all of the messenger, and of all that are put together with it, because they have one switch. A new consent, so
   * an answer that is being made under the old one is dropped and made again, and what was said before is forgotten. `named` are the
   * chats that the user saw when they switched it on. A chat that they put together with others is not switched on without them.
   */
  setRecords(id: ChannelId, records: boolean, only?: string, named: readonly string[] = []) {
    this.db.transaction(() => {
      const chosen = this.connections(id).filter((one) => only === undefined || one.id === only), joined = chosen.some(({ chat }) => chat.joined) ? this.together() : [];
      if (records && joined.some((one) => !one.chat.records && !named.includes(one.id))) {
        throw told(ChannelError, "This chat is put together with others, and this is about all of them. Look at them again before you switch it on.", undefined, true);
      }
      for (const one of new Map([...chosen, ...joined].map((one) => [one.id, one])).values()) if (!!one.chat.records !== records) this.renew({ ...one, chat: { ...one.chat, records } });
    });
    this.forgetShared();
  }

  /** Writes what the user has decided about a chat, with a new consent. */
  private renew({ id, chat }: Pick<Connection, "id" | "chat">) {
    this.db.sqlite.prepare("UPDATE channel_connections SET chat = ?, consent = ? WHERE id = ?").run(JSON.stringify(chat), randomUUID(), id);
  }

  /** The chats of all messengers that the user has put together as their own. */
  private together(): Connection[] {
    return (Object.keys(this.connectors) as ChannelId[]).flatMap((id) => this.connections(id)).filter(({ chat }) => chat.joined);
  }

  /**
   * The user says that they are the one person in all of these chats, also of different messengers. From here on they share the last
   * turns and the switch for the records, which is on only when the user has said so for all of them. `ids` names every chat that was
   * shown, also those that were together before. Nothing of what was said before goes along.
   */
  join(ids: readonly string[], records: boolean) {
    this.db.transaction(() => {
      const all = (Object.keys(this.connectors) as ChannelId[]).flatMap((id) => this.connections(id)), chosen = all.filter(({ id }) => ids.includes(id));
      if (chosen.length < 2 || chosen.length !== new Set(ids).size || this.together().some(({ id }) => !ids.includes(id))) {
        throw told(ChannelError, "The connected chats have changed. Look at them again before you put them together.", undefined, true);
      }
      // With two addresses in it, nobody but the user knows whether that is one person, and somebody else would read what was said elsewhere.
      if (chosen.some(({ chat }) => chat.people.length !== 1)) throw told(ChannelError, "Only chats with one address in them can be put together.", undefined, true);
      for (const one of chosen) this.renew({ ...one, chat: { ...one.chat, records, joined: true } });
    });
    this.forgetShared();
    for (const id of ids) this.forget(id);
  }

  /** Takes a chat out of those that are together. The others stay together while there are two of them, and all of them forget what was shared. */
  part(connection: string): boolean {
    const before = this.db.transaction(() => {
      const all = this.together();
      if (!all.some(({ id }) => id === connection)) return [];
      this.leave(connection);
      return all;
    });
    for (const { id } of before) this.forget(id);
    return !!before.length;
  }

  /** Inside of a transaction: the sharing with this chat is over. An answer that another one is making may hold what was said here, so it is made again. */
  private leave(connection: string) {
    const all = this.together();
    if (!all.some(({ id }) => id === connection)) return;
    const rest = all.filter(({ id }) => id !== connection);
    for (const one of all) {
      const { joined, ...chat } = one.chat;
      this.renew({ ...one, chat: one.id !== connection && rest.length > 1 ? { ...chat, ...(joined && { joined }) } : chat });
    }
  }

  private async store(id: ChannelId, connector: ChannelConnector, login: ChannelLogin, password: string, chatId: string, people: string[], names: string[], records: boolean) {
    const chat = (await this.found(id, connector, login)).find((item) => item.id === chatId);
    if (!chat || !sameChat(chat.people, people)) {
      throw told(ChannelError, "The people in this chat have changed. Look at it again before you connect it.", undefined, true);
    }
    const cursor = await connector.start(chatId, this.connections(id).some((one) => one.enabled && one.chat.id !== chatId));
    const connection = randomUUID();
    // The password is there before anyone can see the connection, and the old one stays until the new connection is in place.
    await this.credentials.add(connection, password);
    let old: Connection | undefined;
    try {
      old = this.db.transaction(() => {
        // The same chat again takes the place of the connection before. What was answered in it stays known.
        const before = this.connections(id).find((one) => one.chat.id === chatId);
        if (before) {
          // It is another yes, which says nothing about other chats.
          this.leave(before.id);
          this.goOn(before);
          this.db.sqlite.prepare("DELETE FROM channel_sent WHERE connection = ?").run(before.id);
          this.db.sqlite.prepare("UPDATE channel_messages SET connection = ? WHERE connection = ?").run(connection, before.id);
          this.db.sqlite.prepare("DELETE FROM channel_connections WHERE channel = ? AND id = ?").run(id, before.id);
        }
        this.db.sqlite.prepare("DELETE FROM channel_others WHERE channel = ? AND digest = ?").run(id, chatDigest(id, chatId));
        this.db.sqlite.prepare(`INSERT INTO channel_connections (channel, id, consent, enabled, since, cursor, url, chat, names)
          VALUES (?, ?, ?, 1, ?, ?, ?, ?, ?)`)
          .run(id, connection, randomUUID(), this.now(), cursor, connector.url, JSON.stringify({ ...chat, records }), JSON.stringify(names));
        return before;
      });
    } catch (error) {
      await this.credentials.forget(connection);
      throw error;
    }
    this.codes = this.codes.filter((item) => item.channel !== id || item.chat.id !== chatId);
    if (old) await this.letGo(old);
  }

  /** What was known here of a connection that is gone. */
  private async letGo({ id }: Connection) {
    this.forget(id);
    this.problems.delete(id);
    this.checked.delete(id);
    this.resting.delete(id);
    await this.credentials.forget(id);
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

  /** Whether the store has a password for this connection, without reading it: the index beside the keychain says. */
  private hasPassword({ id }: Connection) {
    return this.credentials.saved(id);
  }

  /**
   * The connector of a check. One that listens goes on for as long as the consents do, and only while its password is there. One that
   * gets each message only once is for all `chats` of the messenger that are on, which came over one login, see `alone`.
   */
  private async listener(id: ChannelId, connection: Connection, chats: Connection[], signal: AbortSignal): Promise<ChannelConnector> {
    const connector = await this.connector(id, connection, signal), live = this.live.get(id), consents = chats.map(({ consent }) => consent).join();
    signal.throwIfAborted();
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
  async disconnect(id: ChannelId, connection?: string): Promise<void> {
    const old = this.db.transaction(() => {
      const before = this.connections(id).filter((one) => connection === undefined || one.id === connection);
      for (const one of before) {
        this.leave(one.id);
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
    for (const one of old) await this.letGo(one);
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
    for (const one of chats) {
      this.forget(one.id);
      this.problems.delete(one.id);
      this.checked.delete(one.id);
    }
  }

  private async switchOn(id: ChannelId, connection: Connection) {
    const connector = await this.connector(id, connection);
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
    this.forgetShared();
  }

  removeUnusedPasswords(): Promise<void> {
    return this.credentials.removeUnused(this.db.sqlite.prepare("SELECT id FROM channel_connections").all().map(({ id }) => id as string));
  }

  /** Of one connection, or of all. Nothing of a chat goes into a session or comes out of one. */
  forget(connection?: string) {
    if (connection === undefined) this.talks.clear(); else this.talks.delete(connection);
    this.forgetShared(connection === undefined);
  }

  /** What was shared lasts only as long as every one of its consents, so a chat that is switched off, changed or gone ends it for all. */
  private forgetShared(all = false) {
    if (all || this.shared && this.shared.consents !== consentsOf(this.together())) this.shared = undefined;
  }

  private talk({ id, consent }: Connection): ChannelTalk {
    let talk = this.talks.get(id);
    if (talk?.consent !== consent) this.talks.set(id, talk = new ChannelTalk(consent, PAUSED_SENTENCES));
    const together = this.together();
    // By the consent, so that a check which began under an older one shares nothing. An older Solum on this database knows only the switch of one chat.
    if (together.length > 1 && together.some((one) => one.consent === consent) && together.every(({ chat }) => !!chat.records === !!together[0]!.chat.records)) {
      this.forgetShared();
      talk.turns = (this.shared ??= { consents: consentsOf(together), turns: new ChatTurns() }).turns;
    }
    return talk;
  }

  /** Only while nothing has changed since `turns` was looked at: a session, the chat, or one that it shares them with. */
  private remember(connection: Connection, talk: ChannelTalk, turns: ChatTurns, turn: EarlierTurn) {
    if (this.talks.get(connection.id) === talk && this.talk(connection) === talk && talk.turns === turns) turns.add(turn);
  }

  /** The connection may be back. */
  hint() { this.resting.clear(); }

  /**
   * Answers what is new in every connected chat, each messenger for itself, so that a slow one holds up no other. `byItself` is for
   * the check that comes back again and again: it lets a chat rest, and waits until nothing more is being written.
   */
  async run(signal: AbortSignal, { byItself = false }: { byItself?: boolean } = {}) {
    // The messages wait at their service, like while Solum is closed.
    if (isIncognito(this.db)) return this.forget();
    await this.db.scrubbing;
    const old = new Date(this.now() - KEPT_DAYS * 86_400_000).toISOString();
    // Also for chats that are off. A pause stays, however long ago it began, and so does what it has held back.
    this.db.sqlite.prepare("DELETE FROM channel_messages WHERE received_at < ? AND state NOT IN ('halted', 'held')").run(old);
    this.db.sqlite.prepare("DELETE FROM channel_sent WHERE began_at < ?").run(this.now() - TOO_OLD_MS);
    // A question that nobody has looked at for so long. A no stays.
    this.db.sqlite.prepare("DELETE FROM channel_others WHERE seen_at < ? AND chat IS NOT NULL").run(old);
    await Promise.all((Object.keys(this.connectors) as ChannelId[]).map((id) => this.visit(id, signal, byItself)));
  }

  /** One chat of the messenger after the other, because they share its lock, and maybe one login and one page of messages. */
  private async visit(id: ChannelId, signal: AbortSignal, byItself: boolean) {
    if (signal.aborted || isIncognito(this.db)) return;
    const chats = this.connections(id).filter(({ enabled }) => enabled);
    if (!chats.length) {
      // Another process may have switched it off.
      this.hangUp(id);
      return;
    }
    // The check before may still wait for a model.
    if (this.busy.has(id)) return;
    const rests = ({ id: chat }: Connection) => {
      const rest = this.resting.get(chat), now = this.now();
      // A clock that was set back must not make it longer.
      return byItself && !!rest && now < rest.until && rest.until - now <= LONGEST_REST_MS;
    };
    if (chats.every(rests)) return;
    // Another Solum on this workspace may be answering already.
    const release = lockJob(this.db, `channel ${id}`);
    if (!release) return;
    this.busy.add(id);
    try {
      // One chat does not keep the others from their answers, except that they wait for each other.
      let read: ChannelConnector | undefined;
      for (const chat of chats) {
        if (signal.aborted || isIncognito(this.db)) return;
        if (!rests(chat)) await this.checkOne(id, chat, chats, signal, byItself, (connector) => { read = connector; });
      }
      if (read && !signal.aborted && !isIncognito(this.db)) await this.lookAround(id, read, chats, signal);
    } finally {
      this.busy.delete(id);
      release();
    }
  }

  /** `read` gets the connector once the messenger has answered, also when the chat is paused or its answer failed. */
  private async checkOne(id: ChannelId, connection: Connection, chats: Connection[], signal: AbortSignal, patient: boolean, read: (connector: ChannelConnector) => void) {
    try {
      await this.check(id, connection, chats, signal, patient, read);
      this.resting.delete(connection.id);
      this.checked.set(connection.id, new Date(this.now()).toISOString());
    } catch (error) {
      if (signal.aborted) return;
      const tries = (this.resting.get(connection.id)?.tries ?? 0) + 1;
      if (error instanceof ChannelError && error.unreached) this.resting.set(connection.id, { until: this.now() + Math.min(REST_MS * 2 ** tries, LONGEST_REST_MS), tries });
      else this.resting.delete(connection.id);
      if (!(error instanceof ChannelError)) console.error(`${id}:`, error);
      this.problems.set(connection.id, { ...this.problems.get(connection.id), error: error instanceof ChannelError ? error : told(ChannelError, "Something went wrong in Solum. Its log says more.") });
    }
  }

  /** `chats` are all of the messenger that are on, this one among them. */
  private async check(id: ChannelId, connection: Connection, chats: Connection[], signal: AbortSignal, patient: boolean, read: (connector: ChannelConnector) => void) {
    // It can have been switched off or removed while another chat was answered.
    if (!this.isCurrent(id, connection)) return;
    let connector: ChannelConnector;
    try {
      connector = await this.listener(id, connection, chats, signal);
    } catch (error) {
      // Another process has just replaced or removed this connection.
      if (!this.isCurrent(id, connection)) return;
      // Nothing listens without its password. The other chats have the same one, each under its own name.
      if (!chats.some((other) => this.hasPassword(other))) this.hangUp(id);
      // A keychain that does not answer says nothing about the messenger, and has a notice of its own.
      if (!(error as Partial<ChannelError>).unreached) this.outages.stopped(id, connection.id, "sign_in");
      throw error;
    }
    // The keychain can have taken its time. Switched off meanwhile, a connection that stays open must not begin.
    if (!this.isCurrent(id, connection)) return this.hangUpUnused(id);
    const since = Math.max(connection.since, this.now() - TOO_OLD_MS), known = new Set<string>();
    let cursor: string | undefined, waiting: ChannelMessage[] = [];
    const over = () => !this.isCurrent(id, connection) || isIncognito(this.db);
    // Also of one that is paused, because it goes on being read. They are from before the first of these chats was looked at, so
    // however often one of them is asked again, it begins at the same place, and nothing is passed over that another still waits for.
    const along = chats.filter((other) => other !== connection).map((other) => other.cursor);
    // From the saved place each time, which moves only once all of it is dealt with. Says whether there was something new.
    const look = async () => {
      const page = await this.outages.watch(id, connection.id, signal, () => connector.receive(connection.chat.id, connection.cursor, since, signal, along));
      if (over()) return false;
      const open = this.fresh(id, connection, connector, page.messages, since), fresh = open.filter((message) => !known.has(message.id));
      // An album is one message, and more of its pictures can have come since.
      waiting = waiting.map((message) => open.find((same) => same.id === message.id) ?? message);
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
    const talk = this.talk(connection), halted = this.haltedAt(connection);
    let failed: ChannelError | undefined;
    if (halted !== undefined && waiting.length && talk.ownPace([...talk.held, ...waiting], halted, this.now())) {
      this.goOn(connection, waiting[0]!.sentAt);
      talk.freed(this.now());
    }
    while (waiting.length && this.haltedAt(connection) === undefined) {
      const [{ thread, sender }] = waiting as [ChannelMessage], same = (message: ChannelMessage) => message.thread === thread && normal(message.sender) === normal(sender);
      // Whatever one person writes in one thread is one turn, and what comes in meanwhile joins it. In a group, everybody gets an answer of their own.
      const turn: ChannelMessage[] = [];
      const take = () => {
        let room = MOST_TURN_CHARS - turn.reduce((sum, { text }) => sum + text.length, 0), took = 0;
        waiting = waiting.filter((message) => {
          if (!same(message) || turn.length >= MOST_LINES || turn.length && message.text.length > room) return true;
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
            if (!await look() || !waiting.some(same)) return false;
            await settle();
          } catch (error) {
            signal.throwIfAborted();
            // The answer is there already, so a look that fails costs nothing.
            if (!(error instanceof ChannelError)) throw error;
          }
          return take();
        };
        if (await this.reply(id, connection, connector, talk, turn, more, waiting.filter(({ thread: other }) => other === thread), patient, signal) === "watching") return;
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
    // From here on nobody gets this page again, so what else is in it is looked at now, whatever becomes of this chat.
    read(connector);
    if (this.haltedAt(connection) !== undefined) throw paused();
    if (failed) {
      this.problems.set(connection.id, { error: failed, reply: failed });
      throw failed;
    }
    // The messenger has answered. A reply that failed stays on show until the next one works.
    const reply = this.problems.get(connection.id)?.reply;
    if (reply && !known.size && this.lastReplyFailed(connection)) this.problems.set(connection.id, { error: reply, reply }); else this.problems.delete(connection.id);
  }

  /** What is for Solum and was not dealt with yet. */
  private fresh(id: ChannelId, connection: Connection, connector: ChannelConnector, messages: ChannelMessage[], since: number): ChannelMessage[] {
    return messages.flatMap((message) => {
      const text = calledText(message.text, connection.names);
      if (text === undefined || (!text && !message.attachments?.length) || message.sentAt <= since) return [];
      if (!connection.chat.people.some((address) => normal(address) === normal(message.sender))) return [];
      if (connector.echoes && this.isOwn(id, connection, message)) return [];
      // What waited while Solum was closed came in when it was written, not all at once now.
      this.db.sqlite.prepare("INSERT OR IGNORE INTO channel_messages (channel, message_id, received_at, state, connection) VALUES (?, ?, ?, 'received', ?)")
        .run(id, message.id, new Date(Math.min(message.sentAt, this.now())).toISOString(), connection.id);
      const state = this.state(id, message);
      // Solum stopped while it was sending. The answer may have arrived, so it is not sent again.
      if (state === "sending") this.db.sqlite.prepare("UPDATE channel_messages SET state = 'unsure' WHERE channel = ? AND message_id = ?").run(id, message.id);
      return state === "received" ? [{ ...message, text }] : [];
    });
  }

  /** When the pause began that goes on until somebody writes at their own pace, or the user switches the chat off and on or connects it again. */
  private haltedAt({ id }: Connection): number | undefined {
    const at = this.db.sqlite.prepare("SELECT max(received_at) AS at FROM channel_messages WHERE connection = ? AND state = 'halted'").get(id)?.at;
    return at ? Date.parse(at as string) : undefined;
  }

  /** Answers count anew from `from` on. */
  private goOn({ id }: Connection, from = this.now()) {
    this.db.sqlite.prepare("UPDATE channel_messages SET state = 'over', received_at = ? WHERE connection = ? AND state = 'halted'").run(new Date(Math.min(from, this.now())).toISOString(), id);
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
    const last = this.db.sqlite.prepare("SELECT state FROM channel_messages WHERE connection = ? AND state IN ('answered', 'failed', 'unsure', 'sending') ORDER BY rowid DESC LIMIT 1").get(id);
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

  /**
   * One answer to all of `turn`. `more` adds what was written since and says whether there was something. `others` are what
   * other people of a group wait with in the same thread. Watching means that nothing was done, because it is not clear yet whether a person writes there.
   */
  private async reply(id: ChannelId, connection: Connection, connector: ChannelConnector, talk: ChannelTalk, turn: ChannelMessage[], more: () => Promise<boolean>, others: ChannelMessage[], patient: boolean, signal: AbortSignal): Promise<"watching" | void> {
    const { sqlite } = this.db, set = sqlite.prepare("UPDATE channel_messages SET state = ? WHERE channel = ? AND message_id = ?");
    // The last one stands for the turn, so that it counts once.
    const mark = (state: "sending" | "answered" | "failed" | "unsure" | "noted") => this.db.transaction(() => {
      for (const { id: message } of turn.slice(0, -1)) set.run("joined", id, message);
      set.run(state, id, turn.at(-1)!.id);
      sqlite.prepare("UPDATE channel_messages SET state = 'joined' WHERE connection = ? AND state = 'held'").run(connection.id);
      talk.held = [];
    });
    const newest = () => Math.max(...turn.map(({ sentAt }) => sentAt)), arrived = Math.min(newest(), this.now());
    const heldBack = () => sqlite.prepare("SELECT message_id AS id FROM channel_messages WHERE connection = ? AND state = 'held'").all(connection.id).map((row) => row.id as string);
    // Of what was held back in a pause, the texts are only in memory. This is how many of them are gone.
    const lost = (ids: string[], held: ChannelMessage[]) => ids.filter((one) => !held.some((message) => message.id === one)).length;
    // Only something attached, and nothing that a model could answer. `noted` is for the sentence about it and for all that needs none.
    if (![...talk.held, ...turn].some((message) => message.text) && !lost(heldBack(), talk.held) && this.saidLately(connection, arrived)) return mark("noted");
    const signs = talk.signsWith(turn), over = sqlite.prepare("SELECT max(received_at) AS at FROM channel_messages WHERE connection = ? AND state = 'over'").get(connection.id)?.at as string | null;
    const from = [connection.since, arrived - ANSWERS_MS].map((at) => new Date(at).toISOString()).concat(over ?? []).sort().at(-1)!;
    const { count } = sqlite.prepare("SELECT count(*) AS count FROM channel_messages WHERE connection = ? AND state IN ('answered', 'failed', 'unsure', 'sending') AND received_at >= ?").get(connection.id, from) as { count: number };
    if (signs >= PROGRAM_TURNS || count >= MOST_ANSWERS) {
      // In a group, anybody who goes on while Solum says nothing shows that people write there.
      const written = [...turn, ...others];
      if (signs < PROGRAM_TURNS && talk.ownPace(written, talk.lastWords(turn), this.now())) {
        sqlite.prepare("INSERT INTO channel_messages (channel, message_id, received_at, state, connection) VALUES (?, ?, ?, 'over', ?)").run(id, `pace:${randomUUID()}`, new Date(arrived).toISOString(), connection.id);
        talk.freed(this.now());
      } else if (patient && signs < PROGRAM_TURNS && this.now() - Math.max(...written.map(({ sentAt }) => sentAt)) < WATCH_MS) return "watching";
      else return this.pause(id, connection, connector, talk, turn, signal);
    }

    let answer: Awaited<ReturnType<AnswerMessage>>, text = "", attachments: ChannelAttachment[] = [];
    const { held, turns } = talk;
    for (let made = 0; ; made++) {
      await this.requireSamePeople(connection, connector, mark, signal);
      if (!this.isCurrent(id, connection)) return;
      const all = [...held, ...turn].sort((a, b) => a.sentAt - b.sentAt), lines = all.filter((message) => message.text).map(({ text, sentAt }) => ({ text, sentAt }));
      text = lines.map((line) => line.text).join("\n");
      attachments = all.flatMap((message) => message.attachments ?? []);
      answer = await this.answer({ text, lines, ...(attachments.length && { attachments }), earlier: turns.earlier(this.now()), records: !!connection.chat.records, now: this.now(), provenance: "message" }, signal).catch((error: unknown) => {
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
    const waiting = heldBack(), reply = plainMarkdown(answer.reply), missed = lost(waiting, held);
    const back = () => this.db.transaction(() => {
      for (const message of turn) set.run("received", id, message.id);
      for (const message of waiting) set.run("held", id, message);
      talk.held = held;
    });
    const sent = await this.deliver(id, connection, connector, missed ? `${this.words(talk, text).left(missed)}\n\n${reply}` : reply, turn.at(-1)!.thread, mark, back, signal);
    if (!sent) return;
    talk.said(reply, this.now(), turn, signs);
    mark(problem ? "failed" : text ? "answered" : "noted");
    if (problem) throw told(ChannelError, problem.key, problem.params);
    // “And what is this?” comes after a picture more often than with it.
    const asked = [text, attachments.length ? attachmentLine(attachments) : ""].filter(Boolean).join("\n\n");
    this.remember(connection, talk, turns, { at: this.now(), asked, answered: reply, here: !!answer.here });
  }

  /** Something attached has no language, so the texts before it decide then. */
  private words(talk: ChannelTalk, text: string) {
    return channelWords(this.db, text || talk.turns.earlier(this.now()).map(({ asked }) => asked).join("\n"));
  }

  /** The chats that a job of the user can write to. A connection that is made anew is another one, also for the same chat. */
  jobChats(): OwnJobChat[] {
    return getDefaultChannelAdapters().flatMap(({ id, name: messenger }) => {
      return (this.isAvailable(id) ? this.connections(id) : []).map(({ id: chat, chat: { name, people }, enabled: on }) => ({ id: chat, messenger, name, people, on }));
    });
  }

  /**
   * Sends the answer of a job to the one chat that the user has picked for it. Nobody has written there, so nothing of the turns is touched.
   * `may` throws when it may not go out, and is asked again before each part. An error with `unclear` means that some of it may be there.
   */
  async post(chatId: string, text: string, { asked, here, may }: { asked: string; here: boolean; may: () => void }, signal = new AbortController().signal): Promise<void> {
    const row = this.db.sqlite.prepare("SELECT channel FROM channel_connections WHERE id = ?").get(chatId), id = row?.channel as ChannelId | undefined, connection = id && this.isAvailable(id) ? this.connections(id).find((one) => one.id === chatId) : undefined;
    if (!id || !connection) throw told(ChannelError, "The chat of this job is not connected any more. Choose another one for it.", undefined, true);
    if (!connection.enabled) throw told(ChannelError, "The chat of this job is switched off in Connections.", undefined, true);
    if (this.haltedAt(connection) !== undefined) throw paused();
    const connector = await this.connector(id, connection, signal), talk = this.talk(connection), { turns } = talk, reply = plainMarkdown(text);
    let state: "failed" | "sending" | "unsure" = "failed";
    may();
    try {
      for (const waits = [...JOB_WAITS_MS]; ;) {
        try { await this.requireSamePeople(connection, connector, () => {}, signal); break; } catch (error) {
          // Nothing has gone out yet, so it can be tried again. What the messenger has refused stays so.
          const ms = error instanceof ChannelError && !error.refused && !signal.aborted ? waits.shift() : undefined;
          if (ms === undefined) throw error;
          await this.wait(ms, signal);
          may();
          if (!this.isCurrent(id, connection)) break;
        }
      }
      may();
      if (!this.isCurrent(id, connection)) throw told(ChannelError, "The chat of this job is switched off in Connections.", undefined, true);
      const sent = await this.deliver(id, connection, connector, reply, undefined, (now) => { state = now; }, () => { state = "failed"; }, signal, may);
      if (!sent) throw told(ChannelError, "The chat of this job is switched off in Connections.");
    } catch (error) {
      throw state === "failed" ? error : Object.assign(error as Error, { unclear: true });
    }
    talk.said(reply, this.now());
    // So that an answer there can be about it.
    this.remember(connection, talk, turns, { at: this.now(), asked, answered: reply, here });
  }

  /** Says so in the chat once, whatever becomes of that, and answers nothing until somebody goes on. */
  private async pause(id: ChannelId, connection: Connection, connector: ChannelConnector, talk: ChannelTalk, turn: ChannelMessage[], signal: AbortSignal) {
    const sentence = this.words(talk, turn.map(({ text }) => text).join("\n")).paused;
    // First, so that a stop right after it does not say it twice.
    this.db.transaction(() => {
      this.db.sqlite.prepare("INSERT INTO channel_messages (channel, message_id, received_at, state, connection) VALUES (?, ?, ?, 'halted', ?)").run(id, `pause:${randomUUID()}`, new Date(this.now()).toISOString(), connection.id);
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
      provenance: "approved_plan", approvalId: connection.consent, approvedAction: "send_message", approvedTarget: this.connections(id).find(({ consent }) => consent === connection.consent)!.chat.id,
    }, (decision) => this.db.recordAudit({ ...decision, actor }));
    mark("sending");
    new PermissionStore(this.db).noteFeature("used", { id: channelPermission(id, connection.id), name: getDefaultChannelAdapters().find((known) => known.id === id)!.name }, "solum");
    const parts = connector.parts?.(reply) ?? [reply];
    const { name } = getDefaultChannelAdapters().find((adapter) => adapter.id === id)!;
    const entry = this.sent.begin({ usedFor: "channel", name, place: { at: "host", name }, allowed: [{ yes: "chat" }], parts: [{ kind: "answer", count: parts.length }], text: { answer: reply } });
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
      const sent = connector.echoes ? this.db.sqlite.prepare("INSERT INTO channel_sent (channel, digest, began_at, connection) VALUES (?, ?, ?, ?)").run(id, digest(connection, part), this.now(), connection.id).lastInsertRowid : null;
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
