import { createHash } from "node:crypto";
import {
  AGENT_ASK_LIMITS, AgentAsks, assertExecutionAllowed, getSettings, PermissionStore, recoveryStatus, settingPaths, told, updateSettings,
  type AgentAsk, type AgentAskRow, type AgentChange, type AgentWay, type CreateRecordInput, type OneDbRecord, type ProtectedActionType, type SchedulerRunRecord, type SettingsPatch,
} from "@solum/core";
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
  constructor(readonly status: "waiting" | "doing" | "done" | "failed" | "refused" | "not_asked", message: string, readonly output?: object) { super(message); }
}

const HOUR = 3_600_000, DAY = 24 * HOUR;
interface Change {
  action: ProtectedActionType;
  /** What a yes for good covers, for one agent. */
  rule(input: never): string;
  /** With what it is about as that is now. Nothing when it is so already. Throws when it cannot be done at all. */
  shown(ctx: SolumContext, input: never): Promise<AgentChange | undefined>;
  make(ctx: SolumContext, input: never): object | Promise<object>;
  /** It is written together with the word that it is done, so that neither is there without the other. */
  together?: true;
  /** How long the same call hears that it is done, and does nothing again. */
  keepMs: number;
  /** What stands for the output meanwhile, and the output again from that, as it is then. */
  idOf?(output: never): string;
  again?(ctx: SolumContext, id: string, input: never): Promise<object>;
}
const settingAt = (settings: object, path: string) => path.split(".").reduce<unknown>((value, key) => (value as Record<string, unknown>)[key], settings);

const CHANGES: Record<string, Change> = {
  db_create_record: {
    action: "create_record", together: true, keepMs: DAY, rule: () => "create_record",
    shown: async (_ctx, record: Omit<CreateRecordInput, "provenance">) => ({ kind: "record", record }),
    make: ({ db }, record: Omit<CreateRecordInput, "provenance">) => ({ record: db.createRecord({ ...record, provenance: "agent_service" }) }),
    idOf: ({ record }: { record: OneDbRecord }) => record.id,
    again: async ({ db }, id) => ({ record: db.getRecord(id) }),
  },
  scheduler_run: {
    action: "run_job", keepMs: HOUR, rule: ({ jobId }: { jobId: string }) => `run_job:${jobId}`,
    shown: async ({ scheduler }, { jobId }: { jobId: string }) => {
      const job = await scheduler.getJob(jobId);
      if (!job) throw new Error("Unknown scheduler job: " + jobId);
      if (!job.enabled || job.owner !== "solum_daemon") throw told(Error, "Job is disabled or has an external owner");
      const { id, type, name, description } = job, version = scheduler.pipeline(id)?.version;
      return { kind: "job", job: { id, type, name, description }, ...(version !== undefined && { version }) };
    },
    make: async ({ scheduler, memoryHub }, { jobId }: { jobId: string }) => ({ run: await scheduler.runJobNow(jobId, memoryHub) }),
    idOf: ({ run }: { run: SchedulerRunRecord }) => run.id,
    again: async ({ scheduler }, id, { jobId }: { jobId: string }) => ({ run: scheduler.runDetail(jobId, id)?.run ?? null }),
  },
  settings_update: {
    // Doing it twice is the same as once, and the same call says that it is so already.
    action: "settings_change", keepMs: 0, rule: () => "settings_change",
    shown: async ({ db }, patch: SettingsPatch) => {
      const now = getSettings(db), changes = settingPaths(patch).map((path) => ({ path, from: settingAt(now, path), to: settingAt(patch, path) })).filter(({ from, to }) => from !== to);
      return changes.length ? { kind: "settings", changes } : undefined;
    },
    make: ({ db }, patch: SettingsPatch) => ({ settings: updateSettings(db, patch) }),
  },
};

const digestOf = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const subjectOf = (way: AgentWay, agent: string | undefined) => ({ kind: "agent" as const, id: `${way}:${agent ?? ""}` });

/** Read at the moment of the change, because the user can switch agents off while something waits. */
function mayAsk({ db }: SolumContext, way: AgentWay): boolean {
  const { connections, privacy } = getSettings(db);
  return connections.mcpServerEnabled && (way === "mcp_stdio" || connections.mcpHttpEnabled) && privacy.gateStrictness !== "strict";
}

/** After `take`, so whatever happens here, no answer brings it back. */
async function carryOut(ctx: SolumContext, change: Change, input: unknown, row?: AgentAskRow, first?: () => void): Promise<object> {
  const asks = new AgentAsks(ctx.db), done = (output: object) => {
    if (row && change.idOf) asks.end(row.id, "done", change.keepMs, change.idOf(output as never)); else if (row) asks.forget(row.id);
    return output;
  };
  try {
    first?.();
    return change.together ? ctx.db.transaction(() => done(change.make(ctx, input as never) as object)) : done(await change.make(ctx, input as never));
  } catch (error) {
    if (row) asks.end(row.id, "failed", DAY, (error as Error).message);
    throw error;
  }
}

/**
 * A change that an agent asks for. Without a standing yes of the user nothing is changed: it waits, and Solum makes it at the yes, so
 * the agent cannot do it again or do something else with that yes. The same call again asks nothing new and hears what became of it.
 */
