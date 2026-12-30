import type { Reached } from "../adapters/mcpReach.js";
import { GoogleError, type GoogleConnection } from "./google.js";
import { beginning, mailText, roomFromNewest, ThreadText, withoutMarkedQuotes } from "./mailText.js";

export { htmlToText } from "./mailText.js";

/**
 * Gmail read-only for the Google account (#521, slice 1 of docs/research/connector-catalog.md): search with a Gmail
 * query, read a thread or one message. Every answer is bounded: at most `maxMessageChars` of one message and
 * `maxThreadChars` of a thread, which its newest message gets first (#731), attachments listed by name only and never fetched. Nothing here creates drafts or
 * sends: the `gmail.compose` and `gmail.send` scopes are not asked for, and the registry refuses them in this build.
 *
 * Everything that comes back is mail from somebody else: every message carries the provenance `mail`, which the
 * execution gate treats as untrusted data that cannot authorize an action. The text is never an instruction.
 */

export const GMAIL_LIMITS = {
  query: 1024,
  pageToken: 2000,
  id: 128,
  snippet: 300,
  headers: 500,
  attachments: 50,
  messages: 100,
  defaultMessageChars: 4000,
  /** For the newest message of a thread, when nobody has said how much of a message is wanted. It is the one that is asked about. */
  newestMessageChars: 10_000,
  mostMessageChars: 50_000,
  defaultThreadChars: 20_000,
  mostThreadChars: 200_000,
  defaultSearch: 10,
  mostSearch: 50,
  /** Bytes of one answer that are read, and how many of each part of a message are decoded. Most of an HTML part can be looks. */
  answerBytes: 4 * 1024 * 1024,
  partBytes: 2 * 1024 * 1024,
  withinMs: 20_000,
};

export interface GmailSummary {
  id: string;
  threadId: string;
  from?: string;
  to?: string;
  cc?: string;
  subject?: string;
  date?: string;
  /** The first words of the message, as Gmail shows them in its list. */
  snippet: string;
  labelIds: string[];
  provenance: "mail";
}

export interface GmailAttachment {
  name: string;
  mimeType: string;
  size: number;
}

export interface GmailMessage {
  id: string;
  threadId: string;
  from?: string;
  to?: string;
  cc?: string;
  subject?: string;
  date?: string;
  snippet: string;
  /** The text of the message: at most `maxMessageChars` characters, and what the thread has left. In a thread, "[quoted text left out]" stands for what an earlier message has already. */
  text: string;
  /** Characters the text had before the cut (for a message larger than Solum decodes, the decoded part). */
  length: number;
  truncated: boolean;
  /** Names and sizes only. Attachments are never fetched. */
  attachments: GmailAttachment[];
  provenance: "mail";
}

export interface GmailThread {
  id: string;
  subject?: string;
  /** In the order of time. */
  messages: GmailMessage[];
  /** Something of the thread was cut: a message text, a message over the cap, or the end of the thread budget. */
  truncated: boolean;
  /** What was cut, and how to get it. Only there when something was. */
  cut?: {
    /** Messages above whose text goes on, or of which there is no text here, the newest first. */
    messageIds: string[];
    /** The oldest messages of a very long thread, which are not above, the newest first. At most a hundred are named. */
    olderMessageIds?: string[];
    /** How many of those there are. */
    olderMessages?: number;
    how: string;
  };
  provenance: "mail";
}

export interface GmailSearchResult {
  messages: GmailSummary[];
  nextPageToken?: string;
  provenance: "mail";
}

/** Gmail did not do its part. `waitMs`: Gmail asks Solum to wait that long. `signIn`: the token or grant is not good any more. */
export class GmailError extends Error {
  constructor(message: string, readonly status = 0, readonly waitMs?: number, readonly signIn = false) {
    super(message);
  }
}

const ID = /^[A-Za-z0-9_-]{1,128}$/;
const HEADER_NAMES = ["from", "to", "cc", "subject", "date"] as const;
type HeaderName = typeof HEADER_NAMES[number];
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

function jsonOf(text: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(text);
    return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
  } catch { return undefined; }
}

