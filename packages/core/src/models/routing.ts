import type { OneDb } from "../db/oneDb.js";
import { isIncognito } from "../incognito/session.js";
import { chatModel, DEFAULT_RESERVE, defaultModelOf, getSettings, isChoosing, KNOWN_TIERS } from "../settings/settings.js";
import type { Effort, ModelProviderInfo, ModelRole, ModelRoutingMode, TaskCategory, Tier } from "../types.js";
import { knownAgyCatalog, namedChoice, namedModelRows, ledgerOf, providerOfChoice, type NamedChoice } from "./namedChoices.js";
import { accountIn, isAccountProgram, OWN_LOGIN, withoutAccount } from "./accountIds.js";
import { accounts, atAccount, modelLabel, withAccounts } from "./aiAccounts.js";
import { attempts, byQuota, LEVEL_TEXTS, lengthOf, nearestEffort, needOf, roomOf, TIER_TEXTS, tokensUsed, within, type Attempt, type Need, type QuotaState, type Room } from "./choice.js";
import { Harness } from "./harness.js";
import { generateAssistantReply, isDashboardRequest, LOCAL_MODEL, type AssistantReply, type AssistantRequest } from "./modelRouter.js";
import { countsFor, hitLimit, LIMIT_NAMES, LimitLog, limitText, type HitLimit } from "./limits.js";
import { hasRecentGroups, LimitChecks, quotaLimits } from "./limitChecks.js";
import { outgoingCover, privateMode, type PrivateCover } from "../privacy/privateMode.js";
import { ANNOTATION_CROP_MARKER, decideAnnotationCropDelivery } from "../capture/annotationCropDelivery.js";
import { askModel, canAsk, checkSignIn, cliPictureSupport, detectAvailableModels, effortsOf, forgets, ModelError, noPicture, OLLAMA_PREFIX, ollamaPictureSupport, placeOf, takesModel, type CallOptions, type Destination, type ModelAnswer, type ModelImage, type ModelPictureSupport, type ModelRequest } from "./providers.js";
import { hiddenPart, SentLog, type SentPart, type SentPlace, type SentUse, type SentYes } from "./sentLog.js";
import { budgetStatus, countsForCap, UsageLog, type ModelCall } from "./usage.js";
import { bareReasonOf, inEnglish, reword, textOf, told, withText, type SolumText } from "../texts.js";
import { grokCompatibilityText } from "./grokCompatibilityText.js";
import { hasLearnConsent, isLearnModel } from "./openCodeTerms.js";
import { hasLearnOnce, takeLearnOnce } from "./learnOnce.js";
import { withModelUse } from "./modelDeletionGuard.js";
import { ApiKeys } from "./apiKeys.js";
import { PROGRAM_NAMES, PROGRAMS } from "./programNames.js";
import { connectedPrograms, programOrder } from "./programOrder.js";
import { noteSignIn, signInOf, withSignIns } from "./signIns.js";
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
   * The files of the message, as much of them as this model can take. Their texts go in front of `contextSnippets`, and their pictures
   * behind those in `images`. Asked right before each attempt, because the next model that is asked can have a much smaller window or
   * see no pictures.
   */
  attached?: (modelId: string) => Promise<FilesFor>;
  /** See RoutedCall. */
  pictures?: boolean;
}

