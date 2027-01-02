import { randomUUID } from "node:crypto";
import type { OneDb } from "../db/oneDb.js";
import type { HiddenCounts } from "../privacy/privateMode.js";
import type { Effort } from "../types.js";
import { getSettings } from "../settings/settings.js";
import { isIncognito } from "../incognito/session.js";
import { UsageLog } from "./usage.js";

const TABLE = `
CREATE TABLE IF NOT EXISTS sent_requests (
  id TEXT PRIMARY KEY,
  at TEXT NOT NULL,
  -- What it was for, and the model or the tool that got it.
  used_for TEXT NOT NULL,
  name TEXT NOT NULL,
  place TEXT NOT NULL,
  task TEXT,
  reason TEXT,
  -- What was in it: kinds, numbers and names, never the text.
  parts TEXT NOT NULL,
  characters INTEGER NOT NULL,
  web INTEGER NOT NULL,
  searched TEXT,
  -- "running" stays when Solum was stopped before the answer came. "unsent" is only what certainly nobody got.
  status TEXT NOT NULL,
  -- The row of model_usage with the tokens.
  usage_id TEXT,
  -- Exactly what was sent, as JSON. Only while the user wants that kept.
  text TEXT
);
CREATE INDEX IF NOT EXISTS idx_sent_requests_at ON sent_requests(at);`;

/** Where a request went. A program on this computer can send on what it gets, and Solum cannot see that. */
export type SentPlace = { at: "here" | "unknown" } | { at: "provider" | "host" | "program"; name: string };

export type SentUse = "chat" | "channel" | "web_search" | "tool_choice" | "tool_fit" | "tool" | "record_plan" | "record_answer" | "captions" | "meeting_answer" | "meeting_summary" | "quick_write" | "scheduled_prompt" | "forest_pass" | "answer_eval" | "retrieval_eval" | "agent_task" | "annotation" | "agent_history" | "addition" | "chat_summary" | "meaning_index" | "meaning_query" | /** All that the list says of it. */ "incognito";

/** One thing that a request had in it. `names` are titles of pages and records, names of files, or addresses. */
export interface SentPart {
  kind: "message" | "earlier" | "files" | "memory" | "records" | "said" | "transcript" | "tool_list" | "tool_answers" | "web" | "input" | "task" | "answer" | "hidden" | "crop" | /** What the model got to see of the files: whole pictures and pages of a PDF that are one. */ "pictures" | /** Of another app, which is named. */ "selection" | "window" | /** The description of a widget, without anything that it shows. */ "widget" | /** What connected services and apps had. */ "connected" | /** Where the user was, without the numbers. */ "position"
  count?: number;
  names?: string[];
  /** Of "hidden": how many different values of each kind private mode has taken out. */
  kinds?: HiddenCounts;
  /** Of "crop": whether the cropped picture of the annotated region was sent with the annotation context. */
  includesImage?: boolean;
  /** Of "crop": the part of the frame the selected region covers, from 0 to 1. */
  regionAreaRatio?: number;
  /** Of "crop": a model on this computer (`"local"`) or a model elsewhere (`"cloud"`). */
  destination?: "local" | "cloud";
}

/**
 * What the user has said yes to, so that this could go out. A model gets it by the user's choice of it ("model") or by the choice
 * of Solum ("list"), and some need one more yes: to terms by which it may learn ("terms", or "terms_once" for this request alone), to
 * the bill of the user's own key ("billing"), or to a CLI that may use its own tools ("cli_auto", "cli_bypass"). A tool is called by
 * a yes to exactly this call ("call") or to the tool ("tool"). `version` is what the yes was for: the words, or the program.
 */
export interface SentYes {
  yes: "model" | "list" | "terms" | "terms_once" | "billing" | "cli_auto" | "cli_bypass" | "call" | "tool" | "chat" | "agent";
  version?: string;
  /** When it was given, where that is known. */
  at?: string;
}

