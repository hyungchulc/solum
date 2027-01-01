import {
  atAccount, classifyTask, DEFAULT_RESERVE, getSettings, ledgerOf, LimitLog, namedChoice, nearestEffort, needOf,
  quotaOrder, roleOf, roomOf, sameDestination, taskPlannerOffer, taskPlannerProposal, within,
  type CurrentPlannerScope, type Destination, type Effort, type ModelRole, type OneDb, type SolumSettings,
  type TaskPlannerScope, type TaskThinking, type Tier,
} from "@solum/core";

type Models = SolumSettings["models"];
type Recipient = TaskPlannerScope["recipients"][number];
const work = ["quick_lookup", "analysis", "writing", "summary", "coding", "complex"] as const;
type Work = typeof work[number];

const tiers: Tier[] = ["light", "standard", "top"];
/** The CLI catalogs list names and controls, not relative strength. A user's tier assignment always wins over a family estimate. */
function tierOf(id: string, settings: Models): Tier | undefined {
  const choice = namedChoice(id);
  if (!choice) return;
  const { model, provider } = choice;
  const assigned = tiers.find(tier => settings.tierModels[provider]?.[tier] === model);
  if (assigned) return assigned;
  if (provider === "claude") return model === "haiku" ? "light" : model === "sonnet" ? "standard" : "top";
  if (provider !== "codex" || !/^gpt-\d+(?:\.\d+)?(?:-|$)/i.test(model)) return;
  const family = model.toLowerCase().split(/[-_.]/);
  if (family.some(part => ["nano", "mini", "lite", "spark"].includes(part))) return "light";
  if (family.some(part => ["astra", "pro", "max"].includes(part))) return "top";
  if (/^gpt-\d+(?:\.\d+)?(?:-(?:sol|codex))?$/i.test(model)) return "standard";
}

export function workerOffer(db: OneDb, scope: TaskPlannerScope, current: CurrentPlannerScope) {
  const offer = taskPlannerOffer(scope, current), settings = getSettings(db).models;
  // Send the order alone. The account's actual limits and usage stay here.
  const order = settings.routingMode === "quota" || settings.routingMode === "auto_quota"
    ? quotaOrder(db).map(row => row.model) : [];
  const priority = (id: string) => {
    const index = order.indexOf(ledgerOf(id));
    return index < 0 ? order.length : index;
  };
  return {
    ...offer, input: { ...offer.input, workers: [{ ...offer.input.workers[0], work: work.join(" | ") }] },
    recipients: offer.recipients.map(row => ({ ...row, tier: tierOf(row.destination.model, settings) ?? "unknown" }))
      .sort((a, b) => priority(a.destination.model) - priority(b.destination.model)),
  };
}

/** Strip only the advisory work category. The strict planner must see and validate every other field, including the original recipient. */
function workerDecision(raw: unknown, scope: TaskPlannerScope, current: CurrentPlannerScope) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw) || !("workers" in raw) || !Array.isArray(raw.workers) || raw.workers.length > 4)
    throw new TypeError("Invalid Task workers.");
  const kinds: (Work | undefined)[] = [];
  const workers = raw.workers.map((row: unknown) => {
    if (!row || typeof row !== "object" || Array.isArray(row)) throw new TypeError("Invalid Task worker.");
    const { work: kind, ...worker } = row as Record<string, unknown>;
    if (Object.hasOwn(row, "work") && !work.some(value => value === kind)) throw new TypeError("Invalid Task worker category.");
    kinds.push(kind as Work | undefined);
    return worker;
  });
  const decision = { ...raw, workers };
  return { decision, kinds, proposal: taskPlannerProposal(decision, scope, current) };
}

function namedIn(message: string, id: string) {
  const name = namedChoice(id)?.model.toLowerCase();
  if (!name) return false;
  const words = message.toLowerCase().split(/[^a-z0-9]+/).join(" ");
  const contains = (name: string) => (" " + words + " ").includes(" " + name + " ");
  const parts = name.split(/[-_.]+/);
  const family = parts.at(-1)!;
  return contains(parts.join(" ")) || (parts[0] === "gpt" && ["astra", "sol"].includes(family) && contains(family));
}

const status = { room: 0, unknown: 0, reserve: 1, used: 2 } as const;
const fit: Record<Tier, (Tier | undefined)[]> = {
  light: ["light", "standard", undefined, "top"],
  standard: ["standard", undefined, "light", "top"],
  top: ["top", "standard", undefined, "light"],
};

