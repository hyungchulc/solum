import { createHash } from "node:crypto";
import { DEVICE_LIMITS, homePolicy, IncognitoError, inEnglish, isIncognito, ModelError, namesPrivateProject, type ConversationTurn, type DeviceRight, type HomeConversationState, type ToolCall } from "@solum/core";
import type { SolumContext } from "./app.js";
import type { HomeConversationController } from "./homeConversation.js";
import type { NextHelp } from "./homeNext.js";
import { Refused } from "./inboxServer.js";
import { HttpError } from "./refuse.js";
import { InputError, optBoolean, optCount, optString, reqString, type Input } from "./validate.js";
import { validTimeZone } from "./questionClock.js";

/**
 * The Home chat for a paired phone (#769). There is no second conversation and no second queue: a question goes to the messages that wait
 * for Home, and from there it is answered as every other one. Asking and hearing the answer are two requests, so the phone can be off
 * meanwhile. What goes to the phone is only what `turnFor`, `view` and `whole` name one by one.
 */
export const DEVICE_CHAT = {
  /** How long a request waits for something new. The connection is cut after 30 seconds. */
  waitMs: 20_000,
  /** At least this long, so that a phone that asks again at once stays below the requests that it has in a minute. */
  pauseMs: 1_000,
  /** How often it is looked whether something has changed. */
  lookMs: 250,
  /** Turns in one answer. */
  turns: 20,
} as const;

/** `may` has who can be asked, when the model is only chosen with the message. */
export interface Who { id: string; name: string; may?: string }
/** What of Home, which is in `app.ts`, a phone can use. */
export interface HomeHands {
  owner(): HomeConversationController;
  models(): Promise<{ who(modelId: string | undefined): Who & { available: boolean }; name(id: string): string }>;
  /** What may help an answer, as the app offers it for this model. */
  help(modelId: string | undefined): NextHelp;
  /** Who would get a message now. */
  chosen(modelId: string | undefined): string;
  /** A message has begun to wait. */
  sent(id: string): void;
  decide(call: string, approved: boolean): Promise<unknown>;
  cancel(turn: string): unknown;
}

type Known = { id: string; name: string; may: DeviceRight[] };
export interface DeviceChatRequest { method: string; path: string; query: Input; body: Input; /** Looks again whether the device still may. */ still(): Known; /** The device has hung up. */ gone: AbortSignal }

/** `why` is for the app on the phone, which says it in the language of its user. */
export class ChatRefused extends Refused {
  constructor(status: number, readonly said: { why: string } & Record<string, unknown>, message: string, seconds?: number) {
    super(status, message, seconds === undefined ? {} : { "Retry-After": String(seconds) });
  }
}

const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("base64url");
const ONE = /^\/v1\/chat\/([0-9a-f-]{36})$/, ASK = /^\/v1\/chat\/asks\/([0-9a-f-]{36})$/;
const money = (micros: number) => micros / 1_000_000;

export interface PhoneTurn {
  number: number; text: string; answer: string; who: { id: string; name: string }; at: string; state: "done" | "stopped" | "interrupted";
  /** The device that asked it. */
  from?: string;
  /** Names only. */
  files?: string[]; sources?: { label: string; kind: "record" | "memory" | "web"; title: string }[];
  /** It proposes a job at set times. Only the computer shows it and can save it. */
  onComputer?: true;
}
/** All that goes to a phone of one message and its answer. Nothing else of a turn does: no text of a source, no file, no path, no rule and not what a tool got or said. */
export function turnFor(turn: ConversationTurn & { device?: string }, name: (id: string) => string): PhoneTurn {
  const sources = [
    ...(turn.recordContext?.sources ?? []).map(({ title }, index) => ({ label: `R${index + 1}`, kind: "record" as const, title })),
    ...(turn.memoryContext?.sources ?? []).map(({ title }, index) => ({ label: `M${index + 1}`, kind: "memory" as const, title })),
    ...(turn.web?.pages ?? []).map(({ number, title }) => ({ label: String(number), kind: "web" as const, title })),
  ], files = turn.files.map((file) => file.name);
  return {
    number: turn.id!, text: turn.message, answer: turn.reply, who: { id: turn.modelUsed, name: name(turn.modelUsed) }, at: turn.createdAt, state: turn.unfinished ?? "done",
    ...(turn.device !== undefined && { from: turn.device }), ...(files.length && { files }), ...(sources.length && { sources }), ...(turn.tools?.some(({ jobProposal }) => jobProposal) && { onComputer: true }),
  };
}

