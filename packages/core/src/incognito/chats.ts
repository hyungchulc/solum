import { randomUUID } from "node:crypto";
import { historyOf, titleOfChat, type Conversation, type ConversationTurn, type EarlierMessage, type NewTurn } from "../db/conversations.js";
import type { AttachmentMeta } from "../types.js";
import type { IncognitoSession } from "./session.js";

/** Attached files of all incognito chats together. They are in the memory of solumd. */
export const INCOGNITO_FILE_BYTES = 200 * 1024 * 1024;
/** A file that was attached and never sent, such as from a window that was closed, goes after this. */
const UNUSED_MS = 3_600_000;

export interface HeldChat extends Conversation { incognito: true; /** How many messages with their answers. */ turns: number }
/** Only numbers, so that telling what was discarded does not tell what it was. */
export interface Discarded { chats: number; turns: number; files: number; /** Questions whose answer was still on its way. */ unanswered: number }

/** For the app. */
export interface IncognitoState {
  /** Missing while Solum is not incognito. There can still be single incognito chats. */
  session?: IncognitoSession & { /** solumd has started again since, so the chats from before that are gone already. */ restarted?: true };
  chats: HeldChat[];
  /** What leaving would discard. */
  holds: Discarded;
  /** Stands for exactly this. Leaving needs it. */
  mark: string;
}

/** What was at work when a session began and had to end, so that the user can be told. */
export interface IncognitoEnded { recording: boolean; import: boolean; jobs: number; /** Calls of tools that waited for a yes. */ calls: number }

interface Held { conversation: Conversation & { incognito: true }; turns: ConversationTurn[] }
interface HeldFile { meta: AttachmentMeta; bytes: Buffer; at: number; used: boolean }

/** A question to an incognito chat, from before it is sent until its answer is there. */
export interface HeldQuestion {
  /** Aborts when the chat or the session ends, so that the program of the model ends too. */
  signal: AbortSignal;
  /** Null when the chat was ended meanwhile. Then nothing of the answer is held anywhere. */
  answer(turn: NewTurn): HeldChat | null;
  close(): void;
}

/**
 * The incognito chats and their files. They are nowhere but in here: no table, no file, no log. So they end with the process, and an
 * answer that comes after its chat has ended finds nothing to go to.
 */
export class IncognitoChats {
  private readonly chats = new Map<string, Held>();
  private readonly files = new Map<string, HeldFile>();
  private readonly open = new Map<AbortController, string>();
  private period = new AbortController();
  /** Goes up with everything that comes in or goes, so that a yes to discarding is for what was shown. */
  version = 0;

  /** A session that is older than this had chats before that are gone. */
  readonly startedAt: string;

  constructor(private readonly now: () => number = Date.now) { this.startedAt = new Date(now()).toISOString(); }

  /** Aborts when the session ends. */
  get signal(): AbortSignal { return this.period.signal; }

  private shown({ conversation, turns }: Held): HeldChat { return { ...conversation, turns: turns.length }; }

  /** The newest first. */
  list(): HeldChat[] {
    return [...this.chats.values()].map((held) => this.shown(held)).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  get(id: string): HeldChat | null {
    const held = this.chats.get(id);
    return held ? this.shown(held) : null;
  }

  turns(id: string): ConversationTurn[] { return this.chats.get(id)?.turns ?? []; }
  history(id: string, onDevice: boolean): EarlierMessage[] { return historyOf(this.turns(id), onDevice); }

  rename(id: string, title: string): HeldChat | null {
    const held = this.chats.get(id);
    if (!held) return null;
    held.conversation.title = titleOfChat(title);
    return this.shown(held);
  }

  ask(id?: string): HeldQuestion {
    const stop = new AbortController(), chat = id ?? randomUUID();
    this.open.set(stop, chat);
    return {
      signal: stop.signal,
      answer: ({ modelId, ...turn }) => {
        if (stop.signal.aborted || (id !== undefined && !this.chats.has(id))) return null;
        this.open.delete(stop);
        const at = new Date(this.now()).toISOString();
        const held = this.chats.get(chat) ?? { conversation: { id: chat, title: titleOfChat(turn.message), pinned: false, onDevice: turn.onDevice, incognito: true as const, createdAt: at, updatedAt: at }, turns: [] };
        held.turns.push({ ...turn, createdAt: at });
        const { modelId: _, ...before } = held.conversation;
        held.conversation = { ...before, ...(modelId !== undefined && { modelId }), onDevice: turn.onDevice, updatedAt: at };
        for (const file of turn.files) { const kept = this.files.get(file.id); if (kept) kept.used = true; }
        this.chats.set(chat, held);
        this.version++;
        return this.shown(held);
      },
      close: () => { this.open.delete(stop); },
    };
  }

  /** False when it is too much for the memory. */
  attach({ name, mimeType = "application/octet-stream", kind = "file", bytes }: { name: string; mimeType?: string; kind?: AttachmentMeta["kind"]; bytes: Buffer }): AttachmentMeta | null {
    for (const [id, file] of this.files) if (!file.used && this.now() - file.at > UNUSED_MS) this.files.delete(id);
    if ([...this.files.values()].reduce((sum, file) => sum + file.bytes.byteLength, bytes.byteLength) > INCOGNITO_FILE_BYTES) return null;
    const meta: AttachmentMeta = { id: randomUUID(), name, mimeType, kind, sizeBytes: bytes.byteLength, relativePath: "", uploadedAt: new Date(this.now()).toISOString() };
    this.files.set(meta.id, { meta, bytes, at: this.now(), used: false });
    this.version++;
    return meta;
  }

  file(id: string): { meta: AttachmentMeta; bytes: Buffer } | null { return this.files.get(id) ?? null; }

  /** With the files of a folder, which only its own list names. */
  detach(id: string): number {
    const file = this.files.get(id);
    if (!file) return 0;
    this.files.delete(id);
    this.version++;
    let inside: unknown = [];
    if (file.meta.kind === "folder") try { inside = JSON.parse(file.bytes.toString("utf8")); } catch { /* It names none. */ }
    return 1 + (Array.isArray(inside) ? inside : []).reduce((sum: number, item: { id?: unknown } | null) => sum + (typeof item?.id === "string" ? this.detach(item.id) : 0), 0);
  }

  /** Whether it was the user's own chat to end is known by its id, which only its window and the list have. */
  discard(id: string): Discarded | null {
    const held = this.chats.get(id);
    if (!held) return null;
    this.chats.delete(id);
    this.version++;
    const others = new Set([...this.chats.values()].flatMap(({ turns }) => turns.flatMap(({ files }) => files.map((file) => file.id))));
    const files = [...new Set(held.turns.flatMap((turn) => turn.files.map((file) => file.id)))].filter((file) => !others.has(file));
    return { chats: 1, turns: held.turns.length, files: files.reduce((sum, file) => sum + this.detach(file), 0), unanswered: this.stop((chat) => chat === id) };
  }

  private stop(which: (chat: string) => boolean): number {
    let stopped = 0;
    for (const [controller, chat] of this.open) if (which(chat)) { controller.abort(); this.open.delete(controller); stopped++; }
    return stopped;
  }

  counts(): Discarded {
    return { chats: this.chats.size, turns: [...this.chats.values()].reduce((sum, { turns }) => sum + turns.length, 0), files: this.files.size, unanswered: this.open.size };
  }

  /** Everything, and every answer that is on its way. */
  discardAll(): Discarded {
    const counts = this.counts();
    this.chats.clear();
    this.files.clear();
    this.version++;
    this.stop(() => true);
    this.period.abort();
    this.period = new AbortController();
    return counts;
  }
}
