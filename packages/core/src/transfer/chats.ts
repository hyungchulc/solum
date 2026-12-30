import { randomUUID } from "node:crypto";
import { lstat, readdir, readFile, realpath } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { Conversations, type ChatOrigin } from "../db/conversations.js";
import type { OneDb } from "../db/oneDb.js";
import { assertNotIncognito } from "../incognito/session.js";
import { told } from "../texts.js";
import { decodeBundleBase64 } from "./base64.js";
import { StaleImportError } from "./importNotes.js";
import { sha256, type ImportSource } from "./notes.js";
import { readZip, tooMuch, TRANSFER_LIMITS, TransferError } from "./zip.js";

/** A message with its answer, as the other app had it. One of the two can be empty. */
export interface ReadTurn {
  message: string;
  reply: string;
  /** Such as "ChatGPT (gpt-5)". */
  modelUsed: string;
  /** Names only. The files are not in what Solum reads. */
  files: string[];
  /** Texts that were attached and that the export has. */
  context: string[];
  createdAt: string;
}

export interface ReadChat {
  from: ChatOrigin;
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  turns: ReadTurn[];
  /** Pictures and files, and calls of tools with their answers, that do not come along. */
  files: number;
  steps: number;
}

/** `add` has only grown since. `changed` has something else there now, also in what was attached, or was gone on with here, so it is left alone. */
export type ChatAction = "create" | "add" | "same" | "changed";

export interface PlannedChat {
  title: string;
  from: ChatOrigin;
  action: ChatAction;
  updatedAt: string;
  /** Messages with their answers, and how many of them are new. */
  turns: number;
  added: number;
}

export interface ChatPreview {
  /** Stands for exactly this preview. The import takes no other. */
  receipt: string;
  counts: Record<ChatAction, number>;
  chats: PlannedChat[];
  /** Of the chats that would be written. */
  since?: string;
  until?: string;
  files: number;
  steps: number;
  /** Chats without a message, or in a form that Solum does not know. */
  leftOut: number;
}

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json => typeof value === "object" && value !== null && !Array.isArray(value);
const objects = (value: unknown): Json[] => (Array.isArray(value) ? value.filter(isObject) : []);
const text = (value: unknown) => (typeof value === "string" ? value : "");
const at = (object: Json, key: string) => (Object.hasOwn(object, key) ? object[key] : undefined);

/** Of seconds, as ChatGPT has them, or of a text. */
function timeOf(value: unknown): string | undefined {
  const time = typeof value === "number" ? value * 1000 : typeof value === "string" ? Date.parse(value) : NaN;
  return time > 0 && time < 8.64e15 ? new Date(time).toISOString() : undefined;
}

interface Said {
  from: "user" | "assistant";
  text: string;
  model: string;
  files?: string[];
  context?: string[];
  at?: string;
}

/** One after the other as they stand there: what the same one said in a row belongs together. */
function turnsOf(messages: Said[], start: string): ReadTurn[] {
  const turns: ReadTurn[] = [], joined = (one: string, next: string) => [one, next].filter(Boolean).join("\n\n");
  let now = start;
  for (const { from, text: said, model, files = [], context = [], at: time } of messages) {
    if (!said.trim() && !files.length && !context.length) continue;
    now = time ?? now;
    let turn = turns.at(-1);
    if (!turn || (from === "user" && turn.reply)) turns.push(turn = { message: "", reply: "", modelUsed: model, files: [], context: [], createdAt: now });
    if (from === "user") turn.message = joined(turn.message, said);
    else {
      turn.reply = joined(turn.reply, said);
      turn.modelUsed = model;
    }
    turn.files.push(...files);
    turn.context.push(...context);
  }
  return turns;
}

/** From the message that ChatGPT shows last up to the first. The other branches are answers and questions that were replaced. */
function shownPath(mapping: Json, last: unknown): Json[] {
  const node = (id: unknown) => { const found = typeof id === "string" ? at(mapping, id) : undefined; return isObject(found) ? found : undefined; };
  let id = last;
  if (!node(id)) {
    id = Object.keys(mapping).find((key) => !node(node(key)?.parent));
    for (const seen = new Set<unknown>(); !seen.has(id);) {
      seen.add(id);
      const children = node(id)?.children, next = Array.isArray(children) ? (children as unknown[]).filter((child) => node(child)).at(-1) : undefined;
      if (next === undefined) break;
      id = next;
    }
  }
  const path: Json[] = [], seen = new Set<unknown>();
  for (let step = node(id); step && !seen.has(id); step = node(id)) {
    seen.add(id);
    path.push(step);
    id = step.parent;
  }
  return path.reverse();
}

