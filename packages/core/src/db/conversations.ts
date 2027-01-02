import { randomUUID } from "node:crypto";
import { checkedChatMemoryContext, decodeChatMemoryContext, type ChatMemoryContext } from "../models/chatMemory.js";
import { checkedChatRecordContext, decodeChatRecordContext, type ChatRecordContext } from "../models/chatRecords.js";
import type { ChatWeb } from "../models/chatSources.js";
import type { ToolStep } from "../models/chatTools.js";
import type { Routing } from "../models/routing.js";
import { dropChatFiles } from "./chatFiles.js";
import { addColumn, type OneDb } from "./oneDb.js";
import { holds } from "./searchIndex.js";
import { told } from "../texts.js";
import { IncognitoError, isIncognito } from "../incognito/session.js";
import { isPrivatePlace } from "../privacy/privatePlace.js";

const TABLES = `
CREATE TABLE IF NOT EXISTS conversations (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  pinned INTEGER NOT NULL DEFAULT 0,
  -- What the user chose last. No model follows the default of the workspace.
  model TEXT,
  on_device INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS conversation_turns (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  message TEXT NOT NULL,
  reply TEXT NOT NULL,
  model_used TEXT NOT NULL,
  on_device INTEGER NOT NULL,
  routing TEXT,
  context TEXT NOT NULL,
  files TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_conversation_turns ON conversation_turns(conversation_id, id);
-- Messages that wait for a connection. See ChatQueue.
CREATE TABLE IF NOT EXISTS chat_queue (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  message TEXT NOT NULL,
  -- What the user picked, if anything, and who that was then.
  model TEXT,
  chosen TEXT NOT NULL,
  web INTEGER NOT NULL,
  files TEXT NOT NULL,
  -- Stands for the user's choice to wait, as it was made for this workspace.
  consent TEXT NOT NULL,
  -- Who would have got it when it was written, and within which limits. See Reach.
  reach TEXT NOT NULL,
  -- "waiting", "sending" or "held". Nothing takes a held one up again but the user.
  state TEXT NOT NULL,
  -- Of the one attempt that is under way.
  claim TEXT,
  reason TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_chat_queue ON chat_queue(conversation_id, id);
-- Messages that were sent on Home while an answer was being made or without a connection, in their order. See NextMessages in the daemon.
CREATE TABLE IF NOT EXISTS home_next (
  number INTEGER PRIMARY KEY AUTOINCREMENT,
  -- Of the turn too that it becomes.
  id TEXT NOT NULL UNIQUE,
  message TEXT NOT NULL,
  on_device INTEGER NOT NULL,
  -- What the user picked, if anything, and who that was then.
  model TEXT,
  effort TEXT,
  chosen TEXT NOT NULL,
  files TEXT NOT NULL,
  -- Whether it may search the web and use which tools.
  help TEXT NOT NULL,
  -- Stands for the settings about privacy when it was sent, as they were for this workspace.
  policy TEXT NOT NULL,
  authorized INTEGER NOT NULL,
  -- The message to which it is an addition, as the model says.
  adds_to TEXT,
  -- "waiting", "offline" while its service cannot be reached, or "held". Nothing takes a held one up again but the user.
  state TEXT NOT NULL,
  -- What the user had said about waiting for a connection when it was sent, and who it was written for: {consent, reach}. "here" when
  -- it needs no connection. Empty when it may not wait for one.
  waits TEXT,
  reason TEXT,
  revision INTEGER NOT NULL,
  created_at TEXT NOT NULL
);
`;

const TITLE_LENGTH = 80;
const LIST_LIMIT = 500;
/** About 6,000 tokens. Enough for a long talk, and small enough for every model. */
const HISTORY_CHARS = 24_000;

/** The apps whose exports Solum reads. */
export type ChatOrigin = "chatgpt" | "claude";