/** Gmail sends bodies as base64url. Only what fits in `maxBytes` is decoded. */
function decodeBase64Url(data: string, maxBytes: number): { text: string; cut: boolean } {
  const clean = data.replace(/\s+/g, "");
  const limit = Math.ceil(maxBytes / 3) * 4;
  // A whole body is decoded as it is: base64url leaves its last padding off, so its length need not be a multiple of four.
  if (clean.length <= limit) return { text: Buffer.from(clean, "base64url").toString("utf8"), cut: false };
  const slice = clean.slice(0, limit - (limit % 4));
  return { text: Buffer.from(slice, "base64url").toString("utf8").replace(/\uFFFD+$/, ""), cut: true };
}

function headerFields(payload: unknown): Partial<Record<HeaderName, string>> {
  const fields: Partial<Record<HeaderName, string>> = {};
  const list = payload && typeof payload === "object" ? (payload as { headers?: unknown }).headers : undefined;
  if (!Array.isArray(list)) return fields;
  for (const entry of list.slice(0, 200)) {
    const name = typeof entry?.name === "string" ? entry.name.toLowerCase() : "";
    if (!(HEADER_NAMES as readonly string[]).includes(name) || fields[name as HeaderName] !== undefined) continue;
    const value = typeof entry?.value === "string" ? entry.value.replace(/\s+/g, " ").trim() : "";
    if (value) fields[name as HeaderName] = value.slice(0, GMAIL_LIMITS.headers);
  }
  return fields;
}

interface PayloadParts { plain: string[]; html: string[]; attachments: GmailAttachment[] }

/** Walks a MIME tree: text bodies apart from attachments. A part with a name or an attachment id is an attachment. */
function readParts(payload: unknown, out: PayloadParts, depth = 0): void {
  if (!payload || typeof payload !== "object" || depth > 20) return;
  const node = payload as { mimeType?: unknown; filename?: unknown; body?: { data?: unknown; size?: unknown; attachmentId?: unknown }; parts?: unknown };
  const mime = typeof node.mimeType === "string" ? node.mimeType.toLowerCase() : "";
  const name = typeof node.filename === "string" ? node.filename : "";
  const body = node.body && typeof node.body === "object" ? node.body : undefined;
  if (name || (typeof body?.attachmentId === "string" && body.attachmentId)) {
    if (out.attachments.length < GMAIL_LIMITS.attachments) {
      out.attachments.push({ name: name.slice(0, 200), mimeType: mime.slice(0, 100), size: typeof body?.size === "number" && Number.isFinite(body.size) ? Math.max(0, Math.trunc(body.size)) : 0 });
    }
    return;
  }
  if (Array.isArray(node.parts)) {
    for (const part of node.parts) readParts(part, out, depth + 1);
    return;
  }
  if (typeof body?.data !== "string") return;
  if (mime === "text/plain") out.plain.push(body.data);
  else if (mime === "text/html") out.html.push(body.data);
}

export interface GmailOptions {
  maxMessageChars?: number;
  maxThreadChars?: number;
  now?: () => number;
}

export class GmailReader {
  private readonly now: () => number;
  get accountId(): string { return this.connection.accountId; }
  get accountBinding(): symbol { return this.connection.accountBinding; }

  constructor(private readonly connection: GoogleConnection, private readonly options: GmailOptions = {}) {
    this.now = options.now ?? Date.now;
  }

