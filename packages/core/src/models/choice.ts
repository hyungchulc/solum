import type { Effort, ModelRole, Tier } from "../types.js";
import type { SolumText } from "../texts.js";
import { countsFor, WINDOW_MS, type HitLimit, type ModelLimit } from "./limits.js";

// How Solum chooses a model. Nothing here reads the database, a program or the clock.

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

/**
 * Quoted words are what somebody said or what a text holds, not a wish of the person to the assistant.
 * Clauses are split into sentences and then at commas and colons, because a wish and what it is about can sit in one sentence.
 */
const QUOTED = /"[^"\n]*"|“[^”\n]*”|「[^」\n]*」|『[^』\n]*』|‘[^’\n]*’|(?<![\p{L}\p{N}])'[^'\n]*'(?![\p{L}\p{N}])/gu;
const HANGUL = /[\u1100-\u11ff\u3130-\u318f\uac00-\ud7a3]/u, CJK = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff]/u;
const FILLER = /^(?:(?:please|just|so|then|and|but|also|too|very|really|now|first)\s+|(?:좀|그냥|일단|한번|제발|그리고|하지만|우선|먼저)\s*|(?:少し|ちょっと|まず|では|じゃあ)\s*)/iu;
const EN_POLITE = /^(?:(?:can|could|would|will)\s+you\s+|you\s+(?:should|can|could|must|need\s+to|have\s+to)\s+|i\s+(?:need|want|would\s+like|'d\s+like)\b)/i;
const EN_QUESTION = /^(?:why|how|what|when|where|who|whom|which|whose|is|are|was|were|do|does|did|can|could|will|would|should|shall|has|have|had|may|might)\b/i;
const EN_SUBJECT = /^(?:he|she|it|they|we|i|the|a|an|this|that|these|those|his|her|their|its|our|my|your|there|here)\b/i;
const EN_ASK = /\b(?:answer|reply|respond|explain|tell|show|give|list|summari[sz]e|describe|outline|write|state|say|keep|make|be|put|work|think)\b(?:\s+\p{L}+){0,3}\s+(?:brief(?:ly)?|quick(?:ly)?|careful(?:ly)?|thorough(?:ly)?|in\s+short|in\s+depth|step[- ]by[- ]step|think\s+hard)\b|\b(?:brief(?:ly)?|quick(?:ly)?|careful(?:ly)?|thorough(?:ly)?)\s+(?:answer|reply|respond|explain|tell|show|give|list|summari[sz]e|describe|outline|write|state|say)\b|\b(?:in short|short answer|one word|tl;?dr|a quick answer|to be brief|keep it (?:short|brief))\b/iu;
const KO_QUESTION = /^(?:왜|어떻게|뭐|뭐가|무엇|누구|언제|어디|몇|어느|어떤)/u;
const KO_SUBJECT = /^(?:그|그녀|그들|그것|사람|누군가|친구|동료|상사|직장|메일|답장|문자|기사|보고서)(?:이|가|은|는|의|를|에|에서)?\s/u;
const KO_REQUEST = /(?:줘|줘요|주세요|주십시오|주시겠어요|주시겠어|주실래요|주실래|하세요|하십시오|해라|해요|해|볼래요|볼래|줄래요|줄래|할래요|할래|할까요|할까|볼까요|볼까|알려|알려줘|말해|답해|설명해|정리해|요약해|보여|보여줘|적어|써|부탁해요|부탁해|어때요|어때|나을까요|나을까|어떨까요|어떨까|좋겠어요|좋겠어|봐|봐요|보세요|봐줘|줄 수 있어|할 수 있어|주실 수 있어|해 줄 수 있어)$/u;
const JA_QUESTION = /^(?:なぜ|どうして|なんで|いつ|どこ|だれ|誰|何|なに|どの|どれ|どんな|どう)/u;
const JA_SUBJECT = /^(?:彼|彼女|彼ら|人|人々|誰か|友達|同僚|上司|みんな)(?:は|が)/u;
const JA_REQUEST = /(?:ください|下さい|お願い(?:します)?|頼む|くれ|なさい|て(?:ね|よ)?|で(?:ね|よ)?)$/u;

/** Whether a word for speed or care in a clause is a wish for the answer, rather than something the message asks about. */
function directedWish(chunk: string, pattern: RegExp, first: boolean): boolean {
  const global = new RegExp(pattern.source, pattern.flags.replace("g", "") + "g");
  let rest = chunk.replace(global, " ").replace(/[\p{P}\p{S}]/gu, " ").trim();
  for (let i = 0; i < 4; i++) rest = rest.replace(FILLER, "").trim();
  // A clause of the word alone ("Briefly: …", "짧게,", "手短に、") is a wish only where it leads.
  if (!rest) return first;
  const raw = chunk.trim().replace(/[.!?。！？]+$/u, "").trim();
  let head = raw;
  for (let i = 0; i < 2; i++) head = head.replace(FILLER, "").trim();
  if (HANGUL.test(raw)) return !KO_QUESTION.test(head) && !KO_SUBJECT.test(head) && KO_REQUEST.test(raw);
  if (CJK.test(raw)) return !JA_QUESTION.test(head) && !JA_SUBJECT.test(head) && JA_REQUEST.test(raw);
  if (EN_POLITE.test(head)) return EN_ASK.test(raw);
  return !(EN_QUESTION.test(head) || EN_SUBJECT.test(head));
}

/** Whether one of the words in `pattern` is a wish for how the answer is given, in English, Korean or Japanese. */
function wishIn(message: string, pattern: RegExp): boolean {
  const text = message.replace(QUOTED, (quoted) => " ".repeat(quoted.length));
  for (const sentence of text.split(/(?<=[.!?。！？])|\n+/u)) {
    for (const [index, chunk] of sentence.split(/[,;:、，；：]\s*/u).entries()) {
      if (new RegExp(pattern.source, pattern.flags.replace("g", "")).test(chunk) && directedWish(chunk, pattern, index === 0)) return true;
    }
  }
  return false;
}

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
  const care = wishIn(message, CAREFUL), quick = !care && wishIn(message, QUICK);
  const hard = Math.max(0, Math.min(2, usual + Number(long) + Number(care) - Number(quick)));
  return { ...NEEDS[hard]!, why: care ? "care" : quick ? "quick" : long ? "long" : "task" };
}

const TIER_ORDER: readonly Tier[] = ["light", "standard", "top"];
export const within = (tier: Tier, { min, max }: { min: Tier; max: Tier }): Tier =>
  TIER_ORDER[Math.max(TIER_ORDER.indexOf(min), Math.min(TIER_ORDER.indexOf(max), TIER_ORDER.indexOf(tier)))]!;
/** The tier with how long to think that goes with it, and why. */
export const needFor = (tier: Tier, why: Need["why"]): Need => ({ ...NEEDS[TIER_ORDER.indexOf(tier)]!, why });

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
  /** Percent a day that can be used until the reset. What is unknown gets that of a week that is used evenly. */
  rate: number;
  /** The limit that leaves the least a day. */
  window?: HitLimit["window"];
  left?: number;
  resetsAt?: string;
  /** When the program said what is left. */
  at?: string;
}

