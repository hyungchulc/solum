import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { basename } from "node:path";
import { TransferError } from "../transfer/zip.js";
import { readExportedChats } from "../transfer/chats.js";
import { textOf, told, withText } from "../texts.js";
import { AgentHistoryError } from "./errors.js";
import { localHistory, sha256Hex, sourceIdOf, type AgentHistoryProvider, type HistoryComputer, type LocalHistory } from "./sources.js";

/**
 * Raw records as the agent programs wrote them. Nothing here runs a command or follows a link: tool calls and tool
 * output are text and data, marked `tool`, and are never read as something the owner said or approved.
 */

export type AgentRecordRole = "owner" | "agent" | "tool";

export interface ReadAgentRecord {
  /** Stable for this message of this source: `<provider>:<sessionId>:<messageId>`. */
  recordId: string;
  provider: AgentHistoryProvider;
  /** The session as the program names it (without the provider). */
  sessionId: string;
  /** The original time, as ISO 8601 in UTC. */
  at: string;
  role: AgentRecordRole;
  text: string;
  /** `<provider>:<file from the source root>:<line>`, or the chat and turn of an export. Never a home folder. */
  locator: string;
  /** The folder that the program worked in, as it wrote it down. Empty when it names none, such as in an export. */
  project: string;
}

export interface ScanOptions {
  /** Keeps no text of tool calls and tool output, and only counts them: for a destination that takes nothing but what was said. */
  speechOnly?: boolean;
}

export interface SourceScan {
  id: string;
  provider: AgentHistoryProvider;
  name: string;
  root: string;
  /** Of the files as they were read (or of the export's chats), so that an edit or an append changes the preview receipt. */
  contentHash: string;
  files: number;
  bytes: number;
  records: ReadAgentRecord[];
  /** Harness text, sidechains and subagents: not a conversation of the owner. */
  leftOut: number;
  /** Marked private or no-share by the source. */
  private: number;
  /** Lines that could not be read as a record. */
  malformed: number;
  /** Files of the source that could not be read. */
  unreadable: number;
  /** Tool calls and tool output that `speechOnly` has left out. */
  tools: number;
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const str = (value: unknown) => (typeof value === "string" ? value : "");

/** Only a complete date and time with a zone is a time; local time without one is not guessed. */
export function isoOf(value: unknown): string | undefined {
  if (typeof value === "number") {
    const ms = value < 1e12 ? value * 1000 : value;
    return Number.isFinite(ms) && ms > 0 && ms < 8.64e15 ? new Date(ms).toISOString() : undefined;
  }
  if (typeof value !== "string") return undefined;
  const text = value.trim();
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(text) || !/(?:Z|[+-]\d{2}:\d{2})$/.test(text)) return undefined;
  const time = Date.parse(text);
  return Number.isFinite(time) ? new Date(time).toISOString() : undefined;
}

/** What a program writes on a session or a record that must stay out: private, incognito or no-share. */
export function isPrivateMark(value: Record<string, unknown>): boolean {
  if (value.isPrivate === true || value.private === true || value.incognito === true) return true;
  if (value.noShare === true || value.no_share === true || value.share === false) return true;
  const visibility = str(value.visibility).toLowerCase();
  return visibility === "private" || visibility === "incognito" || visibility === "no-share" || visibility === "no_share";
}

/** One file is read whole. A larger one is counted as unreadable, before it takes all of the memory. */
const MAX_FILE = 400 * 1024 * 1024;
const MAX_TEXT = 100_000;
/** Keeps one huge tool output from becoming a record of its own size. */
export function limitedText(text: string): string {
  return text.length > MAX_TEXT ? text.slice(0, MAX_TEXT) + " …[truncated]" : text;
}

function contentText(value: unknown): string {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) {
    return value.map((part) => (isObject(part) ? (typeof part.text === "string" ? part.text : JSON.stringify(part)) : typeof part === "string" ? part : "")).filter((part) => part.trim()).join("\n");
  }
  if (isObject(value)) return JSON.stringify(value);
  return "";
}