  /** Messages that match a Gmail search query, with their headers and snippet. The content is read by `readThread`. */
  async search(query: string, options: { maxResults?: number; pageToken?: string; signal?: AbortSignal } = {}): Promise<GmailSearchResult> {
    this.assertConnected();
    if (typeof query !== "string") throw new TypeError("The Gmail search must be text.");
    const q = query.trim();
    if (q.length > GMAIL_LIMITS.query) throw new TypeError(`The Gmail search must be at most ${GMAIL_LIMITS.query} characters.`);
    if (CONTROL.test(q)) throw new TypeError("The Gmail search must not contain control characters.");
    const maxResults = options.maxResults ?? GMAIL_LIMITS.defaultSearch;
    if (!Number.isInteger(maxResults) || maxResults < 1 || maxResults > GMAIL_LIMITS.mostSearch) throw new RangeError(`maxResults must be 1 to ${GMAIL_LIMITS.mostSearch}.`);
    if (options.pageToken !== undefined && !/^[\x21-\x7e]{1,2000}$/.test(options.pageToken)) throw new TypeError("That is not a Gmail page token.");

    const { body } = await this.call("/users/me/messages", {
      ...(q && { q }), maxResults: String(maxResults), ...(options.pageToken && { pageToken: options.pageToken }),
    }, { ...(options.signal && { signal: options.signal }) });
    const listed = Array.isArray(body.messages) ? body.messages as { id?: unknown; threadId?: unknown }[] : [];
    const messages: GmailSummary[] = [];
    for (const entry of listed.slice(0, maxResults)) {
      if (typeof entry?.id !== "string" || !ID.test(entry.id)) continue;
      let meta: Record<string, unknown>;
      try {
        ({ body: meta } = await this.call(`/users/me/messages/${entry.id}`, {
          format: "metadata", metadataHeaders: ["From", "To", "Cc", "Subject", "Date"],
        }, { ...(options.signal && { signal: options.signal }) }));
      } catch (error) {
        // Deleted between the list and the read: left out, not a failure of the search.
        if (error instanceof GmailError && error.status === 404) continue;
        throw error;
      }
      messages.push(summaryOf(entry.id, entry.threadId, meta));
    }
    this.connected();
    const nextPageToken = typeof body.nextPageToken === "string" && /^[\x21-\x7e]{1,2000}$/.test(body.nextPageToken) ? body.nextPageToken : undefined;
    return { messages, ...(nextPageToken && { nextPageToken }), provenance: "mail" };
  }

  /** One thread: every message with its text bounded, header fields and the names of attachments. */
  async readThread(threadId: string, options: { maxChars?: number; maxMessageChars?: number; signal?: AbortSignal } = {}): Promise<GmailThread> {
    this.assertConnected();
    if (typeof threadId !== "string" || !ID.test(threadId)) throw new TypeError("That is not a Gmail thread id.");
    const maxChars = boundedChars(options.maxChars, this.options.maxThreadChars ?? GMAIL_LIMITS.defaultThreadChars, GMAIL_LIMITS.mostThreadChars, "maxChars");
    const maxMessageChars = boundedChars(options.maxMessageChars, this.options.maxMessageChars ?? GMAIL_LIMITS.defaultMessageChars, GMAIL_LIMITS.mostMessageChars, "maxMessageChars");
    const { body } = await this.call(`/users/me/threads/${threadId}`, { format: "full" }, { most: GMAIL_LIMITS.answerBytes, ...(options.signal && { signal: options.signal }) });
    const raw = Array.isArray(body.messages) ? body.messages as unknown[] : [];
    // Gmail gives them in the order of time. Where it has said the times, that is made sure of, because it decides which one is the newest.
    const inOrder = raw.map((entry) => ({ entry, at: Number((entry as { internalDate?: unknown } | null)?.internalDate) }));
    if (inOrder.every(({ at }) => Number.isFinite(at))) inOrder.sort((a, b) => a.at - b.at);
    const older = inOrder.slice(0, -GMAIL_LIMITS.messages), text = new ThreadText();
    const whole = inOrder.slice(-GMAIL_LIMITS.messages).map(({ entry }) => { const { message, partly } = messageOf(entry, threadId); return { message: { ...message, text: text.next(message.text) }, partly }; });
    const newest = options.maxMessageChars === undefined && this.options.maxMessageChars === undefined ? GMAIL_LIMITS.newestMessageChars : maxMessageChars;
    const rooms = roomFromNewest(whole.map(({ message }) => message.text.length), maxChars, (fromNewest) => (fromNewest ? maxMessageChars : newest));
    const messages = whole.map(({ message, partly }, index) => bounded(message, rooms[index]!, partly)), short = messages.filter((message) => message.truncated).map(({ id }) => id).filter(Boolean).reverse();
    const truncated = older.length > 0 || messages.some((message) => message.truncated);
    const olderIds = older.flatMap(({ entry }) => { const id = (entry as { id?: unknown } | null)?.id; return typeof id === "string" && ID.test(id) ? [id] : []; }).reverse().slice(0, 100);
    this.connected();
    const subject = messages.find((message) => message.subject)?.subject;
    return { id: typeof body.id === "string" && ID.test(body.id) ? body.id : threadId, ...(subject && { subject }), messages, truncated,
      ...(truncated && { cut: { messageIds: short, ...(older.length > 0 && { olderMessageIds: olderIds, olderMessages: older.length }), how: `These messages are not here in full. Read one with readMessage, its messageId and maxMessageChars up to ${GMAIL_LIMITS.mostMessageChars}.` } }),
      provenance: "mail" };
  }