/** What one model gets of the files of a message. Each picture has the name of its file, because attaching that was the yes to it. */
export interface FilesFor {
  texts: string[];
  images?: readonly (ModelImage & { name: string })[];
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
const modelsNow = async (db: OneDb) => [...withAccounts(await detectAvailableModels({ look: getSettings(db).general.onboardingCompleted && "once" })), ...new ApiKeys(db).models()];
/** The names of a list with the account that each one means now. Two names can mean the same one, and that is asked once. */
const throughAccounts = (ids: string[]) => [...new Set(ids.map(atAccount))];
/** The other way round, for what is noted by account: "claude" there is the login of this computer. */
const fromLedger = (id: string) => isAccountProgram(id) ? atAccount(`${id}@${OWN_LOGIN}`) : id;

/**
 * Turns the names in the settings into model ids. "ollama" stands for every Ollama model that runs on this computer, and "opencode" for
 * the first of its models that learns nothing from what is sent to it.
 */
export const resolveModels = (names: string[], models: ModelProviderInfo[]) => [...new Set(names.flatMap((name) => {
  const own = models.filter((model) => model.command === name && (model.kind === "local" || name === "opencode" && model.available && !model.learns)).map((model) => model.id);
  return own.length ? name === "opencode" ? own.slice(0, 1) : own : [name];
}))];

/** Of the models in Ollama that run on this computer and the one of a Mac, the ones that the user has named first. Not Solum Local, which only quotes notes. */
export async function modelsHere(db: OneDb, found?: ModelProviderInfo[]): Promise<string[]> {
  const models = found ?? await detectAvailableModels(), { models: { taskOverrides, providerPriority }, memory: { embeddingModel } } = getSettings(db);
  const here = models.filter(({ kind, available, model }) => kind === "local" && available && !(model && [embeddingModel, `${embeddingModel}:latest`].includes(model))).map(({ id }) => id);
  return [...new Set([...resolveModels([taskOverrides.local_private, ...providerPriority], models).filter((id) => here.includes(id)), ...here])];
}

/** Who gets a message for which the user picked this model, or none. */
export function chosenNow(db: OneDb, picked?: string): string {
  return chatModel(picked || defaultModelOf(getSettings(db).models));
}

const SUMMARY = /\b(summari[sz]e|summary)\b|요약|간추려|要約|まとめて/i;
const WRITING = /\b(write|draft|rewrite|rephrase|proofread)\b|작성해|초안|다듬어|교정 ?(봐|해)|(?<![애힘])써 ?(줘|주)|書いて|書き直|言い換え|下書き|添削|校正/i;
/** The role that a message is for. It is finer than the task, which also decides about the rules that go along. */
export const roleOf = (message: string, task: ModelTask): ModelRole => task === "coding" ? task : SUMMARY.test(message) ? "summary" : WRITING.test(message) ? "writing" : task;

/** What decides about one request. `role` is missing where it is the task itself. */
type Asked = Pick<RoutedCall, "task" | "role" | "onDevice" | "paced"> & {
  /** It is the work of a worker or a job, so the user's choices for that kind of work count. In the chat, only what is left does. */
  work: boolean;
  /** It is incognito. */
  secret?: boolean;
  agy?: { catalog: readonly NamedChoice[]; effort?: Effort };
  /** Those that see pictures, when there are some. */
  sees?: ReadonlySet<string>;
};

/** The names of the models of a program, by the user or else by its maker. None for one that Solum cannot tell which one to use. */
const namesFor = (db: OneDb, id: string, work: boolean): Partial<Record<Tier, string>> =>
  takesModel(id) ? { ...(work && KNOWN_TIERS[withoutAccount(id)]), ...getSettings(db).models.tierModels[withoutAccount(id)] } : {};

const EVERY_TIER = { min: "light", max: "top" } as const;

/** The user's choices for the role and the order of the programs, as they are now. A role without a choice of its own goes by the task. */
function listed(db: OneDb, { task, role = task, onDevice, work }: Asked, models: ModelProviderInfo[]) {
  const settings = getSettings(db).models, roles: ModelRole[] = onDevice ? ["local_private"] : work ? [role, task] : [];
  const from = (has: (of: ModelRole) => boolean) => roles.find(has);
  const picked = from((of) => !!settings.taskOverrides[of]), ordered = from((of) => settings.roles[of].order.length > 0), leveled = from((of) => settings.roles[of].effort !== "");
  return {
    settings, picked, // Models that run here have neither names nor strengths.
    range: onDevice || !work ? EVERY_TIER : settings.roles[role],
    // The level in general is the one of the chat. Workers and jobs go by the work.
    effort: leveled ? settings.roles[leveled].effort as Exclude<typeof settings.reasoningEffort, ""> : work ? "auto" : settings.reasoningEffort,
    chosen: throughAccounts(resolveModels(picked ? [settings.taskOverrides[picked]] : [], models)),
    order: throughAccounts(resolveModels(ordered ? settings.roles[ordered].order : programOrder(settings, connectedPrograms(models)), models)),
  };
}

/** How many requests each model is working on now. */
const working = new WeakMap<OneDb, Map<string, number>>();
const busyOf = (db: OneDb) => working.get(db) ?? working.set(db, new Map()).get(db)!;

/** Whether a model can be given pictures, and whether it runs here. Its own metadata is asked right now. `noFile`: one that reads them from a file cannot. */
export async function pictureSupport(db: OneDb, modelId: string, { noFile = false } = {}): Promise<ModelPictureSupport> {
  if (modelId.startsWith(OLLAMA_PREFIX)) return ollamaPictureSupport(modelId.slice(OLLAMA_PREFIX.length));
  const api = apiChoice(modelId);
  if (api) return { seesPictures: new ApiKeys(db).list().find(({ slot }) => slot === api.slot)?.models.find(({ id }) => id === api.model)?.seesPictures === true, onThisComputer: false };
  return cliPictureSupport(modelId, { noFile });
}

/** Who of those that may be asked sees pictures. */
async function prepareSight(db: OneDb, asked: Asked, models: ModelProviderInfo[]) {
  const { chosen, order } = listed(db, asked, models);
  const seen = await Promise.all([...new Set([...chosen, ...order])].map(async (id) => models.find((model) => model.id === id)?.available && (!asked.onDevice || isOnDevice(id, models))
    && (await pictureSupport(db, id, { noFile: asked.secret })).seesPictures ? id : []));
  asked.sees = new Set(seen.flat());
}

/** No account catalog lookup for private work or an unlisted program. */
async function prepareGroups(db: OneDb, asked: Asked, need: Need | undefined, models: ModelProviderInfo[], now: Date, picked?: Effort) {
  if (asked.onDevice || asked.secret || !models.some((model) => model.id === "agy" && model.available)) return;
  const { chosen, order, effort } = listed(db, asked, models);
  if (![...chosen, ...order].includes("agy") || !getSettings(db).general.onboardingCompleted || !hasRecentGroups(db, now)) return;
  if (isIncognito(db) || privateMode(db).localOnly) return;
  const wish = picked ?? (effort === "auto" ? need?.effort : effort);
  asked.agy = { catalog: await knownAgyCatalog(), effort: wish && nearestEffort(wish, effortsOf("agy")) };
}

function quotaState(db: OneDb, ids: string[], now: Date, asked?: Asked): QuotaState & { agyModel?: string } {
  const { reserves, quotaTurns } = getSettings(db).models;
  const last = new UsageLog(db).lastAnswered(ids.map(ledgerOf));
  const { limits, agyModel } = quotaLimits(db, now, asked ? asked.agy?.catalog ?? [] : undefined, asked?.agy?.effort);
  return { agyModel, limits: limits.map((limit) => ({ ...limit, model: fromLedger(limit.model) })), reserve: (id) => reserves[ledgerOf(id)] ?? DEFAULT_RESERVE, turns: quotaTurns, ...(last && { last: fromLedger(last) }), busy: busyOf(db), now };
}

/** The models that may be asked, best first. It never adds one that is not connected or that the user has switched off. */
function candidates(db: OneDb, asked: Asked, need: Need | undefined, models: ModelProviderInfo[], now: Date): Attempt[] {
  const { settings, chosen, order, range } = listed(db, asked, models), quota = quotaState(db, order, now, asked);
  const ordered = attempts({
    picked: chosen, order, isOnDevice: (id) => isOnDevice(id, models),
    tier: within(need?.tier ?? "standard", range), range, names: Object.fromEntries([...chosen, ...order].map((id) => [id, namesFor(db, id, asked.work)])),
    quota,
  });
  for (const attempt of ordered) if (attempt.id === "agy" && quota.agyModel) attempt.model = quota.agyModel;
  // One that cannot see the picture could only say so, so those that can come first. What the user keeps is not used for that.
  const sees = ({ id, room }: Attempt) => asked.sees?.has(id) && room?.state !== "reserve" && room?.state !== "used";
  const list = [...ordered.filter(sees), ...ordered.filter((attempt) => !sees(attempt))];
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
    : { key: "It has not said lately how much of its plan is left, so it comes after those that have." };
}

/** Why an attempt is made, in the order in which it was decided. */
function whyOf(db: OneDb, attempt: Attempt, asked: Asked, need: Need | undefined, models: ModelProviderInfo[], now: Date): SolumText[] {
  const { settings, picked, range } = listed(db, asked, models), task = (asked.role ?? asked.task).replace("_", " ");
  const wanted = within(need?.tier ?? "standard", range), tier = TIER_TEXTS[wanted];
  return [
    ...(need ? [{ key: "It looks like {task}, so Solum looks for a {tier}." as const, params: { task, tier: TIER_TEXTS[need.tier] } }] : []),
    ...(wanted !== (need?.tier ?? "standard") ? [{ key: "Your limits for {task} make it a {tier}." as const, params: { task, tier } }] : []),
    attempt.picked ? asked.onDevice ? { key: "Your choice for messages that stay on this computer." } : { key: "Your choice for {task}.", params: { task: (picked ?? asked.task).replace("_", " ") } }
      : attempt.room ? roomText(attempt.room, settings.reserves[ledgerOf(attempt.id)] ?? DEFAULT_RESERVE, settings.quotaTurns, now)
        : { key: "It runs on this computer and uses up no subscription." },
    ...(asked.sees?.has(attempt.id) ? [{ key: "It can look at the picture." as const }] : []),
    ...(!attempt.tier && !attempt.model && wanted !== "standard" ? [{ key: "It has no {tier} here, so it uses its own choice." as const, params: { tier } }]
      : attempt.tier && attempt.tier !== wanted ? [{ key: "No other could answer as a {wanted}, so this is a {tier}." as const, params: { wanted: tier, tier: TIER_TEXTS[attempt.tier] } }] : []),
  ];
}

/** A reason not to ask. `only` is about one of the models of a program and not about the program. `guess`: the program has not said until when. */
interface Refusal { reason: SolumText; limit?: HitLimit; only?: true; guess?: true }

/** Which limit of the user a model is at. Those of the programs are not in it. */
function overLimit(db: OneDb, of: string, here: boolean, now: Date): SolumText | undefined {
  const id = ledgerOf(of);
  const budget = budgetStatus(db, now);
  if (budget.usedUp && !here) return { key: "This month's budget of ${limit} is used up.", params: { limit: budget.limitUsd } };
  const own = budget.models.find((one) => one.model === id);
  const cap = budget.caps?.find((one) => one.usedUp && (one.model ? one.model === id : !here && countsForCap(id)));
  const count = (limitTokens: number) => ({ limit: limitTokens.toLocaleString("en-US") });
  if (own?.usedUp) return { key: "Your limit of {limit} tokens a month for it is reached.", params: count(own.limitTokens) };
  return cap && { key: cap.model ? "Your limit of {limit} tokens a day for it is reached."
    : cap.period === "day" ? "Your limit of {limit} tokens a day for all models is reached." : "Your limit of {limit} tokens a month for all models is reached.", params: count(cap.limitTokens) };
}

/**
 * Why a model must not be asked now. Checked right before each attempt: while the model before it was at work, another request
 * can have used up the budget, and the user can have changed the settings. `sending`: it is the check right before the call.
 * `anyway`: nobody else is left, so a limit of its program does not stand in the way.
 */
function refusal(db: OneDb, { id, model, tier, out }: Attempt, asked: Asked, models: ModelProviderInfo[], now: Date, { sending = false, anyway = false } = {}): Refusal | undefined {
  const { settings, chosen, order } = listed(db, asked, models), here = isOnDevice(id, models);
  if (!chosen.includes(id) && !order.includes(id)) return { reason: { key: "It is no longer in your list." } };
  if (asked.secret && !forgets(id)) return { reason: KEEPS };
  if (asked.onDevice && !here) return { reason: { key: "It does not run on this computer." } };
  const available=models.find(one=>one.id===id);
  if(!available?.available)return {reason:available?.compatibility&&(id==="grok"||id==="cursor-agent")?grokCompatibilityText(available.name,available.compatibility,available.compatibilityMissing):{key:"It is not available."}};
  // A model whose terms say that what is sent to it may learn from it needs a yes to the current version of the terms, for it alone.
  // A "Use once" lets exactly one request through, and is gone right after: it is taken only by the check right before that send.
  if (available.learns && !hasLearnConsent(settings.learnsConsent, id)
    && !(sending ? takeLearnOnce(db, id) : hasLearnOnce(db, id))) {
    return { reason: { key: "It may learn from what is sent to it, and you have not agreed to that for this model." } };
  }
  if (out) return { reason: { key: "Its models are weaker or stronger than you allow for this kind of message." } };
  const over = overLimit(db, id, here, now);
  if (over) return { reason: over };
  const quota = here ? undefined : quotaState(db, [], now, asked);
  if (id === "agy" && model !== quota?.agyModel) return { reason: { key: "It is not available." } };
  const room = quota && byQuota([{ id, model }], quota)[0]!.room;
  if (asked.paced && room?.state === "reserve") return { reason: { key: "Only the part of its limit that you keep is left, and nothing that runs by itself uses that." } };
  if (anyway || !settings.autoFallbackOnRateLimit && !(asked.paced && room?.state === "used")) return undefined;
  return atLimit(db, { id, model, tier }, room, now);
}

/** What a program has reported or said last about a limit that stands in the way now. */
function atLimit(db: OneDb, { id, model, tier }: Pick<Attempt, "id" | "model" | "tier">, room: Room | undefined, now: Date): Refusal & { limit: HitLimit } | undefined {
  const ledger = ledgerOf(id), last = new UsageLog(db).lastOutcome(ledger);
  // It refused and has not said until when, or its number shows room all the same, so the number says nothing here.
  const checks = new LimitChecks(db), wait = checks.waits(ledger, model, !model && last?.status === "limit" && !last.named, now);
  if (wait) return { reason: { key: "It said that its limit is used up, so Solum asks it again only after {resetsAt}.", params: { resetsAt: wait.until } }, limit: { ...last?.limit, resetsAt: wait.until }, guess: true, ...(wait.only && { only: true }) };
  // At most as long as the program itself said, and less when it has shown room since. An answer in between ends it, too.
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

/** Who would get this message of the chat for a service now. */
export async function reachOf(db: OneDb, modelId: string, message: string, now = new Date()): Promise<Reach> {
  let ids = [atAccount(modelId)];
  if (isChoosing(modelId)) {
    const models = withSignIns(db, await modelsNow(db), { toAsk: true }), asked: Asked = { task: classifyTask(message), work: false };
    await prepareGroups(db, asked, undefined, models, now);
    const first = candidates(db, asked, undefined, models, now);
    ids = [...new Set(first.filter((attempt) => !refusal(db, attempt, asked, models, now)).map(({ id }) => id))];
  }
  const to = await Promise.all(ids.map(async (model) => ({ model, place: await placeOf(model) })));
  return { to, ...bounds(db, to, modelId) };
}

/** In what earlier versions have stored, Claude Code is called "Claude". */
const nameNow = (place: SentPlace): SentPlace => "name" in place ? { ...place, name: place.name.replace(/^Claude(?= \(|$)/, PROGRAM_NAMES.claude) } : place;
export const sameDestination = (one: Destination, other: Destination) => one.model === other.model && JSON.stringify(nameNow(one.place)) === JSON.stringify(nameNow(other.place));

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

/** What the user sees of a program before they choose, and why it stands at its place. */
export interface ProgramRoom extends Pick<Room, "state" | "left" | "resetsAt"> {
  model: string;
  why: SolumText;
  reserve: number;
  /** Solum does not choose it by itself: the user has switched it off, or not put this account into the order. */
  off?: true;
}

const hasPlan = (id: string) => id === "opencode" || canAsk(id) && countsForCap(id);

function roomsOf(db: OneDb, ids: string[], now: Date): ProgramRoom[] {
  const { reserves, quotaTurns } = getSettings(db).models;
  const rows = byQuota(ids.map((id) => ({ id })), quotaState(db, ids, now)).map(({ id, room }) => {
    const reserve = reserves[ledgerOf(id)] ?? DEFAULT_RESERVE, over = overLimit(db, id, false, now), held = atLimit(db, { id, model: namesFor(db, id, false).standard }, room, now);
    return { place: over ? 2 : held ? 1 : 0, model: ledgerOf(id), reserve,
      ...(held ? { state: "used" as const, resetsAt: held.guess ? undefined : held.limit.resetsAt } : { state: room.state, left: room.left, resetsAt: room.resetsAt }),
      why: over ?? held?.reason ?? (room.state === "reserve" ? { key: "Only the {reserve}% that you keep is left.", params: { reserve } }
        : quotaTurns ? { key: "Your subscriptions take turns." } : roomText(room, reserve, false, now)) } satisfies ProgramRoom & { place: number };
  });
  // Quota passes over one at a limit of its program, and over one at a limit of the user in any case.
  return rows.sort((a, b) => a.place - b.place).map(({ place: _, ...row }) => row);
}

/** The order in which Quota would ask the connected programs now. It asks nobody anything. */
export const quotaOrder = (db: OneDb, connected: readonly string[] = PROGRAMS, now = new Date()): ProgramRoom[] =>
  roomsOf(db, throughAccounts(programOrder(getSettings(db).models, connected).filter(hasPlan)), now);

/** What is left of every connected program and of every account of it, those first that Quota takes. */
export function programRooms(db: OneDb, connected: readonly string[], now = new Date()): ProgramRoom[] {
  const taken = quotaOrder(db, connected, now), ids = [...connected, ...accounts().flatMap(({ id, program }) => connected.includes(program) ? [`${program}@${OWN_LOGIN}`, id] : [])];
  const others = roomsOf(db, throughAccounts(ids.filter(hasPlan)), now).filter(({ model }) => !taken.some((row) => row.model === model));
  return [...taken, ...others.map((row) => ({ ...row, off: true as const }))];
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
  /** A model id, or "quota" for the chat and "auto" for a worker or a job. */
  modelId: string;
  /** Ask only models that run on this computer. */
  onDevice?: boolean;
  task: ModelTask;
  /** Finer than the task, when it is known. */
  role?: ModelRole;
  /** The user's choice for this one request. Null pins the provider default, including for named Task workers. */
  effort?: Effort | null;
  /** Trusted internal pin of a concrete provider model or its default, after the first actual turn route. */
  pinnedName?: string | null;
  captureRoute?: (route:{name:string|null;effort?:Effort})=>void;
  /** Automatic retry may cross recipients only after the entire attempt is certified unsent. */
  certifiedUnsentOnly?: boolean;
  /** Nobody waits for it, such as for a job of the scheduler. It gets nothing of what the user keeps. */
  paced?: boolean;
  /** How much text goes in, to estimate the usage of a model that reports none. */
  textLength: number | (() => number);
  /** Why this model is asked, when the user did not pick it for this moment. A choice by Solum has reasons of its own. */
  because?: string;
  /** Without the rules of the user, because the request can search the web and its words may leave this computer. */
  bare?: boolean;
  /** There are pictures to look at, so one that sees them comes first when Solum chooses. */
  pictures?: boolean;
  /** It belongs to an incognito chat. */
  incognito?: boolean;
  /** Takes out of the log what goes to the model and is written down nowhere, such as where the user is. */
  hide?: (text: string) => string;
  /** A cover the caller already made for text it prepared with it, such as a title that was cut after its values were taken out, so that the whole request shares one set of placeholders and the answer gets the values back. Without one the cover is made here. */
  cover?: PrivateCover;
  /** Text already covered with `cover`, put after the covered system prompt so it is not covered twice. Left out when the request is not covered, as for a model on this computer. */
  coveredTail?: () => string | undefined;
  /** With the standing rules, except for a bare request, and how long the model is to think. Nothing for a model that takes none. */
  run(modelId: string, standing: Pick<AssistantRequest, "system" | "effort">, send: Send): Promise<AssistantReply>;
}

/** What belongs to an answer in the chat. The user's choices for workers and jobs do not count there. */
const OF_CHAT: ReadonlySet<SentUse> = new Set(["chat", "channel", "answer_eval", "web_search", "tool_choice", "tool_fit", "record_plan", "record_answer", "chat_summary", "quick_write"]);

/** How long one may work that uses its own tools. */
const ACT_MS = 15 * 60_000;

const KEEPS: SolumText = { key: "Its program can keep a history of its own, and Solum cannot switch that off, so it gets nothing in incognito." };

/** Makes one call with the chosen model, or with the one that Solum chooses, and records it. Then, a model that cannot answer is followed by the next. */
export async function runRouted(
  db: OneDb,
  { usedFor, about, modelId: given, onDevice: onlyHere, task, role = task, effort: picked, pinnedName, captureRoute, certifiedUnsentOnly, paced, textLength, because, bare, pictures, incognito, hide = (text) => text, cover: preparedCover, coveredTail, run }: RoutedCall,
  { now = () => new Date() }: { now?: () => Date } = {},
): Promise<AssistantReply & { routing?: Routing }> {
  const usage = new UsageLog(db), log = new SentLog(db, now), limits = new LimitLog(db);
  const harness = new Harness(db), busy = busyOf(db);
  const mode: ModelRoutingMode = !isChoosing(given) ? "manual" : given === "quota" ? given : "auto", wanted = atAccount(given);
  // Private mode can keep every request here, as a message can ask for itself.
  const onDevice = privateMode(db).localOnly || onlyHere;
  // One that begins incognito stays so in the logs, also when the session ends before it does. The other way round, the logs look themselves.
  const secret = incognito || isIncognito(db);
  const asked: Asked = { task, role, onDevice, paced, secret, work: mode === "auto" || mode === "manual" && !OF_CHAT.has(usedFor) };
  // In the chat, nobody gets a weaker model because something looks easy.
  const need = () => !onDevice && mode === "auto" ? needOf("", role) : undefined;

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
    const asName = name ?? (Object.values(namesFor(db, accountingId, asked.work)).some(Boolean) ? null : undefined);
    const { effort, why: level } = thinking(modelId, models);
    // Requests without the rules of the user bring a level of their own, except where Solum chooses.
    let why = [...because, ...(account && account.account !== OWN_LOGIN ? [{ key: "Account: {name}." as const, params: { name: modelLabel(modelId) } }] : []), ...(name ? [{ key: "Model: {model}." as const, params: { model: name } }] : []), ...(canAsk(modelId) && (!bare || mode === "auto") ? level : [])], reason = why.map(inEnglish).join(" ");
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
      // Pictures are looked at again right before the body leaves (#520): what the model is shown to support and where it
      // runs as of that moment, private mode, and for one of the screen the user's choice as it is now. One with a name is
      // a file that the user has attached, and that was the yes.
      const seen = request.images ?? [], files = [...new Set(seen.flatMap(({ name }) => name ?? []))];
      const pictureCheck = seen.length ? (support: ModelPictureSupport): void => {
        const { privacy } = getSettings(db);
        // Nothing can be taken out of a picture, so in private mode it goes to nobody else.
        if (!support.seesPictures || !support.onThisComputer && privateMode(db).on) throw noPicture();
        if (seen.every(({ name }) => name !== undefined)) return;
        const decision = decideAnnotationCropDelivery({
          modelSeesPictures: support.seesPictures, modelOnThisComputer: support.onThisComputer,
          incognito: isIncognito(db), homeLocalOnly: privacy.homeLocalOnly === true, privateMode: privateMode(db).on,
          offline: false, pictureReadable: true, choice: privacy.pictureOutside, oneTime: request.pictureOnce === true,
        });
        if (!decision.sendPicture) throw noPicture();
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
        if (isIncognito(db) && !forgets(modelId)) throw told(ModelError, "{name}: {reason}", { name: modelLabel(modelId), reason: KEEPS });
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
        entry = log.begin({ usedFor, name: modelId, place, task, reason, ...(level && levels.includes(level) && { effort: level }), ...(place.at !== "here" && { allowed: [...yes, ...(start?.raised ? [{ yes: `cli_${start.raised.preset}` as const, version: start.raised.version }] : [])] }), parts: [...about, ...(files.length ? [{ kind: "pictures" as const, count: seen.filter(({ name }) => name !== undefined).length, names: files }] : []), ...(cover && (privateNow.on || Object.keys(cover.counts).length) ? [hiddenPart(cover)] : [])], web: !!request.web, text: { system: hide(rules), prompt: hide(prompt) }, characters: rules.length + prompt.length, incognito: secret });
        sent.set(entry, undefined);
        options.began?.(entry, cover);
      } })).finally(() => shown?.doing(undefined)).catch((error: unknown) => {
        start?.end(error instanceof ModelError ? error.kind : "failed");
        if (error instanceof ModelError && error.unsent) unsent.add(entry);
        if (error instanceof ModelError && error.limits && !secret) limits.save(accountingId, error.limits, { answered: false, now: now() });
        if (error instanceof ModelError && error.kind === "limit") {
          const hit = hitLimit(error.limits) ?? {};
          if (!secret) new LimitChecks(db).refused(accountingId, hit, { name: asName, began: at, now: now() });
          // Some programs never say until when. What they have said of their usage before can tell.
          const said = textOf(error), known = limits.withEnd(accountingId, hit, asName, now());
          if (!hit.resetsAt && known.resetsAt && said?.params?.reason) reword(error, { ...said, params: { ...said.params, reason: limitText(known) } });
        }
        throw error;
      });
      start?.end("answered");
      ended = answer.ended ?? ended;
      sent.set(entry, answer.searched?.map(hide));
      if (!secret) limits.save(accountingId, answer.limits ?? [], { answered: true, name: asName, now: now() });
      if (!secret) new LimitChecks(db).answered(accountingId, asName, now());
      noteSignIn(db, [{ id: modelId, signedIn: true }]);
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
      const reply = await run(modelId, { ...(standing && { system: standing.prompt }), ...(effort && { effort }) }, send);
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
    if (secret && !forgets(wanted)) throw told(ModelError, "{name}: {reason}", { name: modelLabel(wanted), reason: KEEPS });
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
    const { routing, ...reply } = await ask(wanted, exact?exact.model:usedFor === "agent_task" && bare ? undefined : pinnedName===null?undefined:pinnedName??namesFor(db, wanted, asked.work).standard, because ? [{ key: because as SolumText["key"] }] : [{ key: "Chosen by you." }], models, undefined, localOnly);
    return reply.modelUsed === LOCAL_MODEL ? reply : { ...reply, routing };
  }

  const models = withSignIns(db, await modelsNow(db), { toAsk: true });
  const reasons: SolumText[] = [];
  // The message may go out again only when none of those that were asked can have it.
  let offline = false, unsent = true;
  const skip = (model: string, reason: string | SolumText, limit?: HitLimit, asked?: true) => {
    skipped.push({ model, reason: typeof reason === "string" ? reason : inEnglish(reason), ...(limit && { limit }), ...(asked && { asked }) });
    reasons.push({ key: "{name}: {reason}", params: { name: modelLabel(model), reason } });
  };
  await prepareGroups(db, asked, need(), models, now(), picked ?? undefined);
  if (pictures) await prepareSight(db, asked, models);
  const first = candidates(db, asked, need(), models, now()), done = new Set<string>(), signedIn = new Set<string>(), key = ({ id, tier }: Attempt) => `${id}\n${tier}`;
  /** Those that were passed over only because of a limit of their program, with when it ends. */
  const held: (Attempt & { until: string })[] = [];
  const passOver = (attempt: Attempt, { reason, limit, only }: Refusal) => {
    done.add(only ? key(attempt) : attempt.id);
    if (limit) held.push({ ...attempt, until: limit.resetsAt ?? "~" });
    skip(attempt.id, reason, limit);
  };
  const open = (attempt: Attempt) => !done.has(attempt.id) && !done.has(key(attempt));
  while (true) {
    // The model before this one can have worked for minutes, so the settings are read again, and so is what is left.
    const latest = done.size || signedIn.size ? candidates(db, asked, need(), models, now()).filter(open) : first;
    const next = latest[0] ?? first.find(open);
    // Nobody else is left. Who waits for an answer gets one where a program still gives it, so the one whose limit ends first is asked all the same.
    const anyway = !next && !paced ? held.splice(0).sort((a, b) => a.until.localeCompare(b.until)).find(({ id }) => !skipped.some((one) => one.model === id && one.asked)) : undefined;
    if (!next && !anyway) break;
    if (anyway) {
      const at = skipped.findIndex(({ model }) => model === anyway.id);
      skipped.splice(at, 1);
      reasons.splice(at, 1);
    }
    // The same program as it is set now. One that is no longer there is passed over with a reason.
    const attempt = anyway ?? latest.find((one) => key(one) === key(next!)) ?? latest.find(({ id }) => id === next!.id) ?? next!;
    const { id, model } = attempt, refusedNow = (sending = false) => refusal(db, attempt, asked, models, now(), { sending, anyway: !!anyway });
    const refused = refusedNow();
    if (refused) { passOver(attempt, refused); continue; }
    // Only before its first answer and after a failure, and by the program's own word. It asks no model. Another request can have taken it
    // meanwhile, so the choice is made again.
    if (!anyway && !signedIn.has(id) && (usage.failedLast(ledgerOf(id)) || !(signInOf(db, id) ?? usage.lastAnswered([ledgerOf(id)])))) {
      const check = await checkSignIn(id, { timeoutMs: 5000 });
      if (check) noteSignIn(db, [{ id, signedIn: check.signedIn }]);
      if (check?.signedIn === false) passOver(attempt, { reason: { key: "It is not signed in." } });
      else signedIn.add(id);
      continue;
    }
    try {
      // What was picked as a model of this computer, or a message that may only go to one, is only sent when it still is one now:
      // askModel verifies a local-only model on its exact destination right before the call.
      const localOnly = onDevice === true || isOnDevice(id, models);
      const why: SolumText[] = anyway ? [{ key: "Every program is at its limit. This one was asked all the same, because its limit ends first." }] : whyOf(db, attempt, asked, need(), models, now());
      return await ask(id, model, why, models, () => refusedNow(true), localOnly);
    } catch (error) {
      if (error instanceof PassedOver) { passOver(attempt, error.refused); continue; }
      // Never twice in one request, whatever else it could answer with.
      done.add(id);
      if (!(error instanceof ModelError) || error.kind === "stopped" || error.kind === "timeout" || error.uncertain) throw error;
      if (error.kind === "limit" && !getSettings(db).models.autoFallbackOnRateLimit) throw error;
      if (certifiedUnsentOnly && error.unsent !== true) throw error;
      offline ||= error.kind === "offline";
      unsent &&= error.unsent === true;
      skip(id, bareReasonOf(error), error.kind === "limit" ? hitLimit(error.limits) ?? {} : undefined, true);
    }
  }
  throw reasons.length ? Object.assign(told(ModelError, "No program could answer. {reasons}", { reasons }, offline ? "offline" : "failed"), unsent && { unsent })
    : Object.assign(told(ModelError, "No program is connected that Solum may ask. Connect one in Settings."), { unsent: true as const });
}

/** Answers a chat message with the chosen model, or with the one that Quota takes, and records every call. */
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
    modelId: chatModel(request.modelId), pictures: request.pictures,
    onDevice: request.onDevice, effort: request.effort, pinnedName: request.pinnedName, because: request.because, task, role, incognito: options.incognito, hide: request.place?.hide,
    textLength: () => request.message.length + snippets.join("").length + (request.findings?.length ?? 0) + (request.history ?? []).reduce((sum, { text }) => sum + text.length, 0),
    run: async (modelId, standing, send) => {
      const files = await request.attached?.(modelId);
      snippets = [...files?.texts ?? [], ...contextSnippets];
      return generateAssistantReply({ ...request, ...standing, modelId, contextSnippets: snippets, images: [...request.images ?? [], ...files?.images ?? []], personalTouches }, (asked) => send(asked, options));
    },
  }, { now });
}