type Models = Awaited<ReturnType<HomeHands["models"]>>;
/** What a phone needs of a conversation that goes on for years, and one more, which tells that there is more. It is read several times a second while an answer is written. */
const PART = { last: DEVICE_CHAT.turns + 1, shared: true } as const;
/** Something that Solum has asked the user in the chat. */
interface Open { id: string; kind: "tool" | "place" | "task"; title: string; /** The number of the turn that proposes it. */ turn?: number; /** The message whose answer waits for it. */ question?: string }

export class DeviceChat {
  /** One look for each device. The next one ends it, so that a phone that lost its connection takes no places. */
  private readonly looks = new Map<string, AbortController>();
  /** Tests wait shorter. */
  times: { waitMs: number; pauseMs: number; lookMs: number } = DEVICE_CHAT;

  constructor(private readonly ctx: SolumContext, private readonly hands: HomeHands) {}

  async answer(request: DeviceChatRequest): Promise<object> {
    try { return await this.route(request); } catch (error) {
      if (error instanceof IncognitoError) throw notNow();
      if (error instanceof HttpError || error instanceof ModelError) throw new ChatRefused(error instanceof HttpError ? error.status : 409, { why: "conflict" }, error.message);
      throw error;
    }
  }

  private async route({ method, path, query, body, still, gone }: DeviceChatRequest): Promise<object> {
    const one = ONE.exec(path)?.[1], ask = ASK.exec(path)?.[1], methods = path === "/v1/chat" || ask ? ["GET", "POST"] : one ? ["GET", "DELETE"] : [];
    if (!methods.length) throw new Refused(404, "There is nothing here.");
    if (!methods.includes(method)) throw new Refused(405, `Use ${methods.join(" or ")}.`, { Allow: methods.join(", ") });
    const { id } = this.ready(still);
    // Not each time, because a phone that shows the chat asks every second.
    this.ctx.devices.seen(id, 60_000);
    if (ask) return method === "GET" ? this.whole(ask, await this.hands.models()) : this.decide(ask, body, still);
    if (one) return method === "GET" ? this.question(this.own(one, id), await this.hands.models()) : this.stop(one, still);
    return method === "GET" ? this.look(id, query, still, gone) : this.ask(body, still);
  }

  /** What has to hold right before something is said or done: the right of the device, and that Home is not one that stays here. */
  private ready(still: () => Known): Known {
    const device = still();
    if (isIncognito(this.ctx.db)) throw notNow();
    if (homePolicy(this.ctx.db).localOnly) throw new ChatRefused(409, { why: "stays_here" }, "The user has set that Home stays on this computer, so nothing of it goes to another device.");
    return device;
  }

  // Asking

  private async ask(body: Input, still: () => Known): Promise<object> {
    const { ctx, hands } = this, { devices, db } = ctx, key = reqString(body, "key"), text = devices.readQuestion({ text: reqString(body, "text"), key }), to = reqString(body, "to"), timeZone = optString(body, "timeZone");
    if (timeZone !== undefined && !validTimeZone(timeZone)) throw new InputError("timeZone must be an IANA time zone, such as America/New_York.");
    const models = await hands.models();
    return db.writing(async () => {
      await ctx.followSettings();
      // Nothing waits from here on.
      const device = this.ready(still), before = devices.questions.known(device.id, key, text);
      if (before) return this.question(before.id, models);
      const { store } = hands.owner(), { modelId, effort } = store.draft(), { available, ...who } = models.who(modelId);
      if (who.id !== to) throw new ChatRefused(409, { why: "who", who }, `${who.name} would answer now. Show that to the user, and ask again.`);
      if (!available) throw new ChatRefused(409, { why: "nobody", who }, "Nobody can answer now. The user has to look at the models on this computer.");
      if (store.next.list().filter(({ id }) => devices.questions.get(id)?.device === device.id).length >= DEVICE_LIMITS.open) throw new ChatRefused(429, { why: "too_many" }, `${DEVICE_LIMITS.open} questions of this device wait already.`, 30);
      const most = devices.door().questions;
      if (devices.questions.today() >= most) throw new ChatRefused(429, { why: "day_full" }, `Devices can ask ${most} questions in 24 hours. The user can change that on this computer.`, Math.ceil(devices.questions.again(most) / 1000));
      const id = db.transaction(() => {
        const id = store.next.add({ message: text, onDevice: false, modelId, effort, files: [], help: { ...hands.help(modelId), device: true, ...(timeZone !== undefined && { timeZone }), ...((store.private() || namesPrivateProject(db, text)) && { privateMode: true }) }, chosen: hands.chosen(modelId), authorized: !!ctx.taskLifecycle });
        devices.questions.add(id, device, { key, text });
        return id;
      });
      devices.used(device);
      hands.sent(id);
      return this.question(id, models);
    });
  }