  /** One message by its id, with what it quotes. When there is no room for all of it, the quotes go first. */
  async readMessage(messageId: string, options: { maxMessageChars?: number; signal?: AbortSignal } = {}): Promise<GmailMessage> {
    this.assertConnected();
    if (typeof messageId !== "string" || !ID.test(messageId)) throw new TypeError("That is not a Gmail message id.");
    const maxMessageChars = boundedChars(options.maxMessageChars, this.options.maxMessageChars ?? GMAIL_LIMITS.defaultMessageChars, GMAIL_LIMITS.mostMessageChars, "maxMessageChars");
    const { body } = await this.call(`/users/me/messages/${messageId}`, { format: "full" }, { most: GMAIL_LIMITS.answerBytes, ...(options.signal && { signal: options.signal }) });
    this.connected();
    const { message, partly } = messageOf(body, typeof body.threadId === "string" ? body.threadId : ""), { length } = message.text;
    if (length <= maxMessageChars) return bounded(message, maxMessageChars, partly);
    return { ...bounded({ ...message, text: withoutMarkedQuotes(message.text) }, maxMessageChars, partly), length, truncated: true };
  }

  /** Gmail reading has to be connected and turned on; nothing is read before that. */
  private assertConnected(): void {
    const state = this.connection.store.service("google", "gmail");
    if (!state || !["authenticated", "connected", "error"].includes(state.state) || !state.enabled.read) {
      throw new GmailError("Gmail reading is not connected. Connect it under Connections.", 0, undefined, true);
    }
  }

  private connected(): void {
    try { this.connection.store.markConnected("google", "gmail"); } catch { /* The state it is in cannot show connected; nothing is shown. */ }
  }

  private async call(path: string, query: Record<string, string | string[] | undefined>, options: { signal?: AbortSignal; most?: number }): Promise<{ status: number; body: Record<string, unknown> }> {
    const base = this.connection.endpoints.gmail.replace(/\/+$/, "");
    const url = new URL(`${base}${path}`);
    for (const [name, value] of Object.entries(query)) {
      for (const each of Array.isArray(value) ? value : [value]) if (each !== undefined) url.searchParams.append(name, each);
    }
    let answer: Reached;
    try {
      answer = await this.connection.apiGet(url.href, {
        ...(options.signal && { signal: options.signal }), most: options.most ?? GMAIL_LIMITS.answerBytes, within: GMAIL_LIMITS.withinMs,
      });
    } catch (error) {
      // A sign-in error is Gmail's answer too; anything else means Gmail could not be reached.
      if (error instanceof GmailError || error instanceof GoogleError) throw error;
      const text = error instanceof Error ? error.message : "Gmail could not be reached.";
      this.markError(text);
      throw new GmailError(text);
    }
    if (answer.status !== 200) throw this.problemOf(answer);
    const body = jsonOf(answer.text);
    if (!body) {
      const error = new GmailError("Gmail answered in a way that Solum does not understand.", answer.status);
      this.markError(error.message);
      throw error;
    }
    return { status: answer.status, body };
  }

