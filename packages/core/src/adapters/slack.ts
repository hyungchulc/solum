import { randomUUID } from "node:crypto";
import { ChannelError, type ChannelChat, type ChannelConnector, type ChannelMessage } from "./channels.js";
import { readLimited } from "./mcpSession.js";
import { messageParts } from "./telegram.js";
import { told, type SolumText } from "../texts.js";

const READ_TIMEOUT_MS = 20_000;
const SEND_TIMEOUT_MS = 30_000;
const HELLO_TIMEOUT_MS = 10_000;
/** Slack cuts or splits what is longer. */
const MAX_TEXT = 4000;
const MAX_ANSWER_BYTES = 8_000_000;
const MAX_FRAME = 1_000_000;
const PAGE = 100;
/** Together more than anyone writes in a day. */
const MAX_PAGES = 10, MAX_THREADS = 20;
/** Whoever writes to an app that the user has just made is the user. More than a few means that others use it too. */
const MAX_CHATS = 40;
const MAX_HELD = 500, MAX_KNOWN = 2000;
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

interface Message { type?: string; subtype?: string; user?: string; text?: string; ts?: string; thread_ts?: string; latest_reply?: string; bot_id?: string; hidden?: boolean }
interface Payload { team_id?: string; is_ext_shared_channel?: boolean; event?: Message & { channel?: string; channel_type?: string } }
interface Conversation { id?: string; user?: string; is_im?: boolean; is_user_deleted?: boolean; is_ext_shared?: boolean }

/** The time of a message, which is also its ID in its chat. As text, a later one is greater. */
const isTime = (ts: unknown): ts is string => typeof ts === "string" && /^\d{10}\.\d{6}$/.test(ts);
const later = (a: string, b: string) => a > b ? a : b;
const list = <T>(value: unknown): T[] => Array.isArray(value) ? value.filter((item) => item && typeof item === "object") as T[] : [];

/** `&`, `<` and `>` are what Slack makes mentions and links of. */
export const slackText = (text: string) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

