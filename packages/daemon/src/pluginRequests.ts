import { outgoingCover, placeholdersIn, privateMode, questionDates, type PluginConnectorHits, type PluginQuestion } from "@solum/core";
import type { SolumContext } from "./app.js";

/**
 * The one way from Home to a connector of an app plugin (#194, #521). A plugin is a program of somebody else with servers of somebody
 * else, and a model that has read a mail can be told by it to pass something on. So everything that a request has in it is decided here,
 * right before it goes, and by what is known to the model at that moment: the words, the days, how both are written, and how often it is
 * asked. What is new in a request belongs in here. The user who searches on the card of the plugin types the words and does not come here.
 */

/** What of a turn the model has by now. */
export interface Heard {
  /** Something of the workspace, of another source or of another plugin, or where the user is. */
  other: boolean;
  /** What this connector has given itself. */
  own: readonly string[];
}
type Question = Pick<PluginQuestion, "query" | "since" | "until">;

/** The plugin was not asked, and the message says why, for the model and the person. */
export class PluginNotAsked extends Error {
  constructor(message: string, readonly why?: "online") { super(message); }
}

export const ONLINE = "This question stays on this computer, so the service was not asked: it would have got the words. This is not a failure, and something may be there. Say so.";
const PERSONAL = "The search has something that private mode takes out of requests, so the plugin did not get it. Nothing was looked for. Ask without it, or say that you could not look there.";
const PRIVATE = "In private mode, this plugin gets only words that the user has written in this message, and only days that the user has named there. Nothing was looked for. Ask with such words, or answer without it.";
const OTHER = "Something of the user is known in this turn already, so this plugin gets only words that the user has written in this message, and only days that the user has named there. Nothing was looked for. Ask with such words, or answer without it.";
const OWN = "The request has text of this plugin in it, so it gets only words that the user has written in this message, words that stand together in one of its own results, and only days that the user has named or that stand there. Nothing was looked for. Ask with such words, or answer without it.";
const OFTEN = "This plugin was asked often enough since something else is known in this turn. Answer from the rest.";
/** From then on. How often it is asked, and what of its results is read, says something as well. */
const MOST_AFTER = 4;

const wordsOf = (text: string): string[] => text.normalize("NFKC").toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}\p{M}]*/gu) ?? [];
/** Written without spaces between words, or with endings on them, so a word can stand within a longer one. */
const WITHIN = "[\\p{sc=Hangul}\\p{sc=Han}\\p{sc=Hiragana}\\p{sc=Katakana}\\p{sc=Thai}\\p{sc=Lao}\\p{sc=Khmer}\\p{sc=Myanmar}ー]";
const ALL_WITHIN = new RegExp(`^${WITHIN}+$`, "u"), BEGINS = new RegExp(`^(?:$|${WITHIN})`, "u"), ENDS = new RegExp(`(?:^|${WITHIN})$`, "u");

/** Where in the message each of these words stands, each at another place, or -1. A number stands whole, and of a Latin word only its end can be missing. */
function placesOf(asked: readonly string[], said: readonly string[]): number[] {
  const taken: [number, number][] = [], starts: number[] = [];
  said.reduce((at, word) => (starts.push(at), at + word.length + 1), 0);
  return asked.map((word) => {
    for (const [index, whole] of said.entries()) for (let at = whole.indexOf(word); at >= 0; at = whole.indexOf(word, at + 1)) {
      const before = whole.slice(0, at), after = whole.slice(at + word.length), from = starts[index]! + at, to = from + word.length;
      if (!ALL_WITHIN.test(word) && !(ENDS.test(before) && (BEGINS.test(after) || /^[\p{L}\p{M}]{3,}$/u.test(word)))) continue;
      if (taken.some(([begins, ends]) => from < ends && begins < to)) continue;
      taken.push([from, to]);
      return from;
    }
    return -1;
  });
}

/**
 * The search in words of the user, and in the order in which these stand in the message, so that signs, repeats and order carry nothing.
 * Beside them, one run of words that stand together in a text of the plugin. Any choice of them would let it offer digits, and a number
 * could be spelled out. Undefined when there is anything else in it.
 */
