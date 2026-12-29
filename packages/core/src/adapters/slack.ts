import { randomUUID } from "node:crypto";
import { ChannelError, type ChannelChat, type ChannelConnector, type ChannelMessage } from "./channels.js";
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
interface Payload { team_id?: string; api_app_id?: string; is_ext_shared_channel?: boolean; event?: Message & { channel?: string; channel_type?: string } }
interface Conversation { id?: string; user?: string; is_im?: boolean; is_user_deleted?: boolean; is_ext_shared?: boolean }

/** The time of a message, which is also its ID in its chat. As text, a later one is greater. */
const isTime = (ts: unknown): ts is string => typeof ts === "string" && /^\d{10}\.\d{6}$/.test(ts);
const later = (a: string, b: string) => a > b ? a : b;
const cursorOf = (answer: Record<string, unknown>) => {
  const { next_cursor: next } = (answer.response_metadata ?? {}) as { next_cursor?: unknown };
  return typeof next === "string" && next ? next : undefined;
};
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

  private chat?: string;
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

  /** What the runtime has not confirmed yet, by ID. */
  private readonly held = new Map<string, ChannelMessage>();
  private readonly known = new Set<string>();
  private given?: { cursor: string; ids: string[] };
  /** Something may have been written that nobody handed over. */
  private unread = true;
  private readAt = 0;
  private missed?: Missed;
  /** The workspace of the bot token. */
  private team?: string;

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
    this.team = team;
    const channels: Conversation[] = [];
    let next: string | undefined;
    for (let page = 0; page < MAX_LISTS; page++) {
      const answer = await this.call("conversations.list", { types: "im", limit: "200", ...(next && { cursor: next }) });
      channels.push(...list<Conversation>(answer.channels));
      next = cursorOf(answer);
      if (!next) break;
    }
    const open = channels.filter((item) => this.person(item) && !item.is_user_deleted && item.user !== "USLACKBOT");
    if (next || open.length > MAX_CHATS) throw told(ChannelError, "Too many people write to this Slack app. Make a new one for Solum alone.", undefined, true);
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

  /** Both tokens could be replaced by ones of another workspace, where the same ID would be another chat. Asked once, before anything else. */
  private async inTeam(chatId: string, signal?: AbortSignal): Promise<string> {
    if (!this.team) {
      const { team_id: team } = await this.call("auth.test", {}, { signal });
      if (typeof team !== "string" || !/^\w+$/.test(team)) throw told(ChannelError, "Slack answered in a way that Solum does not understand.", undefined, true);
      this.team = team;
    }
    if (chatId.split("/")[0] !== this.team) throw this.stop("This Slack app is in another workspace than the chat, so Solum has stopped here. Connect the chat again.");
    return channelOf(chatId);
  }

  /** The one person who writes to the app there. Nobody can be added to such a chat, but it can be shared with another company. */
  private person({ id, is_im, is_ext_shared, user }: Conversation) {
    return id && is_im === true && !is_ext_shared && typeof user === "string" ? user : undefined;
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
    if (this.given?.cursor === cursor) for (const id of this.given.ids) this.held.delete(id);
    this.given = undefined;
    this.chat = chatId;
    if (this.stopped) throw this.stopped;
    let [from = "", read = "", batch = ""] = cursor.split("/");
    const channel = await this.inTeam(chatId, signal);
    await this.listen();
    if (this.closed.signal.aborted) return { messages: [], cursor };
    if (this.missed || this.unread || this.now() - this.readAt >= READ_EVERY_MS) {
      if (!this.missed) {
        this.missed = { expected: this.unread, after: later(read, timeOf(since)), whole: false, threads: [], found: new Map() };
        // First, because a new connection can say it again meanwhile.
        this.unread = false;
      }
      try {
        if (await this.read(channel, this.missed, signal)) {
          let news = false;
          for (const [id, message] of [...this.missed.found].sort(([a], [b]) => a < b ? -1 : 1)) {
            // The rest comes once these are answered. Until then the saved place stays before all of them.
            if (this.held.size >= MAX_HELD) break;
            this.missed.found.delete(id);
            news = this.hold(message) || news;
          }
          const { expected, newest, found } = this.missed;
          if (!found.size) {
            read = later(read, newest!);
            this.missed = undefined;
            this.readAt = this.now();
          }
          // The connection should have brought these.
          if (news && !expected) await this.listen(true).catch(() => undefined);
        }
      } catch (error) {
        // What was read so far stays, and the next check goes on. While Slack wants a pause, what is here already can still be answered.
        if (!this.held.size || !(error instanceof ChannelError && error.waitMs)) throw error;
      }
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

  /**
   * Goes on with what was written after a time, also in the threads under the newest messages. Slack leaves those out of the chat
   * itself. True once all of it was read. An answer that says there is more, and not where, ends with an error and never counts as all.
   */
  private async read(channel: string, missed: Missed, signal?: AbortSignal): Promise<boolean> {
    const unclear = () => told(ChannelError, "Slack answered in a way that Solum does not understand.");
    const keep = (rows: Message[]) => {
      for (const row of rows) {
        const message = row.ts! > missed.after && this.written(row);
        if (message) missed.found.set(message.id, message);
      }
    };
    for (let reads = 0; reads < MAX_READS; reads++) {
      const [thread] = missed.threads;
      if (!missed.whole) {
        const { messages, has_more } = await this.call("conversations.history", { channel, limit: String(PAGE), ...(missed.latest && { latest: missed.latest }) }, { signal });
        const rows = list<Message>(messages).filter(({ ts }) => isTime(ts));
        const oldest = rows.map(({ ts }) => ts!).sort()[0];
        if (has_more && (!oldest || (missed.latest && oldest >= missed.latest))) throw unclear();
        missed.newest ??= rows.flatMap(({ ts, latest_reply }) => [ts, latest_reply]).filter(isTime).reduce(later, missed.after);
        keep(rows);
        for (const { ts, latest_reply } of rows) if (isTime(latest_reply) && latest_reply > missed.after) missed.threads.push({ ts: ts! });
        if (has_more && oldest! > missed.after) missed.latest = oldest;
        else missed.whole = true;
      } else if (thread) {
        const answer = await this.call("conversations.replies", { channel, ts: thread.ts, oldest: missed.after, limit: "200", ...(thread.next && { cursor: thread.next }) }, { signal })
          .catch((error: unknown) => {
            // Deleted since the chat was read.
            if (textOf(error)?.params?.error === "thread_not_found") return {};
            throw error;
          }) as Record<string, unknown>;
        const next = cursorOf(answer);
        if (next ? next === thread.next : answer.has_more) throw unclear();
        keep(list<Message>(answer.messages).filter(({ ts }) => isTime(ts)));
        if (next) thread.next = next;
        else missed.threads.shift();
      } else {
        return true;
      }
    }
    return missed.whole && !missed.threads.length;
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

  /** `app` is the one that the connection is for. Without it, or for another one, the chat itself says later what was written. */
  private take({ team_id, api_app_id, is_ext_shared_channel, event }: Payload, app: string | undefined) {
    if (!app || api_app_id !== app) return;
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
        this.unread = true;
        // Something may still be on its way there.
        if (before) setTimeout(() => before.close(), OLD_SOCKET_MS).unref();
        resolve();
      });
    });
  }

  private hear(socket: WebSocket, data: unknown, hello: () => void) {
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
    this.socket = undefined;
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

/** What is read of a chat after a connection was missing. It can take several checks, and only the end of it moves the saved place. */
interface Missed {
  /** The connection could not have brought it. */
  expected: boolean;
  after: string;
  /** The newest that Slack had when this began. Whatever is later is for the next time, also when it shows in a thread already. */
  newest?: string;
  /** Where the chat goes on, towards older messages. */
  latest?: string;
  whole: boolean;
  threads: { ts: string; next?: string }[];
  found: Map<string, ChannelMessage>;
}

/** The ID of a chat names its workspace too. */
const channelOf = (chatId: string) => chatId.split("/")[1] ?? "";
const timeOf = (ms: number) => `${String(Math.max(0, Math.floor(ms / 1000))).padStart(10, "0")}.000000`;
