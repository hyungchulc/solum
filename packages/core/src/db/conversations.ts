import { randomUUID } from "node:crypto";
import type { ChatWeb } from "../models/chatSources.js";
import type { ToolStep } from "../models/chatTools.js";
import type { Routing } from "../models/routing.js";
import { addColumn, type OneDb } from "./oneDb.js";
import { told } from "../texts.js";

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
`;

const TITLE_LENGTH = 80;
const LIST_LIMIT = 500;
/** About 6,000 tokens. Enough for a long talk, and small enough for every model. */
const HISTORY_CHARS = 24_000;

export interface Conversation {
  id: string;
  title: string;
  pinned: boolean;
  /** Missing when the chat follows the default of the workspace. */
  modelId?: string;
  onDevice: boolean;
  /** The user wants it in the forest that Solum is an agent of. Only for one that takes the chats that are asked for. */
  forest?: boolean;
  createdAt: string;
  updatedAt: string;
}

/** A message with its answer. A message that got no answer is not kept. */
export interface ConversationTurn {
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
  /** The tools that were used for it, also when the user declined them. */
  tools?: ToolStep[];
  context: string[];
  files: { id: string; name: string }[];
  createdAt: string;
}

export interface EarlierMessage {
  from: "user" | "assistant";
  text: string;
}

export type NewTurn = Omit<ConversationTurn, "createdAt"> & { modelId?: string };

export class Conversations {
  constructor(private readonly db: OneDb, private readonly now: () => Date = () => new Date()) {
    db.sqlite.exec(TABLES);
    addColumn(db, "conversations", "forest", "INTEGER NOT NULL DEFAULT 0");
    addColumn(db, "conversation_turns", "rules", "TEXT");
    addColumn(db, "conversation_turns", "web", "TEXT");
    addColumn(db, "conversation_turns", "tools", "TEXT");
    // Which forest has it.
    addColumn(db, "conversation_turns", "forest", "TEXT");
  }

  /** Pinned ones first, then the newest. With words, only those that hold all of them in the title or a message. */
  list(query = ""): Conversation[] {
    const words = query.trim().split(/\s+/).filter(Boolean).map((word) => `%${word.replace(/[\\%_]/g, "\\$&")}%`);
    const holds = words.map(() => `(title LIKE ? ESCAPE '\\' OR EXISTS (
      SELECT 1 FROM conversation_turns WHERE conversation_id = conversations.id AND (message LIKE ? ESCAPE '\\' OR reply LIKE ? ESCAPE '\\')))`);
    return this.db.sqlite.prepare(`SELECT * FROM conversations ${holds.length ? "WHERE " + holds.join(" AND ") : ""}
      ORDER BY pinned DESC, updated_at DESC, rowid DESC LIMIT ${LIST_LIMIT}`)
      .all(...words.flatMap((word) => [word, word, word])).map(toConversation);
  }

  get(id: string): Conversation | null {
    const row = this.db.sqlite.prepare("SELECT * FROM conversations WHERE id = ?").get(id);
    return row ? toConversation(row) : null;
  }

  turns(id: string): ConversationTurn[] {
    return this.db.sqlite.prepare("SELECT * FROM conversation_turns WHERE conversation_id = ? ORDER BY id").all(id).map(toTurn);
  }

  /**
   * What goes along with the next message, oldest first. Turns that the user wanted to keep on this computer are left out
   * unless this message stays here too. When it gets too long, the oldest turns are left out.
   */
  history(id: string, onDevice: boolean): EarlierMessage[] {
    const turns = this.turns(id).filter((turn) => onDevice || !turn.onDevice).reverse();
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
    return kept.reverse().flatMap(({ message, reply }) => [{ from: "user", text: message }, { from: "assistant", text: reply }] as const);
  }

  /** Without an id, this starts a conversation. Null when the user deleted it while the model was answering. */
  add(id: string | undefined, { modelId, ...turn }: NewTurn): Conversation | null {
    const at = this.now().toISOString();
    return this.db.transaction(() => {
      const onDevice = turn.onDevice ? 1 : 0;
      const conversation = id ?? randomUUID();
      if (id === undefined) {
        const [line = ""] = turn.message.trim().split("\n");
        this.db.sqlite.prepare("INSERT INTO conversations (id, title, model, on_device, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)")
          .run(conversation, cut(line, TITLE_LENGTH), modelId ?? null, onDevice, at, at);
      } else if (!this.db.sqlite.prepare("UPDATE conversations SET model = ?, on_device = ?, updated_at = ? WHERE id = ?")
        .run(modelId ?? null, onDevice, at, id).changes) return null;
      this.db.sqlite.prepare(`INSERT INTO conversation_turns (conversation_id, message, reply, model_used, on_device, routing, context, files, created_at, rules, web, tools)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(conversation, turn.message, turn.reply, turn.modelUsed, onDevice,
        turn.routing ? JSON.stringify(turn.routing) : null, JSON.stringify(turn.context), JSON.stringify(turn.files), at,
        turn.rules ? JSON.stringify(turn.rules) : null, turn.web ? JSON.stringify(turn.web) : null, turn.tools ? JSON.stringify(turn.tools) : null);
      return this.get(conversation);
    });
  }

  update(id: string, { title, pinned, forest }: { title?: string; pinned?: boolean; forest?: boolean }): Conversation | null {
    const name = title?.trim();
    if (title !== undefined && !name) throw told(TypeError, "The title must not be empty.");
    this.db.sqlite.prepare("UPDATE conversations SET title = coalesce(?, title), pinned = coalesce(?, pinned), forest = coalesce(?, forest) WHERE id = ?")
      .run(name === undefined ? null : cut(name, TITLE_LENGTH), pinned === undefined ? null : Number(pinned), forest === undefined ? null : Number(forest), id);
    return this.get(id);
  }

  /** With the files that were attached in it, unless a record or another conversation has them too. */
  delete(id: string): boolean {
    const deleted = this.db.transaction(() => {
      const files = this.turns(id).flatMap((turn) => turn.files.map((file) => file.id));
      if (!this.db.sqlite.prepare("DELETE FROM conversations WHERE id = ?").run(id).changes) return false;
      const remove = this.db.sqlite.prepare(`DELETE FROM attachments WHERE id = ? AND record_id IS NULL AND NOT EXISTS (
        SELECT 1 FROM conversation_turns, json_each(files) WHERE json_extract(value, '$.id') = attachments.id)`);
      for (const file of files) remove.run(file);
      return true;
    });
    if (deleted) this.db.removeDeletedFiles();
    return deleted;
  }
}