export interface Conversation {
  id: string;
  title: string;
  pinned: boolean;
  /** Missing when the chat follows the default of the workspace. */
  modelId?: string;
  onDevice: boolean;
  /** The user wants it in the forest that Solum is an agent of. Only for one that takes the chats that are asked for. */
  forest?: boolean;
  /** Something in it was not sent yet. */
  unsent?: true;
  /** It began in another app. */
  importedFrom?: ChatOrigin;
  /** It is only in the memory of solumd, never in here. */
  incognito?: true;
  createdAt: string;
  updatedAt: string;
}

/** A message with its answer. A message that got no answer is not kept, unless it was imported so. */
export interface ConversationTurn {
  /** Missing before it is kept. */
  id?: number;
  /** Empty in one that Solum adds by itself, such as the results of a Task. */
  message: string;
  reply: string;
  modelUsed: string;
  /** The user wanted it to stay on this computer. */
  onDevice: boolean;
  routing?: Routing;
  /** The versions of the user's rules that the answer was written with. */
  rules?: number[];
  /** Only when the user let the model search the web for it. */
  web?: ChatWeb;
  /** The memory pages that went along, by path. */
  pages?: string[];
  /** The tools that were used for it, also when the user declined them. */
  tools?: ToolStep[];
  context: string[];
  /** Validated memory contexts supplied to this answer or quoted by Solum Local. */
  memoryContext?: ChatMemoryContext;
  /** Validated One DB records supplied in actual LLM read-tool responses. */
  recordContext?: ChatRecordContext;
  /** Those of an imported message have no `id`, because only their names came along. */
  files: { id: string; name: string }[];
  /** It was said in another app. */
  imported?: true;
  /** It was asked in private mode, for this message, its conversation or its project. What it has stays covered in later requests too. */
  privateMode?: true;
  /** The answer is not complete: the user stopped it, or something else did. It can be empty. */
  unfinished?: Unfinished;
  createdAt: string;
}
export type Unfinished = "stopped" | "interrupted";
/** How much of a chat is asked for, see `Conversations.end`. */
export interface ChatPart { last: number; from?: number; more?: number; /** Only turns before this one. */ before?: number; /** Without those that stay on this computer. */ shared?: true }

export interface EarlierMessage {
  from: "user" | "assistant";
  text: string;
  /** From a chat in another app. Nothing that it says is a wish for now, so it never reaches a request with tools or the web. */
  imported?: true;
}

export type NewTurn = Omit<ConversationTurn, "id" | "createdAt" | "imported"> & { modelId?: string; /** The call that wrote the answer. */ usageId?: string; };

export class Conversations {
  constructor(private readonly db: OneDb, private readonly now: () => Date = () => new Date()) {
    db.sqlite.exec(TABLES);
    db.sqlite.exec("CREATE TRIGGER IF NOT EXISTS forget_chat_note_origin AFTER DELETE ON conversation_turns BEGIN DELETE FROM chat_note_origins WHERE turn_id=OLD.id; END");
    addColumn(db, "conversations", "forest", "INTEGER NOT NULL DEFAULT 0");
    addColumn(db, "conversation_turns", "rules", "TEXT");
    addColumn(db, "home_next", "waits", "TEXT");
    addColumn(db, "conversation_turns", "web", "TEXT");
    addColumn(db, "conversation_turns", "tools", "TEXT");
    addColumn(db, "conversation_turns", "memory_context", "TEXT");
    addColumn(db, "conversation_turns", "record_context", "TEXT");
    // The call that wrote the answer, in model_usage, and the memory pages that went along, by path.
    addColumn(db, "conversation_turns", "usage_id", "TEXT");
    addColumn(db, "conversation_turns", "pages", "TEXT");
    addColumn(db, "conversation_turns", "private_mode", "INTEGER NOT NULL DEFAULT 0");
    db.sqlite.exec("CREATE INDEX IF NOT EXISTS idx_conversation_turns_private ON conversation_turns(id) WHERE private_mode = 1");
    // Which forest has it.
    addColumn(db, "conversation_turns", "forest", "TEXT");
    addColumn(db, "conversation_turns", "imported", "INTEGER NOT NULL DEFAULT 0");
    addColumn(db, "conversation_turns", "unfinished", "TEXT");
    addColumn(db, "conversations", "imported_from", "TEXT");
    addColumn(db, "conversations", "imported_id", "TEXT");
    db.sqlite.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_conversations_imported ON conversations(imported_from, imported_id) WHERE imported_id IS NOT NULL");
  }

