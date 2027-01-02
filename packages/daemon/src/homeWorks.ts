import { HOME_TURN_TABLES, isIncognito, type ConversationTurn, type HomeActive, type HomeDoing, type HomeNext, type OneDb, type PrivateCover, type Unfinished } from "@solum/core";
import { NextMessages, shownNext } from "./homeNext.js";

/**
 * The short list of Home work that every model is told (#906): what is running, what waits, and what has just ended, each with its
 * title, its state and since when. `worksOf` and `workListText` only read what a Home state already holds; `worksInDb` reads the same
 * from the database for the prompt of a turn, and `homeWorksPrompt` is the line that goes into that prompt. From it a model says what is
 * so when it is asked how far something is, and knows which running work a new message adds to.
 */

/** What a work of Home is doing. `stopped` and `interrupted` are the two ways a kept turn ended without a whole answer. */
export type HomeWorkState = "running" | "waiting" | "done" | "stopped" | "interrupted";

/** One work of Home, as a model is told it. */
export interface HomeWork {
  /** The id of the answer that is written, of the message that waits, or of the turn that ended. */
  id: string;
  /** The request itself, as one short line, at most `TITLE_CHARS`, or `RUNNING_CHARS` while it is answered. */
  title: string;
  state: HomeWorkState;
  /** It is being answered and not stopped yet, so a new message can add to it or stop it. */
  answering?: true;
  /** What that answer does at this moment. */
  doing?: string;
  /** When this state was reached: when the answer began (a turn that waits for a question of the user is still that turn), when the
   * message was sent, or when the work ended. ISO time. */
  since: string;
}

/** How long an ended work stays in the list as just ended. */
export const JUST_ENDED_MS = 10 * 60_000;
/** The longest title of one work. */
export const TITLE_CHARS = 80;
/** More of one that is answered, because a new message can add to it. */
export const RUNNING_CHARS = 300;
/** The most lines that a list given to a model has. */
export const MOST_LINES = 10;

/** What a Home state already has; `HomeConversationState` fits as it is, and any part of it may be left out. */
export type HomeWorkFacts = {
  active?: RunningFacts;
  /** Those that began before it. */
  beside?: RunningFacts[];
  next?: Pick<HomeNext, "id" | "message" | "state" | "createdAt">[];
  turns?: Pick<ConversationTurn, "id" | "message" | "createdAt" | "imported" | "unfinished">[];
};

type RunningFacts = Pick<HomeActive, "id" | "message" | "phase" | "startedAt" | "partial" | "doing" | "additions">;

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

const DOING = {
  web: () => "searching the web", tool: ({ name }) => (name ? `using ${name}` : "using a tool"), reading: ({ count, name }) => (count ? `reading ${count} ${count === 1 ? "source" : "sources"}` : name ? "reading a file" : "reading"),
  hearing: () => "writing down what is said in a file", thinking: () => "thinking",
} as const satisfies Record<HomeDoing["kind"], (doing: HomeDoing) => string>;
/** What is so right now, and never a guess: nothing is said of one that has only begun. */
function doingNow({ phase, partial, doing }: RunningFacts): string | undefined {
  if (phase === "waiting") return "waits for the user to allow something";
  if (phase === "cancelling") return "is being stopped";
  return doing ? DOING[doing.kind](doing) : partial ? "writing its answer" : undefined;
}
const workOfRunning = (active: RunningFacts, title: (message: string, limit: number) => string): HomeWork => {
  const doing = doingNow(active);
  return { id: active.id, title: title([active.message, ...(active.additions ?? []).map(({ message }) => message)].join(" "), RUNNING_CHARS), state: active.phase === "waiting" ? "waiting" : "running", since: active.startedAt, ...(active.phase !== "cancelling" && { answering: true as const }), ...(doing && { doing }) };
};

/**
 * The work of one Home state: the answers that are being made (also one that waits for a question of the user), the messages that
 * wait to go out, and the turns that ended within `recentMs`, newest first. A message that goes into a running answer (`joining`) is
 * not a work of its own. A turn that Solum wrote by itself, one imported from another chat, and an answer that was interrupted but is
 * not kept as a turn yet are left out. A time ahead of `now` is read as just now.
 */
