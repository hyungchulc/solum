import { randomUUID } from "node:crypto";
import { fileOf, type ChannelAttachment } from "./channelAttachments.js";
import { ChannelError, type ChannelChat, type ChannelConnector, type ChannelMessage, type ChannelOther } from "./channels.js";
import { told } from "../texts.js";

const READ_TIMEOUT_MS = 20_000;
/** The server answers only after Messages has the message, which can take a while. */
const SEND_TIMEOUT_MS = 90_000;
const PAGE = 100;
const MAX_CHATS = 200, MAX_OTHERS = 5;

interface Handle { address?: string; service?: string }
interface Chat { guid?: string; displayName?: string; chatIdentifier?: string; participants?: Handle[]; lastMessage?: { dateCreated?: number } | null }
interface Message {
  originalROWID?: number; guid?: string; text?: string | null; handle?: Handle | null; isFromMe?: boolean; dateCreated?: number | null;
  itemType?: number; associatedMessageGuid?: string | null; dateRetracted?: number | null; isAudioMessage?: boolean; attachments?: Attachment[] | null; chats?: Chat[] | null;
}
interface Attachment { uti?: string | null; mimeType?: string | null; transferName?: string | null; hideAttachment?: boolean; isSticker?: boolean }

/** Messages puts it into the text where an attachment is. */
const PLACE = "\uFFFC";

/** The preview of an address is an attachment for Messages too, and no one has sent it. */
function attachedTo({ text, attachments, isAudioMessage }: Message): ChannelAttachment[] {
  const sent = (attachments ?? []).filter(({ hideAttachment, transferName }) => !hideAttachment && !transferName?.endsWith(".pluginPayloadAttachment"));
  // Without the list, the text still says how many there are.
  if (!sent.length) return attachments?.length ? [] : Array.from({ length: (text ?? "").split(PLACE).length - 1 }, () => ({ kind: "other" as const }));
  return sent.map(({ uti, mimeType, transferName, isSticker }) => {
    if (isSticker) return { kind: "sticker" };
    if (/\.loc\.vcf$/i.test(transferName ?? "") || mimeType === "text/x-vlocation" || uti === "public.vlocation") return { kind: "location" };
    if (mimeType === "text/vcard" || uti === "public.vcard") return { kind: "contact" };
    const file = fileOf(mimeType, transferName);
    return isAudioMessage && file.kind === "audio" ? { kind: "voice" } : file;
  });
}

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** The password travels in the address, so it leaves this computer only over HTTPS. */
export function bridgeUrl(value: string): string {
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    throw told(ChannelError, "Enter the address of BlueBubbles Server, such as http://127.0.0.1:1234.", undefined, true);
  }
  if (url.protocol !== "https:" && !(url.protocol === "http:" && LOOPBACK.has(url.hostname))) {
    throw told(ChannelError, "Use an address on this computer, or one that starts with https.", undefined, true);
  }
  if (url.username || url.password || url.search || url.hash) throw told(ChannelError, "Enter the address alone, without a password or other parts.", undefined, true);
  return url.href.replace(/\/+$/, "");
}

/** Anyone can fake the sender of an SMS. Newer versions of macOS call a chat "any" that can hold both, so each message is checked too. */
const IMESSAGE = "iMessage";
const mayBeIMessage = (guid: string) => /^(imessage|any);/i.test(guid);
const people = (chat: Chat) => [...new Set((chat.participants ?? []).map(({ address }) => address?.trim() ?? "").filter(Boolean))];

const chatOf = (chat: Chat): ChannelChat => ({ id: chat.guid!, name: chat.displayName?.trim() || people(chat).join(", "), people: people(chat) });

/** iMessage, through the REST API of a BlueBubbles Server that the user runs on a Mac. https://docs.bluebubbles.app/server */
export class BlueBubbles implements ChannelConnector {
  readonly url: string;
  readonly echoes = true;

  constructor(url: string, private readonly password: string, private readonly request: typeof fetch = fetch) {
    this.url = bridgeUrl(url);
  }