const jsonText = (value: unknown) => (typeof value === "string" ? value : value === undefined ? "" : JSON.stringify(value));

interface Piece {
  role: AgentRecordRole;
  text: string;
}

function push(pieces: Piece[], role: AgentRecordRole, text: string) {
  if (text.trim()) pieces.push({ role, text: limitedText(text) });
}

/** The words that were said in one line of a Claude Code transcript, and the tool calls and results as data. */
function claudePieces(message: Record<string, unknown>, lineType: "user" | "assistant"): Piece[] {
  const pieces: Piece[] = [];
  const speech: AgentRecordRole = lineType === "assistant" ? "agent" : "owner";
  const content = message.content;
  if (typeof content === "string") {
    push(pieces, speech, content);
    return pieces;
  }
  if (!Array.isArray(content)) return pieces;
  for (const block of content) {
    if (typeof block === "string") {
      push(pieces, speech, block);
      continue;
    }
    if (!isObject(block)) continue;
    const kind = str(block.type);
    if (kind === "text") push(pieces, speech, str(block.text));
    else if (kind === "tool_use") push(pieces, "tool", `[tool_use ${str(block.name) || "tool"}] ${jsonText(block.input)}`);
    else if (kind === "tool_result") push(pieces, "tool", `[tool_result] ${contentText(block.content)}`);
    // thinking, redacted_thinking and pictures are not words that were said.
  }
  return pieces;
}

/**
 * What the programs themselves put into the place of the user's words: the state of the computer, instruction files, what a
 * slash command did. Nobody said that.
 */
