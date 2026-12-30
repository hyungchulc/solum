import { createHash, randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import type { OneDb } from "../db/oneDb.js";
import { isIncognito } from "../incognito/session.js";
import { SentLog } from "../models/sentLog.js";
import { lockJob } from "../scheduler/jobLock.js";
import { assertExecutionAllowed } from "../security/provenanceGate.js";
import { PermissionStore } from "../security/permissions.js";
import { Credentials } from "../security/credentials.js";
import type { ChannelAdapterInfo } from "../types.js";
import { BlueBubbles } from "./blueBubbles.js";
import type { ChannelAttachment } from "./channelAttachments.js";
import { ChannelError, getDefaultChannelAdapters, type ChannelChat, type ChannelConnector, type ChannelMessage } from "./channels.js";
import { Slack } from "./slack.js";
import { Telegram } from "./telegram.js";
import { reasonOf, textOf, told, type SolumText } from "../texts.js";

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
  chat: ChannelChat;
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
const normal = (address: string) => address.trim().toLowerCase();
const sameChat = (a: string[], b: string[]) => a.length === b.length && a.every((address) => b.some((other) => normal(other) === normal(address)));

export class ChannelRuntime {
  private readonly credentials: Credentials;
  /** `reply` is why the last reply failed. It stays through an outage that hides it. */
  private readonly problems = new Map<ChannelId, { error: Error; reply?: Error }>();
  private readonly checked = new Map<ChannelId, string>();
  private readonly sent: SentLog;
  /** Connections that stay open between checks. Each one belongs to one consent. */
  private readonly live = new Map<ChannelId, { consent: string; connector: ChannelConnector }>();
  /** Messengers that could not be reached. They are asked less and less often, until one answers or something says that it is worth a try. */
  private readonly resting = new Map<ChannelId, { until: number; tries: number }>();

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
      ...(connection && { chat: { name: connection.chat.name, people: connection.chat.people, names: connection.names } }),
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

  /** `people` are the ones that the user saw and said may ask Solum. */
  async connect(id: ChannelId, login: ChannelLogin, chatId: string, people: string[], names: string[] = []) {
    const connector = this.open(id, login);
    await this.alone(id, connector, () => this.store(id, connector, login.password, chatId, people, names));
  }

  private async store(id: ChannelId, connector: ChannelConnector, password: string, chatId: string, people: string[], names: string[]) {
    const chat = (await connector.chats()).find((item) => item.id === chatId);
    if (!chat || !sameChat(chat.people, people)) {
      throw told(ChannelError, "The people in this chat have changed. Look at it again before you connect it.", undefined, true);
    }
    const cursor = await connector.start(chatId);
    const connection = randomUUID();
    // The password is there before anyone can see the connection, and the old one stays until the new connection is in place.
    this.credentials.add(connection, password);
    let old: Connection | null;
    try {
      old = this.db.transaction(() => {
        const before = this.connection(id);
        this.goOn(id);
        this.db.sqlite.prepare("DELETE FROM channel_sent WHERE channel = ?").run(id);
        this.db.sqlite.prepare(`INSERT OR REPLACE INTO channel_connections (channel, id, consent, enabled, since, cursor, url, chat, names)
          VALUES (?, ?, ?, 1, ?, ?, ?, ?, ?)`)
          .run(id, connection, randomUUID(), this.now(), cursor, connector.url, JSON.stringify(chat), JSON.stringify(names));
        return before;
      });
    } catch (error) {
      this.credentials.delete(connection);
      throw error;
    }
    if (old) this.credentials.delete(old.id);
    this.problems.delete(id);
    this.resting.delete(id);
  }

  /** The password that belongs to exactly this connection. */
  private connector(id: ChannelId, connection: Connection): ChannelConnector {
    const password = this.credentials.get(connection.id);
    if (password === undefined) throw told(ChannelError, "The saved password is gone. Connect this chat again.");
    return this.open(id, { url: connection.url, password });
  }

  /** The connector of a check. One that listens goes on for as long as the consent does, and only while its password is there. */
  private listener(id: ChannelId, connection: Connection): ChannelConnector {
    const connector = this.connector(id, connection), live = this.live.get(id);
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

  disconnect(id: ChannelId) {
    this.hangUp(id);
    const old = this.db.transaction(() => {
      const before = this.connection(id);
      this.db.sqlite.prepare("DELETE FROM channel_connections WHERE channel = ?").run(id);
      this.db.sqlite.prepare("DELETE FROM channel_messages WHERE channel = ?").run(id);
      this.db.sqlite.prepare("DELETE FROM channel_sent WHERE channel = ?").run(id);
      return before;
    });
    if (old) this.credentials.delete(old.id);
    this.problems.delete(id);
    this.checked.delete(id);
  }

  /**
   * A switch and its new consent are one statement, so no other process sees one without the other. Switching on first asks the
   * service for its newest message. So what arrived during the pause is left out whatever the clocks say, and a service that
   * cannot be reached stays off. Switching off counts even when it is off already, because something may be switching it on.
   */
  async setEnabled(id: ChannelId, on: boolean) {
    if (!on) {
      this.hangUp(id);
      this.db.sqlite.prepare("UPDATE channel_connections SET enabled = 0, consent = ? WHERE channel = ?").run(randomUUID(), id);
      this.problems.delete(id);
      return;
    }
    const connection = this.connection(id);
    if (!connection || connection.enabled) return;
    const connector = this.connector(id, connection);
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
    for (const id of Object.keys(this.connectors) as ChannelId[]) {
      if (signal.aborted || isIncognito(this.db)) return;
      if (!this.status(id).enabled) {
        // Another process may have switched it off.
        this.hangUp(id);
        this.resting.delete(id);
        continue;
      }
      const rest = this.resting.get(id);
      // A clock that was set back must not make it longer.
      if (byItself && rest && this.now() < rest.until && rest.until - this.now() <= LONGEST_REST_MS) continue;
      // Another Solum on this workspace may be answering already.
      const release = lockJob(this.db, `channel ${id}`);
      if (!release) continue;
      try {
        await this.check(id, signal);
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
        release();
      }
    }
  }

  private async check(id: ChannelId, signal: AbortSignal) {
    const connection = this.connection(id);
    if (!connection) return;
    let connector: ChannelConnector;
    try {
      connector = this.listener(id, connection);
    } catch (error) {
      this.hangUp(id);
      // Another process has just replaced or removed this connection.
      if (!this.isCurrent(id, connection)) return;
      throw error;
    }
    if (this.isHalted(id)) throw tooMany();
    const since = Math.max(connection.since, this.now() - TOO_OLD_MS);
    const { messages, cursor } = await connector.receive(connection.chat.id, connection.cursor, since, signal);
    let failed: ChannelError | undefined;
    for (const message of messages) {
      if (!this.isCurrent(id, connection) || isIncognito(this.db)) return;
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
    if (isIncognito(this.db)) return;
    this.db.sqlite.prepare("UPDATE channel_connections SET cursor = ? WHERE channel = ? AND consent = ?").run(cursor, id, connection.consent);
    if (failed) {
      this.problems.set(id, { error: failed, reply: failed });
      throw failed;
    }
    // The messenger has answered. A reply that failed stays on show until the next one works.
    const reply = this.problems.get(id)?.reply;
    if (reply && !messages.length && this.lastReplyFailed(id)) this.problems.set(id, { error: reply, reply }); else this.problems.delete(id);
  }

  /** Until the user switches the chat off and on, or connects it again. */
  private isHalted(id: ChannelId) {
    return !!this.db.sqlite.prepare("SELECT 1 FROM channel_messages WHERE channel = ? AND state = 'halted'").get(id);
  }

  private goOn(id: ChannelId) {
    this.db.sqlite.prepare("UPDATE channel_messages SET state = 'failed' WHERE channel = ? AND state = 'halted'").run(id);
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
    const last = this.db.sqlite.prepare("SELECT state FROM channel_messages WHERE channel = ? AND state NOT IN ('own', 'noted') ORDER BY rowid DESC LIMIT 1").get(id);
    return !!last && last.state !== "answered";
  }

  /** Whether the chat was told not long before that Solum reads only text. */
  private saidLately(id: ChannelId, arrived: number) {
    return !!this.db.sqlite.prepare("SELECT 1 FROM channel_messages WHERE channel = ? AND state = 'noted' AND received_at >= ? LIMIT 1").get(id, new Date(arrived - BURST_MS).toISOString());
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

  private async reply(id: ChannelId, connection: Connection, connector: ChannelConnector, message: ChannelMessage, signal: AbortSignal) {
    const { chat } = connection;
    // What waited while Solum was closed came in when it was written, not all at once now.
    const arrived = Math.min(message.sentAt, this.now());
    const mark = (state: "sending" | "answered" | "failed" | "unsure" | "halted" | "noted") =>
      this.db.sqlite.prepare("UPDATE channel_messages SET state = ? WHERE channel = ? AND message_id = ?").run(state, id, message.id);
    this.db.sqlite.prepare("INSERT OR IGNORE INTO channel_messages (channel, message_id, received_at, state) VALUES (?, ?, ?, 'received')")
      .run(id, message.id, new Date(arrived).toISOString());
    const state = this.state(id, message);
    // Solum stopped while it was sending. The answer may have arrived, so it is not sent again.
    if (state === "sending") mark("unsure");
    if (state !== "received") return;
    // Only something attached, and nothing that has to be answered by a model. `noted` is for the sentence about it and for all that needs none.
    if (!message.text && this.saidLately(id, arrived)) {
      mark("noted");
      return;
    }
    const { count } = this.db.sqlite.prepare("SELECT count(*) AS count FROM channel_messages WHERE channel = ? AND state NOT IN ('received', 'own', 'noted') AND received_at >= ?")
      .get(id, new Date(Math.max(connection.since, arrived - ANSWERS_MS)).toISOString()) as { count: number };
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
        const wanted = this.isCurrent(id, connection);
        if (!same || !wanted) {
          mark("unsure");
          this.sent.end(entry, "stopped");
          if (wanted) throw partly();
          return;
        }
      }
      const sent = connector.echoes ? this.db.sqlite.prepare("INSERT INTO channel_sent (channel, digest, began_at) VALUES (?, ?, ?)").run(id, digest(connection, part), this.now()).lastInsertRowid : null;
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