const EVEN_RATE = 100 / 7;
const RANK = { room: 0, unknown: 1, reserve: 2, used: 3 } as const;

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
  // What is left of a few hours says nothing about the week that they are a part of.
  const isWeekKnown = rooms.some(({ window }) => window && WINDOW_MS[window] > DAY_MS);
  return tightest?.state === "room" && !isWeekKnown ? { ...tightest, state: "unknown", rate: Math.min(EVEN_RATE, tightest.rate) } : tightest ?? unknown;
}

export interface Ranked { id: string; model?: string; room: Room }

/**
 * Best first: what would expire soonest with the most left, by percent a day until the reset. Then those of which nobody knows what is
 * left, those with only the reserve left, and last those at their limit. Equals take turns, starting after the one that answered last.
 */
export function byQuota<T extends { id: string; model?: string }>(options: readonly T[], state: QuotaState): (T & { room: Room })[] {
  const ids = [...new Set(options.map(({ id }) => id))], last = state.last === undefined ? -1 : ids.indexOf(state.last);
  const turn = (id: string) => (ids.indexOf(id) - last - 1 + ids.length) % ids.length;
  const time = ({ state: of, resetsAt }: Room) => resetsAt && of !== "unknown" ? Date.parse(resetsAt) : Infinity;
  // Where all take turns, it does not matter what is left.
  const rank = ({ state: of }: Room) => state.turns && of === "unknown" ? RANK.room : RANK[of];
  return options.map((option) => ({ ...option, room: roomOf(option.id, state, option.model) })).sort((a, b) =>
    rank(a.room) - rank(b.room)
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
  /** What is left of its plan. Missing for what runs on this computer. */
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
  tier: Tier;
  range: { min: Tier; max: Tier };
  names: Record<string, Partial<Record<Tier, string>>>;
  quota: QuotaState;
}

/**
 * Whom to ask, best first. The strength comes first and then who has it, so that a limit leads to an equal of another provider
 * before it leads to another strength. The user's pick for the role comes before everything, and models on this computer come after
 * the others, because they are usually small.
 */
export function attempts({ picked, order, isOnDevice, tier, range, names, quota }: Choice): Attempt[] {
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
  const others = order.filter((id) => !picked.includes(id)), here = others.filter(isOnDevice);
  const first = others.filter((id) => !here.includes(id)).flatMap(options);
  const unnamed = first.filter((option) => !option.tier && !option.out);
  const groups = [
    first.filter((option) => option.tier === tiers[0] || (tier === "standard" && unnamed.includes(option))),
    ...(tier === "standard" ? [] : [unnamed]),
    ...tiers.slice(1).map((of) => first.filter((option) => option.tier === of)),
    first.filter(({ out }) => out),
  ].flatMap((group) => byQuota(group, quota));
  // What is kept is used only when nobody has anything else, also not one of another strength.
  const of = (...states: Room["state"][]) => groups.filter(({ room }) => states.includes(room.state));
  return [
    // The pick counts for more than the range, so one without a fitting model answers with its program's own choice.
    ...picked.flatMap((id) => options(id).map(({ out, ...option }): Attempt => ({ ...option, picked: true, ...(!isOnDevice(id) && { room: roomOf(id, quota, option.model) }) }))),
    ...of("room", "unknown"), ...of("reserve"), ...of("used"),
    ...here.map((id): Attempt => ({ id, later: true })),
  ];
}

export const TIER_TEXTS = { light: { key: "light model" }, standard: { key: "standard model" }, top: { key: "top model" } } as const satisfies Record<Tier, SolumText>;
export const LEVEL_TEXTS = { low: { key: "Low" }, medium: { key: "Medium" }, high: { key: "High" }, xhigh: { key: "Very high" }, max: { key: "Maximum" } } as const satisfies Record<Effort, SolumText>;