/** A bare route, and an account with no catalog here, cannot promise a level. Bind an explicit level before approval. */
export function taskThinking(db: OneDb, destination: Destination, instruction: string, levels?: readonly Effort[], role?: ModelRole, automatic?: Effort): TaskThinking | undefined {
  if (destination.place.at === "here") return "unsupported";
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

/** Fit the model before the plan is sealed. Never move work to another program, login or place. */
export function plannedTask(db: OneDb, raw: unknown, scope: TaskPlannerScope, current: CurrentPlannerScope) {
  const { decision, kinds, proposal } = workerDecision(raw, scope, current);
  const settings = getSettings(db).models, now = new Date();
  const quota = { now, limits: new LimitLog(db).list(now), reserve: (id: string) => settings.reserves[id] ?? DEFAULT_RESERVE };
  const choices = scope.recipients.map(row => {
    const id = row.destination.model, choice = namedChoice(id), tier = tierOf(id, settings);
    const configured = choice && tier && settings.tierModels[choice.provider]?.[tier] === choice.model;
    return { row, tier, configured: !!configured, model: choice?.model, room: roomOf(ledgerOf(id), quota, choice?.model) };
  });
  const assigned = proposal.plan.workers.map(worker => scope.recipients.find(row => sameDestination(row.destination, worker.destination))!);
  const thinking = proposal.plan.workers.map((worker, i) => {
    const initial = assigned[i]!, kind = kinds[i], text = worker.role + " " + worker.instruction;
    const task = kind === "coding" || kind === "analysis" || kind === "quick_lookup" ? kind : classifyTask(text);
    const role = kind === "complex" ? (task === "coding" ? task : "analysis") : kind ?? roleOf(text, task);
    // The length of a generated instruction is not a measure of the work it describes.
    const need = kind === "complex" ? needOf("", role, true) : needOf(kind ? "" : text, role);
    const range = settings.roles[role], target = within(settings.routingMode === "quota" ? "standard" : need.tier, range);
    const effort = wantedEffort(settings, worker.instruction, role);
    const wanted = effort === "auto" ? need.effort : effort;
    const override = atAccount(settings.taskOverrides[role] || settings.taskOverrides[task]);
    const order = (range.order.length ? range.order : settings.roles[task].order).filter(id => namedChoice(id)).map(atAccount);
    const named = namedIn(scope.directMessage, initial.destination.model);
    const allowed = ({ id, destination, maxWorkers, budget }: Recipient) =>
      destination.model.split("/")[0] === initial.destination.model.split("/")[0] &&
      sameDestination({ ...destination, model: initial.destination.model }, initial.destination) &&
      assigned.filter((item, index) => index !== i && item.id === id).length < maxWorkers &&
      worker.budget.maxTokens <= budget.maxTokens && worker.budget.maxCostMicros <= budget.maxCostMicros;
    const options = choices.flatMap(({ row, model, room, tier, configured }) => {
      if (!allowed(row)) return [];
      const id = row.destination.model, pinned = named ? row === initial : id === override;
      if (!pinned && (model === "fable" || within(tier ?? "standard", range) !== (tier ?? "standard"))) return [];
      const priority = order.indexOf(id);
      // An opaque catalog slug says nothing about cost or capability. It is never an inferred alternative.
      if (!tier && row !== initial && !pinned && priority < 0) return [];
      return [{ row, room, pinned, configured, takesLevel: !!row.efforts?.includes(wanted), priority: priority < 0 ? order.length : priority, fit: fit[target].indexOf(tier) }];
    });
    const best = options.sort((a, b) => Number(b.pinned) - Number(a.pinned) ||
      status[a.room.state] - status[b.room.state] || a.priority - b.priority || a.fit - b.fit ||
      Number(b.configured) - Number(a.configured) || Number(b.takesLevel) - Number(a.takesLevel) ||
      b.room.rate - a.room.rate || Number(b.row === initial) - Number(a.row === initial))[0];
    if (!best) throw new TypeError("No suitable worker in the approved scope.");
    assigned[i] = best.row;
    const automatic = settings.routingMode === "quota" || best.pinned ? undefined : need.effort;
    return taskThinking(db, best.row.destination, worker.instruction, best.row.efforts, role, automatic);
  });
  const workers = decision.workers.map((worker, i) => ({ ...worker, recipient: assigned[i]!.id }));
  const result = taskPlannerProposal({ ...decision, workers }, scope, current);
  result.plan.workers.forEach((worker, i) => { worker.thinking = thinking[i]; });
  if (result.plan.answer) {
    const main = result.plan.main;
    main.thinking = taskThinking(db, main.destination, scope.directMessage, scope.recipients.find(row => sameDestination(row.destination, main.destination))?.efforts);
  }
  return result;
}