  private async post<T>(path: string, body: object, timeoutMs: number, signal?: AbortSignal): Promise<T> {
    const url = new URL(`${this.url}/api/v1/${path}`);
    url.searchParams.set("password", this.password);
    const timeout = AbortSignal.timeout(timeoutMs);
    let response: Response;
    let data: unknown;
    try {
      response = await this.request(url, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
        // Following it would hand the password to another address.
        redirect: "error", signal: signal ? AbortSignal.any([timeout, signal]) : timeout,
      });
      data = ((await response.json()) as { data?: unknown } | null)?.data;
    } catch {
      // The cause is left out, because it can hold the address with the password.
      throw Object.assign(told(ChannelError, timeout.aborted ? "BlueBubbles Server did not answer in time." : "BlueBubbles Server cannot be reached. Check that it is running."), { unreached: true });
    }
    if (response.status === 401) throw Object.assign(told(ChannelError, "BlueBubbles Server refused the password.", undefined, true), { signIn: true });
    if (!response.ok) throw told(ChannelError, "BlueBubbles Server answered with error {status}.", { status: response.status }, response.status >= 400 && response.status < 500);
    return data as T;
  }

  private async list<T>(path: string, body: object, signal?: AbortSignal): Promise<T[]> {
    const data = await this.post<unknown>(path, body, READ_TIMEOUT_MS, signal);
    if (!Array.isArray(data)) throw told(ChannelError, "This address does not answer like BlueBubbles Server.");
    return data as T[];
  }

  async chats(): Promise<ChannelChat[]> {
    const chats = await this.list<Chat>("chat/query", { with: ["lastMessage"], limit: 1000 });
    return chats.filter(({ guid }) => guid && mayBeIMessage(guid)).slice(0, MAX_CHATS)
      .map(chatOf)
      .filter((chat) => chat.people.length);
  }

  async people(chatId: string, signal?: AbortSignal): Promise<string[]> {
    if (!mayBeIMessage(chatId)) return [];
    const [chat] = await this.list<Chat>("chat/query", { guid: chatId, limit: 1 }, signal);
    return chat?.guid === chatId ? people(chat) : [];
  }

  async start(): Promise<string> {
    // The server sorts by date only, and a message that arrived late has an old one.
    const newest = await this.list<Message>("message/query", { limit: PAGE, sort: "DESC" });
    return String(Math.max(0, ...newest.map(({ originalROWID }) => originalROWID ?? 0)));
  }

  async receive(chatId: string, cursor: string, since: number, signal?: AbortSignal): Promise<{ messages: ChannelMessage[]; cursor: string }> {
    const rows: Message[] = [];
    // By row, not by date, because a message can arrive late with an old date.
    const where = [
      { statement: "message.ROWID > :row", args: { row: Number(cursor) } },
      // The server compares the service of the message itself, which it does not send along.
      { statement: "message.service = :service", args: { service: IMESSAGE } },
    ];
    let page: Message[];
    do {
      page = await this.list<Message>("message/query", { chatGuid: chatId, with: ["attachments"], convertAttachments: false, where, after: since, sort: "ASC", limit: PAGE, offset: rows.length }, signal);
      rows.push(...page);
    } while (page.length === PAGE);
    // On a new Mac or with a new database, the numbers begin again below the place. Then everything since `since` is read once more. What was answered is known by its id.
    if (!rows.length && Number(cursor) > 0) {
      const reached = await this.list<Message>("message/query", { where: [{ statement: "message.ROWID > :row", args: { row: Number(cursor) - 1 } }], limit: 1 }, signal);
      if (!reached.length) return this.receive(chatId, "0", since, signal);
    }
    const last = rows.reduce((max, { originalROWID }) => Math.max(max, originalROWID ?? 0), Number(cursor));
    return {
      cursor: String(last),
      messages: rows.filter(({ guid, isFromMe, handle, itemType, associatedMessageGuid, dateRetracted }) =>
        guid && !isFromMe && handle?.service === IMESSAGE && !itemType && !associatedMessageGuid && !dateRetracted,
      ).map((message) => {
        const { guid, text, handle, dateCreated } = message, attachments = attachedTo(message);
        return {
          id: guid!, sender: handle?.address?.trim() ?? "", text: (text ?? "").replaceAll(PLACE, "").trim(), sentAt: dateCreated ?? 0, ...(attachments.length && { attachments }),
        };
      }),
    };
  }

  /** BlueBubbles has no way to ask who wrote without what they wrote. The text is not looked at and gone when this returns. */
  async others(since: number, known: (chatId: string) => boolean, signal?: AbortSignal): Promise<ChannelOther[]> {
    const rows = await this.list<Message>("message/query", { with: ["chats"], where: [{ statement: "message.service = :service", args: { service: IMESSAGE } }], after: since, sort: "DESC", limit: PAGE }, signal);
    const ids = new Set(rows.filter(({ isFromMe, handle, itemType, associatedMessageGuid }) => !isFromMe && handle?.service === IMESSAGE && !itemType && !associatedMessageGuid)
      .flatMap(({ chats }) => (chats ?? []).map(({ guid }) => guid ?? "")).filter((guid) => mayBeIMessage(guid) && !known(guid)));
    const found: ChannelOther[] = [];
    for (const id of [...ids].slice(0, MAX_OTHERS)) {
      const [chat] = await this.list<Chat>("chat/query", { guid: id, limit: 1 }, signal);
      if (chat?.guid === id && people(chat).length) found.push({ chat: chatOf(chat) });
    }
    return found;
  }

  async send(chatId: string, text: string, signal?: AbortSignal): Promise<void> {
    await this.post("message/text", { chatGuid: chatId, message: text, method: "apple-script", tempGuid: randomUUID() }, SEND_TIMEOUT_MS, signal);
  }
}