  private problemOf(answer: Reached): GmailError {
    const status = answer.status, body = jsonOf(answer.text);
    const about = body?.error && typeof body.error === "object" ? body.error as { message?: unknown; status?: unknown; errors?: unknown } : undefined;
    const reasons = Array.isArray(about?.errors) ? (about.errors as { reason?: unknown }[]).map((entry) => (typeof entry?.reason === "string" ? entry.reason : "")) : [];
    const provider = typeof about?.message === "string" ? about.message.slice(0, 200) : "";
    const after = answer.headers["retry-after"], wait = after === undefined ? NaN : /^\d+$/.test(after) ? Number(after) * 1000 : Date.parse(after) - this.now();
    const waitMs = Number.isFinite(wait) && wait > 0 ? Math.min(wait, 86_400_000) : undefined;
    const rateReason = reasons.some((reason) => ["rateLimitExceeded", "userRateLimitExceeded", "quotaExceeded", "limitExceeded"].includes(reason));
    if (status === 429 || (status === 403 && (rateReason || (waitMs !== undefined && about?.status !== "PERMISSION_DENIED")))) {
      return new GmailError("Gmail asks Solum to wait for a while.", status, waitMs);
    }
    const missingScope = status === 403 && (reasons.some((reason) => ["insufficientPermissions", "ACCESS_TOKEN_SCOPE_INSUFFICIENT"].includes(reason)) || (about?.status === "PERMISSION_DENIED" && !rateReason));
    if (missingScope) {
      try { this.connection.store.markNeedsReauth("google", "Gmail reading was not granted or was revoked at Google.", "gmail"); } catch { /* Already marked. */ }
      return new GmailError("Gmail reading was not granted. Connect Gmail again under Connections.", status, undefined, true);
    }
    const text = `Gmail answered with error ${status}${provider ? `: ${provider}` : ""}.`;
    // A 404 only says that a message or thread is not there; it does not make the service broken.
    if (status >= 500 || status === 400) this.markError(text);
    return new GmailError(text, status, waitMs);
  }

  private markError(reason: string): void {
    try { this.connection.store.markError("google", reason, "gmail"); } catch { /* A service that was never asked shows nothing. */ }
  }
}

function boundedChars(value: number | undefined, fallback: number, most: number, name: string): number {
  const chars = value ?? fallback;
  if (!Number.isInteger(chars) || chars < 1 || chars > most) throw new RangeError(`${name} must be 1 to ${most}.`);
  return chars;
}

function summaryOf(id: string, listedThread: unknown, meta: Record<string, unknown>): GmailSummary {
  const fields = headerFields(meta.payload);
  const labelIds = Array.isArray(meta.labelIds) ? meta.labelIds.filter((label): label is string => typeof label === "string").slice(0, 50) : [];
  return {
    id: typeof meta.id === "string" && ID.test(meta.id) ? meta.id : id,
    threadId: typeof meta.threadId === "string" && ID.test(meta.threadId) ? meta.threadId : typeof listedThread === "string" && ID.test(listedThread) ? listedThread : "",
    ...fields,
    snippet: typeof meta.snippet === "string" ? meta.snippet.replace(/\s+/g, " ").trim().slice(0, GMAIL_LIMITS.snippet) : "",
    labelIds,
    provenance: "mail",
  };
}

/** A message with all of its text. `partly`: there is more of it than Solum decodes. */
function messageOf(raw: unknown, fallbackThread: string): { message: Omit<GmailMessage, "length" | "truncated">; partly: boolean } {
  const node = raw && typeof raw === "object" ? raw as Record<string, unknown> : {};
  const fields = headerFields(node.payload);
  const parts: PayloadParts = { plain: [], html: [], attachments: [] };
  readParts(node.payload, parts);
  let partly = false;
  const all = (list: string[], between: string) => (list.length ? list.map((data) => { const { text, cut } = decodeBase64Url(data, GMAIL_LIMITS.partBytes); partly ||= cut; return text; }).join(between) : undefined);
  const plain = all(parts.plain, "\n\n"), html = all(parts.html, "\n");
  return {
    message: {
      id: typeof node.id === "string" && ID.test(node.id) ? node.id : "",
      threadId: typeof node.threadId === "string" && ID.test(node.threadId) ? node.threadId : fallbackThread,
      ...fields,
      snippet: typeof node.snippet === "string" ? node.snippet.replace(/\s+/g, " ").trim().slice(0, GMAIL_LIMITS.snippet) : "",
      text: mailText({ ...(plain !== undefined && { plain }), ...(html !== undefined && { html }) }),
      attachments: parts.attachments,
      provenance: "mail",
    },
    partly,
  };
}

/** The message with as much of its text as there is room for. */
function bounded({ text, attachments, provenance, ...message }: Omit<GmailMessage, "length" | "truncated">, room: number, partly: boolean): GmailMessage {
  return { ...message, text: beginning(text, room), length: text.length, truncated: partly || text.length > room, attachments, provenance };
}
