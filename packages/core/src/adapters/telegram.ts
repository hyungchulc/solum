import { ChannelError, type ChannelChat, type ChannelConnector, type ChannelMessage } from "./channels.js";
import { told } from "../texts.js";

const API = "https://api.telegram.org";
const READ_TIMEOUT_MS = 20_000;
const SEND_TIMEOUT_MS = 30_000;
/** Telegram gives no more than this at once. */
const PAGE = 100;
/** The longest message that Telegram takes, in UTF-16 units. */
const MAX_TEXT = 4096;

interface Chat { id: number; type: string; first_name?: string; last_name?: string; username?: string }
interface Update { update_id: number; message?: { message_id: number; date: number; text?: string; chat: Chat; from?: { id: number; is_bot: boolean } } }

/** Parts that Telegram takes, cut at the end of a line or a word where there is one. */
export function messageParts(text: string): string[] {
  const parts: string[] = [];
  let rest = text.trim();
  while (rest.length > MAX_TEXT) {
    const head = rest.slice(0, MAX_TEXT + 1);
    const cut = [head.lastIndexOf("\n"), head.lastIndexOf(" ")].find((at) => at > MAX_TEXT / 2)
      // Never between the two halves of one character.
      ?? (/[\uD800-\uDBFF]/.test(rest[MAX_TEXT - 1]!) ? MAX_TEXT - 1 : MAX_TEXT);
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
  private readonly token: string;
  private readonly code?: string;

  constructor({ password, code }: { password: string; code?: string }, private readonly request: typeof fetch = fetch) {
    this.token = password.trim();
    this.code = code?.trim();
    if (!/^\d+:[\w-]{20,}$/.test(this.token)) throw told(ChannelError, "This is not the token of a bot. BotFather shows it when you make one.", undefined, true);
  }

  private async post<T>(method: string, body: object, timeoutMs: number, signal?: AbortSignal): Promise<T> {
    const timeout = AbortSignal.timeout(timeoutMs);
    let response: Response;
    let data: { ok?: boolean; result?: T } | null;
    try {
      response = await this.request(`${API}/bot${this.token}/${method}`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
        // Following it would hand the token to another address.
        redirect: "error", signal: signal ? AbortSignal.any([timeout, signal]) : timeout,
      });
      data = (await response.json()) as typeof data;
    } catch {
      // The cause is left out, because it can hold the address with the token.
      throw told(ChannelError, timeout.aborted ? "Telegram did not answer in time." : "Telegram cannot be reached.");
    }
    if (response.ok && data?.ok) return data.result as T;
    const { status } = response;
    if (status === 401 || status === 404) throw told(ChannelError, "Telegram refused the token of the bot.", undefined, true);
    if (status === 409) throw told(ChannelError, "Another program reads the messages of this bot. Make a bot for Solum alone.", undefined, true);
    if (status === 429) throw told(ChannelError, "Telegram asks Solum to wait for a while.", undefined, true);
    throw told(ChannelError, "Telegram answered with error {status}.", { status }, status >= 400 && status < 500);
  }

  /** Telegram forgets everything before `offset`, or all but the newest ones when it is negative. */
  private updates(offset: number | undefined, limit: number, signal?: AbortSignal) {
    return this.post<Update[]>("getUpdates", { ...(offset !== undefined && { offset }), limit, timeout: 0, allowed_updates: ["message"] }, READ_TIMEOUT_MS, signal);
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
    for (const { chat, text } of this.messages(await this.updates(-PAGE, PAGE))) {
      if (text.trim() !== this.code) continue;
      const id = String(chat.id);
      const name = [chat.first_name, chat.last_name].filter(Boolean).join(" ");
      chats.set(chat.id, { id, name: [name, chat.username && `@${chat.username}`].filter(Boolean).join(" ") || id, people: [id] });
    }
    return [...chats.values()];
  }

  async people(chatId: string, signal?: AbortSignal): Promise<string[]> {
    const chat = await this.post<Chat>("getChat", { chat_id: Number(chatId) }, READ_TIMEOUT_MS, signal);
    return chat.type === "private" && String(chat.id) === chatId ? [chatId] : [];
  }

  async start(): Promise<string> {
    const [newest] = await this.updates(-1, 1);
    return newest ? String(newest.update_id) : "";
  }

  /**
   * The cursor is the last update that Telegram does not know to be handled yet, and empty when there is none. It is not kept
   * longer, because after a quiet week Telegram counts on from any number, also from a lower one.
   */
  async receive(chatId: string, cursor: string, _since: number, signal?: AbortSignal): Promise<{ messages: ChannelMessage[]; cursor: string }> {
    // One page, because asking for the next one says that this one is handled.
    const updates = await this.updates(cursor ? Number(cursor) + 1 : undefined, PAGE, signal);
    const last = updates.at(-1);
    const [bot] = this.token.split(":");
    return {
      cursor: last ? String(last.update_id) : "",
      messages: this.messages(updates).filter(({ chat }) => String(chat.id) === chatId).map((message) => ({
        // Telegram counts messages in each chat of each bot.
        id: `${bot}:${chatId}:${message.message_id}`, sender: chatId, text: message.text.trim(),
        // It cuts the time to seconds. The end of the second keeps what was sent right after the chat was connected.
        sentAt: message.date * 1000 + 999,
      })),
    };
  }

  async send(chatId: string, text: string, signal?: AbortSignal): Promise<void> {
    let sent = false;
    for (const part of messageParts(text)) {
      try {
        // As plain text. A preview would make Telegram open every address in the answer.
        await this.post("sendMessage", { chat_id: Number(chatId), text: part, link_preview_options: { is_disabled: true } }, SEND_TIMEOUT_MS, signal);
      } catch (error) {
        // Once a part is there, this is no longer an answer that was not sent.
        throw sent && error instanceof ChannelError ? new ChannelError(error.message) : error;
      }
      sent = true;
    }
  }
}
