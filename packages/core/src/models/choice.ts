import type { Effort, ModelRole, Tier } from "../types.js";
import type { SolumText } from "../texts.js";
import { countsFor, WINDOW_MS, type HitLimit, type ModelLimit } from "./limits.js";

// How Auto and Quota choose. Nothing here reads the database, a program or the clock.

const HOUR_MS = 3_600_000, DAY_MS = 24 * HOUR_MS;

/** What a message needs, as far as its words and its length tell. */
export interface Need {
  tier: Tier;
  effort: Effort;
  why: "quick" | "care" | "long" | "task";
}

const CAREFUL = /\b(careful(ly)?|thorough(ly)?|in depth|step[- ]by[- ]step|think hard|rigorous(ly)?)\b|꼼꼼|신중|철저|단계별|깊이 있게|차근차근|잘 생각해|깊이 생각해|엄밀하게|慎重に|丁寧に|じっくり|徹底的|段階的に|ステップ・?バイ・?ステップ|一歩ずつ|よく考えて|厳密に(?!言)/i;
const QUICK = /\b(quick(ly)?|brief(ly)?|in short|short answer|one word|tl;?dr)\b|빨리|빠르게|간단히|간단하게|간략|짧게|대충|한 ?줄로|한마디로|ざっと|手短に|簡単に|簡潔に|短く(?=答|教|説明|まとめ|返)|一言で|素早く/i;
const LONG = 600;

const WIDE = /[\p{Script=Hangul}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー]/gu, wideIn = (text: string) => text.match(WIDE)?.length ?? 0;
/**
 * How long a message is, in letters of English: a syllable of Korean or a letter of Chinese or Japanese says what two and a half of them do.
 * That is what the same questions come to in `sameNeed.test.ts` (2.6 for both languages), a little less so that a short one stays short.
 */
export const lengthOf = (text: string): number => text.length + 1.5 * wideIn(text);
/** About how many tokens a text was, for a program that does not tell it: four letters each, and one for each letter of Korean, Chinese or Japanese. */
export const tokensUsed = (text: string, letters = text.length): number => Math.ceil(letters / 4 + 0.75 * wideIn(text));
const NEEDS: readonly Pick<Need, "tier" | "effort">[] = [{ tier: "light", effort: "low" }, { tier: "standard", effort: "medium" }, { tier: "top", effort: "high" }];

/** `more`: it comes with files, with findings or with answers of tools. */
export function needOf(message: string, role: ModelRole, more = false): Need {
  const usual = role === "quick_lookup" ? 0 : 1, long = more || lengthOf(message) > LONG;
  const care = CAREFUL.test(message), quick = !care && QUICK.test(message);
  const hard = Math.max(0, Math.min(2, usual + Number(long) + Number(care) - Number(quick)));
  return { ...NEEDS[hard]!, why: care ? "care" : quick ? "quick" : long ? "long" : "task" };
}

const TIER_ORDER: readonly Tier[] = ["light", "standard", "top"];
export const within = (tier: Tier, { min, max }: { min: Tier; max: Tier }): Tier =>
  TIER_ORDER[Math.max(TIER_ORDER.indexOf(min), Math.min(TIER_ORDER.indexOf(max), TIER_ORDER.indexOf(tier)))]!;

const LEVELS: readonly Effort[] = ["low", "medium", "high", "xhigh", "max"];
/** The level itself, or the next lower one that there is, or the lowest. Undefined when there are none. */
export const nearestEffort = (wanted: Effort, has: readonly Effort[]): Effort | undefined =>
  LEVELS.slice(0, LEVELS.indexOf(wanted) + 1).findLast((level) => has.includes(level)) ?? LEVELS.find((level) => has.includes(level));

export interface QuotaState {
  /** The last reports of the programs. */
  limits: readonly ModelLimit[];
  /** In percent, by provider. */
  reserve: (id: string) => number;
  /** Take turns, whatever is left. */
  turns: boolean;
  /** Who answered last. */
  last?: string;
  /** How many requests of Solum each one is working on. */
  busy: ReadonlyMap<string, number>;
  now: Date;
}