export interface SentEntry {
  id: string;
  /** For the next page. */
  number: number;
  at: string;
  usedFor: SentUse;
  /** The ID of the model, or the server and the tool. */
  name: string;
  place: SentPlace;
  task?: string;
  /** Why this model was asked. */
  reason?: string;
  parts: SentPart[];
  /** How long the model was asked to think. Missing when that was left to it. */
  effort?: Effort;
  /** Missing for an entry from before Solum wrote this down, and for one that stayed on this computer. */
  allowed?: SentYes[];
  characters: number;
  /** It could search the web. `searched` are the words that it did search for. */
  web: boolean;
  searched?: string[];
  /** Only with "ok" is it certain that it got there, and only with "unsent" that it did not. */
  status: "running" | "ok" | "limit" | "error" | "stopped" | "unsent";
  /** The same in short: whether `name` at `place` has got this. Only the two certain cases say so. */
  outcome: "sent" | "not_sent" | "not_known";
  /** Missing while nobody has counted them. */
  tokens?: { input: number; output: number; source: "measured" | "estimated" };
  /** The versions of the user's rules that went along. */
  rules?: number[];
  hasText: boolean;
}

export interface NewSent extends Pick<SentEntry, "usedFor" | "name" | "place" | "parts"> {
  task?: string;
  reason?: string;
  effort?: Effort;
  allowed?: SentYes[];
  web?: boolean;
  /** What is sent, by its parts, such as the instructions and the prompt. Left out when only a summary is recorded. */
  text?: Record<string, unknown>;
  /** How many characters were sent, when that is known apart from `text` (a numbers-only summary). Without it, the length of `text`. */
  characters?: number;
  /** Nothing about what is in it is written down, neither how long it is nor whether it could search the web. */
  incognito?: boolean;
}

export interface SentFilter {
  usedFor?: SentUse;
  name?: string;
  /** Leaves out what stayed on this computer and what was not sent. */
  left?: boolean;
  since?: string;
  until?: string;
}

export const SENT_USES: readonly SentUse[] = ["chat", "channel", "web_search", "tool_choice", "tool_fit", "tool", "record_plan", "record_answer", "captions", "meeting_answer", "meeting_summary", "quick_write", "scheduled_prompt", "forest_pass", "answer_eval", "retrieval_eval", "agent_task", "annotation", "agent_history", "addition", "chat_summary", "meaning_index", "meaning_query", "incognito"];
const SELECT = `SELECT s.rowid AS number, s.id, s.at, s.used_for, s.name, s.place, s.task, s.reason, s.parts, s.characters, s.web, s.searched, s.status, s.text IS NOT NULL AS has_text,
  u.input_tokens, u.output_tokens, u.usage_source, u.rules, s.effort, s.allowed FROM sent_requests s LEFT JOIN model_usage u ON u.id = s.usage_id`;
const DAY = 86_400_000;

/**
 * Every request to a model, every call of a tool and every task that an agent gets from the inbox, written down right before it
 * goes out. So one that Solum did not live to see answered is there too. It stays in One DB: Solum sends it nowhere, and no agent can ask for it.
 */
export class SentLog {
  constructor(private readonly db: OneDb, private readonly now: () => Date = () => new Date()) {
    // The tokens are in its table.
    void new UsageLog(db);
    db.sqlite.exec(TABLE);
    const there = new Set(db.sqlite.prepare("PRAGMA table_info(sent_requests)").all().map(({ name }) => name));
    for (const column of ["effort", "allowed"]) if (!there.has(column)) db.sqlite.exec(`ALTER TABLE sent_requests ADD COLUMN ${column} TEXT`);
  }

  /** Called when nothing can stop the request any more. When this fails, it must not go out. */
  begin({ incognito = false, ...given }: NewSent): string {
    const id = randomUUID(), { keepSentText } = getSettings(this.db).privacy, secret = incognito || isIncognito(this.db);
    const { usedFor, name, place, task, reason, effort, allowed, parts, web = false, text, characters: givenCharacters }: NewSent = secret ? { usedFor: "incognito", name: given.name, place: given.place, parts: [], text: {}, characters: 0 } : given;
    if (givenCharacters !== undefined && (!Number.isSafeInteger(givenCharacters) || givenCharacters < 0)) throw new TypeError("characters must be a non-negative whole number.");
    const characters = givenCharacters ?? Object.values(text ?? {}).reduce<number>((sum, value) => sum + (typeof value === "string" ? value : JSON.stringify(value) ?? "").length, 0);
    this.db.sqlite.prepare("INSERT INTO sent_requests (id, at, used_for, name, place, task, reason, parts, characters, web, status, text, effort, allowed) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'running', ?, ?, ?)")
      .run(id, this.now().toISOString(), usedFor, name, JSON.stringify(place), task ?? null, reason ?? null, JSON.stringify(parts.filter(({ count, names }) => count !== 0 && names?.length !== 0)),
        characters, Number(web), keepSentText && !secret && text ? JSON.stringify(text) : null, effort ?? null, allowed?.length ? JSON.stringify(allowed) : null);
    return id;
  }