  private own(id: string, device: string): string {
    if (this.ctx.devices.questions.get(id)?.device !== device) throw new ChatRefused(404, { why: "gone" }, "This device has not asked this.");
    return id;
  }

  /** How far one question is. */
  private question(id: string, { name }: Models): object {
    const turn = this.ctx.devices.questions.get(id)?.turn, state = this.hands.owner().state({ last: 1, from: turn }), { next = [] } = state, running = runningOf(state, id), said = turn !== undefined && state.turns.find((one) => one.id === turn);
    if (said && !said.onDevice) return { ...turnFor(said, name), id };
    if (running) return { ...runningFor(running, name), id };
    const waits = next.find((one) => one.id === id);
    return waits ? waitingFor(waits) : { id, state: "gone" };
  }

  // Looking

  /** What there is, or with `after` what is new since, as soon as something is. */
  private async look(device: string, query: Input, still: () => Known, gone: AbortSignal): Promise<object> {
    const after = optString(query, "after"), since = optCount(query, "since"), before = optCount(query, "before"), models = await this.hands.models();
    if (before !== undefined) { this.ready(still); return this.older(before, models); }
    const mine = new AbortController(), began = Date.now(), over = AbortSignal.any([mine.signal, gone]);
    this.looks.get(device)?.abort();
    this.looks.set(device, mine);
    try {
      for (let mark = "", view: ReturnType<DeviceChat["view"]> | undefined;;) {
        this.ready(still);
        const now = this.mark(), waited = Date.now() - began;
        if (!view || now !== mark) { mark = now; view = this.view(since, models); }
        if (after === undefined || over.aborted || waited >= this.times.waitMs || view.at !== after && waited >= this.times.pauseMs) return view;
        await new Promise<void>((resolve) => {
          const done = () => { clearTimeout(timer); over.removeEventListener("abort", done); resolve(); }, timer = setTimeout(done, this.times.lookMs);
          over.addEventListener("abort", done);
        });
      }
    } finally { if (this.looks.get(device) === mine) this.looks.delete(device); }
  }

  /** Another one when anything can have changed: in the database, by whomever, or of the answer that is being written. */
  private mark(): string {
    const { sqlite } = this.ctx.db, { attempts } = this.hands.owner();
    return [sqlite.prepare("SELECT total_changes() AS n").get()!.n, sqlite.prepare("PRAGMA data_version").get()!.data_version, ...[...attempts.values()].flatMap(({ id, live, waiting }) => [id, live.at, waiting?.id])].join(" ");
  }

  private view(since: number | undefined, models: Models) {
    const { ctx, hands } = this, state = hands.owner().state(PART), { active } = state, beside = turnsOf(state).filter((turn) => !turn.onDevice && turn !== active), all = shared(state), fresh = since === undefined ? all : all.filter(({ id }) => id! > since), turns = fresh.slice(-DEVICE_CHAT.turns);
    const { available, ...who } = models.who(state.draft.modelId), most = ctx.devices.door().questions;
    const now = {
      conversation: state.conversation?.id ?? null, who: { ...who, available }, questions: { left: Math.max(0, most - ctx.devices.questions.today()), most },
      // Of one that stays on this computer, the phone learns no more than that there is one.
      ...(active && !active.onDevice ? { now: runningFor(active, models.name) } : turnsOf(state).some((turn) => turn.onDevice && isGoing(turn)) && { busy: true }),
      ...(beside.length && { beside: beside.map((turn) => runningFor(turn, models.name)) }),
      next: (state.next ?? []).filter(({ onDevice }) => !onDevice).map(waitingFor), asks: this.open(state),
    };
    return { at: digest([now, all.at(-1)?.id]), ...now, turns: turns.map((turn) => turnFor(turn, models.name)), more: turns.length < fresh.length };
  }

