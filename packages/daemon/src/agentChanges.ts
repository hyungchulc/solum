import { createHash } from "node:crypto";
import {
  AGENT_ASK_LIMITS, AgentAsks, askUntil, ChangeReceipts, assertExecutionAllowed, getSettings, PermissionStore, putSettings, recoveryStatus, repeatFor, settingPaths, told,
  type AgentAsk, type AgentAskRow, type AgentChange, type AgentWay, type AskBrief, type CreateRecordInput, type ExpiredAsk, type OneDbRecord, type ProtectedActionType, type SchedulerRunRecord, type SettingsPatch, type UnclearAsk,
} from "@solum/core";
import { AgentView } from "./agentView.js";
import type { SolumContext } from "./app.js";
import { refuse } from "./refuse.js";
import { reqEnum, reqString, type Input } from "./validate.js";

/** Who speaks over MCP, as far as it says so itself. */
export interface AgentCaller { name?: string }

/** One line without characters that nobody sees, because the user decides by it. */
export function callerName(info: unknown): string | undefined {
  const name = (info as { name?: unknown } | null | undefined)?.name;
  return typeof name === "string" ? name.replace(/\p{C}/gu, "").replace(/\s+/g, " ").trim().slice(0, 100) || undefined : undefined;
}

/** What an agent hears when its call was not simply carried out. With `output`, it was, by an earlier call. */
export class AgentAnswer extends Error {
  constructor(readonly status: "waiting" | "doing" | "done" | "refused" | "unclear" | "expired" | "not_asked", message: string, readonly output?: object) { super(message); }
}

const HOUR = 3_600_000, DAY = 24 * HOUR;
interface Change {
  action: ProtectedActionType;
  /** For the logs. */
  target(input: never): string;
  /** With what it is about as that is now. Nothing when it is so already. Throws when it cannot be done at all. It waits for nothing, so that it can be read in the transaction that makes the change. */
  shown(ctx: SolumContext, input: never): AgentChange | undefined;
  /** In the transaction of the yes, for this question. */
  make?(ctx: SolumContext, input: never, ask: AgentAskRow): object;
  /** What takes longer than a transaction can. It has to call `take` in the one in which it begins. */
  start?(ctx: SolumContext, input: never, take: () => void): Promise<object>;
  /** How long the same call hears that it is done, and does nothing again. */
  keepMs: number;
  /** What stands for the output meanwhile, and the output again from that, as it is then. */
  idOf?(output: never): string;
  again(ctx: SolumContext, id: string | undefined, input: never): object;
}
const settingAt = (settings: object, path: string) => path.split(".").reduce<unknown>((value, key) => (value as Record<string, unknown>)[key], settings);