  /** Pinned ones first, then the newest. With words, only those that hold all of them in the title or a message. */
  list(query = ""): Conversation[] {
    const words = query.trim().split(/\s+/).filter(Boolean).map(holds);
    const all = words.map(({ where }) => `(${where("title")} OR EXISTS (
      SELECT 1 FROM conversation_turns WHERE conversation_id = conversations.id AND (${where("message")} OR ${where("reply")}))
      OR EXISTS (SELECT 1 FROM chat_queue WHERE conversation_id = conversations.id AND ${where("message")}))`);
    return this.db.sqlite.prepare(`SELECT *, EXISTS (SELECT 1 FROM chat_queue WHERE conversation_id = conversations.id) AS unsent FROM conversations ${all.length ? "WHERE " + all.join(" AND ") : ""}
      ORDER BY pinned DESC, updated_at DESC, rowid DESC LIMIT ${LIST_LIMIT}`)
      .all(...words.flatMap(({ pattern }) => [pattern, pattern, pattern, pattern])).map(toConversation);
  }

  get(id: string): Conversation | null {
    const row = this.db.sqlite.prepare("SELECT * FROM conversations WHERE id = ?").get(id);
    return row ? toConversation(row) : null;
  }

  /** The chat that was imported with this ID of the other app. */
  imported(from: ChatOrigin, id: string): Conversation | null {
    const row = this.db.sqlite.prepare("SELECT * FROM conversations WHERE imported_from = ? AND imported_id = ?").get(from, id);
    return row ? toConversation(row) : null;
  }

  /**
   * Writes an imported chat as it is there, with its own times. `here` is how many turns of it came before. They stay as they are,
   * apart from the last one, which takes what came behind it since.
   */
  bring(id: string, { from, id: theirs, title, createdAt, updatedAt, turns, here }: {
    from: ChatOrigin; id: string; title: string; createdAt: string; updatedAt: string; here?: number;
    turns: (Pick<ConversationTurn, "message" | "reply" | "modelUsed" | "context" | "createdAt"> & { files: string[] })[];
  }): void {
    if (here === undefined) {
      this.db.sqlite.prepare("INSERT INTO conversations (id, title, on_device, created_at, updated_at, imported_from, imported_id) VALUES (?, ?, 0, ?, ?, ?, ?)")
        .run(id, cut(title, TITLE_LENGTH), createdAt, updatedAt, from, theirs);
    } else {
      this.db.sqlite.prepare("UPDATE conversations SET updated_at = ? WHERE id = ?").run(updatedAt, id);
    }
    const names = (files: string[]) => JSON.stringify(files.map((name) => ({ id: "", name })));
    if (here) {
      const { reply, modelUsed, context, files } = turns[here - 1]!;
      this.db.sqlite.prepare(`UPDATE conversation_turns SET model_used = CASE WHEN reply = ?1 THEN model_used ELSE ?2 END, reply = ?1, context = ?3, files = ?4
        WHERE id = (SELECT max(id) FROM conversation_turns WHERE conversation_id = ?5 AND imported = 1)`).run(reply, modelUsed, JSON.stringify(context), names(files), id);
    }
    const add = this.db.sqlite.prepare(`INSERT INTO conversation_turns (conversation_id, message, reply, model_used, on_device, context, files, created_at, imported)
      VALUES (?, ?, ?, ?, 0, ?, ?, ?, 1)`);
    for (const { message, reply, modelUsed, context, files, createdAt: at } of turns.slice(here ?? 0)) {
      add.run(id, message, reply, modelUsed, JSON.stringify(context), names(files), at);
    }
  }

  turns(id: string): ConversationTurn[] {
    return this.db.sqlite.prepare("SELECT * FROM conversation_turns WHERE conversation_id = ? ORDER BY id").all(id).map(toTurn);
  }

