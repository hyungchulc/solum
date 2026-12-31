import type { HomeActive, HomeConversationState } from "@solum/core";

/**
 * The short list of Home work that every model is told (#906): what is running, what waits, and what has just ended, each with its
 * title, its state and since when. It only reads what a Home state already holds, so it touches neither the database nor a running
 * answer.
 *
 * Later slices of #906 speak from this: when a short question is answered beside a long work, when unrelated orders run side by side,
 * and when "how far are you?" is answered from what is so. Today Home still works on one message at a time, and nothing calls this yet.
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
export type HomeWorkFacts = Pick<HomeConversationState, "active" | "next"> & Partial<Pick<HomeConversationState, "turns">>;

export interface WorkListOptions {
  /** In milliseconds. */
  now?: number;
  /** Ended work older than this is left out. */
  recentMs?: number;
}

const isEnded = (state: HomeWorkState): boolean => state === "done" || state === "stopped" || state === "interrupted";

/** The words of a request as one short line, without runs of space. Long text keeps its beginning and ends in an ellipsis. */
export function workTitle(message: string, limit = TITLE_CHARS): string {
  const line = message.replace(/\s+/gu, " ").trim();
  return line.length > limit ? line.slice(0, limit - 1).trimEnd() + "…" : line;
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

const workOfActive = (active: HomeActive): HomeWork => ({
  id: active.id, title: workTitle(active.message), state: active.phase === "waiting" ? "waiting" : "running", since: active.startedAt,
});

/**
 * The work of one Home state: the answer that is being written (or the one that waits for a question of the user), the messages that
 * were sent while it is answered, and the turns that ended within `recentMs`, newest first. A message that goes into the running
 * answer (`joining`) is not a work of its own. A turn that Solum wrote by itself, one imported from another chat, and an answer that
 * was interrupted but is not kept as a turn yet are left out. A time ahead of `now` is read as just now.
 */
export function worksOf({ active, next = [], turns = [] }: HomeWorkFacts, { now = Date.now(), recentMs = JUST_ENDED_MS }: WorkListOptions = {}): HomeWork[] {
  const running: HomeWork[] = active && active.phase !== "interrupted" ? [workOfActive(active)] : [];
  const waiting: HomeWork[] = next.filter(({ state }) => state !== "joining").map((item): HomeWork => ({
    id: item.id, title: workTitle(item.message), state: "waiting", since: item.createdAt,
  }));
  const ended: HomeWork[] = turns
    .filter((turn) => turn.id !== undefined && !turn.imported && !!turn.message.trim() && now - Date.parse(turn.createdAt) <= recentMs)
    .map((turn): HomeWork => ({
      id: String(turn.id), title: workTitle(turn.message), since: turn.createdAt,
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