  /** What a tool has answered while the request goes on, before the model gets it. When this fails, it must not get it. */
  more(id: string, name: string, text: string, hidden?: SentPart): void {
    this.db.transaction(() => {
      const row = this.db.sqlite.prepare("SELECT used_for, parts, text FROM sent_requests WHERE id = ?").get(id);
      // The user can empty the list meanwhile. Of a request in incognito, it says nothing of what is in it.
      if (!row || row.used_for === "incognito") return;
      const parts = JSON.parse(row.parts as string) as SentPart[], kept = row.text === null ? null : JSON.parse(row.text as string) as { tools?: string[] };
      const memory = parts.find(({ kind }) => kind === "memory") ?? parts[parts.push({ kind: "memory", names: [] }) - 1]!;
      memory.names = [...new Set([...memory.names!, name])];
      if (hidden?.count) parts.splice(parts.findIndex(({ kind }) => kind === "hidden") >>> 0, 1, hidden);
      this.db.sqlite.prepare("UPDATE sent_requests SET parts = ?, characters = characters + ?, text = ? WHERE id = ?")
        .run(JSON.stringify(parts), text.length, kept && JSON.stringify({ ...kept, tools: [...kept.tools ?? [], text] }), id);
    });
  }

  end(id: string, status: Exclude<SentEntry["status"], "running">, { usageId, searched }: { usageId?: string; searched?: string[] } = {}): void {
    this.db.sqlite.prepare("UPDATE sent_requests SET status = ?, usage_id = ?, searched = iif(used_for = 'incognito', NULL, ?) WHERE id = ?").run(status, usageId ?? null, searched ? JSON.stringify(searched) : null, id);
  }

  /** The request that could have been the answer has only picked a tool, so somebody else writes the answer. */
  onlyChose(id: string): void {
    this.db.sqlite.prepare("UPDATE sent_requests SET used_for = 'tool_choice' WHERE id = ? AND used_for = 'chat'").run(id);
  }

  /** Forgets what the user does not want kept any more. */
  tidy(): void {
    const { keepSentText, sentRetentionDays: days } = getSettings(this.db).privacy;
    if (days) this.db.sqlite.prepare("DELETE FROM sent_requests WHERE at < ?").run(new Date(this.now().getTime() - days * DAY).toISOString());
    if (!keepSentText) this.db.sqlite.exec("UPDATE sent_requests SET text = NULL WHERE text IS NOT NULL");
  }

  /** Newest first. `next` is there when there are older ones. */
  list(filter: SentFilter = {}, { before, limit = 50 }: { before?: number; limit?: number } = {}): { entries: SentEntry[]; next?: number; names: string[] } {
    this.tidy();
    const { where, values } = condition(filter, before);
    const rows = this.db.sqlite.prepare(`${SELECT} ${where} ORDER BY s.rowid DESC LIMIT ?`).all(...values, limit + 1), entries = rows.slice(0, limit).map(toEntry);
    const names = this.db.sqlite.prepare("SELECT DISTINCT name FROM sent_requests ORDER BY name").all().map(({ name }) => name as string);
    return { entries, names, ...(rows.length > limit && { next: entries.at(-1)!.number }) };
  }

  /** What was sent, word for word. Null when it was not kept. */
  text(id: string): Record<string, unknown> | null {
    this.tidy();
    const row = this.db.sqlite.prepare("SELECT text FROM sent_requests WHERE id = ?").get(id);
    return row?.text ? JSON.parse(row.text as string) as Record<string, unknown> : null;
  }

