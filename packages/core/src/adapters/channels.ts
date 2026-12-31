import type { ChannelAdapterInfo } from "../types.js";
import type { ChannelAttachment } from "./channelAttachments.js";

export interface ChannelChat {
  id: string;
  name: string;
  /** The addresses of everyone in it but Solum itself. */
  people: string[];
}

export interface ChannelMessage {
  id: string;
  sender: string;
  /** What was written, also below a picture. Empty when only `attachments` came. */
  text: string;
  /** What came with it that is not text. */
  attachments?: ChannelAttachment[];
  /** In milliseconds. */
  sentAt: number;
  /** The thread that it was written in. Its answer goes there too. */
  thread?: string;
}

/** A chat where somebody wrote whom Solum does not answer. Without a word of what they wrote. */
export interface ChannelOther {
  chat: ChannelChat;
  /** They wrote this and nothing else, and it looks like a code that Solum shows. */
  code?: string;
}

/** What a messenger has to offer. Everything else is the same for all of them. */
export interface ChannelConnector {
  /** Where the service of the user is. Empty for one that is the same for everybody. */
  readonly url: string;
  /**
   * The service gives each message to one reader only, so nobody else may look while a chat is connected. More than one chat of it
   * share one connector for as long as each of them stays as it is.
   */
  readonly oneReader?: boolean;
  /** In a chat of the user with themselves, everything that is sent there comes back as received. */
  readonly echoes?: boolean;
  chats(): Promise<ChannelChat[]>;
  /** Who can read the chat at this moment. Empty when it is gone. */
  people(chatId: string, signal?: AbortSignal): Promise<string[]>;
  /** The place after the newest message. `shared` means that another chat is answered over the same login, so nothing may be taken from it. */
  start(chatId: string, shared?: boolean): Promise<string>;
  /**
   * New messages of other people with a text or something attached, and the place to go on from. `since` is in milliseconds. Leaves
   * out reactions, edits, notes of the service, and every message that the service does not show to come from its sender. `along` are
   * the places of the other chats that share this connector: what comes after them is still wanted.
   */
  receive(chatId: string, cursor: string, since: number, signal?: AbortSignal, along?: readonly string[]): Promise<{ messages: ChannelMessage[]; cursor: string }>;
  /** Where people wrote after `since` to whom Solum does not answer, but not the chats that are `known`. Asked after `receive`. */
  others?(since: number, known: (chatId: string) => boolean, signal?: AbortSignal): Promise<ChannelOther[]>;
  /** For a service with a longest message. Each part is sent by itself, and only while the user still wants that. */
  parts?(text: string): string[];
  send(chatId: string, text: string, signal?: AbortSignal, thread?: string): Promise<void>;
  /** For a service that hands messages over by itself. It is kept from one check to the next, and this ends its connection. */
  close?(): void;
}

/** Its message is for the user, and never holds a password. */
export class ChannelError extends Error {
  /** Nobody took the connection or answered in time. */
  unreached?: true;
  /** It does not take the token or the password any more, or gives too few rights, so only the user can go on. */
  signIn?: true;

  /** `refused` means that the service did nothing, and `waitMs` that it takes the same again after that time. */
  constructor(message: string, readonly refused = false, readonly waitMs?: number) {
    super(message);
  }
}

/** The messengers that Solum knows. What is connected comes from ChannelRuntime. */
export function getDefaultChannelAdapters(): ChannelAdapterInfo[] {
  const state = { available: false, configured: false, enabled: false };
  return [
    { ...state, id: "imessage", name: "iMessage", protocol: "BlueBubbles Server", docsUrl: "https://bluebubbles.app/install" },
    { ...state, id: "telegram", name: "Telegram", protocol: "Telegram Bot API", docsUrl: "https://core.telegram.org/bots/api" },
    { ...state, id: "slack", name: "Slack", protocol: "Slack Socket Mode", docsUrl: "https://docs.slack.dev/apis/events-api/using-socket-mode/" },
    { ...state, id: "whatsapp", name: "WhatsApp", protocol: "WhatsApp Cloud API", docsUrl: "https://developers.facebook.com/docs/whatsapp/cloud-api/" },
  ];
}