const CHANGES: Record<string, Change> = {
  db_create_record: {
    action: "create_record", keepMs: DAY, target: () => "create_record",
    // How it repeats is shown as Solum would keep it, or refused here.
    shown: (_ctx, record: Omit<CreateRecordInput, "provenance">) => ({ kind: "record", record: { ...record, ...(record.repeat && { repeat: repeatFor("", record.dueAt, record.repeat) }) } }),
    // With the name that the agent gave itself, as the user has seen it in the question. What it asks for can hold no properties of its own.
    // The question that the user said yes to is the receipt.
    make: ({ db }, input: Omit<CreateRecordInput, "provenance">, { id, way, agent }) => {
      const record = db.createRecord({ ...input, provenance: "agent_service", ...(agent && { properties: { agent } }) });
      new ChangeReceipts(db).created(record.id, way, { by: "agent", way, ...(agent && { name: agent }) }, id);
      return { record };
    },
    idOf: ({ record }: { record: OneDbRecord }) => record.id,
    // The user can have written something into it since.
    again: ({ db }, id) => { const record = db.getRecord(id!); return { record: (record && new AgentView(db).record(record)) ?? null }; },
  },
  scheduler_run: {
    action: "run_job", keepMs: HOUR, target: ({ jobId }: { jobId: string }) => `run_job:${jobId}`,
    shown: ({ scheduler }, { jobId }: { jobId: string }) => {
      const now = scheduler.jobNow(jobId);
      if (!now || now.job.type === "app_plugin") throw new Error("Unknown scheduler job: " + jobId);
      const { job: { id, type, name, description, enabled, owner }, version } = now;
      if (!enabled || owner !== "solum_daemon") throw told(Error, "Job is disabled or has an external owner");
      return { kind: "job", job: { id, type, name, description }, ...(version !== undefined && { version }) };
    },
    start: async ({ scheduler, memoryHub }, { jobId }: { jobId: string }, take) => ({ run: await scheduler.runJobNow(jobId, memoryHub, take) }),
    idOf: ({ run }: { run: SchedulerRunRecord }) => run.id,
    again: ({ db, scheduler }, id, { jobId }: { jobId: string }) => ({ run: new AgentView(db).texts(scheduler.runDetail(jobId, id!)?.run ?? null) }),
  },
  settings_update: {
    // Doing it twice is the same as once, and the same call says that it is so already.
    action: "settings_change", keepMs: 0, target: () => "settings_change",
    shown: ({ db }, patch: SettingsPatch) => {
      const now = getSettings(db), changes = settingPaths(patch).map((path) => ({ path, from: settingAt(now, path), to: settingAt(patch, path) })).filter(({ from, to }) => from !== to);
      return changes.length ? { kind: "settings", changes } : undefined;
    },
    // Only the section that agents may change. The same call again needs no yes, so it must tell nothing that `settings_get` keeps back.
    make: ({ db }, patch: SettingsPatch) => ({ settings: { appearance: putSettings(db, patch).appearance } }),
    again: ({ db }) => ({ settings: { appearance: getSettings(db).appearance } }),
  },
};

const digestOf = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

/** Read at the moment of the change, because the user can switch agents off while something waits. */
function mayAsk({ db }: SolumContext, way: AgentWay): boolean {
  const { connections, privacy } = getSettings(db);
  return connections.mcpServerEnabled && (way === "mcp_stdio" || connections.mcpHttpEnabled) && privacy.gateStrictness !== "strict";
}

/**
 * A change that an agent asks for. Nothing is changed here: it waits, and Solum makes it at the yes of the user, so the agent cannot
 * do it again or do something else with that yes. The same call again asks nothing new and hears what became of it. That nobody answered in time
 * is said once, and the call after that is a new question.
 */
export function changeFor(ctx: SolumContext, tool: string, input: object, way: AgentWay, agent: string | undefined): object {
  const change = CHANGES[tool]!, asks = new AgentAsks(ctx.db), key = digestOf([way, ctx.localAgent?.().id ?? agent ?? null, tool, input]);
  // While Solum is not open, nobody could answer or see that something has ended, so nothing of that is noted.
  const open = way !== "mcp_stdio" || recoveryStatus(ctx.workspaceDir).running;
  if (open) asks.settle();
  let row = asks.find(key);
  if (row?.state === "refused") throw new AgentAnswer("refused", "The user has refused exactly this in Solum. Nothing was changed.");
  if (row?.state === "doing") throw new AgentAnswer("doing", "The user has allowed this, and Solum is doing it now. Call again with the same arguments later to get the result.");
  if (row?.state === "unclear") throw new AgentAnswer("unclear", `The user has allowed this, but Solum was stopped or could not go on while it did this, so it may have been done. Look before you ask for it again in another way. This call has done nothing again, and says the same until ${new Date(row.until).toISOString()} or until the user has looked.`);
  if (row?.state === "done") throw new AgentAnswer("done", `Solum did exactly this at ${new Date(row.until - change.keepMs).toISOString()}. This call has done nothing again.`, change.again(ctx, row.result, input as never));
  // Nothing is asked that could not be done, or that is so already.
  if (!change.shown(ctx, input as never)) return change.again(ctx, undefined, input as never);
  if (!mayAsk(ctx, way)) throw new AgentAnswer("refused", "The user has switched this off in Solum. Nothing was changed.");
  if (!row || row.state === "expired") {
    if (JSON.stringify(input).length > AGENT_ASK_LIMITS.content) throw new AgentAnswer("not_asked", `The user would have to read this before allowing it, and it is longer than ${AGENT_ASK_LIMITS.content} characters. Nothing was changed, and nothing waits.`);
    if (!open) throw new AgentAnswer("not_asked", "The user has to allow this in Solum first, and Solum is not open. Nothing was changed, and nothing waits. Call again when Solum is open.");
    if (row && asks.tell(row.id)) throw new AgentAnswer("expired", `The user did not answer this in time. The question from ${new Date(row.at).toISOString()} has ended, nothing was changed, and nothing waits. If it still matters, call again with the same arguments, and the user is asked anew. Otherwise leave it, or tell the user about it in your own chat.`);
    const { privacy, scheduler } = getSettings(ctx.db);
    row = asks.add({ way, agent, ...(ctx.localAgent && { known: true as const }), tool, key, input, until: (now) => askUntil(privacy.agentAskWait, now, scheduler.timeZone) }) ?? undefined;
    if (!row) throw new AgentAnswer("not_asked", "The user has to allow this in Solum first, but too many changes wait or came in the last hour. Nothing was changed, and this one does not wait. Call again later.");
  }
  throw new AgentAnswer("waiting", `Nothing was changed yet. The user has to allow this in Solum first and has been asked. After a yes, Solum does exactly this by itself. It waits until ${new Date(row.until).toISOString()} at most. Call again with the same arguments to hear what became of it.`);
}