/** What can still be used of one subscription. Only what its program reported is in it, and nothing that it did not say. */
export interface Room {
  state: "room" | "unknown" | "reserve" | "used";
  /** Percent a day that can be used until the reset. What is unknown gets the place of a week that is used evenly. */
  rate: number;
  /** The limit that leaves the least a day. */
  window?: HitLimit["window"];
  left?: number;
  resetsAt?: string;
  /** When the program said what is left. */
  at?: string;
}

const EVEN_RATE = 100 / 7;
const RANK = { room: 0, unknown: 0, reserve: 1, used: 2 } as const;

/** A report says little about now after a fifth of its window: an hour of five, and a day and a half of a week. */
const isFresh = (age: number, length: number) => age < length / 5;

/** `model` is the program's own name of the model that would answer. */
export function roomOf(id: string, { limits, reserve, now }: Pick<QuotaState, "limits" | "reserve" | "now">, model?: string): Room {
  const rooms = limits.flatMap((limit): Room[] => {
    const { window, over, reached, usedPct, resetsAt } = limit;
    if (limit.model !== id || !countsFor(window, model) || over) return [];
    const age = now.getTime() - Date.parse(limit.at), timeLeft = resetsAt ? Date.parse(resetsAt) - now.getTime() : undefined;
    const length = window && WINDOW_MS[window];
    // After the clock was changed, a time can be one that this window cannot have.
    if (age < 0 || (timeLeft !== undefined && (timeLeft <= 0 || (length !== undefined && timeLeft > length + HOUR_MS)))) return [];
    const known = { ...(window && { window }), ...(resetsAt && { resetsAt }) };
    // Until the reset it does not get less. Without a time, asking is the only way to know.
    if (timeLeft !== undefined && (reached || usedPct === 100)) return [{ state: "used", rate: 0, left: 0, ...known }];
    if (usedPct === undefined || length === undefined) return [];
    const left = 100 - usedPct, usable = left - (timeLeft !== undefined && timeLeft <= DAY_MS ? 0 : reserve(id));
    // What is left can only have become less since, so an old report is enough to know this.
    if (usable <= 0) return [{ state: "reserve", rate: 0, left, ...known }];
    return timeLeft !== undefined && isFresh(age, length) ? [{ state: "room", rate: usable / (timeLeft / DAY_MS), left, at: limit.at, ...known }] : [];
  });
  // All of its limits hold at once, so the tightest one counts.
  const [tightest] = rooms.sort((a, b) => RANK[b.state] - RANK[a.state] || a.rate - b.rate), unknown = { state: "unknown", rate: EVEN_RATE } as const;
  // Much room for a few hours says nothing about the week that it is a part of.
  const isWeekKnown = rooms.some(({ window }) => window && WINDOW_MS[window] > DAY_MS);
  return !tightest || (tightest.state === "room" && !isWeekKnown && tightest.rate > EVEN_RATE) ? unknown : tightest;
}

export interface Ranked { id: string; model?: string; room: Room }

/**
 * Best first: what would expire soonest with the most left, by percent a day until the reset. Then those with only the reserve
 * left, and last those at their limit. Equals take turns, starting after the one that answered last.
 */
export function byQuota<T extends { id: string; model?: string }>(options: readonly T[], state: QuotaState): (T & { room: Room })[] {
  const ids = [...new Set(options.map(({ id }) => id))], last = state.last === undefined ? -1 : ids.indexOf(state.last);
  const turn = (id: string) => (ids.indexOf(id) - last - 1 + ids.length) % ids.length;
  const time = ({ resetsAt }: Room) => resetsAt ? Date.parse(resetsAt) : Infinity;
  return options.map((option) => ({ ...option, room: roomOf(option.id, state, option.model) })).sort((a, b) =>
    RANK[a.room.state] - RANK[b.room.state]
    || (state.turns ? 0 : b.room.rate - a.room.rate || compare(time(a.room), time(b.room)))
    || (state.busy.get(a.id) ?? 0) - (state.busy.get(b.id) ?? 0)
    || turn(a.id) - turn(b.id));
}
const compare = (a: number, b: number) => a === b ? 0 : a < b ? -1 : 1;

