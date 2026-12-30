import { ChannelError, type ChannelChat, type ChannelConnector, type ChannelMessage } from "./channels.js";
import { told } from "../texts.js";

const API = "https://api.telegram.org";
const READ_TIMEOUT_MS = 20_000;
const SEND_TIMEOUT_MS = 30_000;
/** Telegram gives no more than this at once. */
const PAGE = 100;
/** The longest message that Telegram takes, in UTF-16 units. */
const MAX_TEXT = 4096;
const MESSAGES = ["message"];
/** Telegram keeps a message no longer than this. */
const KEPT_MS = 24 * 60 * 60 * 1000;

interface Chat { id: number; type: string; first_name?: string; last_name?: string; username?: string }
interface Update { update_id: number; message?: { message_id: number; date: number; text?: string; chat: Chat; from?: { id: number; is_bot: boolean } } }

/** Parts that a messenger takes, cut at the end of a line or a word where there is one. */
export function messageParts(text: string, max = MAX_TEXT): string[] {
  const parts: string[] = [];
  let rest = text.trim();
  while (rest.length > max) {
    const head = rest.slice(0, max + 1);
    const cut = [head.lastIndexOf("\n"), head.lastIndexOf(" ")].find((at) => at > max / 2)
      // Never between the two halves of one character.
      ?? (/[\uD800-\uDBFF]/.test(rest[max - 1]!) ? max - 1 : max);
    parts.push(rest.slice(0, cut).trimEnd());
    rest = rest.slice(cut).trimStart();
  }
  return rest ? [...parts, rest] : parts;
}

/**
 * Telegram, through a bot of the user. https://core.telegram.org/bots/api
 *
 * Only private chats, because a bot cannot see who reads a group. Anyone can find a bot and write to it under any name, so the chat
 * of the user is the one that sent the code that Solum showed.
 */
export class Telegram implements ChannelConnector {
  readonly url = "";
  readonly oneReader = true;
  private readonly token: string;
  private readonly code?: string;

  constructor({ password, code }: { password: string; code?: string }, private readonly request: typeof fetch = fetch, private readonly now: () => number = Date.now) {
    this.token = password.trim();
    this.code = code?.trim();
    if (!/^\d+:[\w-]{20,}$/.test(this.token)) throw told(ChannelError, "This is not the token of a bot. BotFather shows it when you make one.", undefined, true);
  }