/** As it is now. Undefined when it can no longer be done, or is so already. */
function look(ctx: SolumContext, { id, at, until, way, agent, known, tool, input }: AgentAskRow): AgentAsk | undefined {
  let change: AgentChange | undefined;
  try { change = CHANGES[tool]?.shown(ctx, input as never); } catch { /* It cannot be done any more. */ }
  if (!change) return undefined;
  const ask = { id, at: new Date(at).toISOString(), until: new Date(until).toISOString(), way, ...(agent && { agent }), ...(known && { known }), change };
  return { ...ask, digest: digestOf([ask, tool]) };
}

/** Only a job can be unclear, because anything else is made in one transaction. It can be gone by now. */
function unclearAsk({ scheduler }: SolumContext, { id, at, way, agent, known, input }: AgentAskRow): UnclearAsk {
  const { jobId } = input as { jobId: string }, { type, name } = scheduler.jobNow(jobId)?.job ?? { type: "custom" as const, name: jobId };
  return { id, at: new Date(at).toISOString(), way, ...(agent && { agent }), ...(known && { known }), job: { id: jobId, type, name } };
}

function expiredAsk({ scheduler }: SolumContext, { id, at, way, agent, known, input, told: heard }: AgentAskRow): ExpiredAsk {
  const brief = input as AskBrief, job = brief.kind === "job" ? scheduler.jobNow(brief.jobId)?.job : undefined;
  return {
    id, at: new Date(at).toISOString(), way, ...(agent && { agent }), ...(known && { known }), ...(heard && { told: true }),
    // The job can be gone by now.
    change: brief.kind === "job" ? { kind: "job", job: { id: brief.jobId, type: job?.type ?? "custom", name: job?.name ?? brief.jobId } } : brief,
  };
}

/** The newest ones, and how many there are besides. A name costs nothing, so there is an end for all of them together too. */
function expiredAsks(ctx: SolumContext, rows: AgentAskRow[]): { expired?: ExpiredAsk[]; moreExpired?: number } {
  const of = new Map<string, number>(), shown = rows.filter(({ way, agent }) => {
    const who = JSON.stringify([way, agent]), count = (of.get(who) ?? 0) + 1;
    of.set(who, count);
    return count <= AGENT_ASK_LIMITS.expired;
  }).slice(0, AGENT_ASK_LIMITS.expiredAll), more = rows.length - shown.length;
  return { ...(shown.length && { expired: shown.map((row) => expiredAsk(ctx, row)) }), ...(more && { moreExpired: more }) };
}