function inKnownWords(query: string, message: string, own: readonly string[]): string | undefined {
  const asked = wordsOf(query), said = wordsOf(message), each = [...new Set(asked)], places = placesOf(each, said), foreign = asked.map((word) => places[each.indexOf(word)]! < 0);
  const first = foreign.indexOf(true), run = first < 0 ? [] : asked.slice(first, foreign.lastIndexOf(true) + 1);
  // Only signs are no words, and not the empty search that gives the newest.
  if (!asked.length && query.trim() || run.length && !own.some((text) => ` ${wordsOf(text).join(" ")} `.includes(` ${run.join(" ")} `))) return undefined;
  const rest = [...new Set(first < 0 ? asked : [...asked.slice(0, first), ...asked.slice(first + run.length)])], at = placesOf(rest, said);
  return [...rest.map((word, index) => [at[index]!, word] as const).sort(([a], [b]) => a - b).map(([, word]) => word), ...run].join(" ");
}

/** The days that the user has named, in words or as a date or a year. */
function daysIn(message: string): string[] {
  const years = message.normalize("NFKC").match(/(?<!\d)\d{4}(?!\d)/g) ?? [];
  return [...questionDates(message).flatMap(({ since, until }) => [since, until]), ...years.flatMap((year) => [`${year}-01-01`, `${year}-12-31`])];
}

export class PluginRequests {
  private readonly after = new Map<string, number>();

  /** `message` is what the user has written, and nothing else. `stays` says whether nothing of this question may leave the computer now. */
  constructor(private readonly ctx: Pick<SolumContext, "db" | "appPlugins">, private readonly message: string, private readonly stays: () => boolean) {}

  /** With the question as it went out. Null when there is no such connector any more. */
  async search(plugin: string, connector: string, question: Question, heard: Heard, signal: AbortSignal): Promise<PluginConnectorHits & { asked: Question } | null> {
    this.mayAsk(`${plugin}/${connector}`, heard);
    const asked = this.passed(question, heard);
    this.count(`${plugin}/${connector}`, heard);
    const found = await this.ctx.appPlugins.searchConnector(plugin, connector, asked, signal);
    return found && { ...found, asked };
  }

  /** Reads on in one of its results. Its id is what the plugin has called it in this turn, and the model does not get to write one. */
  read(plugin: string, connector: string, item: string, heard: Heard, signal: AbortSignal) {
    this.mayAsk(`${plugin}/${connector}`, heard);
    this.count(`${plugin}/${connector}`, heard);
    return this.ctx.appPlugins.readConnector(plugin, connector, item, signal);
  }

  private mayAsk(which: string, { other }: Heard): void {
    if (this.stays()) throw new PluginNotAsked(ONLINE, "online");
    if (other && (this.after.get(which) ?? 0) >= MOST_AFTER) throw new PluginNotAsked(OFTEN);
  }
  private count(which: string, { other }: Heard): void { if (other) this.after.set(which, (this.after.get(which) ?? 0) + 1); }

  private passed(question: Question, { other, own }: Heard): Question {
    const { query, since, until } = question, { db } = this.ctx, cover = outgoingCover(db);
    // As the model has them. Real values were put back into the search since then, and a tool of the user would show them and ask.
    const seen = (text: string) => { const hidden = cover ? cover.hide(text) : text; return placeholdersIn(hidden).reduce((all, one) => all.replaceAll(one, " "), hidden); };
    const message = seen(this.message), texts = other ? [] : own.map(seen), personal = (asked: Question) => !!cover?.finds([asked.query, asked.since, asked.until]).length;
    if (personal(question)) throw new PluginNotAsked(PERSONAL);
    // Before the model has anything but the conversation, it finds the words itself. In private mode it does not, because a name that only the conversation shows is not found in a search.
    if (!other && !own.length && !privateMode(db).on) return question;
    const words = inKnownWords(query, message, texts), days = daysIn(message), named = (day: string | undefined) => day === undefined || days.includes(day) || texts.some((text) => text.includes(day));
    if (words === undefined || !named(since) || !named(until)) throw new PluginNotAsked(other ? OTHER : own.length ? OWN : PRIVATE);
    const asked = { ...question, query: words };
    if (personal(asked)) throw new PluginNotAsked(PERSONAL);
    return asked;
  }
}
