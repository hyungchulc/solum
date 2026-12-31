import { randomUUID } from "node:crypto";
import { fileOf, shownName, type ChannelAttachment } from "./channelAttachments.js";
import { ChannelError, type ChannelChat, type ChannelConnector, type ChannelMessage, type ChannelOther } from "./channels.js";
import { readLimited } from "./mcpSession.js";
import { messageParts } from "./telegram.js";
import { textOf, told, type SolumText } from "../texts.js";

const READ_TIMEOUT_MS = 20_000;
const SEND_TIMEOUT_MS = 30_000;
const HELLO_TIMEOUT_MS = 10_000;
/** Slack cuts or splits what is longer. */
const MAX_TEXT = 4000;
const MAX_ANSWER_BYTES = 8_000_000;
const MAX_FRAME = 1_000_000;
const PAGE = 100;
/** How much one check reads. The next check goes on from there. */
const MAX_READS = 20;
const MAX_LISTS = 10;
/** Whoever writes to an app that the user has just made is the user. More than a few means that others use it too. */
const MAX_CHATS = 40;
const MAX_HELD = 500, MAX_KNOWN = 2000, MAX_OTHERS = 20;
/** How often the chat is read, in case the connection is dead without saying so. */
const READ_EVERY_MS = 60_000;
/** A connection that lived this long was a good one, so the next one may open at once. */
const LASTING_MS = 60_000;
const MOST_BACK_OFF_MS = 5 * 60_000;
const DEFAULT_WAIT_MS = 30_000, MOST_WAIT_MS = 60 * 60_000;
const OLD_SOCKET_MS = 10_000;

/** Where Slack is. Only a test has another place. */
export interface SlackPlace {
  api: string;
  /** Whether a connection may go there. The address comes from Slack's answer, and what the user writes comes back over it. */
  allows(url: URL): boolean;
}
const SLACK: SlackPlace = {
  api: "https://slack.com/api",
  allows: ({ protocol, hostname, port, username, password }) => protocol === "wss:" && hostname.endsWith(".slack.com") && !port && !username && !password,
};

/** The errors after which Slack takes nothing more with this token, and the one that needs another app. */
const REFUSED = new Set(["invalid_auth", "not_authed", "account_inactive", "token_revoked", "token_expired", "not_allowed_token_type"]);
const LACKING = new Set(["missing_scope", "no_permission"]);
/** Slack says of these that a part may have been done all the same. */
const UNSURE = new Set(["internal_error", "fatal_error", "service_unavailable"]);

interface Message { type?: string; subtype?: string; user?: string; text?: string; ts?: string; thread_ts?: string; latest_reply?: string; bot_id?: string; hidden?: boolean; files?: unknown; attachments?: unknown }
interface File { mimetype?: unknown; name?: unknown; mode?: unknown; subtype?: unknown }
/** Another message that the person has sent on. The preview of an address stands in the same list, without `is_share`. */
interface Shared { is_share?: unknown; text?: unknown; author_name?: unknown; files?: unknown }
interface Payload { team_id?: string; api_app_id?: string; authorizations?: unknown; is_ext_shared_channel?: boolean; event?: Message & { channel?: string; channel_type?: string } }
interface Conversation { id?: string; user?: string; is_im?: boolean; is_user_deleted?: boolean; is_ext_shared?: boolean }

/** The time of a message, which is also its ID in its chat. As text, a later one is greater. */
const isTime = (ts: unknown): ts is string => typeof ts === "string" && /^\d{10}\.\d{6}$/.test(ts);
const later = (a: string, b: string) => a > b ? a : b;
const unclear = () => told(ChannelError, "Slack answered in a way that Solum does not understand.", undefined, true);
/** Every row of a page, oldest first. One without a time could be anywhere, so the page cannot be told to be whole. */
const pageOf = ({ messages }: Record<string, unknown>) => {
  const rows = list<Message>(messages).filter(({ ts }) => isTime(ts)) as (Message & { ts: string })[];
  if (!Array.isArray(messages) || rows.length !== messages.length) throw unclear();
  return rows.sort((a, b) => a.ts < b.ts ? -1 : 1);
};
const cursorOf = (answer: Record<string, unknown>) => {
  const { next_cursor: next } = (answer.response_metadata ?? {}) as { next_cursor?: unknown };
  return typeof next === "string" && next ? next : undefined;
};
const list = <T>(value: unknown): T[] => Array.isArray(value) ? value.filter((item) => item && typeof item === "object") as T[] : [];

