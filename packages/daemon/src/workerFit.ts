import {
  atAccount, classifyTask, DEFAULT_RESERVE, getSettings, ledgerOf, namedChoice, nearestEffort, needOf, placesOf, quotaLimits, roleOf, roomOf, sameDestination,
  taskLane, taskPlannerDecision, taskPlannerProposal, taskProgramOf, taskWorkerLooksUp, whyFull, within,
  type CurrentPlannerScope, type Destination, type Effort, type ModelRole, type OneDb, type SolumSettings,
  type TaskAdmissionRequest, type TaskPart, type TaskPlannerScope, type TaskRecipient, type TaskThinking, type Tier,
} from "@solum/core";

type Models = SolumSettings["models"];

const TIERS: readonly Tier[] = ["light", "standard", "top"];
/** Free, or on this computer: it takes nothing from a plan of the user, and is usually small. */
const isPlanless = (id: string) => ["opencode", "ollama"].includes(taskProgramOf(id) ?? "");

/** The CLI catalogs list names and controls, not relative strength. A user's tier assignment always wins over a family estimate. */
function tierOf(id: string, settings: Models): Tier | undefined {
  const choice = namedChoice(id);
  if (!choice) return isPlanless(id) ? "light" : undefined;
  const { model, provider } = choice;
  const assigned = TIERS.find(tier => settings.tierModels[provider]?.[tier] === model);
  if (assigned) return assigned;
  if (provider === "claude") return model === "haiku" ? "light" : model === "sonnet" ? "standard" : "top";
  if (provider !== "codex" || !/^gpt-\d+(?:\.\d+)?(?:-|$)/i.test(model)) return;
  const family = model.toLowerCase().split(/[-_.]/);
  if (family.some(part => ["nano", "mini", "lite", "spark"].includes(part))) return "light";
  if (family.some(part => ["astra", "pro", "max"].includes(part))) return "top";
  if (/^gpt-\d+(?:\.\d+)?(?:-(?:sol|codex))?$/i.test(model)) return "standard";
}

/** A bare route, and an account with no catalog here, cannot promise a level. Bind an explicit level before approval. */
export function taskThinking(db: OneDb, destination: Destination, instruction: string, levels?: readonly Effort[], role?: ModelRole, automatic?: Effort): TaskThinking | undefined {
  if (isPlanless(destination.model)) return "unsupported";
  if (!namedChoice(destination.model)) return "default";
  if (!levels) return;
  if (!levels.length) return "unsupported";
  const settings = getSettings(db).models;
  const wanted = wantedEffort(settings, instruction, role);
  const level = wanted === "auto" ? automatic : wanted;
  return level ? nearestEffort(level, levels) : "default";
}

function wantedEffort(settings: Models, instruction: string, role?: ModelRole) {
  const task = role && role !== "writing" && role !== "summary" ? role : classifyTask(instruction);
  return (role && settings.roles[role].effort) || settings.roles[task].effort || settings.reasoningEffort;
}

/** What a part needs, by its kind of work. The length of a generated instruction is not a measure of the work it describes. */
function needOfPart({ work, role: title, instruction, web }: TaskPart, settings: Models) {
  const text = `${title} ${instruction}`;
  const task = work === "coding" || work === "analysis" || work === "quick_lookup" ? work : classifyTask(text);
  const role: ModelRole = work === "complex" ? (task === "coding" ? task : "analysis") : work ?? roleOf(text, task);
  const { effort, tier } = work === "complex" ? needOf("", role, true) : needOf(work ? "" : text, role), range = settings.roles[role];
  return {
    role, range, web, effort, tier: within(tier, range), override: atAccount(settings.taskOverrides[role] || settings.taskOverrides[task]),
    order: (range.order.length ? range.order : settings.roles[task].order).map(atAccount),
  };
}
type Need = ReturnType<typeof needOfPart>;