export interface Attempt {
  id: string;
  /** How strong it is next to the others of its provider. Missing where the user has named none, so nobody knows. */
  tier?: Tier;
  model?: string;
  /** Why it stands at this place. Missing in Auto, where the order of the user does. */
  room?: Room;
  /** The user picked it for this role. */
  picked?: true;
  /** It runs on this computer and comes after the others. */
  later?: true;
  /** None of its models is one that the user allows for this role. */
  out?: true;
}

export interface Choice {
  /** Best first, as the user has put them. */
  picked: readonly string[];
  order: readonly string[];
  isOnDevice(id: string): boolean;
  /** Whether models on this computer come after the others for this kind of message, because they are usually small. */
  harder: boolean;
  tier: Tier;
  range: { min: Tier; max: Tier };
  names: Record<string, Partial<Record<Tier, string>>>;
  /** Missing when Quota does not choose. */
  quota?: QuotaState;
}

/**
 * Whom to ask, best first. The strength comes first and then who has it, so that a limit leads to an equal of another provider
 * before it leads to another strength. The user's pick for the role comes before everything.
 */
export function attempts({ picked, order, isOnDevice, harder, tier, range, names, quota }: Choice): Attempt[] {
  // Stronger ones first when the wanted one is not weak, because an answer that is too good does no harm.
  const tiers = (tier === "light" ? ["light", "standard", "top"] as const : tier === "standard" ? ["standard", "top", "light"] as const : ["top", "standard", "light"] as const)
    .filter((other) => within(other, range) === other);
  const own = (id: string) => Object.values(names[id] ?? {}).some(Boolean);
  // "standard" without a name is the program's own choice.
  const options = (id: string): Attempt[] => {
    if (!own(id)) return [{ id }];
    const found = tiers.flatMap((of) => names[id]![of] || of === "standard" ? [{ id, tier: of, ...(names[id]![of] && { model: names[id]![of] }) }] : []);
    return found.length ? found : [{ id, out: true }];
  };
  const sorted = (list: Attempt[]): Attempt[] => quota ? byQuota(list, quota) : list;
  const others = order.filter((id) => !picked.includes(id)), here = others.filter(isOnDevice);
  const last = quota ? here : harder ? here : [], first = others.filter((id) => !last.includes(id)).flatMap(options);
  const unnamed = first.filter((option) => !option.tier && !option.out);
  const groups = [
    first.filter((option) => option.tier === tiers[0] || (tier === "standard" && unnamed.includes(option))),
    ...(tier === "standard" ? [] : [unnamed]),
    ...tiers.slice(1).map((of) => first.filter((option) => option.tier === of)),
    first.filter(({ out }) => out),
  ].flatMap(sorted);
  // What is kept is used only when nobody has anything else, also not one of another strength.
  const rank = ({ room }: Attempt) => room ? RANK[room.state] : 0;
  return [
    // The pick counts for more than the range, so one without a fitting model answers with its program's own choice.
    ...picked.flatMap((id) => options(id).map(({ out, ...option }): Attempt => ({ ...option, picked: true, ...(quota && !isOnDevice(id) && { room: roomOf(id, quota, option.model) }) }))),
    ...[0, 1, 2].flatMap((of) => groups.filter((attempt) => rank(attempt) === of)),
    ...last.map((id): Attempt => ({ id, later: true })),
  ];
}

export const TIER_TEXTS = { light: { key: "light model" }, standard: { key: "standard model" }, top: { key: "top model" } } as const satisfies Record<Tier, SolumText>;
export const LEVEL_TEXTS = { low: { key: "Low" }, medium: { key: "Medium" }, high: { key: "High" }, xhigh: { key: "Very high" }, max: { key: "Maximum" } } as const satisfies Record<Effort, SolumText>;