/** Where the next page begins. Undefined when Slack says that there is none, and an error when it says there is one and not a new place. */
function onward<T extends object>(answer: Record<string, unknown>, seen: Set<string>, of: string, byTime: T | "" | false | undefined): { cursor: string } | T | undefined {
  const cursor = cursorOf(answer), next = cursor ? { cursor } : answer.has_more === true ? byTime : undefined;
  if (!cursor && answer.has_more !== true) return undefined;
  const place = `${of} ${JSON.stringify(next)}`;
  // The same place twice would go round for ever.
  if (!next || seen.has(place)) throw unclear();
  seen.add(place);
  return next;
}

/** `&`, `<` and `>` are what Slack makes mentions and links of. */
export const slackText = (text: string) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

/** What the user has typed. Slack puts addresses, people and channels in angle brackets. */
export function plainText(text: string): string {
  return text.replace(/<([^<>|]*)(?:\|([^<>]*))?>/g, (_, target: string, label?: string) => {
    if (/^[@#!]/.test(target)) return label || target;
    return !label || target.endsWith(label) ? target.replace(/^mailto:/, "") : `${label} (${target})`;
  }).replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&");
}

/** Slack writes the name of a file like a text, so it is read like one. */
const attached = ({ mimetype, name, subtype }: File): ChannelAttachment =>
  subtype === "slack_audio" ? { kind: "voice" } : subtype === "slack_video" ? { kind: "video" } : fileOf(mimetype, typeof name === "string" ? plainText(name) : undefined);

/** As a quote, so that it is not taken for the person's own words. */
function quoted({ text, author_name }: Shared): string {
  const words = typeof text === "string" ? plainText(text).trim() : "", author = typeof author_name === "string" ? shownName(plainText(author_name)) : undefined;
  return words && [...(author ? [`${author}:`] : []), ...words.split("\n")].map((line) => `> ${line}`.trimEnd()).join("\n");
}

/** Parts that Slack takes also once they are escaped. */
export function slackParts(text: string, max = MAX_TEXT): string[] {
  return messageParts(text, max).flatMap((part) => slackText(part).length <= MAX_TEXT ? [part] : slackParts(part, Math.floor(part.length / 2)));
}

/**
 * Slack, through an app of the user and Socket Mode, so that nothing on this computer has to be reachable from outside.
 * https://docs.slack.dev/apis/events-api/using-socket-mode/
 *
 * Only the direct messages of people with the app, each of which the user has chosen. Slack hands each message over once and forgets it when it is acknowledged,
 * which has to happen within seconds. So the chat itself is read after each new connection, and once a minute, from the last place
 * that Solum has saved. That place moves only once everything before it was read and handed over.
 */
export class Slack implements ChannelConnector {
  readonly url = "";
  readonly oneReader = true;
  private readonly bot: string;
  private readonly app: string;
  private readonly code?: string;
  /** Until when Slack wants no more calls of a method. */
  private readonly waits = new Map<string, number>();

  /** The chats that are read here, by ID. They share the connection, because Slack gives each message to one of an app's connections only. */
  private readonly rooms = new Map<string, Room>();
  /** Who else has written, by the ID of their chat. */
  private readonly strangers = new Map<string, string>();
  private socket?: WebSocket;
  /** With the app that each one said hello for. */
  private readonly sockets = new Map<WebSocket, string | undefined>();
  private opening?: Promise<void>;
  private attempts = 0;
  private nextOpening = 0;
  private openedAt = 0;
  /** Why the last connection did not open. */
  private failure?: unknown;
  /** Slack takes nothing more, so nothing more is asked. */
  private stopped?: ChannelError;
  private readonly closed = new AbortController();

  /** The workspace of the bot token, and its user there. Slack does not say here which app it is of. */
  private bearer?: { team: string; user?: string };

  /** `password` has both tokens with a space between them, so that they are saved and removed together. */
  constructor({ password, code }: { password: string; code?: string }, private readonly place: SlackPlace = SLACK, private readonly now: () => number = Date.now) {
    const tokens = password.trim().split(/\s+/);
    const token = (kind: string) => tokens.find((item) => new RegExp(`^${kind}-[\\w-]{10,500}$`).test(item));
    const bot = token("xoxb"), app = token("xapp");
    if (!bot) throw told(ChannelError, "This is not the bot token of a Slack app. It starts with xoxb-.", undefined, true);
    if (!app) throw told(ChannelError, "This is not the app-level token of a Slack app. It starts with xapp-.", undefined, true);
    this.bot = bot;
    this.app = app;
    this.code = code?.trim();
  }

  private stop(key: SolumText["key"]) {
    this.stopped ??= Object.assign(told(ChannelError, key, undefined, true), { signIn: true as const });
    this.closed.abort();
    this.hangUp();
    return this.stopped;
  }

  private async call(method: string, params: Record<string, string>, { app = false, timeoutMs = READ_TIMEOUT_MS, signal }: { app?: boolean; timeoutMs?: number; signal?: AbortSignal } = {}): Promise<Record<string, unknown>> {
    if (this.stopped) throw this.stopped;
    if (this.closed.signal.aborted || signal?.aborted) throw told(ChannelError, "Slack cannot be reached.", undefined, true);
    const askedToWait = (ms: number) => told(ChannelError, "Slack asks Solum to wait for {seconds} seconds.", { seconds: Math.ceil(ms / 1000) }, true, ms);
    const wait = (this.waits.get(method) ?? 0) - this.now();
    // One that is longer than any comes from a clock that was wrong.
    if (wait > 0 && wait <= MOST_WAIT_MS) throw askedToWait(wait);
    const timeout = AbortSignal.timeout(timeoutMs);
    let response: Response;
    let data: Record<string, unknown> | undefined;
    try {
      response = await fetch(`${this.place.api}/${method}`, {
        method: "POST", headers: { Authorization: `Bearer ${app ? this.app : this.bot}` }, body: new URLSearchParams(params),
        // Following it would hand the token to another address.
        redirect: "error", signal: AbortSignal.any([timeout, this.closed.signal, ...(signal ? [signal] : [])]),
      });
      const text = await readLimited(response, MAX_ANSWER_BYTES);
      // Slack may have done it by now, so it does not count as refused.
      this.closed.signal.throwIfAborted();
      signal?.throwIfAborted();
      // With an error status, the body can be a page of whatever stands before Slack.
      try { data = JSON.parse(text) as Record<string, unknown>; } catch (error) { if (response.ok) throw error; }
    } catch {
      throw told(ChannelError, timeout.aborted ? "Slack did not answer in time." : "Slack cannot be reached.");
    }
    if (response.ok && data?.ok === true) return data;
    const { status } = response;
    // Only a word that can be one of Slack's own. Anything else could repeat a token or a text.
    const error = typeof data?.error === "string" && /^[a-z_]{1,60}$/.test(data.error) ? data.error : "";
    if (status === 429 || error === "ratelimited" || error === "rate_limited") {
      const seconds = Number(response.headers.get("retry-after"));
      const ms = seconds > 0 ? Math.min(seconds * 1000, MOST_WAIT_MS) : DEFAULT_WAIT_MS;
      this.waits.set(method, this.now() + ms);
      throw askedToWait(ms);
    }
    if (REFUSED.has(error) || status === 401) {
      throw this.stop(app ? "Slack refused the app-level token, so Solum has stopped here. Connect the chat again with a new one." : "Slack refused the bot token, so Solum has stopped here. Connect the chat again with a new one.");
    }
    if (LACKING.has(error)) throw this.stop("The Slack app lacks a permission that Solum needs. Make the app from the manifest that Solum shows.");
    if (response.ok && error) throw told(ChannelError, "Slack answered with the error {error}.", { error }, !UNSURE.has(error));
    throw told(ChannelError, "Slack answered with error {status}.", { status }, status >= 400 && status < 500 && status !== 408);
  }

  async chats(): Promise<ChannelChat[]> {
    const { name, user } = await this.identify();
    // This opens nothing yet. It shows that the token is right and that Socket Mode is on.
    await this.address();
    // Without a code, anyone who wrote to the app could pass for the user.
    if (!this.code || !/^[\w-]{12,}$/.test(this.code)) throw told(ChannelError, "Send the code that Solum shows to your Slack app first.", undefined, true);
    const channels: Conversation[] = [];
    let next: string | undefined;
    for (let page = 0; page < MAX_LISTS; page++) {
      const answer = await this.call("conversations.list", { types: "im", limit: "200", ...(next && { cursor: next }) });
      channels.push(...list<Conversation>(answer.channels));
      next = cursorOf(answer);
      if (!next) break;
    }
    const open = channels.filter((item) => this.person(item) && item.user !== "USLACKBOT");
    if (next || open.length > MAX_CHATS) throw told(ChannelError, "Too many people write to this Slack app. Make a new one for Solum alone.", undefined, true);
    const chats: ChannelChat[] = [];
    for (const { id, user: owner } of open) {
      if (!/^\w+$/.test(id!)) continue;
      const { messages } = await this.call("conversations.history", { channel: id!, limit: "20" });
      if (!list<Message>(messages).some((message) => message.user === owner && (!message.thread_ts || message.thread_ts === message.ts) && this.written(message, "")?.text === this.code)) continue;
      const label = [name, user && `@${user}`].filter((part) => typeof part === "string" && part).join(" ").slice(0, 200);
      chats.push({ id: `${this.bearer!.team}/${id}`, name: label || id!, people: [owner!] });
    }
    return chats;
  }

  private async identify(signal?: AbortSignal) {
    const { team_id: team, user_id: user, team: name, user: called } = await this.call("auth.test", {}, { signal });
    if (typeof team !== "string" || !/^\w+$/.test(team)) throw unclear();
    this.bearer = { team, ...(typeof user === "string" && { user }) };
    return { name, user: called };
  }

  /** Both tokens could be replaced by ones of another workspace, where the same ID would be another chat. Asked once, before anything else. */
  private async inTeam(chatId: string, signal?: AbortSignal): Promise<string> {
    if (!this.bearer) await this.identify(signal);
    const [team, channel, more] = chatId.split("/");
    if (!channel || more !== undefined) throw unclear();
    if (team !== this.bearer!.team) throw this.stop("This Slack app is in another workspace than the chat, so Solum has stopped here. Connect the chat again.");
    return channel;
  }

  /** The one person who writes to the app there. Nobody can be added to such a chat, but it can be shared with another company. */
  private person({ id, is_im, is_ext_shared, is_user_deleted, user }: Conversation) {
    return id && is_im === true && !is_ext_shared && !is_user_deleted && typeof user === "string" ? user : undefined;
  }

  async people(chatId: string, signal?: AbortSignal): Promise<string[]> {
    const id = await this.inTeam(chatId, signal);
    const { channel } = await this.call("conversations.info", { channel: id }, { signal });
    const found = (channel ?? {}) as Conversation, person = this.person(found);
    return found.id === id && person ? [person] : [];
  }

  /** `from/read/batch`: nothing before the first is answered, the chat was read up to the second, and the third tells handed over messages apart. */
  async start(chatId: string): Promise<string> {
    const { messages } = await this.call("conversations.history", { channel: await this.inTeam(chatId), limit: String(PAGE) });
    const newest = list<Message>(messages).flatMap(({ ts, latest_reply }) => [ts, latest_reply]).filter(isTime).reduce(later, "0000000000.000000");
    return `${newest}/${newest}/`;
  }

  async receive(chatId: string, cursor: string, since: number, signal?: AbortSignal): Promise<{ messages: ChannelMessage[]; cursor: string }> {
    let room = this.rooms.get(chatId);
    if (!room) this.rooms.set(chatId, room = { held: new Map(), known: new Set(), unread: true, readAt: 0 });
    if (room.given?.cursor === cursor) for (const id of room.given.ids) room.held.delete(id);
    room.given = undefined;
    if (this.stopped) throw this.stopped;
    let [from = "", read = "", batch = ""] = cursor.split("/");
    const channel = await this.inTeam(chatId, signal);
    await this.listen();
    if (this.closed.signal.aborted) return { messages: [], cursor };
    if (room.missed || room.unread || Math.abs(this.now() - room.readAt) >= READ_EVERY_MS) {
      if (!room.missed) {
        room.missed = { expected: room.unread, after: later(read, timeOf(since)), whole: false, threads: [], found: new Map(), seen: new Set() };
        // First, because a new connection can say it again meanwhile.
        room.unread = false;
      }
      try {
        if (await this.read(chatId, channel, room.missed, signal)) {
          let news = false;
          for (const [id, message] of [...room.missed.found].sort(([a], [b]) => a < b ? -1 : 1)) {
            // The rest comes once these are answered. Until then the saved place stays before all of them.
            if (room.held.size >= MAX_HELD) break;
            room.missed.found.delete(id);
            news = this.hold(room, message) || news;
          }
          const { expected, newest, found } = room.missed;
          if (!found.size) {
            read = later(read, newest!);
            room.missed = undefined;
            room.readAt = this.now();
          }
          // The connection should have brought these.
          if (news && !expected) await this.listen(true).catch(() => undefined);
        }
      } catch (error) {
        // What was read so far stays, and the next check goes on. Not after an answer that is no use, such as when a place of Slack's has
        // run out: then it begins again from the saved one.
        if (error instanceof ChannelError && error.refused && !error.waitMs) {
          room.missed = undefined;
          room.unread = true;
        }
        // While Slack wants a pause, what is here already can still be answered.
        if (!room.held.size || !(error instanceof ChannelError && error.waitMs)) throw error;
      }
    }
    const messages = [...room.held.values()].sort((a, b) => a.id < b.id ? -1 : 1).filter(({ id }) => {
      if (id > `${chatId}/${from}`) return true;
      room.held.delete(id);
      return false;
    });
    if (messages.length) batch = randomUUID().slice(0, 8);
    const next = `${from}/${read}/${batch}`;
    if (messages.length) room.given = { cursor: next, ids: messages.map(({ id }) => id) };
    return { messages, cursor: next };
  }

  /**
   * Goes on with what was written after a time, also in the threads under the newest messages. Slack leaves those out of the chat
   * itself. True once all of it was read. An answer that says there is more, and not where, ends with an error and never counts as all.
   */
  private async read(chatId: string, channel: string, missed: Missed, signal?: AbortSignal): Promise<boolean> {
    const keep = (rows: Message[]) => {
      for (const row of rows) {
        const message = row.ts! > missed.after && this.written(row, chatId);
        if (message) missed.found.set(message.id, message);
      }
    };
    for (let reads = 0; reads < MAX_READS; reads++) {
      const [thread] = missed.threads;
      if (!missed.whole) {
        const answer = await this.call("conversations.history", { channel, limit: String(PAGE), ...missed.next }, { signal });
        const rows = pageOf(answer), oldest = rows[0]?.ts, next = onward(answer, missed.seen, "chat", oldest && { latest: oldest });
        // Only what is there. `after` can come from the clock, and one that is ahead would move the saved place past everything still to come.
        missed.newest ??= rows.flatMap(({ ts, latest_reply }) => [ts, latest_reply]).filter(isTime).reduce(later, "");
        keep(rows);
        for (const { ts, latest_reply } of rows) if (isTime(latest_reply) && latest_reply > missed.after) missed.threads.push({ ts });
        if (next && !(oldest && oldest <= missed.after)) missed.next = next;
        else missed.whole = true;
      } else if (thread) {
        const answer = await this.call("conversations.replies", { channel, ts: thread.ts, oldest: missed.after, limit: "200", ...thread.next }, { signal })
          .catch((error: unknown) => {
            // Deleted since the chat was read.
            if (textOf(error)?.params?.error === "thread_not_found") return { messages: [] };
            throw error;
          }) as Record<string, unknown>;
        const rows = pageOf(answer), newest = rows.at(-1)?.ts;
        // Slack gives replies from the oldest on, and the first message of the thread with each page.
        const next = onward(answer, missed.seen, thread.ts, newest && newest > missed.after && { oldest: newest });
        keep(rows);
        if (next) thread.next = next;
        else missed.threads.shift();
      } else {
        return true;
      }
    }
    return missed.whole && !missed.threads.length;
  }

  /** What a person has typed, and what came with it. Leaves out bots, edits and joins. */
  private written({ type, subtype, bot_id, hidden, user, text = "", ts, thread_ts, files, attachments: beside }: Message, chatId: string): ChannelMessage | undefined {
    if (type !== "message" || (subtype && subtype !== "thread_broadcast" && subtype !== "file_share") || bot_id || hidden || typeof user !== "string" || typeof text !== "string" || !isTime(ts)) return undefined;
    const shared = list<Shared>(beside).filter(({ is_share }) => is_share === true);
    const attachments = [files, ...shared.map((one) => one.files)].flatMap((some) => list<File>(some)).filter(({ mode }) => mode !== "tombstone").map(attached);
    // Slack can keep to itself what the file is, because the app may not read files.
    if (subtype === "file_share" && !attachments.length) attachments.push({ kind: "file" });
    return {
      id: `${chatId}/${ts}`, sender: user, text: [plainText(text).trim(), ...shared.map(quoted)].filter(Boolean).join("\n\n"), sentAt: Number(ts) * 1000, ...(attachments.length && { attachments }),
      ...(isTime(thread_ts) && thread_ts !== ts && { thread: thread_ts }),
    };
  }

  /** False for a message that was here before. */
  private hold(room: Room, message: ChannelMessage) {
    const { id } = message;
    if (room.known.has(id)) return false;
    if (room.held.size >= MAX_HELD) {
      // It is still in the chat.
      room.unread = true;
      return false;
    }
    room.known.add(id);
    if (room.known.size > MAX_KNOWN) room.known.delete(room.known.values().next().value!);
    room.held.set(id, message);
    return true;
  }

  /** `app` is the one that the connection is for. Without it, or for another one, the chat itself says later what was written. */
  private take({ team_id, api_app_id, authorizations, is_ext_shared_channel, event }: Payload, app: string | undefined) {
    if (!app || api_app_id !== app) return;
    // For whom Slack hands it over. Not every event says it.
    if (authorizations !== undefined && !list<{ team_id?: unknown; user_id?: unknown; is_bot?: unknown }>(authorizations)
      .some((one) => one.is_bot === true && one.team_id === this.bearer?.team && one.user_id === this.bearer?.user)) return;
    if (!event || typeof event !== "object" || is_ext_shared_channel || event.channel_type !== "im") return;
    const chatId = `${team_id}/${event.channel}`, room = this.rooms.get(chatId), message = this.written(event, chatId);
    if (!message) return;
    if (room) this.hold(room, message);
    // Only who it was. A chat that is connected is among them until it is read for the first time, and then its messages are found there.
    else if (team_id === this.bearer?.team && this.strangers.size < MAX_OTHERS) this.strangers.set(chatId, message.sender);
  }

  /** Makes sure that there is a connection, or that a new one is on its way with `again`. After failures it waits longer each time. */
  private async listen(again = false): Promise<void> {
    if (this.closed.signal.aborted || (this.socket && !again)) return;
    if (!this.opening) {
      const now = this.now();
      if (now < this.nextOpening && this.nextOpening - now <= MOST_BACK_OFF_MS) {
        if (this.failure && !this.socket) throw this.failure;
        return;
      }
      if (this.openedAt && now - this.openedAt > LASTING_MS) this.attempts = 0;
      this.openedAt = 0;
      this.nextOpening = now + (this.attempts ? Math.min(MOST_BACK_OFF_MS, 1000 * 2 ** this.attempts) * (0.5 + Math.random() / 2) : 0);
      this.attempts++;
      this.opening = this.open().then(() => { this.failure = undefined; }, (error: unknown) => { this.failure = error; throw error; })
        .finally(() => { this.opening = undefined; });
    }
    await this.opening;
  }

  private async address(): Promise<URL> {
    const { url } = await this.call("apps.connections.open", {}, { app: true, signal: this.closed.signal });
    let address: URL | undefined;
    try { address = new URL(String(url)); } catch { /* Said below. */ }
    if (!address || !this.place.allows(address)) throw told(ChannelError, "Slack named an address for the connection that is not Slack’s own, so Solum did not go there.", undefined, true);
    return address;
  }

  private async open(): Promise<void> {
    const address = await this.address();
    if (this.closed.signal.aborted) return;
    const socket = new WebSocket(address);
    this.sockets.set(socket, undefined);
    await new Promise<void>((resolve, reject) => {
      const lost = () => {
        clearTimeout(timer);
        this.sockets.delete(socket);
        if (this.socket === socket) this.socket = undefined;
        reject(this.stopped ?? told(ChannelError, "Slack cannot be reached."));
      };
      const timer = setTimeout(() => { lost(); socket.close(); }, HELLO_TIMEOUT_MS);
      socket.onclose = lost;
      socket.onerror = lost;
      socket.onmessage = ({ data }: { data: unknown }) => this.hear(socket, data, () => {
        clearTimeout(timer);
        // Too late, or said twice.
        if (!this.sockets.has(socket) || this.socket === socket) return;
        const before = this.socket;
        this.socket = socket;
        this.openedAt = this.now();
        // Whatever was written while there was no connection.
        for (const room of this.rooms.values()) room.unread = true;
        // Something may still be on its way there.
        if (before) setTimeout(() => before.close(), OLD_SOCKET_MS).unref();
        resolve();
      });
    });
  }

  private hear(socket: WebSocket, data: unknown, hello: () => void) {
    if (!this.sockets.has(socket)) return;
    if (typeof data !== "string" || data.length > MAX_FRAME) return;
    let message: { type?: string; reason?: string; envelope_id?: string; payload?: Payload; connection_info?: { app_id?: unknown } } | null;
    try { message = JSON.parse(data) as typeof message; } catch { return; }
    if (!message || typeof message !== "object") return;
    if (message.type === "hello") {
      const app = message.connection_info?.app_id;
      if (this.sockets.has(socket) && !this.sockets.get(socket)) this.sockets.set(socket, typeof app === "string" && app ? app : undefined);
      return hello();
    }
    if (message.type === "disconnect") {
      if (message.reason === "link_disabled") {
        this.stop("Socket Mode is switched off in the settings of the Slack app. Switch it on there, then switch the chat off and on here.");
      } else if (this.socket === socket) {
        // Slack ends this one within seconds, and until then it can still bring something.
        this.socket = undefined;
        setTimeout(() => socket.close(), OLD_SOCKET_MS * 2).unref();
        void this.listen().catch(() => undefined);
      }
      return;
    }
    if (typeof message.envelope_id !== "string") return;
    // At once, because Slack waits only for seconds. What it brings is read again from the chat if Solum stops before the answer.
    if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ envelope_id: message.envelope_id }));
    if (message.type === "events_api" && message.payload && typeof message.payload === "object") this.take(message.payload, this.sockets.get(socket));
  }

  private hangUp() {
    for (const socket of this.sockets.keys()) socket.close();
    this.sockets.clear();
    this.socket = undefined;
  }

  /** Slack names nobody here, because the app may not read the profiles, so the member ID has to do. */
  async others(_since: number, known: (chatId: string) => boolean): Promise<ChannelOther[]> {
    const found = [...this.strangers].filter(([id]) => !known(id)).map(([id, person]) => ({ chat: { id, name: person, people: [person] } }));
    this.strangers.clear();
    return found;
  }

  close() {
    this.closed.abort();
    this.hangUp();
  }

  parts = (text: string) => slackParts(text);

  async send(chatId: string, text: string, signal?: AbortSignal, thread?: string): Promise<void> {
    const channel = await this.inTeam(chatId, signal);
    // As plain text, and without previews, for which Slack would open every address in the answer.
    await this.call("chat.postMessage", {
      channel, text: slackText(text), mrkdwn: "false", parse: "none", link_names: "false", unfurl_links: "false", unfurl_media: "false",
      ...(thread && { thread_ts: thread }),
    }, { timeoutMs: SEND_TIMEOUT_MS, signal });
  }
}

/** What is known of one chat from one check to the next. */
interface Room {
  /** What the runtime has not confirmed yet, by ID. */
  readonly held: Map<string, ChannelMessage>;
  readonly known: Set<string>;
  given?: { cursor: string; ids: string[] };
  /** Something may have been written that nobody handed over. */
  unread: boolean;
  readAt: number;
  missed?: Missed;
}

/** What is read of a chat after a connection was missing. It can take several checks, and only the end of it moves the saved place. */
interface Missed {
  /** The connection could not have brought it. */
  expected: boolean;
  after: string;
  /** The newest that Slack had when this began. Whatever is later is for the next time, also when it shows in a thread already. */
  newest?: string;
  /** Where the chat goes on, towards older messages: Slack's own cursor, or the time of the oldest one so far. */
  next?: { cursor: string } | { latest: string };
  whole: boolean;
  threads: { ts: string; next?: { cursor: string } | { oldest: string } }[];
  found: Map<string, ChannelMessage>;
  /** Every place in the chat and its threads where a page has begun. */
  seen: Set<string>;
}

const timeOf = (ms: number) => `${String(Math.max(0, Math.floor(ms / 1000))).padStart(10, "0")}.000000`;