  private older(before: number, { name }: Models): object {
    const state = this.hands.owner().state({ ...PART, before }), all = shared(state), turns = all.slice(-DEVICE_CHAT.turns);
    return { conversation: state.conversation?.id ?? null, turns: turns.map((turn) => turnFor(turn, name)), more: turns.length < all.length };
  }

  // What Solum asks

  private open(state: HomeConversationState): Open[] {
    const calls = turnsOf(state).flatMap(({ id: question, onDevice, waiting }) => (waiting && !onDevice ? [{ ...waiting, question }] : [])), runs = shared(state).slice(-DEVICE_CHAT.turns).flatMap(({ id: turn, tools = [] }) => tools.flatMap(({ taskProposal: task }) => (task ? [{ ...task, turn: turn! }] : [])));
    return [
      ...calls.map((call) => ({ id: call.id, kind: call.position ? "place" as const : "tool" as const, title: call.position ? "" : `${call.server.name}: ${call.tool}`, question: call.question })),
      ...runs.filter(({ runId }) => this.task(runId)).map(({ runId, title, turn }) => ({ id: runId, kind: "task" as const, title, turn })),
    ];
  }

  /** A Task that waits for the yes to exactly these texts. */
  private task(id: string) {
    try {
      const task = this.ctx.taskLifecycle?.inspect(id), { plan } = task?.run ?? {};
      return task && plan && task.start === "not_started" && task.run.state === "admitted" && !task.startBlocker && task.payloads.length === plan.workers.length && !!plan.answer === !!task.answer?.payload ? { ...task, plan } : undefined;
    } catch { return undefined; }
  }

  /** The question as the computer shows it. `shown` stands for all of it, so a yes is one to exactly this. */
  private whole(id: string, { name }: Models): object {
    const state = this.hands.owner().state(), ask = this.open(state).find((one) => one.id === id);
    if (!ask) throw answered();
    const turn = turnsOf(state).find(({ waiting }) => waiting?.id === id), call = turn?.waiting, task = ask.kind === "task" && this.task(id);
    const part = ({ destination: { model, place }, system, prompt, digest }: { destination: { model: string; place: { at: string; name?: string } }; system: string; prompt: string; digest: string }, { maxTokens, maxCostMicros }: { maxTokens: number; maxCostMicros: number }) =>
      ({ who: { id: model, name: name(model) }, place: place.name ?? place.at, system, prompt, sha256: digest, tokens: maxTokens, usd: money(maxCostMicros) });
    const all = {
      ...ask,
      ...(task ? {
        workers: task.payloads.map((payload) => { const { role, budget } = task.plan.workers.find((worker) => worker.id === payload.workerId)!; return { role, ...part(payload, budget) }; }),
        // Puts the results together.
        ...(task.answer?.payload && { last: part(task.answer.payload, task.answer.payload.budget) }), tokens: task.plan.budget.maxTokens, usd: money(task.plan.budget.maxCostMicros),
      } : call && this.callFor(call, turn, name)),
    };
    return { ...all, shown: digest(all) };
  }

  private callFor({ server, tool, description, readOnly, outside, input, position }: ToolCall, { modelId: model = "quota" }: Active, name: (id: string) => string): object {
    // The window on the computer looks up where that is and shows it, so only there can somebody say yes.
    if (position) return { who: { id: position.model, name: name(position.model) }, web: position.web, exact: position.exact, onlyNo: true };
    return { who: { id: model, name: name(model) }, server: server.name, tool, ...(description && { description }), readOnly, ...(outside && { outside }), input };
  }