  private async post<T>(method: string, body: object, timeoutMs: number, signal?: AbortSignal): Promise<T> {
    const timeout = AbortSignal.timeout(timeoutMs);
    let response: Response;
    let data: { ok?: boolean; result?: T; parameters?: { retry_after?: unknown } } | null;
    try {
      response = await this.request(`${API}/bot${this.token}/${method}`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
        // Following it would hand the token to another address.
        redirect: "error", signal: signal ? AbortSignal.any([timeout, signal]) : timeout,
      });
      data = (await response.json()) as typeof data;
    } catch {
      // The cause is left out, because it can hold the address with the token.
      throw Object.assign(told(ChannelError, timeout.aborted ? "Telegram did not answer in time." : "Telegram cannot be reached."), { unreached: true });
    }
    if (response.ok && data?.ok) return data.result as T;
    const { status } = response;
    if (status === 401 || status === 404) throw Object.assign(told(ChannelError, "Telegram refused the token of the bot.", undefined, true), { signIn: true });
    if (status === 409) throw told(ChannelError, "Another program reads the messages of this bot. Make a bot for Solum alone.", undefined, true);
    if (status === 429) {
      const seconds = Number(data?.parameters?.retry_after);
      // It did nothing, and takes the same again after that time. Without a time, nobody knows when.
      throw told(ChannelError, "Telegram asks Solum to wait for a while.", undefined, true, seconds > 0 ? seconds * 1000 : undefined);
    }
    throw told(ChannelError, "Telegram answered with error {status}.", { status }, status >= 400 && status < 500);
  }

  /**
   * Telegram forgets everything before `offset`, or all but the newest ones when it is negative, and it keeps what kinds the bot
   * gets. Without `more` it only shows what is there, and the bot stays as it is.
   */
  private updates(limit: number, more: { offset?: number; allowed_updates?: string[] } = {}, signal?: AbortSignal) {
    return this.post<Update[]>("getUpdates", { limit, timeout: 0, ...more }, READ_TIMEOUT_MS, signal);
  }

  /** What people wrote themselves in a private chat with the bot. */
  private messages(updates: Update[]) {
    return updates.flatMap(({ message }) =>
      message?.text !== undefined && message.chat.type === "private" && message.from?.id === message.chat.id && !message.from.is_bot
        ? [{ ...message, text: message.text }] : []);
  }

  async chats(): Promise<ChannelChat[]> {
    // Without a code, anyone who wrote to the bot could pass for the user.
    if (!this.code || !/^[\w-]{12,}$/.test(this.code)) throw told(ChannelError, "Send the code that Solum shows to your bot first.", undefined, true);
    const chats = new Map<number, ChannelChat>();
    // Without an offset, so that nothing is forgotten before the user has confirmed anything.
    const waiting = await this.updates(PAGE);
    for (const { chat, text } of this.messages(waiting)) {
      if (text.trim() !== this.code) continue;
      const id = String(chat.id);
      const name = [chat.first_name, chat.last_name].filter(Boolean).join(" ");
      chats.set(chat.id, { id, name: [name, chat.username && `@${chat.username}`].filter(Boolean).join(" ") || id, people: [id] });
    }
    if (!chats.size && waiting.length === PAGE) {
      throw told(ChannelError, "Too many messages wait for this bot, so Solum cannot see whether the code is there. Make a new bot for Solum.", undefined, true);
    }
    return [...chats.values()];
  }

  async people(chatId: string, signal?: AbortSignal): Promise<string[]> {
    const chat = await this.post<Chat>("getChat", { chat_id: Number(chatId) }, READ_TIMEOUT_MS, signal);
    return chat.type === "private" && String(chat.id) === chatId ? [chatId] : [];
  }

  async start(): Promise<string> {
    return this.placeAfter(await this.updates(1, { offset: -1, allowed_updates: MESSAGES }));
  }

  /**
   * The last update that Telegram does not know to be handled yet, and when Solum got it. Empty when there is none. After a quiet
   * week Telegram counts on from any number, also from a lower one, and would then forget what is new. So the place holds only for
   * as long as Telegram can still have what is before it.
   */
  private placeAfter(updates: Update[]) {
    const last = updates.at(-1);
    return last ? `${last.update_id}@${this.now()}` : "";
  }

  private offsetOf(cursor: string): number | undefined {
    const [id, at] = cursor.split("@").map(Number);
    return cursor && Math.abs(this.now() - at!) < KEPT_MS ? id! + 1 : undefined;
  }

  async receive(chatId: string, cursor: string, _since: number, signal?: AbortSignal): Promise<{ messages: ChannelMessage[]; cursor: string }> {
    // One page, because asking for the next one says that this one is handled.
    const updates = await this.updates(PAGE, { offset: this.offsetOf(cursor), allowed_updates: MESSAGES }, signal);
    const [bot] = this.token.split(":");
    return {
      cursor: this.placeAfter(updates),
      messages: this.messages(updates).filter(({ chat }) => String(chat.id) === chatId).map((message) => ({
        // Telegram counts messages in each chat of each bot.
        id: `${bot}:${chatId}:${message.message_id}`, sender: chatId, text: message.text.trim(),
        // It cuts the time to seconds. The end of the second keeps what was sent right after the chat was connected.
        sentAt: (message.date + 1) * 1000,
      })),
    };
  }

  parts = messageParts;

  async send(chatId: string, text: string, signal?: AbortSignal): Promise<void> {
    // As plain text. A preview would make Telegram open every address in the answer.
    await this.post("sendMessage", { chat_id: Number(chatId), text, link_preview_options: { is_disabled: true } }, SEND_TIMEOUT_MS, signal);
  }
}