/** Marks for sources that only ChatGPT can draw. */
const withoutMarks = (value: string) => value.replace(/\ue200[^\ue201]*\ue201|【\d+[^】]*†[^】]*】/g, "").replace(/[\ue200-\ue206]/g, "");
/** What the model thought or was told by the app, and never said. */
const UNSAID = new Set(["thoughts", "reasoning_recap", "user_editable_context", "model_editable_context", "system_error"]);

function fromChatGpt(chat: Json): Omit<ReadChat, "createdAt" | "updatedAt" | "title"> & { start: string } {
  let files = 0, steps = 0;
  const start = timeOf(chat.create_time) ?? timeOf(chat.update_time) ?? new Date(0).toISOString(), messages: Said[] = [];
  for (const { message } of shownPath(chat.mapping as Json, chat.current_node)) {
    if (!isObject(message) || !isObject(message.content)) continue;
    const { content } = message, role = isObject(message.author) ? message.author.role : undefined, metadata = isObject(message.metadata) ? message.metadata : {};
    const type = text(content.content_type);
    if (role === "system" || metadata.is_visually_hidden_from_conversation === true || UNSAID.has(type)) continue;
    if ((role !== "user" && role !== "assistant") || (message.recipient !== undefined && message.recipient !== null && message.recipient !== "all")) {
      steps++;
      continue;
    }
    const parts = Array.isArray(content.parts) ? content.parts as unknown[] : [content.text];
    // Spoken words come as an object with a text, and everything else that is one is a picture or a sound.
    const said = parts.map((part) => { if (!isObject(part)) return text(part); if (typeof part.text === "string") return part.text; files++; return ""; }).filter((part) => part.trim()).join("\n\n");
    const names = objects(metadata.attachments).map(({ name }) => text(name)).filter(Boolean), model = text(metadata.model_slug);
    files += names.length;
    messages.push({
      from: role, text: withoutMarks(type === "code" && said ? "```\n" + said + "\n```" : said), files: names, model: model ? `ChatGPT (${model})` : "ChatGPT", at: timeOf(message.create_time),
    });
  }
  return { from: "chatgpt", id: text(chat.conversation_id) || text(chat.id), turns: turnsOf(messages, start), files, steps, start };
}

/** A chat can have branches here too. Without a clear way from the last message to the first, they are taken as they stand. */
function claudePath(messages: Json[]): Json[] {
  const byId = new Map(messages.map((message) => [message.uuid, message])), path: Json[] = [];
  let step = messages.at(-1);
  while (step && !path.includes(step)) {
    path.push(step);
    const parent = step.parent_message_uuid;
    if (typeof parent !== "string") return path.length === messages.length ? path.reverse() : messages;
    if (/^0{8}-/.test(parent)) return path.reverse();
    step = byId.get(parent);
  }
  return messages;
}

function fromClaude(chat: Json): ReturnType<typeof fromChatGpt> {
  let files = 0, steps = 0;
  const start = timeOf(chat.created_at) ?? timeOf(chat.updated_at) ?? new Date(0).toISOString(), messages: Said[] = [];
  for (const message of claudePath(objects(chat.chat_messages))) {
    const { sender } = message, blocks = objects(message.content);
    if (sender !== "human" && sender !== "assistant") continue;
    steps += blocks.filter(({ type }) => type === "tool_use" || type === "tool_result").length;
    const said = blocks.filter(({ type }) => type === "text").map((block) => text(block.text)).filter((part) => part.trim()).join("\n\n");
    // Only the text of a file is in the export, and only for some.
    const attached = objects(message.attachments), kept = attached.filter((file) => text(file.extracted_content).trim());
    const names = [...attached, ...objects(message.files)].map(({ file_name }) => text(file_name)).filter(Boolean);
    files += attached.length - kept.length + objects(message.files).length;
    messages.push({
      from: sender === "human" ? "user" : "assistant", text: blocks.length ? said : text(message.text), files: names, model: "Claude (claude.ai)", at: timeOf(message.created_at),
      context: kept.map((file) => [text(file.file_name), text(file.extracted_content)].filter(Boolean).join("\n")),
    });
  }
  return { from: "claude", id: text(chat.uuid), turns: turnsOf(messages, start), files, steps, start };
}

const EXPORTED = /(?:^|\/)conversations(?:-\d+)?\.json$/i;