export function worksOf({ active, beside = [], next = [], turns = [] }: HomeWorkFacts, { now = Date.now(), recentMs = JUST_ENDED_MS, hide }: WorkListOptions = {}): HomeWork[] {
  const title = (message: string, limit?: number) => workTitle(hide ? hide(message) : message, limit);
  const running = [...beside, ...(active ? [active] : [])].filter(({ phase }) => phase !== "interrupted").map((turn) => workOfRunning(turn, title));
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
 * The short list given to a model: what is running, what waits and what has just ended, with its title and since when. An answer that is
 * being made has its place in `numbered` as its number, by which the model can name it. It says that nothing is running, waiting or just
 * ended when there is nothing, and says how many were left out past the last line.
 */
export function workListText(works: readonly HomeWork[], { now = Date.now(), most = MOST_LINES, numbered = [] }: WorkTextOptions = {}): string {
  const at = new Date(now).toISOString();
  if (!works.length) return `Nothing is running, waiting or just ended on Home at ${at}.`;
  const running = works.filter(({ state }) => state === "running"), waiting = works.filter(({ state }) => state === "waiting"), ended = works.filter(({ state }) => isEnded(state));
  const head = `Home work at ${at}: ${running.length} running, ${waiting.length} waiting, ${ended.length} just ended.`;
  const shown = [...running, ...waiting, ...ended].slice(0, Math.max(0, most));
  const lines = shown.map((work) => {
    const ago = elapsedText(now - Date.parse(work.since)), number = work.answering ? numbered.indexOf(work.id) + 1 : 0;
    return work.state === "running" || work.state === "waiting" ? `- ${number ? `[${number}] ` : ""}${work.state} for ${ago}${work.doing ? `, ${work.doing}` : ""}: "${work.title}"` : `- ${work.state} ${ago} ago: "${work.title}"`;
  });
  const left = works.length - shown.length;
  if (left > 0) lines.push(`- and ${left} more.`);
  return [head, ...lines].join("\n");
}

export interface WorkTextOptions { now?: number; most?: number; numbered?: readonly string[] }

/** The line that goes into a Home prompt: the list, or one short line when there is nothing. */
export function homeWorksPrompt(works: readonly HomeWork[], options: WorkTextOptions = {}): string {
  return works.length ? workListText(works, options) : "Nothing is running, waiting or just ended on Home.";
}

/** What a new message can do with the answers that are made beside it. Only for a turn of the Home conversation. */
export interface RunningTurns {
  /** The turn of the message itself. */
  own: string;
  nowOf: NowOf;
  /** The message goes into that answer, or out right after it. Its own turn ends here, or asks again when the other one is over by now. */
  add(id: string): void;
  /** Whether it was still being made. */
  stop(id: string): boolean;
}
/** Said only before anything is read, so that no text of somebody else can bring a model to one of these. */
export const RUNNING_RULES = `Each line above with a number in brackets is another request of the user that Solum is working on right now, beside this one. Its answer comes by itself. Judge first, by meaning, whether the CURRENT direct user message is about one of them:
- It adds to one, narrows or corrects it, or takes back a part of it, so that one answer has to honour both: reply with exactly {"running":<number>,"do":"add"}.
- It asks to stop or cancel one: reply with exactly {"running":<number>,"do":"stop"}.
- Anything else, also a question about how far one is, something of its own about the same subject, or when you are not sure: it is a message of its own, so go on as usual. Say how far one is only from its line. Never start, repeat or promise again what is running already.`;
/** What a model says that the message does with one of the numbered works. */
export function runningCall(text: string, works: readonly HomeWork[], numbered: readonly string[]): { work: HomeWork; does: "add" | "stop" } | undefined {
  let value: unknown;
  try { value = JSON.parse(text.trim()); } catch { return undefined; }
  if (!value || typeof value !== "object" || Object.keys(value).length !== 2) return undefined;
  const { running, do: does } = value as { running?: unknown; do?: unknown }, work = typeof running === "number" ? works.find(({ id, answering }) => answering && id === numbered[running - 1]) : undefined;
  return work && (does === "add" || does === "stop") ? { work, does } : undefined;
}

/** How many of the newest turns are read for the list; the just-ended ones are within a few minutes of them. */
const RECENT_TURNS = 50;

interface ActiveRow {
  active_id: string; active_message: string | null; active_phase: string | null; active_started: string | null;
  active_additions: string | null; active_private: number | null; active_private_mode: number | null;
}
/** What is only in the memory of this solumd: how far an answer is. */
export type NowOf = (id: string) => Pick<HomeActive, "partial" | "doing"> | undefined;
interface TurnRow { id: number; message: string; created_at: string; unfinished: string | null; imported: number; on_device: number; private_mode: number | null }

/**
 * The work of the shared Home conversation right now, read from the database for the prompt of a turn. Only what may leave this
 * computer is told: a message or turn that stays here (`onDevice` or private) is left out. A message that waits is named only to
 * the model it was written for, the one that `modelId` names. Nothing when Home was never opened, or while Solum is incognito.
 * `except` is the turn that the list is for, which needs not be told of itself.
 */
export function worksInDb(db: OneDb, { now = Date.now(), modelId, cover, except, nowOf }: { now?: number; modelId?: string; cover?: Pick<PrivateCover, "hide">; except?: string; nowOf?: NowOf } = {}): HomeWork[] {
  if (isIncognito(db)) return [];
  if (!db.sqlite.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'home_aside'").get()) return [];
  const row = db.sqlite.prepare("SELECT conversation_id FROM home_conversation WHERE singleton = 1").get();
  if (!row) return [];
  const beside = HOME_TURN_TABLES.flatMap((table) => db.sqlite.prepare(`SELECT active_id, active_message, active_phase, active_started, active_additions, active_private, active_private_mode FROM ${table} WHERE active_id IS NOT NULL`).all() as unknown as ActiveRow[])
    .filter((turn) => turn.active_private !== 1 && turn.active_private_mode !== 1 && turn.active_id !== except)
    .map((turn) => ({ id: turn.active_id, message: String(turn.active_message ?? ""), phase: (turn.active_phase ?? "running") as HomeActive["phase"], startedAt: String(turn.active_started ?? ""), additions: JSON.parse(turn.active_additions ?? "[]") as HomeActive["additions"], ...nowOf?.(turn.active_id) }))
    .sort((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt));
  const next = new NextMessages(db).list().map(shownNext).filter((item) => !item.onDevice && !item.privateMode && item.modelId === modelId);
  const rows = typeof row.conversation_id === "string"
    ? db.sqlite.prepare("SELECT id, message, created_at, unfinished, imported, on_device, private_mode FROM conversation_turns WHERE conversation_id = ? ORDER BY id DESC LIMIT ?").all(row.conversation_id, RECENT_TURNS) as unknown as TurnRow[]
    : [];
  const turns = rows.filter((turn) => turn.on_device !== 1 && turn.private_mode !== 1).map((turn) => ({
    id: turn.id, message: turn.message, createdAt: turn.created_at,
    ...(turn.unfinished && { unfinished: turn.unfinished as Unfinished }), ...(turn.imported === 1 && { imported: true as const }),
  }));
  return worksOf({ beside, next, turns }, { now, ...(cover && { hide: (message: string) => cover.hide(message) }) });
}
