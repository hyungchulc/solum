import { isIncognito, type ConversationTurn, type HomeActive, type HomeNext, type OneDb, type PrivateCover, type Unfinished } from "@solum/core";
import { NextMessages, shownNext } from "./homeNext.js";

/**
 * The short list of Home work that every model is told (#906): what is running, what waits, and what has just ended, each with its
 * title, its state and since when. `worksOf` and `workListText` only read what a Home state already holds; `worksInDb` reads the same
 * from the database for the prompt of a turn, and `homeWorksPrompt` is the line that goes into that prompt.
 *
 * Later slices of #906 speak from this: when a short question is answered beside a long work, when unrelated orders run side by side,
 * and when "how far are you?" is answered from what is so. Today Home still works on one message at a time.
 */

/** What a work of Home is doing. `stopped` and `interrupted` are the two ways a kept turn ended without a whole answer. */
export type HomeWorkState = "running" | "waiting" | "done" | "stopped" | "interrupted";

/** One work of Home, as a model is told it. */
export interface HomeWork {
  /** The id of the answer that is written, of the message that waits, or of the turn that ended. */
  id: string;
  /** The request itself, as one short line, at most `TITLE_CHARS`. */
  title: string;
  state: HomeWorkState;
  /** When this state was reached: when the answer began (a turn that waits for a question of the user is still that turn), when the
   * message was sent, or when the work ended. ISO time. */
  since: string;
}

/** How long an ended work stays in the list as just ended. */
export const JUST_ENDED_MS = 10 * 60_000;
/** The longest title of one work. */
export const TITLE_CHARS = 80;
/** The most lines that a list given to a model has. */
export const MOST_LINES = 10;

/** What a Home state already has; `HomeConversationState` fits as it is, and any part of it may be left out. */
export type HomeWorkFacts = {
  active?: Pick<HomeActive, "id" | "message" | "phase" | "startedAt">;
  next?: Pick<HomeNext, "id" | "message" | "state" | "createdAt">[];
  turns?: Pick<ConversationTurn, "id" | "message" | "createdAt" | "imported" | "unfinished">[];
};

export interface WorkListOptions {
  /** In milliseconds. */
  now?: number;
  /** Ended work older than this is left out. */
  recentMs?: number;
  /** Takes the values out of a whole message before its title is cut: a cut value is no longer known, so it could not be taken out later. */
  hide?: (message: string) => string;
}

const isEnded = (state: HomeWorkState): boolean => state === "done" || state === "stopped" || state === "interrupted";