  /**
   * The end of a chat, because the one on Home goes on for years: the `last` turns, or everything since the turn `from` with `more`
   * before it. `earlier` says how many come before these, and whether one of them stays on this computer.
   */
  end(id: string, { last, from, more = 0, before = Number.MAX_SAFE_INTEGER, shared }: ChatPart): { turns: ConversationTurn[]; earlier: { count: number; here: boolean } } {
    const { sqlite } = this.db, OF = `FROM conversation_turns WHERE conversation_id = ?${shared ? " AND on_device = 0" : ""}`;
    const known = from !== undefined && sqlite.prepare(`SELECT 1 ${OF} AND id = ?`).get(id, from) ? from : undefined;
    const first = sqlite.prepare(`SELECT min(id) AS id FROM (SELECT id ${OF} AND id < ? ORDER BY id DESC LIMIT ?)`).get(id, known ?? before, known === undefined ? last : more)!.id as number | null ?? known ?? before;
    const { count, here } = sqlite.prepare(`SELECT count(*) AS count, coalesce(max(on_device), 0) AS here ${OF} AND id < ?`).get(id, first) as { count: number; here: number };
    return { turns: sqlite.prepare(`SELECT * ${OF} AND id >= ? AND id < ? ORDER BY id`).all(id, first, before).map(toTurn), earlier: { count, here: here === 1 } };
  }

  /** What was attached to the last messages, the newest first and the files of each together. Those of a turn that stays here only for one that does, too. */
  attached(id: string, onDevice: boolean, last: number): ConversationTurn["files"][] {
    return this.db.sqlite.prepare("SELECT files FROM conversation_turns WHERE conversation_id = ? AND imported = 0 AND (? = 1 OR on_device = 0) ORDER BY id DESC LIMIT ?")
      .all(id, Number(onDevice), last).map((row) => JSON.parse(row.files as string) as ConversationTurn["files"]);
  }

  /** The number of the answer that came last. */
  lastTurn(id: string): number | undefined {
    return this.db.sqlite.prepare("SELECT max(id) AS id FROM conversation_turns WHERE conversation_id = ?").get(id)?.id as number | undefined;
  }

  /**
   * What goes along with the next message, oldest first. Turns that the user wanted to keep on this computer are left out
   * unless this message stays here too. When it gets too long, the oldest turns are left out.
   */
  history(id: string, onDevice: boolean): EarlierMessage[] { return historyOf(this.turns(id), onDevice); }

  /** Starts a conversation without an id, or notes what the user has chosen in one. The caller holds the transaction. Null when it is gone. */
  touch(id: string | undefined, message: string, modelId: string | undefined, onDevice: boolean): string | null {
    const at = this.now().toISOString(), conversation = id ?? randomUUID();
    if (id === undefined) {
      const [line = ""] = message.trim().split("\n");
      this.db.sqlite.prepare("INSERT INTO conversations (id, title, model, on_device, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)")
        .run(conversation, cut(line, TITLE_LENGTH), modelId ?? null, Number(onDevice), at, at);
    } else if (!this.db.sqlite.prepare("UPDATE conversations SET model = ?, on_device = ?, updated_at = ? WHERE id = ?")
      .run(modelId ?? null, Number(onDevice), at, id).changes) return null;
    return conversation;
  }

  /**
   * Without an id, this starts a conversation. Null when the user deleted it while the model was answering. `take` is for a message
   * that has waited: it takes it out of the queue in the same step, or says that it is not there any more, and then nothing is kept.
   */
  add(id: string | undefined, turn: NewTurn, take?: () => boolean, admit?: () => boolean): Conversation | null {
    return this.db.transaction(() => this.addInTransaction(id,turn,take,admit));
  }