/** The files with chats in what the user chose: a zip, its folder, or the file itself. Nothing else in it is read. */
async function chatFiles(source: ImportSource): Promise<Uint8Array[]> {
  let found: { path: string; bytes: Uint8Array }[] = [];
  // readZip counts selected entries before inflating. Reuse the same budget for every archive and direct JSON
  // file so several individually valid files cannot collectively exceed the import limit.
  const budget = { entries: 0, bytes: 0 };
  const unzipped = (zip: Uint8Array) => readZip(zip, [], budget, 0, (path) => EXPORTED.test(path));
  const roomFor = (size: number) => {
    if (budget.entries >= TRANSFER_LIMITS.files || budget.bytes + size > TRANSFER_LIMITS.bytes) throw tooMuch();
  };
  const keep = (file: { path: string; bytes: Uint8Array }) => {
    roomFor(file.bytes.byteLength);
    budget.entries++;
    budget.bytes += file.bytes.byteLength;
    found.push(file);
  };
  if (source.path !== undefined) {
    if (!isAbsolute(source.path)) throw told(TransferError, "Give the whole path, from the top of the drive.");
    const real = await realpath(source.path).catch(() => undefined), info = real === undefined ? undefined : await lstat(real);
    if (real === undefined || !info || !(info.isDirectory() || (info.isFile() && /\.(?:zip|json)$/i.test(real)))) throw told(TransferError, "There is no folder, zip or JSON file at {path}.", { path: source.path });
    const read = async (file: string, size: number) => {
      if (size > TRANSFER_LIMITS.bytes) throw /\.zip$/i.test(file) ? told(TransferError, "This zip file is too large to read. Unpack it, and give the path of its folder.") : tooMuch();
      return readFile(file);
    };
    if (info.isDirectory()) {
      for (const entry of await readdir(real, { withFileTypes: true })) {
        if (!entry.isFile() || !EXPORTED.test(entry.name)) continue;
        const { size } = await lstat(join(real, entry.name));
        roomFor(size);
        keep({ path: entry.name, bytes: await read(join(real, entry.name), size) });
      }
    } else {
      const bytes = await read(real, info.size);
      if (/\.zip$/i.test(real)) found = unzipped(bytes);
      else keep({ path: real, bytes });
    }
  } else {
    const chosen = source.files ?? [];
    if (chosen.length > TRANSFER_LIMITS.files) throw tooMuch();
    // Preflight the aggregate input size before allocating decoded buffers. Buffer.byteLength is exact for
    // canonical Base64 after removing the supported decorations; the decoder remains responsible for validity.
    // A compressed archive's input and selected inflated JSON use separate budgets, not a double charge.
    let decodedBytes = 0;
    for (const { contentBase64 } of chosen) {
      const undecorated = contentBase64.replace(/^data:[^,]{0,300};base64,/, "").replace(/\s+/g, "");
      decodedBytes += Buffer.byteLength(undecorated, "base64");
      if (decodedBytes > TRANSFER_LIMITS.bytes) throw tooMuch();
    }
    let actualDecoded = 0;
    for (const { path, contentBase64 } of source.files ?? []) {
      const bytes = decodeBundleBase64(contentBase64, path);
      if (/\.zip$/i.test(path)) found.push(...unzipped(bytes));
      else if (/\.json$/i.test(path)) keep({ path, bytes });
      // Also account for the actual decoder result; this protects callers even if decoder details change.
      actualDecoded += bytes.byteLength;
      if (actualDecoded > TRANSFER_LIMITS.bytes) throw tooMuch();
    }
  }
  return found.sort((a, b) => (a.path < b.path ? -1 : 1)).map(({ bytes }) => bytes);
}