export async function changeFor(ctx: SolumContext, tool: string, input: object, way: AgentWay, agent: string | undefined): Promise<object> {
  const change = CHANGES[tool]!, asks = new AgentAsks(ctx.db), key = digestOf([way, agent ?? null, tool, input]);
  let row = asks.find(key);
  if (row?.state === "refused") throw new AgentAnswer("refused", "The user has refused exactly this in Solum. Nothing was changed.");
  if (row?.state === "doing") throw new AgentAnswer("doing", "The user has allowed this, and Solum is doing it now. Call again with the same arguments later to get the result.");
  if (row?.state === "done") throw new AgentAnswer("done", `Solum did exactly this at ${new Date(row.until - change.keepMs).toISOString()}. This call has done nothing again.`, await change.again!(ctx, row.result!, input as never));
  if (row?.state === "failed") {
    asks.forget(row.id);
    throw new AgentAnswer("failed", `The user has allowed this, but it did not work: ${row.result}`);
  }
  // Nothing is asked that could not be done, or that is so already.
  const shown = await change.shown(ctx, input as never);
  if (!shown) return change.make(ctx, input as never);
  if (!mayAsk(ctx, way)) throw new AgentAnswer("refused", "The user has switched this off in Solum. Nothing was changed.");
  const { decision } = agent ? new PermissionStore(ctx.db).evaluate({ subject: subjectOf(way, agent), capability: "change_solum", target: change.rule(input as never), actor: way }) : { decision: "ask" };
  if (decision === "deny") throw new AgentAnswer("refused", "The user has refused this in Solum. Nothing was changed.");
  if (decision === "allow") {
    // The question for the same is answered with it. When that was taken in the meantime, the user has just said yes or no to it.
    if (row && !asks.take(row.id)) return changeFor(ctx, tool, input, way, agent);
    return carryOut(ctx, change, input, row);
  }
  if (!row) {
    if (JSON.stringify(input).length > AGENT_ASK_LIMITS.content) throw new AgentAnswer("not_asked", `The user would have to read this before allowing it, and it is longer than ${AGENT_ASK_LIMITS.content} characters. Nothing was changed, and nothing waits.`);
    if (way === "mcp_stdio" && !recoveryStatus(ctx.workspaceDir).running) throw new AgentAnswer("not_asked", "The user has to allow this in Solum first, and Solum is not open. Nothing was changed, and nothing waits. Call again when Solum is open.");
    row = asks.add({ way, agent, tool, key, input }) ?? undefined;
    if (!row) throw new AgentAnswer("not_asked", "The user has to allow this in Solum first, but too many changes wait or came in the last hour. Nothing was changed, and this one does not wait. Call again later.");
  }
  throw new AgentAnswer("waiting", `Nothing was changed yet. The user has to allow this in Solum first and has been asked. After a yes, Solum does exactly this by itself. It waits until ${new Date(row.until).toISOString()} at most. Call again with the same arguments to hear what became of it.`);
}

/** As it is now. Undefined when it can no longer be done, or is so already. */
async function look(ctx: SolumContext, { id, at, until, way, agent, tool, input }: AgentAskRow): Promise<AgentAsk | undefined> {
  const change = await CHANGES[tool]?.shown(ctx, input as never).catch(() => undefined);
  if (!change) return undefined;
  const ask = { id, at: new Date(at).toISOString(), until: new Date(until).toISOString(), way, ...(agent && { agent }), change };
  return { ...ask, digest: digestOf([ask, tool]) };
}

export async function listAsks(ctx: SolumContext): Promise<AgentAsk[]> {
  const asks = new AgentAsks(ctx.db), found: AgentAsk[] = [];
  for (const row of asks.waiting()) {
    const ask = await look(ctx, row);
    if (ask) found.push(ask); else asks.forget(row.id);
  }
  return found;
}

/** The answer of the user, to exactly what was shown. */
export async function answerAsk(ctx: SolumContext, id: string, body: Input): Promise<{ done: boolean; asks: AgentAsk[] }> {
  const answer = reqEnum(body, "answer", ["once", "always", "refuse"] as const), digest = reqString(body, "digest");
  const asks = new AgentAsks(ctx.db), over = () => refuse(409, "This does not wait any more, so nothing was done.");
  const row = asks.waiting().find((item) => item.id === id), ask = row && await look(ctx, row);
  // From here to the change itself nothing waits, so what is read here is as it is then.
  if (!row || !ask) throw over();
  if (ask.digest !== digest) throw refuse(409, "It has changed since you saw it, so nothing was done. Look at it again.");
  const change = CHANGES[row.tool]!, store = new PermissionStore(ctx.db), target = change.rule(row.input as never), request = { subject: subjectOf(row.way, row.agent), capability: "change_solum" as const, target };
  if (answer === "refuse") {
    ctx.db.transaction(() => {
      if (!asks.take(id)) throw over();
      asks.end(id, "refused", DAY);
      store.noteAnswer("deny", request);
    });
    return { done: false, asks: await listAsks(ctx) };
  }
  if (!mayAsk(ctx, row.way)) throw over();
  if (answer === "always" && !row.agent) throw refuse(400, "This agent has given no name, so Solum cannot allow it something for good.");
  ctx.db.transaction(() => {
    if (!asks.take(id)) throw over();
    if (answer === "once") store.noteAnswer("once", request);
  });
  await carryOut(ctx, change, row.input, row, () => {
    if (answer === "always") store.decide(request, "always_allow", { actor: "user" });
    assertExecutionAllowed(
      { action: change.action, target, provenance: "approved_plan", actor: row.way, approvalId: id, approvedAction: change.action, approvedTarget: target },
      (decision) => ctx.db.recordAudit({ ...decision, actor: row.way, summary: `${row.tool}, allowed by the user` }),
    );
  });
  try { store.noteFeature("used", { id: "agents-write", name: row.tool }, row.way); } catch (error) { console.error(`The log of permissions could not be written: ${(error as Error).message}`); }
  return { done: true, asks: await listAsks(ctx) };
}