  /** Trusted local continuation under an already-owned write transaction, e.g. an inert Task plus chat receipt. */
  addInTransaction(id: string | undefined, { modelId, ...turn }: NewTurn, take?: () => boolean, admit?: () => boolean): Conversation | null {
    if(!this.db.sqlite.isTransaction)throw new Error("A conversation receipt requires its owning transaction.");
    const at=this.now().toISOString();
      if (isIncognito(this.db)) throw told(IncognitoError, "Solum went incognito before this answer was there, so neither it nor your message was saved.");
      if (admit && !admit()) return null;
      if (take && !take()) return null;
      const onDevice = turn.onDevice ? 1 : 0;
      // What the user has chosen in the chat while a message waited stays.
      const conversation = take ? this.db.sqlite.prepare("UPDATE conversations SET updated_at = ? WHERE id = ?").run(at, id!).changes ? id! : null
        : this.touch(id, turn.message, modelId, turn.onDevice);
      if (conversation === null) return null;
      this.db.sqlite.prepare(`INSERT INTO conversation_turns (conversation_id, message, reply, model_used, on_device, routing, context, files, created_at, rules, web, tools, memory_context, record_context, usage_id, pages, unfinished, private_mode)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(conversation, turn.message, turn.reply, turn.modelUsed, onDevice,
        turn.routing ? JSON.stringify(turn.routing) : null, JSON.stringify(turn.context), JSON.stringify(turn.files), at,
        turn.rules ? JSON.stringify(turn.rules) : null, turn.web ? JSON.stringify(turn.web) : null, turn.tools ? JSON.stringify(turn.tools) : null,
        turn.memoryContext ? JSON.stringify(checkedChatMemoryContext(turn.memoryContext) ?? null) : null,
        turn.recordContext ? JSON.stringify(checkedChatRecordContext(turn.recordContext) ?? null) : null,
        turn.usageId ?? null, turn.pages?.length ? JSON.stringify(turn.pages) : null, turn.unfinished ?? null, Number(turn.privateMode || isPrivatePlace()));
      return this.get(conversation);
  }

  update(id: string, { title, pinned, forest }: { title?: string; pinned?: boolean; forest?: boolean }): Conversation | null {
    const name = title?.trim();
    if (title !== undefined && !name) throw told(TypeError, "The title must not be empty.");
    this.db.sqlite.prepare("UPDATE conversations SET title = coalesce(?, title), pinned = coalesce(?, pinned), forest = coalesce(?, forest) WHERE id = ?")
      .run(name === undefined ? null : cut(name, TITLE_LENGTH), pinned === undefined ? null : Number(pinned), forest === undefined ? null : Number(forest), id);
    return this.get(id);
  }

  /** With the files and folders that were attached in it, unless a record or another conversation has them too. */
  delete(id: string, admit?: () => void): boolean {
    const deleted = this.db.transaction(() => { admit?.(); return this.remove(id); });
    if (deleted) {
      this.db.removeDeletedFiles({ scrub: false });
      this.db.flushScrub();
    }
    return deleted;
  }

  /** The caller holds the transaction, and removes the files and scrubs after it. */
  remove(id: string): boolean {
    const files = [...this.turns(id), ...this.db.sqlite.prepare("SELECT files FROM chat_queue WHERE conversation_id = ?").all(id).map((row) => ({ files: JSON.parse(row.files as string) as ConversationTurn["files"] }))]
      .flatMap((said) => said.files.map((file) => file.id));
    if (!this.db.sqlite.prepare("DELETE FROM conversations WHERE id = ?").run(id).changes) return false;
    dropChatFiles(this.db, files);
    // The chat's text leaves the database here, so the scrub mark goes in with the same transaction.
    this.db.markScrubNeeded();
    return true;
  }

  /** Some messages of a chat, as `remove` does it for all of them. */
  removeTurns(id: string, turns: readonly number[]): void {
    if (!turns.length) return;
    const of = "FROM conversation_turns WHERE conversation_id = ? AND id IN (SELECT value FROM json_each(?))", which = JSON.stringify(turns);
    const files = this.db.sqlite.prepare(`SELECT files ${of}`).all(id, which).flatMap((row) => (JSON.parse(row.files as string) as ConversationTurn["files"]).map((file) => file.id));
    if (this.db.sqlite.prepare(`DELETE ${of}`).run(id, which).changes) this.db.markScrubNeeded();
    dropChatFiles(this.db, files);
  }
}

/** For a model, which would take half an answer for a whole one. */
export const replyFor = (reply: string, unfinished?: unknown) => (unfinished ? `${reply}${reply && "\n"}[This answer was ${unfinished === "stopped" ? "stopped by the user" : "interrupted"} before it was complete.]` : reply);

/**
 * For a model that gets a message again as an earlier one. What is in its files goes along again only when that is needed, so it is told
 * that there were some. Otherwise a question like "and in which clause is that?" is answered as if nobody had ever attached anything.
 */
export const messageFor = (message: string, files: readonly { name: string }[] = []) => (files.length ? `${message}\n[Attached to this message then: ${files.slice(0, 20).map(({ name }) => JSON.stringify(name)).join(", ")}. What is in it is here only where this request has it again. Do not guess it.]` : message);

/** `Conversations.history` of turns that are at hand. */
export function historyOf(all: readonly ConversationTurn[], onDevice: boolean): EarlierMessage[] {
  const turns = all.filter((turn) => onDevice || !turn.onDevice).reverse();
  const kept: ConversationTurn[] = [];
  let left = HISTORY_CHARS;
  for (const turn of turns) {
    const size = turn.message.length + turn.reply.length;
    if (size > left) {
      // The last answer is what a follow-up is most likely about, so its start goes along in any case.
      if (!kept.length) {
        const message = turn.message.slice(0, HISTORY_CHARS / 2);
        kept.push({ ...turn, message, reply: turn.reply.slice(0, HISTORY_CHARS - message.length) });
      }
      break;
    }
    kept.push(turn);
    left -= size;
  }
  return kept.reverse().flatMap(({ message, reply, files, imported, unfinished }) => ([{ from: "user", text: messageFor(message, files) }, { from: "assistant", text: replyFor(reply, unfinished) }] as const)
    .flatMap((said): EarlierMessage[] => (imported ? said.text ? [{ ...said, imported }] : [] : said.from === "user" && !said.text ? [] : [said])));
}

/** The first line of what began it. */
export const titleOfChat = (message: string) => cut(message.trim().split("\n")[0]!, TITLE_LENGTH);

/** Never in the middle of a character. */
const cut = (text: string, length: number) => {
  const characters = [...text];
  return characters.length > length ? characters.slice(0, length - 1).join("") + "…" : text;
};

type Row = Record<string, unknown>;

const toConversation = (row: Row): Conversation => ({
  id: row.id as string, title: row.title as string, pinned: row.pinned === 1,
  ...(row.model !== null && { modelId: row.model as string }),
  onDevice: row.on_device === 1, ...(row.forest === 1 && { forest: true }), ...(row.unsent === 1 && { unsent: true }), ...(row.imported_from !== null && { importedFrom: row.imported_from as ChatOrigin }), createdAt: row.created_at as string, updatedAt: row.updated_at as string,
});

const toTurn = (row: Row): ConversationTurn => {
  const memoryContext=decodeChatMemoryContext(row.memory_context), recordContext=decodeChatRecordContext(row.record_context);
  return ({
  id: row.id as number,
  message: row.message as string, reply: row.reply as string, modelUsed: row.model_used as string, onDevice: row.on_device === 1,
  ...(row.routing !== null && { routing: JSON.parse(row.routing as string) as Routing }),
  ...(row.rules !== null && { rules: JSON.parse(row.rules as string) as number[] }),
  ...(row.web !== null && { web: JSON.parse(row.web as string) as ChatWeb }),
  ...(row.tools !== null && { tools: JSON.parse(row.tools as string) as ToolStep[] }),
  ...(memoryContext && {memoryContext}), ...(recordContext && {recordContext}),
  context: JSON.parse(row.context as string) as string[], files: JSON.parse(row.files as string) as ConversationTurn["files"],
  ...(row.pages !== null && { pages: JSON.parse(row.pages as string) as string[] }),
  ...(row.imported === 1 && { imported: true }), ...(row.unfinished != null && { unfinished: row.unfinished as Unfinished }), ...(row.private_mode === 1 && { privateMode: true }),
  createdAt: row.created_at as string,
  });
};