  /** Allow once, or no. The first answer counts, from here or from the computer. */
  private async decide(id: string, body: Input, still: () => Known): Promise<object> {
    const other = Object.keys(body).find((name) => name !== "allow" && name !== "shown"), allow = optBoolean(body, "allow"), shown = optString(body, "shown"), { ctx, hands } = this;
    if (other) throw new ChatRefused(403, { why: "computer" }, `A device can only allow this once or say no. ${other} is for this computer alone.`);
    if (allow === undefined) throw new InputError("allow must be true or false.");
    const models = await hands.models();
    return ctx.db.writing(async () => {
      // Nothing waits from here until the question is closed.
      const device = this.ready(still), ask = this.whole(id, models) as Open & { shown: string; onlyNo?: true };
      if (allow && ask.onlyNo) throw new ChatRefused(403, { why: "computer" }, "Only this computer knows where it is, so only there can the user allow it.");
      if (allow && ask.shown !== shown) throw new ChatRefused(409, { why: "changed" }, "This is not the question as it is now. Show it again.");
      ctx.devices.used(device);
      const task = ask.kind === "task" && this.task(id);
      if (!task) await begun(ctx, hands.decide(id, allow), () => !hands.owner().asking(id));
      else if (!allow) ctx.taskLifecycle!.cancel(id);
      else {
        const digests = [...task.payloads, ...(task.answer?.payload ? [task.answer.payload] : [])].map(({ digest }) => digest);
        // It goes on without the device, as with the app.
        await begun(ctx, ctx.taskLifecycle!.start(id, { payloadDigests: digests, acceptsSoftBudget: true }, new AbortController().signal), () => ctx.taskLifecycle!.inspect(id).start !== "not_started");
      }
      return { id, state: allow ? "allowed" : "refused" };
    });
  }

  // Stopping

  /** An answer that is being written, whoever asked for it, or a question of this device that has not gone out yet. */
  private async stop(id: string, still: () => Known): Promise<object> {
    const { ctx, hands } = this, models = await hands.models();
    return ctx.db.writing(async () => {
      const device = this.ready(still), owner = hands.owner(), state = owner.state(), { next = [] } = state, running = runningOf(state, id);
      if (running && isGoing(running)) {
        ctx.devices.used(device);
        if (running.phase !== "cancelling") hands.cancel(running.id);
        return { id, state: "stopping" };
      }
      this.own(id, device.id);
      if (next.some((one) => one.id === id)) {
        ctx.devices.used(device);
        owner.forget(id);
        owner.store.next.take(id);
      }
      return this.question(id, models);
    });
  }
}

/** Nothing of a turn that stays on this computer, also not that there is one. */
const shared = ({ turns }: HomeConversationState) => turns.filter(({ onDevice }) => !onDevice);
type Active = NonNullable<HomeConversationState["active"]>;
const isGoing = ({ phase }: Active) => phase !== "interrupted";
const turnsOf = ({ active, beside = [] }: HomeConversationState): Active[] => [...beside, ...(active ? [active] : [])];
/** The turn that answers this question, as far as a device may know of it. */
const runningOf = (state: HomeConversationState, id: string) => turnsOf(state).find((turn) => !turn.onDevice && (turn.id === id || turn.additions?.some((added) => added.id === id)));
const RUNNING = { running: "running", waiting: "asks", cancelling: "stopping" } as const;

const runningFor = (active: Active, name: (id: string) => string) => ({
  id: active.id, state: active.phase === "interrupted" ? active.end ?? "interrupted" : RUNNING[active.phase], text: [active.message, ...(active.additions ?? []).map(({ message }) => message)].join("\n\n"), answer: active.partial ?? "",
  who: { id: active.modelId ?? "quota", name: name(active.modelId ?? "quota") }, at: active.startedAt, ...(active.device !== undefined && { from: active.device }), ...(active.doing && { doing: active.doing.kind }),
});
const waitingFor = ({ id, state, message, reason, createdAt, device }: NonNullable<HomeConversationState["next"]>[number]) => ({
  id, state: state === "held" ? "held" : "waiting", text: message, at: createdAt, ...(device !== undefined && { from: device }), ...(reason !== undefined && { reason: typeof reason === "string" ? reason : inEnglish(reason) }),
});

/** Why it is not now is not for the phone. */
const notNow = () => new ChatRefused(409, { why: "not_now" }, "Not now.");
const answered = () => new ChatRefused(409, { why: "answered" }, "This question is not open any more.");

/** Work that goes on by itself once it has begun. When it did not, the reason is thrown. */
async function begun({ db }: SolumContext, work: Promise<unknown>, has: () => boolean): Promise<void> {
  void db.writing(() => work).catch(() => {});
  if (!has()) await work;
}