interface Candidate {
  recipient: TaskRecipient; id: string; ledger: string; tier?: Tier;
  left: "room" | "reserve" | "nothing";
  /** What can be used of its plan a day, in percent. */
  rate: number;
  looksUp: boolean;
  /** Only for somebody who names it. */
  onlyNamed: boolean;
  /** The user has said how strong it is. */
  configured: boolean;
}

function candidatesOf(db: OneDb, recipients: readonly TaskRecipient[], settings: Models): Candidate[] {
  const now = new Date(), { limits, agyModel } = quotaLimits(db, now), full = new Map<string, boolean>();
  const quota = { now, limits, reserve: (id: string) => settings.reserves[id] ?? DEFAULT_RESERVE }, agy = recipients.some(({ id }) => id === `agy/${agyModel}`) ? agyModel : undefined;
  return recipients.map((recipient) => {
    const { model: id, place } = recipient.destination, ledger = ledgerOf(id), choice = namedChoice(id), tier = tierOf(id, settings), room = roomOf(ledger, quota, choice?.model);
    if (!full.has(ledger)) full.set(ledger, !!whyFull(db, ledger, place.at === "here", now));
    return {
      recipient, id, ledger, tier, rate: settings.quotaTurns ? 0 : room.rate, looksUp: taskWorkerLooksUp(db, recipient.destination),
      left: full.get(ledger) || room.state === "used" ? "nothing" : room.state === "reserve" ? "reserve" : "room",
      // The one that costs the most, and a name that says nothing of the strength behind it. Of Antigravity the group with the most left is known.
      onlyNamed: taskProgramOf(id) === "agy" ? choice?.model !== agy : !!choice && (!tier || choice.model === "fable"),
      configured: !!choice && !!tier && settings.tierModels[choice.provider]?.[tier] === choice.model,
    };
  });
}

/** Plans with something left come first, and what the user keeps of one only after all others. Free models and those on this computer take
 * nothing from a plan, but are small: light work goes to them before that, and harder work only then. */
const turnOf = ({ id, left }: Candidate, { tier }: Need) => left === "nothing" ? 4 : isPlanless(id) ? (tier === "light" ? 1 : 3) : left === "reserve" ? 2 : 0;
/** How well each strength does for what a part needs. An answer that is too good costs only more of the plan. */
const STRENGTH: Record<Tier, Record<Tier, number>> = {
  light: { light: 0, standard: 0, top: 1 },
  standard: { standard: 0, top: 1, light: 2 },
  top: { top: 0, standard: 1, light: 2 },
};

/** Best first. `given` counts the parts that each program has of this plan already. */
function ranked(candidates: readonly Candidate[], need: Need, given: ReadonlyMap<string, number>): Candidate[] {
  const count = (program: string) => given.get(program) ?? 0;
  const place = (one: Candidate): number[] => {
    const lane = taskLane(one.id), listed = need.order.indexOf(one.id);
    return [
      // With no search left, an answer that says what it could not look up is better than none.
      Number(need.web && !(one.looksUp && one.left !== "nothing")), Number(one.id !== need.override), turnOf(one, need), STRENGTH[need.tier][one.tier ?? "standard"],
      // With all its places taken, a program would only let the part wait.
      Number(count(lane) >= placesOf(lane)), -one.rate, count(lane),
      listed < 0 ? need.order.length : listed, one.tier ? Math.abs(TIERS.indexOf(one.tier) - TIERS.indexOf(need.tier)) : TIERS.length,
      Number(!one.configured), Number(!one.recipient.efforts?.includes(need.effort)),
    ];
  };
  const places = new Map(candidates.map((one) => [one, place(one)]));
  return [...candidates].sort((a, b) => {
    const left = places.get(a)!, right = places.get(b)!, at = left.findIndex((value, i) => value !== right[i]);
    return at < 0 ? 0 : left[at]! - right[at]!;
  });
}