/** What the user has typed. Slack puts addresses, people and channels in angle brackets. */
export function plainText(text: string): string {
  return text.replace(/<([^<>|]*)(?:\|([^<>]*))?>/g, (_, target: string, label?: string) => {
    if (/^[@#!]/.test(target)) return label || target;
    return !label || target.endsWith(label) ? target.replace(/^mailto:/, "") : `${label} (${target})`;
  }).replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&");
}

/** Parts that Slack takes also once they are escaped. */
export function slackParts(text: string, max = MAX_TEXT): string[] {
  return messageParts(text, max).flatMap((part) => slackText(part).length <= MAX_TEXT ? [part] : slackParts(part, Math.floor(part.length / 2)));
}

/**
 * Slack, through an app of the user and Socket Mode, so that nothing on this computer has to be reachable from outside.
 * https://docs.slack.dev/apis/events-api/using-socket-mode/
 *
 * Only the direct messages of one person with the app. Slack hands each message over once and forgets it when it is acknowledged,
 * which has to happen within seconds. So what matters is not lost with Solum: the chat itself is read after each new connection,
 * and once a minute, from the last place that Solum has saved.
 */
export class Slack implements ChannelConnector {
  readonly url = "";
  readonly oneReader = true;
  private readonly bot: string;
  private readonly app: string;
  private readonly code?: string;
  /** Until when Slack wants no more calls of a method. */
  private readonly waits = new Map<string, number>();

  private chat?: string;
  private socket?: WebSocket;
  private readonly sockets = new Set<WebSocket>();
  private opening?: Promise<void>;
  private attempts = 0;
  private nextOpening = 0;
  private openedAt = 0;
  /** Why the last connection did not open. */
  private failure?: unknown;
  /** Slack takes nothing more, so nothing more is asked. */
  private stopped?: ChannelError;
  private readonly closed = new AbortController();

  /** What the runtime has not confirmed yet, by ID. */
  private readonly held = new Map<string, ChannelMessage>();
  private readonly known = new Set<string>();
  private given?: { cursor: string; ids: string[] };
  /** Something may have been written that nobody handed over. */
  private unread = true;
  private readAt = 0;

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
    this.stopped ??= told(ChannelError, key, undefined, true);
    this.hangUp();
    return this.stopped;
  }

  private async call(method: string, params: Record<string, string>, { app = false, timeoutMs = READ_TIMEOUT_MS, signal }: { app?: boolean; timeoutMs?: number; signal?: AbortSignal } = {}): Promise<Record<string, unknown>> {
    if (this.stopped) throw this.stopped;
    const askedToWait = (ms: number) => told(ChannelError, "Slack asks Solum to wait for {seconds} seconds.", { seconds: Math.ceil(ms / 1000) }, true, ms);
    const wait = (this.waits.get(method) ?? 0) - this.now();
    if (wait > 0) throw askedToWait(wait);
    const timeout = AbortSignal.timeout(timeoutMs);
    let response: Response;
    let data: Record<string, unknown> | undefined;
    try {
      response = await fetch(`${this.place.api}/${method}`, {
        method: "POST", headers: { Authorization: `Bearer ${app ? this.app : this.bot}` }, body: new URLSearchParams(params),
        // Following it would hand the token to another address.
        redirect: "error", signal: signal ? AbortSignal.any([timeout, signal]) : timeout,
      });
      const text = await readLimited(response, MAX_ANSWER_BYTES);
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
    throw told(ChannelError, "Slack answered with error {status}.", { status }, status >= 400 && status < 500);
  }

  async chats(): Promise<ChannelChat[]> {
    const { team_id: team, team: name, user } = await this.call("auth.test", {});
    // This opens nothing yet. It shows that the token is right and that Socket Mode is on.
    await this.address();
    // Without a code, anyone who wrote to the app could pass for the user.
    if (!this.code || !/^[\w-]{12,}$/.test(this.code)) throw told(ChannelError, "Send the code that Solum shows to your Slack app first.", undefined, true);
    if (typeof team !== "string" || !/^\w+$/.test(team)) throw told(ChannelError, "Slack answered in a way that Solum does not understand.");
    const { channels } = await this.call("conversations.list", { types: "im", limit: "200" });
    const open = list<Conversation>(channels).filter((item) => this.person(item) && !item.is_user_deleted && item.user !== "USLACKBOT");
    if (open.length > MAX_CHATS) throw told(ChannelError, "Too many people write to this Slack app. Make a new one for Solum alone.", undefined, true);
    const chats: ChannelChat[] = [];
    for (const { id, user: owner } of open) {
      if (!/^\w+$/.test(id!)) continue;
      const { messages } = await this.call("conversations.history", { channel: id!, limit: "20" });
      if (!list<Message>(messages).some((message) => message.user === owner && this.written(message)?.text === this.code)) continue;
      const label = [name, user && `@${user}`].filter((part) => typeof part === "string" && part).join(" ").slice(0, 200);
      chats.push({ id: `${team}/${id}`, name: label || id!, people: [owner!] });
    }
    return chats;
  }

  /** The one person who writes to the app there. Nobody can be added to such a chat, but it can be shared with another company. */
  private person({ id, is_im, is_ext_shared, user }: Conversation) {
    return id && is_im === true && !is_ext_shared && typeof user === "string" ? user : undefined;
  }

  async people(chatId: string, signal?: AbortSignal): Promise<string[]> {
    const id = channelOf(chatId);
    const { channel } = await this.call("conversations.info", { channel: id }, { signal });
    const found = (channel ?? {}) as Conversation, person = this.person(found);
    return found.id === id && person ? [person] : [];
  }

  /** `from/read/batch`: nothing before the first is answered, the chat was read up to the second, and the third tells handed over messages apart. */
  async start(chatId: string): Promise<string> {
    const { messages } = await this.call("conversations.history", { channel: channelOf(chatId), limit: String(PAGE) });
    const newest = list<Message>(messages).flatMap(({ ts, latest_reply }) => [ts, latest_reply]).filter(isTime).reduce(later, "0000000000.000000");
    return `${newest}/${newest}/`;
  }

  async receive(chatId: string, cursor: string, since: number, signal?: AbortSignal): Promise<{ messages: ChannelMessage[]; cursor: string }> {
    if (this.given?.cursor === cursor) for (const id of this.given.ids) this.held.delete(id);
    this.given = undefined;
    this.chat = chatId;
    if (this.stopped) throw this.stopped;
    let [from = "", read = "", batch = ""] = cursor.split("/");
    await this.listen();
    if (this.closed.signal.aborted) return { messages: [], cursor };
    if (this.unread || this.now() - this.readAt >= READ_EVERY_MS) {
      const expected = this.unread;
      // First, because a new connection can say it again meanwhile.
      this.unread = false;
      try {
        const missed = await this.read(channelOf(chatId), later(read, timeOf(since)), signal);
        read = later(read, missed.newest);
        const found = missed.messages.filter((message) => this.hold(message));
        // The connection should have brought these.
        if (found.length && !expected) await this.listen(true).catch(() => undefined);
      } catch (error) {
        this.unread = true;
        // While Slack wants a pause, what is here already can still be answered.
        if (!this.held.size || !(error instanceof ChannelError && error.waitMs)) throw error;
      }
      if (!this.unread) this.readAt = this.now();
    }
    const messages = [...this.held.values()].sort((a, b) => a.id < b.id ? -1 : 1).filter(({ id }) => {
      if (id > `${chatId}/${from}`) return true;
      this.held.delete(id);
      return false;
    });
    if (messages.length) batch = randomUUID().slice(0, 8);
    const next = `${from}/${read}/${batch}`;
    if (messages.length) this.given = { cursor: next, ids: messages.map(({ id }) => id) };
    return { messages, cursor: next };
  }

  /** What was written after a time, also in the threads under the newest messages. Slack leaves those out of the chat itself. */
  private async read(channel: string, after: string, signal?: AbortSignal) {
    const found: Message[] = [], threads: string[] = [];
    let newest = after, latest: string | undefined;
    for (let page = 0; page < MAX_PAGES; page++) {
      const { messages, has_more } = await this.call("conversations.history", { channel, limit: String(PAGE), ...(latest && { latest }) }, { signal });
      const rows = list<Message>(messages).filter(({ ts }) => isTime(ts));
      for (const row of rows) {
        if (row.ts! > after) found.push(row);
        if (isTime(row.latest_reply) && row.latest_reply > after) threads.push(row.ts!);
      }
      const last = rows.at(-1)?.ts;
      if (!has_more || !last || last <= after || last === latest) break;
      latest = last;
    }
    for (const ts of threads.slice(0, MAX_THREADS)) {
      const { messages } = await this.call("conversations.replies", { channel, ts, oldest: after, limit: "200" }, { signal });
      found.push(...list<Message>(messages).filter((row) => isTime(row.ts) && row.ts > after));
    }
    for (const { ts } of found) newest = later(newest, ts!);
    return { newest, messages: found.flatMap((row) => this.written(row) ?? []) };
  }

  /** What a person has typed. Leaves out bots, edits, joins and files. */
  private written({ type, subtype, bot_id, hidden, user, text, ts, thread_ts }: Message): ChannelMessage | undefined {
    if (type !== "message" || (subtype && subtype !== "thread_broadcast") || bot_id || hidden || typeof user !== "string" || typeof text !== "string" || !isTime(ts)) return undefined;
    return {
      id: `${this.chat ?? ""}/${ts}`, sender: user, text: plainText(text).trim(), sentAt: Number(ts) * 1000,
      ...(isTime(thread_ts) && thread_ts !== ts && { thread: thread_ts }),
    };
  }

  /** False for a message that was here before. */
  private hold(message: ChannelMessage) {
    const { id } = message;
    if (this.known.has(id)) return false;
    if (this.held.size >= MAX_HELD) {
      // It is still in the chat.
      this.unread = true;
      return false;
    }
    this.known.add(id);
    if (this.known.size > MAX_KNOWN) this.known.delete(this.known.values().next().value!);
    this.held.set(id, message);
    return true;
  }

  private take({ team_id, is_ext_shared_channel, event }: Payload) {
    if (!this.chat || !event || typeof event !== "object" || is_ext_shared_channel) return;
    if (`${team_id}/${event.channel}` !== this.chat || event.channel_type !== "im") return;
    const message = this.written(event);
    if (message) this.hold(message);
  }

  /** Makes sure that there is a connection, or that a new one is on its way with `again`. After failures it waits longer each time. */
  private async listen(again = false): Promise<void> {
    if (this.closed.signal.aborted || (this.socket && !again)) return;
    if (!this.opening) {
      const now = this.now();
      if (now < this.nextOpening) {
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
    this.sockets.add(socket);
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
        this.unread = true;
        // Something may still be on its way there.
        if (before) setTimeout(() => before.close(), OLD_SOCKET_MS).unref();
        resolve();
      });
    });
  }

  private hear(socket: WebSocket, data: unknown, hello: () => void) {
    if (typeof data !== "string" || data.length > MAX_FRAME) return;
    let message: { type?: string; reason?: string; envelope_id?: string; payload?: Payload } | null;
    try { message = JSON.parse(data) as typeof message; } catch { return; }
    if (!message || typeof message !== "object") return;
    if (message.type === "hello") return hello();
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
    if (message.type === "events_api" && message.payload && typeof message.payload === "object") this.take(message.payload);
  }

  private hangUp() {
    for (const socket of this.sockets) socket.close();
    this.socket = undefined;
  }

  close() {
    this.closed.abort();
    this.hangUp();
  }

  parts = (text: string) => slackParts(text);

  async send(chatId: string, text: string, signal?: AbortSignal, thread?: string): Promise<void> {
    // As plain text, and without previews, for which Slack would open every address in the answer.
    await this.call("chat.postMessage", {
      channel: channelOf(chatId), text: slackText(text), mrkdwn: "false", parse: "none", link_names: "false", unfurl_links: "false", unfurl_media: "false",
      ...(thread && { thread_ts: thread }),
    }, { timeoutMs: SEND_TIMEOUT_MS, signal });
  }
}

/** The ID of a chat names its workspace too. */
const channelOf = (chatId: string) => chatId.split("/")[1] ?? "";
const timeOf = (ms: number) => `${String(Math.max(0, Math.floor(ms / 1000))).padStart(10, "0")}.000000`;
