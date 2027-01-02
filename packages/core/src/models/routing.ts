import type { OneDb } from "../db/oneDb.js";
import { isIncognito } from "../incognito/session.js";
import { DEFAULT_RESERVE, defaultModelOf, getSettings, isChoosing } from "../settings/settings.js";
import type { Effort, ModelProviderInfo, ModelRole, ModelRoutingMode, TaskCategory } from "../types.js";
import { namedChoice, namedModelRows, ledgerOf, providerOfChoice, providerCatalog, type NamedChoice } from "./namedChoices.js";
import { accountIn, isAccountProgram, OWN_LOGIN, withoutAccount } from "./accountIds.js";
import { accountLabel, atAccount, withAccounts } from "./aiAccounts.js";
import { attempts, byQuota, LEVEL_TEXTS, lengthOf, nearestEffort, needOf, roomOf, TIER_TEXTS, tokensUsed, within, type Attempt, type Need, type QuotaState, type Room } from "./choice.js";
import { Harness } from "./harness.js";
import { generateAssistantReply, isDashboardRequest, LOCAL_MODEL, type AssistantReply, type AssistantRequest } from "./modelRouter.js";
import { countsFor, hitLimit, LIMIT_NAMES, LimitLog, limitText, type HitLimit } from "./limits.js";
import { hasRecentGroups, LimitChecks, quotaLimits } from "./limitChecks.js";
import { outgoingCover, privateMode, type PrivateCover } from "../privacy/privateMode.js";
import { ANNOTATION_CROP_MARKER, decideAnnotationCropDelivery } from "../capture/annotationCropDelivery.js";
import { askModel, canAsk, checkSignIn, detectAvailableModels, effortsOf, forgets, ModelError, placeOf, takesModel, type CallOptions, type Destination, type ModelAnswer, type ModelPictureSupport, type ModelRequest } from "./providers.js";
import { hiddenPart, SentLog, type SentPart, type SentUse, type SentYes } from "./sentLog.js";
import { budgetStatus, countsForCap, UsageLog, type ModelCall } from "./usage.js";
import { inEnglish, reasonOf, told, withText, type SolumText } from "../texts.js";
import { grokCompatibilityText } from "./grokCompatibilityText.js";
import { hasLearnConsent, isLearnModel } from "./openCodeTerms.js";
import { hasLearnOnce, takeLearnOnce } from "./learnOnce.js";
import { withModelUse } from "./modelDeletionGuard.js";
import { ApiKeys } from "./apiKeys.js";
import { API_BILLING_TERMS, apiChoice } from "./apiVendors.js";
import { CliStart } from "./cliStart.js";
import { liveThrough } from "./liveAnswer.js";

export interface ChatRequest extends Omit<AssistantRequest, "system"> {
  /** Ask only models that run on this computer. */
  onDevice?: boolean;
  /** For the log of what was sent. A message from a connected chat is one of a channel. */
  usedFor?: "chat" | "channel" | "answer_eval";
  /** See RoutedCall. */
  because?: string;
  /** Asked from the small Quick Ask window: its answer gets no short line of Solum's own (#952), however long the question. */
  quick?: boolean;
  /** Trusted intra-turn provider-model selection; null explicitly pins the provider default. Never a raw UI field. */
  pinnedName?: string | null;
  /** What stands behind `contextSnippets` and `findings`, by name. */
  about?: SentPart[];
  /** Where the user is, as they allowed it for this message. A search of the web gets it too. `findings` has it already. */
  place?: { text: string; hide: (text: string) => string };
  /**
   * The files of the message, as much of them as this model can take. They go in front of `contextSnippets`. Asked right before each
   * attempt, because the next model that Auto turns to can have a much smaller window.
   */
  attached?: (modelId: string) => Promise<string[]>;
}

/** What a message asks for. Whether it must stay on this computer is the caller's choice, never a guess. */
export type ModelTask = Exclude<TaskCategory, "local_private">;
export const MODEL_TASKS: readonly ModelTask[] = ["chat", "quick_lookup", "analysis", "coding"];

export interface Routing {
  task: ModelTask;
  /** Why the model that answered was picked, and the same by its keys. Missing in answers of earlier versions of Solum. */
  reason: string;
  why?: SolumText[];
  mode?: ModelRoutingMode;
  /** Models that were passed over or could not answer, in the order considered. */
  skipped: { model: string; reason: string; /** When it was at a limit: what its program said about that. */ limit?: HitLimit; /** It was asked and failed. Without it, it was passed over. */ asked?: true }[];
}