  /** All that the filter finds, oldest first, with the texts that are kept. */
  export(format: "json" | "csv", filter: SentFilter = {}): string {
    this.tidy();
    const { where, values } = condition(filter);
    const rows = this.db.sqlite.prepare(`${SELECT.replace("s.text IS NOT NULL AS has_text", "s.text IS NOT NULL AS has_text, s.text")} ${where} ORDER BY s.rowid`).all(...values);
    const entries = rows.map((row) => ({ ...toEntry(row), ...(row.text !== null && { text: JSON.parse(row.text as string) as unknown }) }));
    if (format === "json") return JSON.stringify(entries.map(({ number: _, hasText: __, ...entry }) => entry), null, 2) + "\n";
    const columns = ["at", "used_for", "name", "place", "task", "reason", "status", "outcome", "characters", "input_tokens", "output_tokens", "tokens", "web", "searched", "contents", "text", "effort", "allowed"];
    return "\ufeff" + [columns, ...entries.map((entry) => [
      entry.at, entry.usedFor, entry.name, "name" in entry.place ? `${entry.place.at}: ${entry.place.name}` : entry.place.at, entry.task, entry.reason, entry.status, entry.outcome, entry.characters,
      entry.tokens?.input, entry.tokens?.output, entry.tokens?.source, entry.web ? "yes" : "no", entry.searched?.join("; "),
      entry.parts.map(({ kind, count, names, kinds }) => `${kind}${count === undefined ? "" : ` (${count})`}${names ? `: ${names.join("; ")}` : ""}${kinds ? `: ${Object.entries(kinds).map(([kind, count]) => `${kind} ${count}`).join("; ")}` : ""}`).join(" | "),
      "text" in entry ? JSON.stringify(entry.text) : undefined, entry.effort,
      entry.allowed?.map(({ yes, version, at }) => [yes, version, at].filter(Boolean).join(" ")).join("; "),
    ])].map((row) => row.map(cell).join(",")).join("\r\n") + "\r\n";
  }

  clear(): number {
    return Number(this.db.sqlite.prepare("DELETE FROM sent_requests").run().changes);
  }
}

/** A spreadsheet would run a cell that begins like a formula. */
function cell(value: string | number | undefined): string {
  const text = typeof value === "string" ? value.replace(/^(?=[=+\-@\t\r])/, "'") : String(value ?? "");
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

/** What private mode has taken out of a request, for the list. */
export function hiddenPart(cover: { counts: HiddenCounts }): SentPart {
  const kinds = cover.counts;
  return { kind: "hidden", count: Object.values(kinds).reduce((sum, one) => sum + one, 0), kinds };
}

function condition({ usedFor, name, left, since, until }: SentFilter, before?: number) {
  const parts: [string, string | number | undefined][] = [["s.used_for = ?", usedFor], ["s.name = ?", name], ["s.at >= ?", since], ["s.at < ?", until], ["s.rowid < ?", before]];
  const set = parts.filter((part): part is [string, string | number] => part[1] !== undefined);
  const all = [...set.map(([text]) => text), ...(left ? ["s.place <> '{\"at\":\"here\"}'", "s.status <> 'unsent'"] : [])];
  return { where: all.length ? `WHERE ${all.join(" AND ")}` : "", values: set.map(([, value]) => value) };
}

function toEntry(row: Record<string, unknown>): SentEntry {
  const known = row.usage_source === "measured" || row.usage_source === "estimated";
  return {
    id: row.id as string, number: row.number as number, at: row.at as string, usedFor: row.used_for as SentUse, name: row.name as string, place: JSON.parse(row.place as string) as SentPlace,
    ...(row.task !== null && { task: row.task as string }), ...(row.reason !== null && { reason: row.reason as string }),
    ...(row.effort !== null && { effort: row.effort as Effort }), ...(row.allowed !== null && { allowed: JSON.parse(row.allowed as string) as SentYes[] }),
    parts: JSON.parse(row.parts as string) as SentPart[], characters: row.characters as number, web: row.web === 1,
    ...(row.searched !== null && { searched: JSON.parse(row.searched as string) as string[] }), status: row.status as SentEntry["status"],
    outcome: row.status === "ok" ? "sent" : row.status === "unsent" ? "not_sent" : "not_known",
    ...(known && { tokens: { input: row.input_tokens as number, output: row.output_tokens as number, source: row.usage_source as "measured" | "estimated" } }),
    ...(typeof row.rules === "string" && { rules: JSON.parse(row.rules) as number[] }), hasText: row.has_text === 1,
  };
}