/** Never in the middle of a character. */
const cut = (text: string, length: number) => {
  const characters = [...text];
  return characters.length > length ? characters.slice(0, length - 1).join("") + "…" : text;
};

type Row = Record<string, unknown>;

const toConversation = (row: Row): Conversation => ({
  id: row.id as string, title: row.title as string, pinned: row.pinned === 1,
  ...(row.model !== null && { modelId: row.model as string }),
  onDevice: row.on_device === 1, ...(row.forest === 1 && { forest: true }), createdAt: row.created_at as string, updatedAt: row.updated_at as string,
});

const toTurn = (row: Row): ConversationTurn => ({
  message: row.message as string, reply: row.reply as string, modelUsed: row.model_used as string, onDevice: row.on_device === 1,
  ...(row.routing !== null && { routing: JSON.parse(row.routing as string) as Routing }),
  ...(row.rules !== null && { rules: JSON.parse(row.rules as string) as number[] }),
  ...(row.web !== null && { web: JSON.parse(row.web as string) as ChatWeb }),
  ...(row.tools !== null && { tools: JSON.parse(row.tools as string) as ToolStep[] }),
  context: JSON.parse(row.context as string) as string[], files: JSON.parse(row.files as string) as ConversationTurn["files"],
  createdAt: row.created_at as string,
});