/** A guess from the words of the message. It only decides the order of models the user has already allowed. */
export function classifyTask(message: string): ModelTask {
  if (/```|\b(code|coding|bugs?|debug|function|typescript|javascript|python|swift|rust|sql|regex|refactor|compile|stack trace)\b|(?<!바)코드|코딩|버그|디버깅|함수|리팩[터토]|컴파일|파이썬|자바스크립트|타입스크립트|정규 ?(표현)?식|(?<![A-Za-zァ-ヶー証])コード|コーディング|バグ|関数|リファクタ|コンパイル|デバッグ|パイソン|正規表現|スタックトレース/i.test(message)) {
    return "coding";
  }
  if (lengthOf(message) > 600 || /\b(analy[sz]e|analysis|compare|comparison|evaluate|trade-?offs?|strategy|pros and cons)\b|분석|비교|평가|전략|장단점|장점과 ?단점|트레이드 ?오프|分析|比較|評価|戦略|長所と短所|トレードオフ/i.test(message)) {
    return "analysis";
  }
  return lengthOf(message) <= 60 ? "quick_lookup" : "chat";
}

const isOnDevice = (id: string, models: ModelProviderInfo[]) => ["local", "builtin"].includes(models.find((model) => model.id === id)?.kind ?? "");

/** What is on this computer, with each account of a program that was added, and the models of the companies for which the user has added a key. */
const modelsNow = async (db: OneDb) => [...withAccounts(await detectAvailableModels()), ...new ApiKeys(db).models()];
/** The names of a list with the account that each one means now. Two names can mean the same one, and that is asked once. */
const throughAccounts = (ids: string[]) => [...new Set(ids.map(atAccount))];
/** The other way round, for what is noted by account: "claude" there is the login of this computer. */
const fromLedger = (id: string) => isAccountProgram(id) ? atAccount(`${id}@${OWN_LOGIN}`) : id;

/** Turns the names in the settings into model ids. "ollama" stands for every Ollama model that runs on this computer. */
export const resolveModels = (names: string[], models: ModelProviderInfo[]) => [...new Set(names.flatMap((name) => {
  const local = models.filter((model) => model.kind === "local" && model.command === name).map((model) => model.id);
  return local.length ? local : [name];
}))];

/** Of the models in Ollama that run on this computer and the one of a Mac, the ones that the user has named first. Not Solum Local, which only quotes notes. */
export async function modelsHere(db: OneDb, found?: ModelProviderInfo[]): Promise<string[]> {
  const models = found ?? await detectAvailableModels(), { models: { taskOverrides, providerPriority }, memory: { embeddingModel } } = getSettings(db);
  const here = models.filter(({ kind, available, model }) => kind === "local" && available && !(model && [embeddingModel, `${embeddingModel}:latest`].includes(model))).map(({ id }) => id);
  return [...new Set([...resolveModels([taskOverrides.local_private, ...providerPriority], models).filter((id) => here.includes(id)), ...here])];
}

/** Who gets a message for which the user picked this model, or none. */
export function chosenNow(db: OneDb, picked?: string): string {
  return picked || defaultModelOf(getSettings(db).models);
}

const SUMMARY = /\b(summari[sz]e|summary)\b|요약|간추려|要約|まとめて/i;
const WRITING = /\b(write|draft|rewrite|rephrase|proofread)\b|작성해|초안|다듬어|교정 ?(봐|해)|(?<![애힘])써 ?(줘|주)|書いて|書き直|言い換え|下書き|添削|校正/i;
/** The role that a message is for. It is finer than the task, which also decides about the rules that go along. */
export const roleOf = (message: string, task: ModelTask): ModelRole => task === "coding" ? task : SUMMARY.test(message) ? "summary" : WRITING.test(message) ? "writing" : task;

/** What decides about one request. `role` is missing where it is the task itself. */
type Asked = Pick<RoutedCall, "task" | "role" | "onDevice" | "paced"> & { quota: boolean; /** It is incognito. */ secret?: boolean; agy?: { catalog: NamedChoice[]; effort?: Effort } };

/** The user's names of the models of a program. None for one that Solum cannot tell which one to use. */
const namesFor = (db: OneDb, id: string) => takesModel(id) ? getSettings(db).models.tierModels[withoutAccount(id)] ?? {} : {};

/** The user's choices for the role and the list, as they are now. A role without a choice of its own goes by the task. */
function listed(db: OneDb, { task, role = task, onDevice }: Asked, models: ModelProviderInfo[]) {
  const settings = getSettings(db).models, roles: ModelRole[] = onDevice ? ["local_private"] : [role, task];
  const from = (has: (of: ModelRole) => boolean) => roles.find(has);
  const picked = from((of) => !!settings.taskOverrides[of]), ordered = from((of) => settings.roles[of].order.length > 0), leveled = from((of) => settings.roles[of].effort !== "");
  return {
    settings, picked, // Models that run here have neither names nor strengths.
    range: onDevice ? { min: "light", max: "top" } as const : settings.roles[role],
    effort: leveled ? settings.roles[leveled].effort as Exclude<typeof settings.reasoningEffort, ""> : settings.reasoningEffort,
    chosen: throughAccounts(resolveModels(picked ? [settings.taskOverrides[picked]] : [], models)),
    order: throughAccounts(resolveModels(ordered ? settings.roles[ordered].order : settings.providerPriority, models)),
  };
}

/** How many requests each model is working on now. */
const working = new WeakMap<OneDb, Map<string, number>>();
const busyOf = (db: OneDb) => working.get(db) ?? working.set(db, new Map()).get(db)!;

/** No account catalog lookup for plain Auto, private work or an unlisted program. */
async function prepareGroups(db: OneDb, asked: Asked, need: Need | undefined, models: ModelProviderInfo[], now: Date, picked?: Effort) {
  if (!asked.quota || asked.onDevice || asked.secret || !models.some((model) => model.id === "agy" && model.available)) return;
  const { chosen, order, effort } = listed(db, asked, models);
  if (![...chosen, ...order].includes("agy") || !getSettings(db).general.onboardingCompleted || !hasRecentGroups(db, now)) return;
  if (isIncognito(db) || privateMode(db).localOnly) return;
  const wish = picked ?? (effort === "auto" ? need?.effort : effort);
  asked.agy = { catalog: await providerCatalog("agy", true), effort: wish && nearestEffort(wish, effortsOf("agy")) };
}

function quotaState(db: OneDb, ids: string[], now: Date, asked?: Asked): QuotaState & { agyModel?: string } {
  const { reserves, quotaTurns } = getSettings(db).models;
  const last = new UsageLog(db).lastAnswered(ids.map(ledgerOf));
  const { limits, agyModel } = quotaLimits(db, now, asked ? asked.agy?.catalog ?? [] : undefined, asked?.agy?.effort);
  return { agyModel, limits: limits.map((limit) => ({ ...limit, model: fromLedger(limit.model) })), reserve: (id) => reserves[ledgerOf(id)] ?? DEFAULT_RESERVE, turns: quotaTurns, ...(last && { last: fromLedger(last) }), busy: busyOf(db), now };
}

/** The models that may be asked, best first. It never adds one that is not in the user's settings. */
function candidates(db: OneDb, asked: Asked, need: Need | undefined, models: ModelProviderInfo[], now: Date): Attempt[] {
  const { settings, chosen, order, range } = listed(db, asked, models);
  const quota = asked.quota ? quotaState(db, order, now, asked) : undefined;
  const list = attempts({
    picked: chosen, order, isOnDevice: (id) => isOnDevice(id, models),
    // Models on this computer are usually small, so harder work goes to the others first.
    harder: asked.task === "coding" || asked.task === "analysis" || need?.tier === "top",
    tier: within(need?.tier ?? "standard", range), range, names: Object.fromEntries([...chosen, ...order].map((id) => [id, namesFor(db, id)])),
    quota,
  });
  for (const attempt of list) if (attempt.id === "agy" && quota?.agyModel) attempt.model = quota.agyModel;
  // Those at their limit are passed over. Where the user wants no fallback they are asked all the same, but only after what runs here.
  if (settings.autoFallbackOnRateLimit) return list;
  const usedUp = ({ picked, room }: Attempt) => !picked && room?.state === "used";
  return [...list.filter((attempt) => !usedUp(attempt)), ...list.filter(usedUp)];
}

/** A number older than that is shown with its time. The window asks for a new one at most this often. */
const OLD_MS = 5 * 60_000;
/** As the footer rounds it: something that is left is never nothing, and something that is used never all. */
const shownLeft = (left: number) => left > 0 && left < 100 ? Math.min(99, Math.max(1, Math.round(left))) : left;

function roomText({ state, window, left, resetsAt, at }: Room, reserve: number, turns: boolean, now: Date): SolumText {
  if (state === "reserve") return { key: "No other can be asked before it, so it uses the {reserve}% that you keep.", params: { reserve } };
  if (state === "used") return { key: "It says that its limit is used up. Every other one is too, or cannot be asked." };
  if (turns) return { key: "It is its turn." };
  const number = state === "room" && { left: shownLeft(left!), window: { key: LIMIT_NAMES[window!] }, resetsAt: resetsAt! };
  return number ? now.getTime() - Date.parse(at!) > OLD_MS ? { key: "{left}% of its {window} limit was left on {readAt}, and that resets on {resetsAt}.", params: { ...number, readAt: at! } }
    : { key: "{left}% of its {window} limit is left by its last report, and that resets on {resetsAt}.", params: number }
    : { key: "It has not reported lately how much of its weekly limit is left, so it takes its place as if that were used evenly." };
}

const NEED_TEXTS = {
  quick: "You asked for a quick answer, so Auto looks for a {tier}.", care: "You asked for care, so Auto looks for a {tier}.",
  long: "It is long or comes with files or findings, so Auto looks for a {tier}.", task: "It looks like {task}, so Auto looks for a {tier}.",
} as const satisfies Record<Need["why"], SolumText["key"]>;

/** Why an attempt is made, in the order in which it was decided. */
function whyOf(db: OneDb, attempt: Attempt, asked: Asked, need: Need | undefined, models: ModelProviderInfo[], now: Date): SolumText[] {
  const { settings, picked, range } = listed(db, asked, models), task = (asked.role ?? asked.task).replace("_", " ");
  const wanted = within(need?.tier ?? "standard", range), tier = TIER_TEXTS[wanted];
  return [
    ...(need ? [{ key: NEED_TEXTS[need.why], params: { task, tier: TIER_TEXTS[need.tier] } }] : []),
    ...(wanted !== (need?.tier ?? "standard") ? [{ key: "Your limits for {task} make it a {tier}." as const, params: { task, tier } }] : []),
    attempt.picked ? asked.onDevice ? { key: "Your choice for messages that stay on this computer." } : { key: "Your choice for {task}.", params: { task: (picked ?? asked.task).replace("_", " ") } }
      : attempt.room ? roomText(attempt.room, settings.reserves[ledgerOf(attempt.id)] ?? DEFAULT_RESERVE, settings.quotaTurns, now)
        : attempt.later ? { key: asked.quota ? "It runs on this computer and uses up no subscription." : "The others in your list come first for this kind of task." }
          : attempt.model && wanted !== "standard" && attempt.tier === wanted ? { key: "First available in your list for {task} with a {tier}.", params: { task, tier } }
            : { key: "First available in your list for {task}.", params: { task } },
    ...(!attempt.tier && !attempt.model && wanted !== "standard" ? [{ key: "It has no {tier} here, so it uses its own choice." as const, params: { tier } }]
      : attempt.tier && attempt.tier !== wanted ? [{ key: "No other could answer as a {wanted}, so this is a {tier}." as const, params: { wanted: tier, tier: TIER_TEXTS[attempt.tier] } }] : []),
  ];
}

/** A reason not to ask. `only` is about one of the models of a program and not about the program. */
interface Refusal { reason: SolumText; limit?: HitLimit; only?: true }

/** Which limit of the user a model is at. Those of the programs are not in it. */
function overLimit(db: OneDb, of: string, here: boolean, now: Date): SolumText | undefined {
  const id = ledgerOf(of);
  const budget = budgetStatus(db, now);
  if (budget.usedUp && !here) return { key: "This month's budget of ${limit} is used up.", params: { limit: budget.limitUsd } };
  const own = budget.models.find((one) => one.model === id);
  const cap = budget.caps?.find((one) => one.usedUp && (one.model ? one.model === id : !here && countsForCap(id)));
  const count = (limitTokens: number) => ({ limit: limitTokens.toLocaleString("en-US") });
  if (own?.usedUp) return { key: "Your limit for Auto of {limit} tokens a month for it is reached.", params: count(own.limitTokens) };
  return cap && { key: cap.model ? "Your limit for Auto of {limit} tokens a day for it is reached."
    : cap.period === "day" ? "Your limit for Auto of {limit} tokens a day for all models is reached." : "Your limit for Auto of {limit} tokens a month for all models is reached.", params: count(cap.limitTokens) };
}

/**
 * Why a model must not be asked now. Checked right before each attempt: while the model before it was at work, another request
 * can have used up the budget, and the user can have changed the settings.
 */
function refusal(db: OneDb, { id, model, tier, out }: Attempt, asked: Asked, models: ModelProviderInfo[], now: Date, consumeOnce = false): Refusal | undefined {
  const { settings, chosen, order } = listed(db, asked, models), here = isOnDevice(id, models);
  if (!chosen.includes(id) && !order.includes(id)) return { reason: { key: "It is no longer in your list." } };
  if (asked.secret && !forgets(id)) return { reason: KEEPS };
  if (asked.onDevice && !here) return { reason: { key: "It does not run on this computer." } };
  const available=models.find(one=>one.id===id);
  if(!available?.available)return {reason:available?.compatibility&&(id==="grok"||id==="cursor-agent")?grokCompatibilityText(available.name,available.compatibility,available.compatibilityMissing):{key:"It is not available."}};
  // A model whose terms say that what is sent to it may learn from it needs a yes to the current version of the terms, for it alone.
  // A "Use once" lets exactly one request through, and is gone right after: it is taken only by the check right before that send.
  if (available.learns && !hasLearnConsent(settings.learnsConsent, id)
    && !(consumeOnce ? takeLearnOnce(db, id) : hasLearnOnce(db, id))) {
    return { reason: { key: "It may learn from what is sent to it, and you have not agreed to that for this model." } };
  }
  if (out) return { reason: { key: "Its models are weaker or stronger than you allow for this kind of message." } };
  const over = overLimit(db, id, here, now);
  if (over) return { reason: over };
  const quota = asked.quota && !here ? quotaState(db, [], now, asked) : undefined;
  if (id === "agy" && model !== quota?.agyModel) return { reason: { key: "It is not available." } };
  const room = quota && byQuota([{ id, model }], quota)[0]!.room;
  if (asked.paced && room?.state === "reserve") return { reason: { key: "Only the part of its limit that you keep is left, and nothing that runs by itself uses that." } };
  if (!settings.autoFallbackOnRateLimit && !(asked.paced && room?.state === "used")) return undefined;
  const ledger = ledgerOf(id), last = new UsageLog(db).lastOutcome(ledger);
  // Its number shows room and it refused all the same, so the number says nothing here.
  const checks = new LimitChecks(db), wait = checks.waits(ledger, model, !model && last?.status === "limit" && !last.named, now);
  if (wait) return { reason: { key: "It refused although its usage shows room, so Auto asks it again only after {resetsAt}.", params: { resetsAt: wait.until } }, limit: last?.limit ?? {}, ...(wait.only && { only: true }) };
  // At most as long as the program itself said, and less when it has shown room since. Without a time, asking it is the only way to know. An answer in between ends it, too.
  // One that is for some of its models does not stand in the way of the others that the user has named. It does for the program's own
  // choice, when that is what met it.
  if (last?.status === "limit" && last.limit?.resetsAt && last.limit.resetsAt > now.toISOString() && (!tier || countsFor(last.limit.window, model) || (!model && !last.named))
    && !checks.ended(ledger, last, model, now)) {
    return { reason: limitText(last.limit), limit: last.limit, ...(last.limit.window && !countsFor(last.limit.window) && { only: true }) };
  }
  // An answer of another model of the same program says nothing about a limit that is only for this one.
  const special = model ? new LimitLog(db).list(now).find((one) => one.model === ledger && one.reached && one.resetsAt && !countsFor(one.window) && countsFor(one.window, model)) : undefined;
  // Quota keeps away from one that has reported all of it as used, also when the program would still go on.
  const hit = special ?? (room?.state === "used" ? room : undefined);
  if (hit) {
    const limit = { ...(hit.window && { window: hit.window }), ...(hit.resetsAt && { resetsAt: hit.resetsAt }) };
    return { reason: limitText(limit), limit, ...(hit.window && !countsFor(hit.window) && { only: true }) };
  }
}

/** Who gets a message, and how far it may go. Kept with one that waits, since it is written for exactly these. */
export interface Reach {
  /** In the order in which they are asked. */
  to: Destination[];
  /** Whether the one that picks goes on to the next one after a used-up limit. */
  fallback: boolean;
  /** In dollars, and for each model in tokens. 0 is no limit. */
  budget: number;
  limits: number[];
}

/** As far as it depends on settings alone. */
export function bounds(db: OneDb, to: Destination[], modelId: string): Omit<Reach, "to"> {
  const { autoFallbackOnRateLimit, monthlyBudgetUsd, tokenLimits } = getSettings(db).models;
  return { fallback: isChoosing(modelId) && autoFallbackOnRateLimit, budget: monthlyBudgetUsd, limits: to.map(({ model }) => tokenLimits[ledgerOf(model)] ?? 0) };
}

/** Who would get this message for a service now. */
export async function reachOf(db: OneDb, modelId: string, message: string, now = new Date()): Promise<Reach> {
  let ids = [atAccount(modelId)];
  if (isChoosing(modelId)) {
    const models = await modelsNow(db), task = classifyTask(message), role = roleOf(message, task);
    const asked: Asked = { task, role, paced: false, quota: modelId !== "auto" };
    const need = getSettings(db).models.autoDifficulty && modelId !== "quota" ? needOf(message, role) : undefined;
    await prepareGroups(db, asked, need, models, now);
    const first = candidates(db, asked, need, models, now);
    ids = [...new Set(first.filter((attempt) => !refusal(db, attempt, asked, models, now)).map(({ id }) => id))];
  }
  const to = await Promise.all(ids.map(async (model) => ({ model, place: await placeOf(model) })));
  return { to, ...bounds(db, to, modelId) };
}

export const sameDestination = (one: Destination, other: Destination) => one.model === other.model && JSON.stringify(one.place) === JSON.stringify(other.place);

/** Whether it goes no further than it was written for: to some of the same, in the same order, and with no more to spend. */
export function staysWithin(now: Reach, written: Reach): boolean {
  let from = 0;
  const at = now.to.map((to) => {
    const found = written.to.findIndex((other, index) => index >= from && sameDestination(to, other));
    from = found < 0 ? Infinity : found + 1;
    return found;
  });
  const more = (one: number, other: number) => other > 0 && (one === 0 || one > other);
  return !at.includes(-1) && (written.fallback || !now.fallback) && !more(now.budget, written.budget) && !at.some((found, index) => more(now.limits[index]!, written.limits[found]!));
}

/** The order in which Quota would ask the programs now, and why. For the usage view: it asks nobody anything. */
export function quotaOrder(db: OneDb, now = new Date()): { model: string; why: SolumText; reserve: number }[] {
  const { providerPriority, reserves, quotaTurns } = getSettings(db).models, ids = throughAccounts(providerPriority.filter((id) => canAsk(id) && countsForCap(id)));
  const rows = byQuota(ids.map((id) => ({ id })), quotaState(db, ids, now)).map(({ id, room }) => {
    const reserve = reserves[ledgerOf(id)] ?? DEFAULT_RESERVE, over = overLimit(db, id, false, now);
    return { over: !!over, model: ledgerOf(id), reserve, why: over ?? (room.state === "used" ? limitText(room) : room.state === "reserve" ? { key: "Only the {reserve}% that you keep is left.", params: { reserve } }
      : quotaTurns ? { key: "Your subscriptions take turns." } : roomText(room, reserve, false, now)) };
  });
  // Quota passes over one at a limit of the user, so it comes last here.
  return rows.sort((a, b) => Number(a.over) - Number(b.over)).map(({ over: _, ...row }) => row);
}

/** Why a model can begin no work in the background now: the user's own limit, or the end of what their plan has. Undefined while it can. */
export function whyFull(db: OneDb, of: string, here: boolean, now = new Date()): SolumText | undefined {
  const own = overLimit(db, of, here, now);
  if (own || here) return own;
  const room = roomOf(ledgerOf(of), { limits: new LimitLog(db).list(now), reserve: () => 0, now }, namedChoice(of)?.model);
  return room.state === "used" ? limitText(room) : undefined;
}

/** Thrown when something changed between the choice and the call, so nothing was sent. */
class PassedOver extends Error {
  constructor(readonly refused: Refusal) { super(inEnglish(refused.reason)); }
}

/** Sends the request to the model of this attempt. It is written down right before that, and nothing goes to a model in another way. */
export type Send = (request: ModelRequest, options?: CallOptions & { /** With its entry in the log, right before it goes out. */ began?: (entry: string, cover?: PrivateCover) => void }) => Promise<ModelAnswer>;

export interface RoutedCall {
  /** For the log of what was sent. */
  usedFor: SentUse;
  about: SentPart[];
  /** A model id, or one of CHOOSING_MODELS. */
  modelId: string;
  /** Ask only models that run on this computer. */
  onDevice?: boolean;
  task: ModelTask;
  /** Finer than the task, when it is known. */
  role?: ModelRole;
  /** What the message needs. Goes by the role when it is missing. */
  need?: Need;
  /** The user's choice for this one request. Null pins the provider default, including for named Task workers. */
  effort?: Effort | null;
  /** Trusted internal pin of a concrete provider model or its default, after the first actual turn route. */
  pinnedName?: string | null;
  captureRoute?: (route:{name:string|null;effort?:Effort})=>void;
  /** Automatic retry may cross recipients only after the entire attempt is certified unsent. */
  certifiedUnsentOnly?: boolean;
  /** Nobody waits for it, such as for a job of the scheduler. Quota gives it nothing of what it keeps. */
  paced?: boolean;
  /** How much text goes in, to estimate the usage of a model that reports none. */
  textLength: number | (() => number);
  /** Why this model is asked, when the user did not pick it for this moment. Auto has reasons of its own. */
  because?: string;
  /** Without the rules of the user, because the request can search the web and its words may leave this computer. */
  bare?: boolean;
  /** It belongs to an incognito chat. */
  incognito?: boolean;
  /** Takes out of the log what goes to the model and is written down nowhere, such as where the user is. */
  hide?: (text: string) => string;
  /** A cover the caller already made for text it prepared with it, such as a title that was cut after its values were taken out, so that the whole request shares one set of placeholders and the answer gets the values back. Without one the cover is made here. */
  cover?: PrivateCover;
  /** Text already covered with `cover`, put after the covered system prompt so it is not covered twice. Left out when the request is not covered, as for a model on this computer. */
  coveredTail?: () => string | undefined;
  /** With the standing rules and the user's settings for that model. Nothing for a model that takes none. */
  run(modelId: string, standing: Pick<AssistantRequest, "system" | "effort">, send: Send): Promise<AssistantReply>;
}

/** How long one may work that uses its own tools. */
const ACT_MS = 15 * 60_000;

const KEEPS: SolumText = { key: "Its program can keep a history of its own, and Solum cannot switch that off, so it gets nothing in incognito." };

/** Makes one call with the chosen model, or with Auto's pick, and records it. With Auto, a model that cannot answer is followed by the next. */
export async function runRouted(
  db: OneDb,
  { usedFor, about, modelId: given, onDevice: onlyHere, task, role = task, need: known, effort: picked, pinnedName, captureRoute, certifiedUnsentOnly, paced, textLength, because, bare, incognito, hide = (text) => text, cover: preparedCover, coveredTail, run }: RoutedCall,
  { now = () => new Date() }: { now?: () => Date } = {},
): Promise<AssistantReply & { routing?: Routing }> {
  const usage = new UsageLog(db), log = new SentLog(db, now), limits = new LimitLog(db);
  const harness = new Harness(db), busy = busyOf(db);
  const mode: ModelRoutingMode = isChoosing(given) ? given : "manual", wanted = atAccount(given);
  // Private mode can keep every request here, as a message can ask for itself.
  const onDevice = privateMode(db).localOnly || onlyHere;
  // One that begins incognito stays so in the logs, also when the session ends before it does. The other way round, the logs look themselves.
  const secret = incognito || isIncognito(db);
  const asked: Asked = { task, role, onDevice, paced, secret, quota: mode === "quota" || mode === "auto_quota" };
  // Quota alone never picks a weaker model because something looks easy.
  const need = () => !onDevice && mode !== "manual" && mode !== "quota" && getSettings(db).models.autoDifficulty ? known ?? needOf("", role) : undefined;

  /** How long it is to think, and what to say about that. Nothing when that is left to the provider. */
  const thinking = (modelId: string, models: ModelProviderInfo[]): { effort?: Effort; why: SolumText[] } => {
    if (picked === null) return { why: [] };
    const { effort } = listed(db, asked, models), wish = picked ?? (effort === "auto" ? need()?.effort : effort);
    const exact=namedChoice(modelId), levels=models.find(model=>model.id===modelId)?.efforts??effortsOf(modelId);
    if(exact&&picked&&!levels.includes(picked))throw Object.assign(told(ModelError,"This model does not support the selected thinking level. No request was sent."),{unsent:true as const});
    const found = wish && nearestEffort(wish, levels);
    if (!found) return { why: [] };
    const level = LEVEL_TEXTS[found];
    return { effort: found, why: [found === wish ? { key: "Thinking: {level}.", params: { level } } : { key: "Thinking: {level}, because it has no level “{asked}”.", params: { level, asked: LEVEL_TEXTS[wish] } }] };
  };

  const skipped: Routing["skipped"] = [];
  /** Its program or Ollama, or the company itself for a model with a key of the user. */
  const hand: typeof askModel = (id, request, options) => apiChoice(id) ? new ApiKeys(db).ask(id, request, options) : askModel(id, request, options);
  const ask = async (modelId: string, name: string | undefined, because: SolumText[], models: ModelProviderInfo[] = [], refusedNow?: () => Refusal | undefined, localOnly = onDevice === true) => {
    // Without a name it is the program's own choice, which can be any of its models.
    const accountingId=ledgerOf(modelId), account=accountIn(modelId);
    const asName = name ?? (Object.values(namesFor(db, accountingId)).some(Boolean) ? null : undefined);
    const { effort, why: level } = thinking(modelId, models);
    // Requests without the rules of the user bring a level of their own.
    let why = [...because, ...(account && account.account !== OWN_LOGIN ? [{ key: "Account: {name}." as const, params: { name: accountLabel(modelId) } }] : []), ...(name ? [{ key: "Model: {model}." as const, params: { model: name } }] : []), ...(canAsk(modelId) && !bare ? level : [])], reason = why.map(inEnglish).join(" ");
    // Looked up right after the check that let it through, so it is this yes and not a later one.
    const { learnsConsent } = getSettings(db).models, key = apiChoice(modelId) && new ApiKeys(db).list().find(({ slot }) => slot === apiChoice(modelId)!.slot);
    const yes: SentYes[] = [{ yes: mode === "manual" ? "model" : "list" },
      ...(!isLearnModel(modelId) ? [] : [hasLearnConsent(learnsConsent, modelId) ? { yes: "terms" as const, version: learnsConsent[modelId]! } : { yes: "terms_once" as const }]),
      ...(key ? [{ yes: "billing" as const, version: API_BILLING_TERMS, at: key.savedAt! }] : [])];
    const levels = providerOfChoice(modelId) === "opencode" ? [] : key ? key.models.find(({ id }) => `${key.slot}/${id}` === modelId)?.efforts ?? [] : models.find(({ id }) => id === modelId)?.efforts ?? effortsOf(modelId);
    const at = now();
    const started = performance.now();
    const sent = new Map<string, string[] | undefined>(), unsent = new Set<string>();
    let ended: string | undefined;
    // The callers count letters, and how many of them make a token depends on the language.
    let went = "";
    const send: Send = async (request, { live: shown, ...options } = {}) => {
      // A local-only place is proven by askModel on its exact destination — verified on this computer right before the call —
      // before the final callback runs. Unknown, changed and remote-only destinations are refused there.
      const place = localOnly ? { at: "here" as const } : await placeOf(modelId);
      // A picture of a marked part is looked at again right before the body leaves (#520): what the model is shown to
      // support and where it runs as of that moment, the user's choice as it is now, and private mode.
      const pictureCheck = request.images?.length ? (support: ModelPictureSupport): void => {
        const { privacy } = getSettings(db);
        const decision = decideAnnotationCropDelivery({
          modelSeesPictures: support.seesPictures, modelOnThisComputer: support.onThisComputer,
          incognito: isIncognito(db), homeLocalOnly: privacy.homeLocalOnly === true, privateMode: privateMode(db).on,
          offline: false, pictureReadable: true, choice: privacy.pictureOutside, oneTime: request.pictureOnce === true,
        });
        if (!decision.sendPicture) throw Object.assign(told(ModelError, "The picture of the marked part cannot be used."), { unsent: true as const });
      } : undefined;
      // Only the text of a marked part goes (the picture was left out or could not be given): the choice "only an AI
      // on this computer" is looked at again right before the call, with what is sent now, and holds back that text too.
      const markedText = !request.images?.length && request.prompt.includes(ANNOTATION_CROP_MARKER);
      let entry = "";
      // One that may wait is sent again by Solum, so the command does not do that itself.
      const once = certifiedUnsentOnly || usedFor === "agent_task" || (usedFor === "chat" && getSettings(db).models.whenOffline === "wait");
      // Durable agent tasks use one CLI invocation with retry disabled where the runner supports it.
      // Only a place that askModel proves to be this computer gets the words as they are.
      const privateNow = privateMode(db), cover = localOnly ? undefined : preparedCover ?? outgoingCover(db);
      const hidden = cover ? cover.hideRequest(request.system, request.prompt, !!request.tools) : request;
      // What the caller already covered with the same cover keeps its placeholders; covering it again would take them for someone else's words.
      const system = hidden.system + (cover ? coveredTail?.() ?? "" : ""), prompt = hidden.prompt;
      // What another request or another model has written is not this answer.
      shown?.text(undefined);
      // The words of a service are covered in private mode until the end of a placeholder is there.
      const live = shown && cover ? liveThrough(shown, (text) => cover.showPart(text)) : shown;
      // Everything but a message of the user in the chat runs locked down, whatever is stored: jobs, messengers, meetings, choices of a tool.
      const start = options.turn && usedFor === "chat" && !secret ? new CliStart(db, accountingId, { ...options.turn, covered: !!Object.keys(cover?.counts ?? {}).length }) : undefined;
      // A listed Antigravity ID already carries its mode, including on a pinned follow-up.
      const level = accountingId === "agy" && name ? undefined : namedChoice(modelId) ? effort : request.effort;
      const answer = await withModelUse(db, modelId, () => hand(modelId, { ...request, system, prompt, effort: level, ...(name && { model: name }) }, { ...options, ...(start?.wanted && options.timeoutMs === undefined && { timeoutMs: ACT_MS }), once, localOnly, start, live, ...(pictureCheck && { pictureCheck }), check: () => {
        captureRoute?.({name:name??null,effort});
        options.check?.({ model: modelId, place });
        const refused = refusedNow?.();
        if (refused) throw new PassedOver(refused);
        if (mode === "manual" && atAccount(given) !== modelId) throw Object.assign(told(ModelError, "Another account was chosen for {name} just now, so nothing was sent. Try it again.", { name: providerOfChoice(given) }), { unsent: true as const });
        // A session can have begun while the request got ready.
        if (isIncognito(db) && !forgets(modelId)) throw told(ModelError, "{name}: {reason}", { name: modelId, reason: KEEPS });
        const latest = privateMode(db);
        if (!localOnly && (latest.localOnly || latest.on && !privateNow.on)) throw told(ModelError, "Private mode was switched on or made stricter just now, so nothing was sent. Try it again.");
        // Only the text of a marked part goes: a model not certainly on this computer gets nothing of it with `local_only`.
        if (markedText) {
          const { privacy } = getSettings(db);
          const decision = decideAnnotationCropDelivery({
            modelSeesPictures: false, modelOnThisComputer: localOnly,
            incognito: isIncognito(db), homeLocalOnly: privacy.homeLocalOnly === true, privateMode: privateMode(db).on,
            offline: false, pictureReadable: true, choice: privacy.pictureOutside,
          });
          if (decision.blocked) throw Object.assign(told(ModelError, "You chose that screen pictures go only to an AI on this computer, so nothing was sent to {model}. Choose a model on this computer, or change it in Settings.", { model: modelId }), { unsent: true as const });
        }
        if (start?.said) why = [...why, start.said], reason = why.map(inEnglish).join(" ");
        const rules = start?.system(system) ?? system;
        went += rules + prompt;
        entry = log.begin({ usedFor, name: modelId, place, task, reason, ...(level && levels.includes(level) && { effort: level }), ...(place.at !== "here" && { allowed: [...yes, ...(start?.raised ? [{ yes: `cli_${start.raised.preset}` as const, version: start.raised.version }] : [])] }), parts: [...about, ...(cover && (privateNow.on || Object.keys(cover.counts).length) ? [hiddenPart(cover)] : [])], web: !!request.web, text: { system: hide(rules), prompt: hide(prompt) }, characters: rules.length + prompt.length, incognito: secret });
        sent.set(entry, undefined);
        options.began?.(entry, cover);
      } })).finally(() => shown?.doing(undefined)).catch((error: unknown) => {
        start?.end(error instanceof ModelError ? error.kind : "failed");
        if (error instanceof ModelError && error.unsent) unsent.add(entry);
        if (error instanceof ModelError && error.limits && !secret) limits.save(accountingId, error.limits, { answered: false, now: now() });
        if (error instanceof ModelError && error.kind === "limit" && !secret) new LimitChecks(db).refused(accountingId, hitLimit(error.limits) ?? {}, { name: asName, began: at, now: now() });
        throw error;
      });
      start?.end("answered");
      ended = answer.ended ?? ended;
      sent.set(entry, answer.searched?.map(hide));
      if (!secret) limits.save(accountingId, answer.limits ?? [], { answered: true, name: asName, now: now() });
      if (!secret) new LimitChecks(db).answered(accountingId, asName, now());
      return cover ? { ...answer, text: cover.show(answer.text) } : answer;
    };
    const record = (call: Pick<ModelCall, "status"> & Partial<ModelCall>) => {
      const { id: usageId } = usage.record({
        at: at.toISOString(), model: accountingId, task, reason, why, mode, inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, usageSource: "unknown",
        durationMs: Math.round(performance.now() - started), ...call,
      }, secret || undefined);
      for (const [entry, searched] of sent) log.end(entry, unsent.has(entry) ? "unsent" : call.status, { usageId, searched });
      return usageId;
    };
    const standing = canAsk(modelId) && !bare ? harness.compose(modelId, { task, onDevice }) : undefined;
    const rules = standing && { rules: standing.versions };
    busy.set(modelId, (busy.get(modelId) ?? 0) + 1);
    try {
      const reply = await run(modelId, standing ? { system: standing.prompt, ...(effort && { effort }) } : {}, send);
      const usageId = reply.modelUsed === LOCAL_MODEL ? undefined : record({ status: "ok", ...(ended && { error: ended }), ...rules, ...(reply.usage ? { ...reply.usage, usageSource: "measured" } : {
          inputTokens: tokensUsed(went, typeof textLength === "number" ? textLength : textLength()), outputTokens: tokensUsed(reply.reply), usageSource: "estimated",
        }) });
      // Solum answers some messages itself, such as one that asks for a dashboard. The model got nothing then, so it had no rules either.
      return { ...reply, ...(reply.modelUsed !== LOCAL_MODEL && rules), ...(usageId && { usageId }), routing: { task, mode, reason, why, skipped } };
    } catch (error) {
      if (certifiedUnsentOnly && error instanceof PassedOver && [...sent.keys()].some(entry => !unsent.has(entry)))
        error = told(ModelError, "Another model would receive the message. Nothing more was sent.", undefined, "stopped");
      if (error instanceof ModelError) {
        // This is about the whole attempt, and an earlier request of it may have arrived.
        if ([...sent.keys()].some((entry) => !unsent.has(entry))) delete error.unsent;
        record({ status: error.kind === "limit" || error.kind === "stopped" ? error.kind : "error", error: error.message, ...(error.kind === "limit" && { limit: hitLimit(error.limits) ?? {} }), ...rules, ...(error.usage && { ...error.usage, usageSource: "measured" }) });
      } else for (const entry of sent.keys()) log.end(entry, "error");
      throw error;
    } finally {
      busy.set(modelId, busy.get(modelId)! - 1);
    }
  };

  if (mode === "manual") {
    if (secret && !forgets(wanted)) throw told(ModelError, "{name}: {reason}", { name: wanted, reason: KEEPS });
    const models = await modelsNow(db);
    const exact=namedChoice(wanted);
    if(exact){
      if(onDevice)throw onlyHere ? told(ModelError,"This message may only go to a model on this computer. Choose one of those.")
        : told(ModelError,"Private mode lets only models on this computer answer. Choose one of those, or change it under Privacy & Security in the settings.");
      const row=(await namedModelRows(models,{includeAccountCatalogs:true,at:accountIn(wanted)?wanted:undefined})).find(model=>model.id===withoutAccount(wanted));
      if(!row||pinnedName!==undefined&&pinnedName!==exact.model)throw Object.assign(told(ModelError,"The selected model or Fast mode is no longer available. No request was sent."),{unsent:true as const});
      models.push({...row,id:wanted});
    }
    if(wanted==="grok"||wanted==="cursor-agent"){
      const program=models.find(model=>model.id===wanted);
      if(!program?.available){
        const text=program?.compatibility?grokCompatibilityText(program.name,program.compatibility,program.compatibilityMissing):undefined;
        if(text)throw Object.assign(withText(new ModelError(inEnglish(text)),text),{unsent:true as const});
        throw Object.assign(told(ModelError,"It is not available."),{unsent:true as const});
      }
    }
    if (onDevice && !isOnDevice(wanted, models)) {
      throw onlyHere ? told(ModelError, "This message may only go to a model on this computer. Choose one of those.")
        : told(ModelError, "Private mode lets only models on this computer answer. Choose one of those, or change it under Privacy & Security in the settings.");
    }
    // A model that runs here stays here. One that the user picks out there is asked there, as they chose.
    // A model whose terms say that what is sent to it may learn from it needs a yes to the current terms, also when it is picked
    // here: a "Use once" lets this one request through and is used up by it, and nothing of it is kept.
    if (models.find((one) => one.id === wanted)?.learns && !hasLearnConsent(getSettings(db).models.learnsConsent, wanted) && !takeLearnOnce(db, wanted)) {
      throw told(ModelError, "It may learn from what is sent to it, and you have not agreed to that for this model.");
    }
    const localOnly = onDevice === true || isOnDevice(wanted, models);
    const { routing, ...reply } = await ask(wanted, exact?exact.model:usedFor === "agent_task" && bare ? undefined : pinnedName===null?undefined:pinnedName??namesFor(db, wanted).standard, because ? [{ key: because as SolumText["key"] }] : [{ key: "Chosen by you." }], models, undefined, localOnly);
    return reply.modelUsed === LOCAL_MODEL ? reply : { ...reply, routing };
  }

  const models = await modelsNow(db);
  const reasons: SolumText[] = [];
  // The message may go out again only when none of those that were asked can have it.
  let offline = false, unsent = true;
  const skip = (model: string, reason: string | SolumText, limit?: HitLimit, asked?: true) => {
    skipped.push({ model, reason: typeof reason === "string" ? reason : inEnglish(reason), ...(limit && { limit }), ...(asked && { asked }) });
    reasons.push({ key: "{name}: {reason}", params: { name: accountLabel(model), reason } });
  };
  await prepareGroups(db, asked, need(), models, now(), picked ?? undefined);
  const first = candidates(db, asked, need(), models, now()), done = new Set<string>(), key = ({ id, tier }: Attempt) => `${id}\n${tier}`;
  const passOver = (attempt: Attempt, { reason, limit, only }: Refusal) => {
    done.add(only ? key(attempt) : attempt.id);
    skip(attempt.id, reason, limit);
  };
  const open = (attempt: Attempt) => !done.has(attempt.id) && !done.has(key(attempt));
  while (true) {
    // The model before this one can have worked for minutes, so the settings are read again, and Quota looks again at what is left.
    const latest = done.size ? candidates(db, asked, need(), models, now()).filter(open) : first;
    const next = (asked.quota ? latest[0] : undefined) ?? first.find(open);
    if (!next) break;
    // The same program as it is set now. One that is no longer there is passed over with a reason.
    const attempt = latest.find((one) => key(one) === key(next)) ?? latest.find(({ id }) => id === next.id) ?? next;
    const { id, model } = attempt;
    // Only after a failure, and by the program's own word. It asks no model.
    let refused = refusal(db, attempt, asked, models, now());
    if (!refused && usage.failedLast(ledgerOf(id))) {
      const signedOut = (await checkSignIn(id, { timeoutMs: 5000 }))?.signedIn === false;
      refused = refusal(db, attempt, asked, models, now()) ?? (signedOut ? { reason: { key: "It is not signed in." } } : undefined);
    }
    if (refused) { passOver(attempt, refused); continue; }
    try {
      // What was picked as a model of this computer, or a message that may only go to one, is only sent when it still is one now:
      // askModel verifies a local-only model on its exact destination right before the call.
      const localOnly = onDevice === true || isOnDevice(id, models);
      return await ask(id, model, whyOf(db, attempt, asked, need(), models, now()), models, () => refusal(db, attempt, asked, models, now(), true), localOnly);
    } catch (error) {
      if (error instanceof PassedOver) { passOver(attempt, error.refused); continue; }
      // Never twice in one request, whatever else it could answer with.
      done.add(id);
      if (!(error instanceof ModelError) || error.kind === "stopped" || error.kind === "timeout" || error.uncertain) throw error;
      if (error.kind === "limit" && !getSettings(db).models.autoFallbackOnRateLimit) throw error;
      if (certifiedUnsentOnly && error.unsent !== true) throw error;
      offline ||= error.kind === "offline";
      unsent &&= error.unsent === true;
      skip(id, reasonOf(error), error.kind === "limit" ? hitLimit(error.limits) ?? {} : undefined, true);
    }
  }
  throw reasons.length ? Object.assign(told(ModelError, "No model in your Auto list could answer. {reasons}", { reasons }, offline ? "offline" : "failed"), unsent && { unsent })
    : Object.assign(told(ModelError, "Auto has no models to ask. Add some in Settings."), { unsent: true as const });
}

/** Answers a chat message with the chosen model, or with Auto's pick, and records every call. */
export async function answerChat(
  db: OneDb,
  request: ChatRequest,
  { now, ...options }: CallOptions & { now?: () => Date } = {},
): Promise<AssistantReply & { routing?: Routing }> {
  if (!request.noImplicitDashboard && isDashboardRequest(request.message)) return generateAssistantReply({ ...request, modelId: LOCAL_MODEL });
  const { usedFor = "chat", history = [], contextSnippets, findings, about = [
    ...(contextSnippets.length ? [{ kind: "memory" as const, count: contextSnippets.length }] : []), ...(findings ? [{ kind: "tool_answers" as const }] : []),
  ] } = request;
  const task = classifyTask(request.message), role = roleOf(request.message, task);
  // The main conversation may end with one short line of its own when the moment is there (#952); a message for somebody else, an evaluation or a quick question never does.
  const personalTouches = usedFor === "chat" && task !== "quick_lookup" && !request.quick && getSettings(db).general.personalTouches;
  let snippets = contextSnippets;
  return runRouted(db, {
    usedFor, about: [{ kind: "message" }, { kind: "earlier", count: history.length }, ...about],
    modelId: request.modelId,
    onDevice: request.onDevice, effort: request.effort, pinnedName: request.pinnedName, because: request.because, task, role, incognito: options.incognito, hide: request.place?.hide,
    need: needOf(request.message, role, !!findings || about.some(({ kind, names }) => kind === "files" && !!names?.length)),
    textLength: () => request.message.length + snippets.join("").length + (request.findings?.length ?? 0) + (request.history ?? []).reduce((sum, { text }) => sum + text.length, 0),
    run: async (modelId, standing, send) => {
      snippets = [...await request.attached?.(modelId) ?? [], ...contextSnippets];
      return generateAssistantReply({ ...request, ...standing, modelId, contextSnippets: snippets, personalTouches }, (asked) => send(asked, options));
    },
  }, { now });
}
