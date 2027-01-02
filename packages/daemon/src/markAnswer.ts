import {
  answerChat, liveThrough, MARK_ANSWER_INSTRUCTION, modelsHere, quotaOrder, type AnswerLive, type CallOptions, type ChatRequest, type EarlierMessage, type OneDb, type ScreenChoice,
} from "@solum/core";

/** Why it is this model, for the details of the answer. */
export const SOONEST = "For a question about the screen, Solum asks the model that answers soonest. You can change that in Settings → Models.";
export const SEES = "Quota took it, because it can look at the picture.";

/** With the first request: whoever sees the picture can tell best whether something has to be looked up for the answer. */
const OR_LOOK_UP = `Answer from the picture and from what you know. Only when that is not enough, because the question needs something of this person that is not on the screen (their notes, tasks, calendar, mail or files) or something new from the web, or because they want something done and not explained, answer with exactly {"tool":"look_up"} and nothing else. Solum then looks it up and asks you again.`;
const LOOK_UP = /^(?:`{3,}\s*(?:json)?\s*)?\{\s*"tool"\s*:\s*"look_up"\s*\}\s*(?:`{3,})?$/;
/** What is there up to now can still become that, so it is not shown. */
const mayBecome = (text: string) => /^(?:`{1,3}(?:json)?\s*)?(?:\{|$)/.test(text.trim());

/** Enough for “and this one?”, and no more than somebody waits for who stands in front of the screen. */
const LAST_MESSAGES = 6, LAST_LETTERS = 4_000;
function lastOf(history: readonly EarlierMessage[]): EarlierMessage[] {
  const last: EarlierMessage[] = [];
  let letters = 0;
  for (const one of history.slice(-LAST_MESSAGES).reverse()) {
    if ((letters += one.text.length) > LAST_LETTERS) break;
    last.unshift(one);
  }
  return last;
}

/**
 * Whom Quota asks about a marked part: of those that can look at the picture, the one with the most left. It is settled before the user
 * is asked about the picture, because that goes only to the one that they were shown. None when nobody can, or may.
 */
export async function whoSees(db: OneDb, connected: readonly string[], staysHere: boolean, sees: (id: string) => Promise<boolean>): Promise<string | undefined> {
  const rooms = staysHere ? [] : quotaOrder(db, connected).filter(({ state }) => state !== "used");
  const order = staysHere ? await modelsHere(db) : [...rooms.filter(({ state }) => state !== "reserve"), ...rooms.filter(({ state }) => state === "reserve")].map(({ model }) => model);
  for (const id of order) if (await sees(id).catch(() => false)) return id;
  return undefined;
}

/**
 * One request in front of the screen (#954): who sees the picture answers at once, with a drawing where that explains more. Undefined
 * when something has to be looked up first. Then it goes on like every other question, with the same picture and the same rules.
 */
export async function answerMark(
  db: OneDb, { choice: { modelId, pinnedName, effort }, history = [], situation, attached, ...request }: Omit<ChatRequest, "modelId" | "contextSnippets"> & { choice: ScreenChoice },
  { live, ...options }: CallOptions & { live?: AnswerLive } = {},
) {
  let texts: string[] = [];
  const answer = await answerChat(db, {
    ...request, modelId, effort, pinnedName, history: lastOf(history), contextSnippets: [], quick: true, noImplicitDashboard: true,
    ...(attached && { attached: async (id: string) => { const got = await attached(id); texts = got.texts; return got; } }),
    situation: [situation, MARK_ANSWER_INSTRUCTION, OR_LOOK_UP].filter(Boolean).join("\n\n"),
  }, { ...options, live: live && liveThrough(live, (text) => (mayBecome(text) ? "" : text)) });
  return LOOK_UP.test(answer.reply.trim()) ? undefined : { answer, texts };
}