/** Who can do a part at all: the one that the user has named for it, or everybody that is strong enough, as far as there is one. */
function optionsFor({ named }: TaskPart, need: Need, all: readonly Candidate[]): readonly Candidate[] {
  const allowed = ({ id, tier = "standard", onlyNamed }: Candidate) => id === need.override || within(tier, need.range) === tier && (!onlyNamed || need.order.includes(id));
  if (named) {
    const { model } = named.destination, ofProgram = all.filter((one) => one.ledger === ledgerOf(model) && allowed(one));
    return !namedChoice(model) && !isPlanless(model) && ofProgram.length ? ofProgram : all.filter(({ recipient }) => recipient.id === named.id);
  }
  const strong = all.filter(allowed);
  return strong.length ? strong : all.filter(({ onlyNamed }) => !onlyNamed);
}

const MOST_OTHERS = 2;
/** Who takes over from the first one: the next best ones of other programs and accounts, because what stops one model of a program mostly stops them all. */
function othersOf(able: readonly Candidate[], { autoFallbackOnRateLimit }: Models): Destination[] {
  const had = new Set(able.slice(0, 1).map(({ ledger }) => ledger));
  return autoFallbackOnRateLimit ? able.filter(({ ledger }) => !had.has(ledger) && had.add(ledger)).slice(0, MOST_OTHERS).map(({ recipient }) => recipient.destination) : [];
}

/** Everybody for one piece of work that stays in one hand: first who does it best, and then those whom only the user would take. `others` take over from the first. */
export function bestWorkers(db: OneDb, recipients: readonly TaskRecipient[], { title, text }: { title: string; text: string }): { recipients: TaskRecipient[]; others: Destination[]; thinking(recipient: TaskRecipient): TaskThinking | undefined } {
  const settings = getSettings(db).models, all = candidatesOf(db, recipients, settings), part: TaskPart = { id: "task", role: title, instruction: text, dependsOn: [], web: true };
  const need = needOfPart(part, settings), none = new Map<string, number>(), able = ranked(optionsFor(part, need, all), need, none);
  return {
    recipients: [...able, ...ranked(all.filter((one) => !able.includes(one)), need, none)].map(({ recipient }) => recipient), others: othersOf(able, settings),
    thinking: ({ destination, efforts }) => taskThinking(db, destination, text, efforts, need.role, need.effort),
  };
}

/**
 * Who does each part, before the plan is sealed: of all that can do it the one with the most left of its plan, and then the next ones. The
 * one that the user has named for a part does it, or nobody.
 */
export function plannedTask(db: OneDb, raw: unknown, scope: TaskPlannerScope, current: CurrentPlannerScope, /** The only programs that may, where a project says so. */ programs?: readonly string[]): TaskAdmissionRequest {
  const decision = taskPlannerDecision(raw, scope, current), settings = getSettings(db).models, all = candidatesOf(db, scope.recipients, settings);
  const may = programs ? all.filter(({ id }) => programs.includes(taskProgramOf(id)!)) : all, given = new Map<string, number>();
  const workers = decision.parts.map((part) => {
    // Where the project lets nobody work, the Task says so before it starts.
    const need = needOfPart(part, settings), able = ranked(optionsFor(part, need, part.named || !may.length ? all : may), need, given), [best] = able;
    if (!best) throw new TypeError("No suitable worker in the approved scope.");
    const { destination, efforts } = best.recipient, lane = taskLane(best.id);
    given.set(lane, (given.get(lane) ?? 0) + 1);
    return { destination, thinking: taskThinking(db, destination, part.instruction, efforts, need.role, need.effort), fallback: part.named ? [] : othersOf(able, settings) };
  });
  const result = taskPlannerProposal(decision, scope, workers);
  if (result.plan.answer) {
    const main = result.plan.main;
    main.thinking = taskThinking(db, main.destination, scope.directMessage, scope.recipients.find(({ destination }) => sameDestination(destination, main.destination))?.efforts);
  }
  return result;
}