/** The words of a request as one short line, without runs of space. Long text keeps its beginning and ends in an ellipsis. */
export function workTitle(message: string, limit = TITLE_CHARS): string {
  const line = message.replace(/\s+/gu, " ").trim();
  if (line.length <= limit) return line;
  let cut = line.slice(0, limit - 1);
  // A placeholder stands whole or not at all: half of [EMAIL_1] would be no value, but a broken one could not be put back either.
  const open = cut.lastIndexOf("[");
  if (open >= 0 && !cut.slice(open).includes("]") && /^\[[A-Z]{0,6}(?:_\d*)?$/u.test(cut.slice(open))) cut = cut.slice(0, open);
  return cut.trimEnd() + "…";
}

/** A span of time in a few words: "a few seconds", "40 seconds", "3 minutes", "2 hours 5 minutes", "4 days". */
export function elapsedText(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 10) return "a few seconds";
  if (s < 60) return `${s} seconds`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} ${m === 1 ? "minute" : "minutes"}`;
  const h = Math.floor(m / 60), rest = m % 60;
  if (h < 24) return rest ? `${h} ${h === 1 ? "hour" : "hours"} ${rest} ${rest === 1 ? "minute" : "minutes"}` : `${h} ${h === 1 ? "hour" : "hours"}`;
  const d = Math.floor(h / 24);
  return `${d} ${d === 1 ? "day" : "days"}`;
}

const workOfActive = (active: Pick<HomeActive, "id" | "message" | "phase" | "startedAt">, title: (message: string) => string): HomeWork => ({
  id: active.id, title: title(active.message), state: active.phase === "waiting" ? "waiting" : "running", since: active.startedAt,
});

/**
 * The work of one Home state: the answer that is being written (or the one that waits for a question of the user), the messages that
 * were sent while it is answered, and the turns that ended within `recentMs`, newest first. A message that goes into the running
 * answer (`joining`) is not a work of its own. A turn that Solum wrote by itself, one imported from another chat, and an answer that
 * was interrupted but is not kept as a turn yet are left out. A time ahead of `now` is read as just now.
 */
export function worksOf({ active, next = [], turns = [] }: HomeWorkFacts, { now = Date.now(), recentMs = JUST_ENDED_MS, hide }: WorkListOptions = {}): HomeWork[] {
  const title = (message: string) => workTitle(hide ? hide(message) : message);
  const running: HomeWork[] = active && active.phase !== "interrupted" ? [workOfActive(active, title)] : [];
  // A message that is held goes out only when the user says so; it is not waiting to go, and what held it may not be sent.
  const waiting: HomeWork[] = next.filter(({ state }) => state !== "joining" && state !== "held").map((item): HomeWork => ({
    id: item.id, title: title(item.message), state: "waiting", since: item.createdAt,
  }));
  const ended: HomeWork[] = turns
    .filter((turn) => turn.id !== undefined && !turn.imported && !!turn.message.trim() && now - Date.parse(turn.createdAt) <= recentMs)
    .map((turn): HomeWork => ({
      id: String(turn.id), title: title(turn.message), since: turn.createdAt,
      state: turn.unfinished === "stopped" ? "stopped" : turn.unfinished === "interrupted" ? "interrupted" : "done",
    }))
    .sort((a, b) => Date.parse(b.since) - Date.parse(a.since));
  return [...running, ...waiting, ...ended];
}

/**
 * The short list given to a model: what is running, what waits and what has just ended, with its title and since when. It says that
 * nothing is running, waiting or just ended when there is nothing, and says how many were left out past the last line.
 */
export function workListText(works: readonly HomeWork[], { now = Date.now(), most = MOST_LINES }: { now?: number; most?: number } = {}): string {
  const at = new Date(now).toISOString();
  if (!works.length) return `Nothing is running, waiting or just ended on Home at ${at}.`;
  const running = works.filter(({ state }) => state === "running"), waiting = works.filter(({ state }) => state === "waiting"), ended = works.filter(({ state }) => isEnded(state));
  const head = `Home work at ${at}: ${running.length} running, ${waiting.length} waiting, ${ended.length} just ended.`;
  const shown = [...running, ...waiting, ...ended].slice(0, Math.max(0, most));
  const lines = shown.map((work) => {
    const ago = elapsedText(now - Date.parse(work.since));
    return work.state === "running" || work.state === "waiting" ? `- ${work.state} for ${ago}: "${work.title}"` : `- ${work.state} ${ago} ago: "${work.title}"`;
  });
  const left = works.length - shown.length;
  if (left > 0) lines.push(`- and ${left} more.`);
  return [head, ...lines].join("\n");
}

/** The line that goes into a Home prompt: the list, or one short line when there is nothing. */
export function homeWorksPrompt(works: readonly HomeWork[], { now = Date.now(), most = MOST_LINES }: { now?: number; most?: number } = {}): string {
  return works.length ? workListText(works, { now, most }) : "Nothing is running, waiting or just ended on Home.";
}

/** How many of the newest turns are read for the list; the just-ended ones are within a few minutes of them. */
const RECENT_TURNS = 50;

interface ActiveRow {
  conversation_id: string | null; active_id: string | null; active_message: string | null; active_phase: string | null;
  active_started: string | null; active_private: number | null; active_private_mode: number | null;
}
interface TurnRow { id: number; message: string; created_at: string; unfinished: string | null; imported: number; on_device: number; private_mode: number | null }

/**
 * The work of the shared Home conversation right now, read from the database for the prompt of a turn. Only what may leave this
 * computer is told: a message or turn that stays here (`onDevice` or private) is left out. A message that waits is named only to
 * the model it was written for, the one that `modelId` names. Nothing when Home was never opened, or while Solum is incognito.
 * Today a turn is the one that is running, so it is in the list as `running`.
 */
export function worksInDb(db: OneDb, { now = Date.now(), modelId, cover }: { now?: number; modelId?: string; cover?: Pick<PrivateCover, "hide"> } = {}): HomeWork[] {
  if (isIncognito(db)) return [];
  if (!db.sqlite.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'home_conversation'").get()) return [];
  const row = db.sqlite.prepare("SELECT conversation_id, active_id, active_message, active_phase, active_started, active_private, active_private_mode FROM home_conversation WHERE singleton = 1").get() as ActiveRow | undefined;
  if (!row) return [];
  const active = typeof row.active_id === "string" && row.active_private !== 1 && row.active_private_mode !== 1
    ? { id: row.active_id, message: String(row.active_message ?? ""), phase: (row.active_phase ?? "running") as HomeActive["phase"], startedAt: String(row.active_started ?? "") }
    : undefined;
  const next = new NextMessages(db).list().map(shownNext).filter((item) => !item.onDevice && !item.privateMode && item.modelId === modelId);
  const rows = typeof row.conversation_id === "string"
    ? db.sqlite.prepare("SELECT id, message, created_at, unfinished, imported, on_device, private_mode FROM conversation_turns WHERE conversation_id = ? ORDER BY id DESC LIMIT ?").all(row.conversation_id, RECENT_TURNS) as unknown as TurnRow[]
    : [];
  const turns = rows.filter((turn) => turn.on_device !== 1 && turn.private_mode !== 1).map((turn) => ({
    id: turn.id, message: turn.message, createdAt: turn.created_at,
    ...(turn.unfinished && { unfinished: turn.unfinished as Unfinished }), ...(turn.imported === 1 && { imported: true as const }),
  }));
  return worksOf({ active, next, turns }, { now, ...(cover && { hide: (message: string) => cover.hide(message) }) });
}