/** A record that an agent added after a yes. `receiptId` is what Undo goes by. */
export interface AgentMade extends Pick<AgentAsk, "at" | "way" | "agent" | "known"> { receiptId: string; recordId: string; title: string }
/** Of the last day, newest first. What came of an older one is in the history of its record. */
function madeByAgents({ db }: SolumContext): AgentMade[] {
  const receipts = new ChangeReceipts(db);
  return new AgentAsks(db).done("db_create_record").flatMap(({ id: receiptId, result: recordId, until, way, agent, known }) => {
    const title = recordId && receipts.look(recordId, receiptId).title;
    return title ? [{ receiptId, recordId, title, at: new Date(until - DAY).toISOString(), way, ...(agent && { agent }), ...(known && { known }) }] : [];
  });
}

export function listAsks(ctx: SolumContext): { asks: AgentAsk[]; unclear: UnclearAsk[]; expired?: ExpiredAsk[]; moreExpired?: number; made?: AgentMade[] } {
  const store = new AgentAsks(ctx.db), asks: AgentAsk[] = [];
  store.settle();
  for (const row of store.waiting()) {
    const ask = look(ctx, row);
    if (ask) asks.push(ask); else store.forget(row.id, "waiting");
  }
  const made = madeByAgents(ctx);
  return { asks, unclear: store.unclear().map((row) => unclearAsk(ctx, row)), ...expiredAsks(ctx, store.expired()), ...(made.length && { made }) };
}

/** The user has looked at what a stop left unclear, or lets what nobody answered be asked again. The same call is a new question from then on, and nothing more. */
export function clearAsk(ctx: SolumContext, id: string) {
  const asks = new AgentAsks(ctx.db);
  asks.forget(id, "unclear"); asks.letAskAgain(id);
  return listAsks(ctx);
}

/** The answer of the user, to exactly what was shown, for this one time. */
export async function answerAsk(ctx: SolumContext, id: string, body: Input): Promise<{ done: boolean } & ReturnType<typeof listAsks>> {
  const { db } = ctx, answer = reqEnum(body, "answer", ["once", "refuse"] as const), digest = reqString(body, "digest");
  const asks = new AgentAsks(db), store = new PermissionStore(db), find = () => asks.waiting().find((item) => item.id === id), over = () => refuse(409, asks.expired().some((item) => item.id === id) ? "This was not answered in time, so nothing was done. It is under “Not answered in time”, where you can let the agent ask again." : "This does not wait any more, so nothing was done.");
  asks.settle();
  const row = find();
  if (!row) throw over();
  const change = CHANGES[row.tool]!, input = row.input as never, target = change.target(input);
  let taken = false;
  /** Runs in the transaction of what it decides about. So what counts is how things are then, and when it throws, nothing was done and nothing is used up. */
  const take = () => {
    const now = find();
    if (!now || !mayAsk(ctx, now.way)) throw over();
    if (look(ctx, now)?.digest !== digest) throw refuse(409, "It has changed since you saw it, so nothing was done. Look at it again.");
    if (!asks.take(id)) throw over();
    store.noteAnswer(answer === "once", `${row.way}:${row.agent ?? ""}`, target);
    if (answer === "once") assertExecutionAllowed(
      { action: change.action, target, provenance: "approved_plan", actor: row.way, approvalId: id, approvedAction: change.action, approvedTarget: target },
      (decision) => db.recordAudit({ ...decision, actor: row.way, summary: `${row.tool}, allowed by the user` }),
    );
    taken = true;
  };
  const done = (output: object) => asks.end(id, "done", change.keepMs, change.idOf?.(output as never));
  if (answer === "refuse") db.transaction(() => { take(); asks.end(id, "refused", DAY); });
  else if (change.make) db.transaction(() => { take(); done(change.make!(ctx, input, row)); });
  else try {
    done(await change.start!(ctx, input, take));
  } catch (error) {
    // It had begun, and what it did by then is not known. Another window's yes is not touched by this one.
    if (taken) asks.lose(id);
    throw error;
  }
  if (answer === "once") try { store.noteFeature("used", { id: "agents-write", name: row.tool }, row.way); } catch (error) { console.error(`The log of permissions could not be written: ${(error as Error).message}`); }
  return { done: answer === "once", ...listAsks(ctx) };
}