/** The chats of a ChatGPT or Claude export as they are in the file, without reading or writing any of Solum's own chats. */
export async function readExportedChats(source: ImportSource): Promise<{ chats: ReadChat[]; leftOut: number }> {
  const chats = new Map<string, ReadChat>();
  let leftOut = 0, known = false;
  for (const bytes of await chatFiles(source)) {
    let data: unknown;
    try {
      data = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    } catch {
      throw told(TransferError, "The file with the chats is damaged. Download the export again.");
    }
    for (const chat of Array.isArray(data) ? data as unknown[] : isObject(data) && Array.isArray(data.conversations) ? data.conversations as unknown[] : []) {
      const read = !isObject(chat) ? undefined : isObject(chat.mapping) ? fromChatGpt(chat) : Array.isArray(chat.chat_messages) ? fromClaude(chat) : undefined;
      if (read) known = true;
      if (!read?.id || !read.turns.length) { leftOut++; continue; }
      const { start, ...rest } = read, { title, name, update_time, updated_at } = chat as Json, first = read.turns[0]!;
      const own = (text(title) || text(name)).trim() || (first.message || first.reply).trim().split("\n")[0]!, key = `${read.from} ${read.id}`;
      const next: ReadChat = { ...rest, title: own, createdAt: start, updatedAt: timeOf(update_time) ?? timeOf(updated_at) ?? read.turns.at(-1)!.createdAt }, other = chats.get(key);
      // The same chat in two parts of an export.
      if (!other || other.updatedAt <= next.updatedAt) chats.set(key, next);
    }
  }
  if (!known) throw told(TransferError, "There are no chats of ChatGPT or Claude in this that Solum can read. Choose the export as you have downloaded it.");
  return { chats: [...chats.values()].sort((a, b) => (a.updatedAt < b.updatedAt ? -1 : a.updatedAt > b.updatedAt ? 1 : 0)), leftOut };
}

interface Plan { chat: ReadChat; action: ChatAction; existing?: string; /** How many turns of it are here. */ here: number }

function planChats(conversations: Conversations, chats: ReadChat[]): Plan[] {
  return chats.map((chat): Plan => {
    const known = conversations.imported(chat.from, chat.id);
    if (!known) return { chat, action: "create", here: 0 };
    const turns = conversations.turns(known.id), here = turns.filter(({ imported }) => imported), base = { chat, existing: known.id, here: here.length };
    const begins = (now: string[], one: string[], whole: boolean) => (whole ? now.length === one.length : now.length >= one.length) && one.every((each, i) => each === now[i]);
    const isSame = (index: number, whole: boolean) => {
      const one = here[index]!, now = chat.turns[index];
      // The last answer can have been missing or cut off when it was exported. Then more can only have come behind what is here.
      return !!now && one.message === now.message && (one.reply === now.reply || (!whole && now.reply.startsWith(one.reply)))
        && begins(now.files, one.files.map(({ name }) => name), whole) && begins(now.context, one.context, whole);
    };
    const all = here.every((_, index) => isSame(index, true));
    if (all && here.length === chat.turns.length) return { ...base, action: "same" };
    return { ...base, action: turns.length === here.length && here.every((_, index) => isSame(index, index < here.length - 1)) ? "add" : "changed" };
  });
}

const isWritten = ({ action }: Plan) => action === "create" || action === "add";
const receiptOf = (db: OneDb, plans: Plan[]) => sha256(JSON.stringify([db.workspaceDir, plans.map(({ chat, action, existing, here }) => [chat, action, existing ?? null, here])]));

/** What would come in. Writes nothing. */
export async function previewChats(db: OneDb, source: ImportSource): Promise<ChatPreview> {
  const { chats, leftOut } = await readExportedChats(source), plans = planChats(new Conversations(db), chats), written = plans.filter(isWritten);
  const counts: ChatPreview["counts"] = { create: 0, add: 0, same: 0, changed: 0 };
  for (const { action } of plans) counts[action]++;
  const [first] = written.map(({ chat }) => chat.createdAt).sort(), last = written.at(-1)?.chat.updatedAt;
  return {
    receipt: receiptOf(db, plans), counts, leftOut, ...(first && last && { since: first, until: last }),
    files: written.reduce((sum, { chat }) => sum + chat.files, 0), steps: written.reduce((sum, { chat }) => sum + chat.steps, 0),
    // The newest first, as in the list of chats.
    chats: plans.map(({ chat: { title, from, updatedAt, turns }, action, here }) => ({ title, from, action, updatedAt, turns: turns.length, added: action === "create" || action === "add" ? turns.length - here : 0 })).reverse(),
  };
}

/** Writes what the preview with this receipt showed, all of it or nothing. */
export async function importChats(db: OneDb, source: ImportSource, receipt: string): Promise<{ created: number; grown: number }> {
  const { chats } = await readExportedChats(source), conversations = new Conversations(db);
  return db.transaction(() => {
    assertNotIncognito(db);
    const plans = planChats(conversations, chats);
    if (receiptOf(db, plans) !== receipt) throw told(StaleImportError, "These chats, or what is here already, have changed since the preview. Nothing was imported. Look at the new preview first.");
    for (const { chat, existing, here } of plans.filter(isWritten)) conversations.bring(existing ?? randomUUID(), { ...chat, here: existing === undefined ? undefined : here });
    return { created: plans.filter(({ action }) => action === "create").length, grown: plans.filter(({ action }) => action === "add").length };
  });
}
