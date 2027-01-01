import type { EarlierMessage } from "../db/conversations.js";
import { codexWindow, namedChoice } from "./namedChoices.js";
import { sameModel } from "./modelName.js";
import { appleState } from "./appleModel.js";
import { APPLE_MODEL } from "./modelsHere.js";
import { OLLAMA_PREFIX, ollamaUrl } from "./providers.js";

/** How many tokens a request and its answer may take together. */
export type ModelWindow = number;

/** What Ollama gives a model that nobody has set up otherwise. It cuts the start of a longer request away and does not say so. */
export const LOCAL_WINDOW = 4096;
const LOOK_MS = 1500, MOST = 100_000_000;
/** What no model needs more of, because every earlier message is paid for again with each request. */
const MOST_EARLIER = 32_000;

const positive = (value: unknown): number | undefined => (typeof value === "number" && Number.isSafeInteger(value) && value > 0 && value <= MOST ? value : undefined);

async function askOllama(path: string, body?: object): Promise<Record<string, unknown> | undefined> {
  try {
    const response = await fetch(ollamaUrl(path), { redirect: "error", signal: AbortSignal.timeout(LOOK_MS), ...(body && { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }) });
    const value: unknown = response.ok ? await response.json() : undefined;
    return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
  } catch { return undefined; }
}

/**
 * The window of a model in Ollama as it runs now: what it was loaded with, else what is set for it. How much the model could take
 * is only its upper end, because Ollama does not give it that by itself.
 */
async function ollamaWindow(model: string): Promise<ModelWindow> {
  const loaded = (await askOllama("/api/ps"))?.models, rows: unknown[] = Array.isArray(loaded) ? loaded : [];
  for (const row of rows) {
    const { name, model: other, context_length: length } = (row ?? {}) as Record<string, unknown>;
    if ([name, other].some((each) => typeof each === "string" && sameModel(each, model)) && positive(length)) return length as number;
  }
  const show = await askOllama("/api/show", { model, name: model });
  const set = positive(Number(/^num_ctx\s+(\d+)\s*$/m.exec(typeof show?.parameters === "string" ? show.parameters : "")?.[1]));
  if (set) return set;
  const info = show?.model_info as Record<string, unknown> | undefined, most = positive(info?.[`${String(info?.["general.architecture"])}.context_length`]);
  return Math.min(LOCAL_WINDOW, most ?? LOCAL_WINDOW);
}

/**
 * The window of the model that is about to get a request, or undefined when nobody tells it: then the caller goes by its safe default.
 * `name` is the model that a program was told to use. This sends nothing but the name of a model, to the Ollama that has it.
 */
export async function modelWindow(modelId: string, name?: string | null): Promise<ModelWindow | undefined> {
  if (modelId.startsWith(OLLAMA_PREFIX)) return ollamaWindow(modelId.slice(OLLAMA_PREFIX.length));
  if (modelId === APPLE_MODEL) return (await appleState())?.window ?? LOCAL_WINDOW;
  const choice = namedChoice(modelId);
  if (choice?.provider === "codex" || modelId === "codex" && name) return codexWindow(choice?.model ?? name!);
  return undefined;
}

/** About how many tokens a text takes, rather too many than too few: a letter of Korean, Chinese or Japanese can take one of its own. */
export function tokensOf(text: string): number {
  const plain = text.match(/[\x00-\x7f]/g)?.length ?? 0;
  return Math.ceil(plain / 3 + (text.length - plain));
}

/** What the messages of before may take of a window: less in a small one, where the rules and the answer need most of it. */
export const earlierBudget = (window: ModelWindow): number => Math.min(MOST_EARLIER, Math.floor(window * (window < 16_000 ? 0.25 : 0.4)));

const LEFT_OUT = "older message(s) of this chat did not fit here and were left out. Do not assume what they said.";
/**
 * The newest of these messages that fit beside everything else that is sent, `used`, with room for an answer. A synopsis of what was
 * before them stays first. What had to go is said, so that no model takes the rest for all there was.
 */
export function fitHistory(history: readonly EarlierMessage[], window: ModelWindow | undefined, used: number, format: "text" | "json" = "text"): EarlierMessage[] {
  if (window === undefined || !history.length) return [...history];
  const room = Math.max(0, Math.min(earlierBudget(window), window - Math.min(16_000, Math.floor(window / 4)) - used));
  const [first] = history, synopsis = first!.from === "assistant" ? first : undefined, turns = history.slice(synopsis ? 1 : 0), kept: EarlierMessage[] = [];
  // A JSON prompt also pays for escaping, roles and separators. Reserve the longest possible omission notice.
  const costOf = (item: EarlierMessage) => tokensOf(format === "json" ? JSON.stringify(item) + "," : item.text);
  const omitted = (count: number): EarlierMessage => ({ from: "assistant", imported: true, text: `${count} ${LEFT_OUT}` });
  const notice = costOf(omitted(history.length));
  if (format === "json" && notice > room) return [];
  const head = synopsis && costOf(synopsis) <= Math.min(room / 2, room - notice) ? synopsis : undefined;
  let left = room - (head ? costOf(head) : 0) - notice;
  // A question goes with its answer, so they stay or go together.
  for (let at = turns.length; at > 0; at -= 2) {
    const pair = turns.slice(Math.max(0, at - 2), at), cost = pair.reduce((sum, message) => sum + costOf(message), 0);
    if (cost > left) break;
    kept.unshift(...pair);
    left -= cost;
  }
  const gone = history.length - kept.length - (head ? 1 : 0);
  return [...(head ? [head] : []), ...(gone ? [omitted(gone)] : []), ...kept];
}