const HARNESS = /^\s*(?:<(?:environment_context|user_instructions|permissions instructions|turn_aborted|system-reminder|command-(?:name|message|args)|local-command-[a-z]+|task-notification|bash-(?:input|stdout|stderr))\b|# AGENTS\.md instructions\b|Caveat: The messages below were generated by the user while running local commands|\[Request interrupted by user)/;

type ScanSink = Pick<SourceScan, "records" | "leftOut" | "private" | "malformed" | "tools"> & { speechOnly: boolean };

function emit(sink: ScanSink, provider: AgentHistoryProvider, sessionId: string, at: string, baseId: string, pieces: Piece[], locator: string, flags: { private?: boolean; leftOut?: boolean }, project = "") {
  if (!pieces.length) return;
  if (flags.leftOut) {
    sink.leftOut += pieces.length;
    return;
  }
  if (flags.private) {
    sink.private += pieces.length;
    return;
  }
  pieces.forEach(({ role, text }, index) => {
    if (role === "owner" && HARNESS.test(text)) {
      sink.leftOut++;
      return;
    }
    if (role === "tool" && sink.speechOnly) {
      sink.tools++;
      return;
    }
    const messageId = pieces.length === 1 ? baseId : `${baseId}#${index}`;
    sink.records.push({ recordId: `${provider}:${sessionId}:${messageId}`, provider, sessionId, at, role, text, locator, project });
  });
}

function parseLine(line: string): unknown {
  try {
    return JSON.parse(line) as unknown;
  } catch {
    return undefined;
  }
}

/** `~/.claude/projects/<project>/<session>.jsonl` (and its subagent files), which are append-only transcripts in a tree. */
function readClaudeFile(sink: ScanSink, rel: string, lines: string[]) {
  const fileSession = basename(rel, ".jsonl");
  lines.forEach((line, index) => {
    if (!line.trim()) return;
    const parsed = parseLine(line);
    if (parsed === undefined) {
      sink.malformed++;
      return;
    }
    if (!isObject(parsed)) {
      sink.malformed++;
      return;
    }
    const type = str(parsed.type);
    if (type !== "user" && type !== "assistant") return;
    if (!isObject(parsed.message)) return;
    const pieces = claudePieces(parsed.message, type);
    if (!pieces.length) return;
    const at = isoOf(parsed.timestamp);
    if (!at) {
      sink.malformed++;
      return;
    }
    const sessionId = str(parsed.sessionId) || fileSession;
    const message = parsed.message;
    const own = str(parsed.uuid) || (str(message.id) ? `${str(message.id)}:${index + 1}` : `line${index + 1}`);
    emit(sink, "claude-code", sessionId, at, own, pieces, `claude-code:${rel}:${index + 1}`, {
      leftOut: parsed.isSidechain === true || parsed.isMeta === true || parsed.isCompactSummary === true,
      private: isPrivateMark(parsed) || isPrivateMark(message),
    }, str(parsed.cwd));
  });
}

/** `~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl`: a session is one file, with its turns as response items. */
function readCodexFile(sink: ScanSink, rel: string, lines: string[]) {
  let sessionId = basename(rel, ".jsonl");
  let sessionPrivate = false;
  let project = "";
  let subagent = false;
  lines.forEach((line, index) => {
    if (!line.trim()) return;
    const parsed = parseLine(line);
    if (parsed === undefined || !isObject(parsed)) {
      sink.malformed++;
      return;
    }
    const type = str(parsed.type);
    const payload = isObject(parsed.payload) ? parsed.payload : undefined;
    if (type === "session_meta") {
      if (!payload) return;
      sessionId = str(payload.id) || str(payload.session_id) || sessionId;
      sessionPrivate = isPrivateMark(payload);
      project = str(payload.cwd);
      subagent = !!str(payload.parent_thread_id) || (isObject(payload.source) && isObject(payload.source.subagent)) || str(payload.thread_source) === "subagent";
      return;
    }
    // A session can go on in another folder.
    if (type === "turn_context" && payload && str(payload.cwd)) project = str(payload.cwd);
    if (type !== "response_item" || !payload) return;
    const payloadType = str(payload.type);
    const pieces: Piece[] = [];
    let messageId = `l${index + 1}`;
    if (payloadType === "message") {
      const role = str(payload.role);
      const target: AgentRecordRole | null = role === "user" ? "owner" : role === "assistant" ? "agent" : null;
      const blocks = Array.isArray(payload.content) ? payload.content : typeof payload.content === "string" ? [payload.content] : [];
      const texts: string[] = [];
      for (const block of blocks) {
        if (typeof block === "string") {
          if (block.trim()) texts.push(block);
          continue;
        }
        if (!isObject(block)) continue;
        const blockType = str(block.type);
        if (blockType === "input_text" || blockType === "output_text" || blockType === "text") {
          const text = str(block.text);
          if (text.trim()) texts.push(text);
        }
      }
      if (!texts.length) return;
      messageId = str(payload.id) || messageId;
      if (target === null) {
        // developer or system instructions: harness text, not the owner speaking.
        push(pieces, "owner", texts.join("\n\n"));
        emit(sink, "codex", sessionId, isoOf(parsed.timestamp) ?? "", messageId, pieces, `codex:${rel}:${index + 1}`, { leftOut: true });
        return;
      }
      push(pieces, target, texts.join("\n\n"));
    } else if (payloadType === "function_call" || payloadType === "custom_tool_call") {
      const args = payloadType === "function_call" ? jsonText(payload.arguments) : jsonText(payload.input);
      push(pieces, "tool", `[tool_call ${str(payload.name) || "tool"}] ${args}`);
      const call = str(payload.call_id);
      if (call) messageId = `${call}#call`;
    } else if (payloadType === "function_call_output" || payloadType === "custom_tool_call_output") {
      push(pieces, "tool", `[tool_result] ${contentText(payload.output)}`);
      const call = str(payload.call_id);
      if (call) messageId = `${call}#out`;
    } else {
      // reasoning, agent_message between subagents and other items are not the owner's conversation.
      return;
    }
    if (!pieces.length) return;
    const at = isoOf(parsed.timestamp);
    if (!at) {
      sink.malformed++;
      return;
    }
    emit(sink, "codex", sessionId, at, messageId, pieces, `codex:${rel}:${index + 1}`, {
      leftOut: subagent,
      private: sessionPrivate || isPrivateMark(parsed) || isPrivateMark(payload),
    }, project);
  });
}

function stateError({ state, reason, root, name }: LocalHistory): AgentHistoryError {
  if (state === "denied") return told(AgentHistoryError, "This agent history cannot be read: {folder}", { folder: root });
  if (reason === "not-a-folder") return new AgentHistoryError(`This is not the folder of an agent history: ${root}`);
  return told(AgentHistoryError, "There is no agent history of {name} at {folder}.", { name, folder: root });
}

/** Reads the records of Claude Code or Codex as they stand on this computer. Never writes to them. */
export async function scanLocal(provider: "claude-code" | "codex", computer: Required<HistoryComputer>, { speechOnly = false }: ScanOptions = {}): Promise<SourceScan> {
  const history = await localHistory(provider, computer);
  if (history.state !== "available") throw stateError(history);
  const sink: ScanSink = { records: [], leftOut: 0, private: 0, malformed: 0, tools: 0, speechOnly };
  let bytes = 0, unreadable = 0;
  const hash = createHash("sha256");
  for (const file of history.files) {
    let data: Buffer;
    try {
      if (file.bytes > MAX_FILE) throw new RangeError("Too large");
      data = await readFile(file.abs);
    } catch {
      unreadable++;
      hash.update(`unreadable:${file.rel}\n`);
      continue;
    }
    bytes += data.byteLength;
    hash.update(`file:${file.rel}:${data.byteLength}:${createHash("sha256").update(data).digest("hex")}\n`);
    const lines = data.toString("utf8").replace(/^\ufeff/, "").split(/\r?\n/);
    if (provider === "claude-code") readClaudeFile(sink, file.rel, lines);
    else readCodexFile(sink, file.rel, lines);
  }
  const { speechOnly: _, ...found } = sink;
  return {
    id: sourceIdOf(provider, history.root), provider, name: history.name, root: history.root, contentHash: hash.digest("hex"),
    files: history.files.length, bytes, ...found, unreadable,
  };
}

/** Reads the chats of a ChatGPT or Claude export with the reader of #186, without the chat import destination. */
export async function scanExport(root: string, { speechOnly = false }: ScanOptions = {}): Promise<SourceScan> {
  let read: Awaited<ReturnType<typeof readExportedChats>>;
  try {
    read = await readExportedChats({ path: root });
  } catch (error) {
    // In the user's language, where the reader has said it in one of the texts.
    if (error instanceof TransferError) { const text = textOf(error), mine = new AgentHistoryError(error.message); throw text ? withText(mine, text) : mine; }
    throw error;
  }
  const { chats, leftOut } = read;
  const sink: ScanSink = { records: [], leftOut, private: 0, malformed: 0, tools: 0, speechOnly };
  for (const chat of chats) {
    const sessionId = `${chat.from}:${chat.id}`;
    chat.turns.forEach((turn, index) => {
      const at = isoOf(turn.createdAt);
      if (!at) {
        sink.malformed++;
        return;
      }
      const locator = `export:${chat.from}/${chat.id}#${index + 1}`;
      const pieces: Piece[] = [];
      push(pieces, "owner", turn.message);
      emit(sink, "export", sessionId, at, `t${index + 1}:u`, pieces, locator, {});
      const answers: Piece[] = [];
      push(answers, "agent", turn.reply);
      emit(sink, "export", sessionId, at, `t${index + 1}:a`, answers, locator, {});
      turn.context.forEach((context, contextIndex) => {
        const data: Piece[] = [];
        push(data, "tool", `[attached] ${context}`);
        emit(sink, "export", sessionId, at, `t${index + 1}:c${contextIndex + 1}`, data, locator, {});
      });
    });
  }
  const { speechOnly: _, ...found } = sink;
  const bytes = sink.records.reduce((sum, record) => sum + Buffer.byteLength(record.text), 0);
  return {
    id: sourceIdOf("export", root), provider: "export", name: "ChatGPT/Claude export", root, contentHash: sha256Hex(JSON.stringify([chats, leftOut])),
    files: 1, bytes, ...found, unreadable: 0,
  };
}
