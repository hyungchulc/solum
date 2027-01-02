import { createHash } from "node:crypto";
import {
  AGENT_ASK_LIMITS, AgentAsks, CONNECTION_ASK, CONNECTION_BROKER_LIMITS, connectionAskWaits, connectorDefinition, connectorService, ConnectorStore, LEGACY_CONNECTOR_ACCOUNT_ID, askUntil, ChangeReceipts, assertExecutionAllowed, duplicateNoticeOf, getSettings, isIncognito, eventPlace, lookForExisting, nextDue, PermissionStore, putSettings, recoveryStatus, repeatFor, repeatPatch, settingPaths, taskPlaceOf, told,
  type AgentAsk, type AgentAskRow, type AgentChange, type AgentWay, type AskBrief, type ConnectionRequestDecision, type ConnectionWish, type CreateRecordInput, type DuplicateNotice, type ExpiredAsk, type OneDbRecord, type ProtectedActionType, type RepeatScope, type RowScope, type SchedulerRunRecord, type SettingsPatch, type UnclearAsk, type UpdateRecordInput,
} from "@solum/core";
import { AgentView } from "./agentView.js";
import type { SolumContext } from "./app.js";
import { connectionBrokerOf } from "./connectionGrants.js";
import { googleConnectionOf } from "./connectors.js";
import { HttpError, refuse } from "./refuse.js";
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
  /** #903: what is already in One DB that looks like the record it asks to add. A notice shown beside the question; it blocks nothing and is left out of the digest. */
  similar?(ctx: SolumContext, input: never): DuplicateNotice | undefined;
  /** Of a right that goes on after the yes, for how long. */
  lasts?(input: never): number;
  /** In the transaction of the yes, for this question. `until` is the end of what `lasts`. */
  make?(ctx: SolumContext, input: never, ask: AgentAskRow, until?: string): object;
  /** What takes longer than a transaction can. It has to call `take` in the one in which it begins. */
  start?(ctx: SolumContext, input: never, take: () => void): Promise<object>;
  /** How long the same call hears that it is done, and does nothing again. */
  keepMs: number;
  /** What stands for the output meanwhile, and the output again from that, as it is then. */
  idOf?(output: never): string;
  again(ctx: SolumContext, id: string | undefined, input: never): object;
}
const settingAt = (settings: object, path: string) => path.split(".").reduce<unknown>((value, key) => (value as Record<string, unknown>)[key], settings);

/** A record as an agent may have it, which can be nothing. */
const seenBy = (db: SolumContext["db"], id: string) => { const record = db.getRecord(id); return (record && new AgentView(db).record(record)) ?? null; };

/** #903: what looks like the record an agent asks to add, from One DB as it is now. A notice only: nothing is merged or dropped. */
function similarOf(db: SolumContext["db"], record: Omit<CreateRecordInput, "provenance">, exceptId?: string): DuplicateNotice | undefined {
  return duplicateNoticeOf(lookForExisting(record, db.listRecords({ type: record.type }), { ...(exceptId && { exceptId }) }));
}
/** The same notice as the agent hears it: a record that the user keeps from agents is left out, not even counted. */
function similarForAgent(db: SolumContext["db"], record: Omit<CreateRecordInput, "provenance">, exceptId?: string): DuplicateNotice | undefined {
  const found = similarOf(db, record, exceptId);
  if (!found) return undefined;
  const view = new AgentView(db), allowed = (list: DuplicateNotice["candidates"]) => list.filter(({ recordId }) => { const one = db.getRecord(recordId); return !!one && !!view.record(one); });
  const candidates = allowed(found.candidates), staysFinished = allowed(found.staysFinished);
  return candidates.length || staysFinished.length ? { candidates, staysFinished } : undefined;
}

/** What an agent wants of an event. A field that is null goes away. */
export interface EventWish { id: string; title?: string; startAt?: string; endAt?: string | null; location?: string | null; body?: string | null; scope?: RowScope }
/** The event as it is, what would change, and where that goes. Throws for one that no agent may change. */
function eventChange({ db }: Pick<SolumContext, "db">, { id, scope, ...wish }: EventWish) {
  const record = db.getRecord(id), place = eventPlace(db, id), seen = record && new AgentView(db).record(record);
  // One that the user keeps from agents is none for them.
  if (!record || !seen || record.type !== "event") throw new Error("There is no event with this id in One DB.");
  // A server can send a mail to all guests about each change, and that is for the user to decide in the event itself.
  if (place?.guests) throw new Error(place.guests < 0 ? "Solum has not read this calendar again yet, so it is not known whether this event has guests. Ask again later." : "This event has guests, who may get a message about a change. Only the user can change it, in Solum.");
  if (wish.body !== undefined && seen.body !== record.body) throw new Error("The user keeps a part of the notes of this event from agents, so an agent cannot replace them. Leave body out.");
  if (place?.asks && !scope) throw new Error('This event repeats in its calendar. Give scope: "one" for only this one, "following" for this one and all that follow, or "all".');
  const startAt = wish.startAt ?? record.startAt, moves = wish.startAt !== undefined && wish.startAt !== record.startAt, same = (a?: string, b?: string) => (a?.length === 10) === (b?.length === 10);
  // It takes as long as before when only its start is given.
  const later = moves && record.endAt && same(record.startAt, wish.startAt) ? new Date(Date.parse(record.endAt) + Date.parse(wish.startAt!) - Date.parse(record.startAt!)).toISOString().slice(0, wish.startAt!.length === 10 ? 10 : undefined) : moves ? null : record.endAt ?? null;
  const endAt = wish.endAt === undefined ? later : wish.endAt;
  if (!startAt || (endAt !== null && (!same(startAt, endAt) || Date.parse(endAt) < Date.parse(startAt)))) throw new Error("The end has to be after the start, and both have to be days or both have a time.");
  const now = { title: record.title, startAt: record.startAt ?? null, endAt: record.endAt ?? null, location: typeof record.properties.location === "string" ? record.properties.location : null, body: record.body || null };
  const next = { title: wish.title ?? now.title, startAt, endAt, location: wish.location === undefined ? now.location : wish.location || null, body: wish.body === undefined ? now.body : wish.body || null };
  const changes = (Object.keys(now) as (keyof typeof now)[]).filter((field) => now[field] !== next[field]).map((field) => ({ field, from: now[field], to: next[field] })), { location: _, ...others } = record.properties;
  const patch: UpdateRecordInput = Object.fromEntries(changes.map(({ field, to }) => (field === "location" ? ["properties", { ...others, ...(to && { location: to }) }] : [field, field === "body" ? to ?? "" : to])));
  return { record, place, patch, changes, ...(place?.asks && { scope: scope! }) };
}

/** What an agent wants of a task: another date, or none, and whether it is done. */
export interface TaskWish { id: string; dueAt?: string | null; done?: boolean; scope?: RepeatScope }
/** The task as it is and what would change. Throws for what the user could not do either. */
function taskChange({ db }: Pick<SolumContext, "db">, { id, scope: asked, dueAt, done }: TaskWish) {
  const record = db.getRecord(id), place = taskPlaceOf(db, id);
  if (record?.type !== "task") throw new Error("There is no task with this id in One DB.");
  const { repeat, status } = record, own = !!repeat && !repeat.elsewhere, over = status === "done" || status === "archived", moves = dueAt !== undefined && dueAt !== (record.dueAt ?? null);
  if (moves && own) {
    if (!dueAt) throw new Error("This task repeats, so it needs a due date.");
    if (repeat.closed) throw new Error("This one of a task that repeats is over, and the next one is there already. Move that one.");
    if (!asked) throw new Error('This task repeats. Give scope: "one" to move only this one, or "series" for this one and all that follow.');
  }
  const scope = moves && own ? asked! : undefined, next = done === undefined || done === over ? status : done ? "done" as const : "todo" as const;
  const patch: UpdateRecordInput = { ...(moves && { dueAt }), ...(next !== status && { status: next }) };
  // Refused here and not only after the yes, such as a rule that Solum cannot move.
  if (scope) repeatPatch(record, patch, scope);
  const changes = [...(moves ? [{ field: "dueAt" as const, from: record.dueAt ?? null, to: dueAt }] : []), ...(next !== status ? [{ field: "status" as const, from: status as string, to: next as string }] : [])];
  const coming = next === "done" && next !== status ? nextDue(scope ? { repeat: repeatPatch(record, patch, scope).repeat as OneDbRecord["repeat"] ?? repeat } : record) : undefined;
  return { record, place, patch, changes, ...(scope && { scope }), ...(coming && { next: coming }), ...(own && next === "todo" && next !== status && repeat.next && db.getRecord(repeat.next) && { takesNext: true as const }) };
}

const CHANGES: Record<string, Change> = {
  db_create_record: {
    action: "create_record", keepMs: DAY, target: () => "create_record",
    // How it repeats is shown as Solum would keep it, or refused here.
    shown: (_ctx, record: Omit<CreateRecordInput, "provenance">) => ({ kind: "record", record: { ...record, ...(record.repeat && { repeat: repeatFor("", record.dueAt, record.repeat) }) } }),
    // #903: records that look like it are shown beside the question and returned after the yes. Nothing is blocked, merged or dropped.
    similar: ({ db }, record: Omit<CreateRecordInput, "provenance">) => similarOf(db, record),
    // With the name that the agent gave itself, as the user has seen it in the question. What it asks for can hold no properties of its own.
    // The question that the user said yes to is the receipt.
    make: ({ db }, input: Omit<CreateRecordInput, "provenance">, { id, way, agent }) => {
      const record = db.createRecord({ ...input, provenance: "agent_service", ...(agent && { properties: { agent } }) });
      new ChangeReceipts(db).created(record.id, way, { by: "agent", way, ...(agent && { name: agent }) }, id);
      return { record };
    },
    idOf: ({ record }: { record: OneDbRecord }) => record.id,
    // The user can have written something into it since.
    again: ({ db }, id, input: Omit<CreateRecordInput, "provenance">) => {
      const similar = id ? similarForAgent(db, input, id) : undefined;
      return { record: seenBy(db, id!), ...(similar && { similar }) };
    },
  },
  db_change_event: {
    action: "change_record", keepMs: DAY, target: () => "change_record",
    shown: (ctx, wish: EventWish) => {
      const { record: { id, title, startAt }, place, changes, scope } = eventChange(ctx, wish);
      return changes.length ? { kind: "event", event: { id, title, ...(startAt && { startAt }), ...(place && { calendar: place.calendar }) }, sends: !!place?.writes, ...(scope && { scope }), changes } : undefined;
    },
    // The same way as the user's own change in the app: with a receipt in the history, and into the calendar where the user lets Solum write there.
    make: (ctx, wish: EventWish, { way, agent }) => {
      const { record: { id }, patch, scope } = eventChange(ctx, wish), from = { by: "agent" as const, way, ...(agent && { name: agent }) };
      if (!scope) { const receipt = new ChangeReceipts(ctx.db).edit(id, patch, way, from); return { record: ctx.db.getRecord(id), receipt }; }
      const account = ctx.calendars.accountOfEvent(id), made = ctx.calendars.changeEvent(id, { op: "edit", scope, patch }, way, from);
      // Once this is written down. How it went at the calendar is in the event.
      if (account) setImmediate(() => void ctx.calendars.heard(account).catch((error: Error) => console.error(`A calendar could not be written to: ${error.message}`)));
      return { record: ctx.db.getRecord(id), receipt: made?.receipt };
    },
    idOf: ({ record, receipt = "" }: { record: OneDbRecord; receipt?: string }) => `${record.id} ${receipt}`,
    again: ({ db }, id, { id: own }: EventWish) => ({ record: seenBy(db, id?.split(" ")[0] ?? own) }),
  },
  db_change_task: {
    action: "change_record", keepMs: DAY, target: () => "change_record",
    shown: (ctx, wish: TaskWish) => {
      const { record: { id, title, dueAt }, place, changes, scope, next, takesNext } = taskChange(ctx, wish);
      return changes.length ? { kind: "task", task: { id, title, ...(dueAt && { dueAt }), ...(place && { list: place.list }) }, sends: !!place?.writes, ...(scope && { scope }), ...(next && { next }), ...(takesNext && { takesNext }), changes } : undefined;
    },
    // As the user does it in the app: a task that repeats goes on with the next one, and the list gets it with its next pass.
    make: ({ db }, wish: TaskWish, { way, agent }) => {
      const { record: { id }, patch, scope } = taskChange({ db }, wish), receipt = new ChangeReceipts(db).edit(id, patch, way, { by: "agent", way, ...(agent && { name: agent }) }, scope);
      return { record: db.getRecord(id), receipt };
    },
    idOf: ({ record, receipt = "" }: { record: OneDbRecord; receipt?: string }) => `${record.id} ${receipt}`,
    again: ({ db }, id, { id: own }: TaskWish) => ({ record: db.getRecord(id?.split(" ")[0] ?? own) }),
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
  [CONNECTION_ASK]: {
    // Once it has the right, the same request hears that. When that is over, it is a new question.
    action: "settings_change", keepMs: 0, target: ({ agentId, connectorId, serviceId }: ConnectionWish) => `connection:${connectorId}:${serviceId}:${agentId}`,
    shown: ({ db }, wish: ConnectionWish) => {
      const { scopesInWords = [], capabilities = wish.capabilities, connector, service, account } = connectionNow(db, wish);
      return { kind: "connection", connection: { connector, service, ...(account && { account }), capabilities, scopes: scopesInWords, ttlMs: wish.ttlMs }, ...(wish.reason && { reason: wish.reason }) };
    },
    lasts: ({ ttlMs }: ConnectionWish) => ttlMs,
    make: ({ db }, wish: ConnectionWish, { agent }, until) => {
      const { scopes, capabilities = wish.capabilities } = connectionNow(db, wish), { agentId, connectorId, serviceId } = wish;
      connectionBrokerOf(db, wish.accountId).grantConnection({ agentId, connectorId, serviceId, capabilities, ...(scopes && { scopes }), ...(agent && { agentName: agent }), expiresAt: until! });
      return {};
    },
    again: () => ({}),
  },
};

/** What a yes would allow at this moment. The broker decides it again each time, and throws here when there is nothing to say yes to. */
function connectionNow(db: SolumContext["db"], wish: ConnectionWish) {
  const { connectorId, serviceId, accountId } = wish;
  if (!connectionAskWaits(db, wish)) throw new Error("This agent does not ask for this any more.");
  if (connectorId === "google" && !googleConnectionOf(db, accountId).accountEvidence().bound) throw new Error("This account is not connected any more.");
  const broker = connectionBrokerOf(db, accountId), decision = broker.authorizeConnectionRequest(wish);
  if (decision.decision !== "needs_approval") throw new Error(decision.reason);
  return { ...decision, connector: connectorDefinition(connectorId)?.name ?? connectorId, service: connectorService(connectorId, serviceId)?.name ?? serviceId, account: (connectorId === "google" ? googleConnectionOf(db, accountId).store : new ConnectorStore(db)).account(connectorId)?.account };
}

/**
 * Asks the user for an agent of the inbox, once for the same connection however often it tries and whatever reason it gives. Says to the agent what came of
 * it. It gives nothing: that is up to `answerAsk`.
 */
export function askForConnection(ctx: SolumContext, { agentId, connectorId, serviceId, capabilities, requestReason }: ConnectionRequestDecision, accountId: string, ttlMs: number = CONNECTION_BROKER_LIMITS.defaultTtlMs): string {
  const asks = new AgentAsks(ctx.db), wish: ConnectionWish = { agentId: agentId!, connectorId: connectorId!, serviceId: serviceId!, accountId, capabilities: capabilities!, ttlMs, ...(requestReason && { reason: requestReason }) };
  if (!connectionAskWaits(ctx.db, wish)) return "";
  const key = digestOf(["inbox", CONNECTION_ASK, agentId, connectorId, serviceId, accountId, [...wish.capabilities].sort()]);
  asks.settle();
  const row = asks.find(key);
  if (row?.state === "refused") return `The user has been asked and does not want this now. Do not ask again before ${new Date(row.until).toISOString()}.`;
  if (row?.state === "expired" && asks.tell(row.id)) return "The user did not answer this in time, and nothing waits. If it still matters, ask again, and the user is asked anew.";
  const { privacy, scheduler } = getSettings(ctx.db), name = ctx.inbox.agent(wish.agentId)?.name;
  const waits = asks.add({ way: "inbox", agent: name, tool: CONNECTION_ASK, key, input: wish, until: (now) => askUntil(privacy.agentAskWait, now, scheduler.timeZone) });
  return waits ? `The user has been asked in Solum, once for all your tries. The question waits until ${new Date(waits.until).toISOString()} at most. Look at connections_list later.` : "Too many questions wait for the user already, so this one does not. Try again later.";
}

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
  // #903: similar records are a notice beside the question; they are not part of the digest of what the yes is for.
  let similar: DuplicateNotice | undefined;
  try { similar = CHANGES[tool]?.similar?.(ctx, input as never); } catch { /* It does not keep the question from being shown. */ }
  return { ...ask, ...(similar && { similar }), digest: digestOf([ask, tool]) };
}

/** Only a job can be unclear, because anything else is made in one transaction. It can be gone by now. */
function unclearAsk({ scheduler }: SolumContext, { id, at, way, agent, known, input }: AgentAskRow): UnclearAsk {
  const { jobId } = input as { jobId: string }, { type, name } = scheduler.jobNow(jobId)?.job ?? { type: "custom" as const, name: jobId };
  return { id, at: new Date(at).toISOString(), way, ...(agent && { agent }), ...(known && { known }), job: { id: jobId, type, name } };
}

function expiredAsk({ db, scheduler }: SolumContext, { id, at, way, agent, known, input, told: heard }: AgentAskRow): ExpiredAsk {
  const brief = input as AskBrief, job = brief.kind === "job" ? scheduler.jobNow(brief.jobId)?.job : undefined;
  return {
    id, at: new Date(at).toISOString(), way, ...(agent && { agent }), ...(known && { known }), ...(heard && { told: true }),
    // The job can be gone by now.
    change: brief.kind === "connection" ? { kind: "connection", service: connectorService(brief.connectorId, brief.serviceId)?.name ?? brief.serviceId } : brief.kind === "job" ? { kind: "job", job: { id: brief.jobId, type: job?.type ?? "custom", name: job?.name ?? brief.jobId } } : brief.kind === "event" || brief.kind === "task" ? { kind: brief.kind, ...expiredTitle(db.getRecord(brief.recordId)) } : brief,
  };
}
const expiredTitle = (record: OneDbRecord | null) => (record ? { title: record.title } : {});

/** The newest ones, and how many there are besides. A name costs nothing, so there is an end for all of them together too. */
function expiredAsks(ctx: SolumContext, rows: AgentAskRow[]): { expired?: ExpiredAsk[]; moreExpired?: number } {
  const of = new Map<string, number>(), shown = rows.filter(({ way, agent }) => {
    const who = JSON.stringify([way, agent]), count = (of.get(who) ?? 0) + 1;
    of.set(who, count);
    return count <= AGENT_ASK_LIMITS.expired;
  }).slice(0, AGENT_ASK_LIMITS.expiredAll), more = rows.length - shown.length;
  return { ...(shown.length && { expired: shown.map((row) => expiredAsk(ctx, row)) }), ...(more && { moreExpired: more }) };
}

/** A record that an agent added after a yes, or an event or a task that it changed. `receiptId` is what Undo goes by. */
export interface AgentMade extends Pick<AgentAsk, "at" | "way" | "agent" | "known"> { receiptId: string; recordId: string; title: string; changed?: true }
/** Of the last day, newest first. What came of an older one is in the history of its record. */
function madeByAgents({ db }: SolumContext): AgentMade[] {
  const receipts = new ChangeReceipts(db), asks = new AgentAsks(db), of = (tool: string, idsOf: (row: AgentAskRow) => (string | undefined)[], changed?: true) => asks.done(tool).flatMap((row) => {
    const [recordId, receiptId] = idsOf(row), { until, way, agent, known } = row, title = recordId && receiptId && receipts.look(recordId, receiptId).title;
    return title ? [{ receiptId, recordId, title, at: new Date(until - DAY).toISOString(), way, ...(agent && { agent }), ...(known && { known }), ...(changed && { changed }) }] : [];
  });
  return [...of("db_create_record", ({ id, result }) => [result, id]), ...["db_change_event", "db_change_task"].flatMap((tool) => of(tool, ({ result }) => result?.split(" ") ?? [], true))].sort((a, b) => b.at.localeCompare(a.at));
}

export function listAsks(ctx: SolumContext): { asks: AgentAsk[]; unclear: UnclearAsk[]; expired?: ExpiredAsk[]; moreExpired?: number; made?: AgentMade[] } {
  const store = new AgentAsks(ctx.db), asks: AgentAsk[] = [];
  store.settle();
  for (const row of store.waiting()) {
    const ask = look(ctx, row);
    // An incognito session only hides what an agent of the inbox asks for. It is there again after it, for as long as it waits.
    if (ask) asks.push(ask); else if (row.tool !== CONNECTION_ASK || !isIncognito(ctx.db)) store.forget(row.id, "waiting");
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
export async function answerAsk(ctx: SolumContext, id: string, body: Input, owner = false): Promise<{ done: boolean } & ReturnType<typeof listAsks>> {
  const { db } = ctx, answer = reqEnum(body, "answer", ["once", "refuse"] as const), digest = reqString(body, "digest");
  const asks = new AgentAsks(db), store = new PermissionStore(db), find = () => asks.waiting().find((item) => item.id === id), over = () => refuse(409, asks.expired().some((item) => item.id === id) ? "This was not answered in time, so nothing was done. It is under “Not answered in time”, where you can let the agent ask again." : "This does not wait any more, so nothing was done.");
  asks.settle();
  const row = find();
  if (!row) throw over();
  const change = CHANGES[row.tool]!, input = row.input as never, target = change.target(input);
  // The permissions of an account are given by the app alone, as in Connections.
  if (row.tool === CONNECTION_ASK && answer === "once" && !owner && ((row.input as ConnectionWish).accountId !== LEGACY_CONNECTOR_ACCOUNT_ID || new ConnectorStore(db).accounts("google").some(({ accountId }) => accountId !== LEGACY_CONNECTOR_ACCOUNT_ID)))
    throw new HttpError(403, "Authenticated workspace Google account request required.");
  /** The log says the very moment at which the right ends. */
  const until = change.lasts && new Date(Date.now() + change.lasts(input)).toISOString();
  let taken = false;
  /** Runs in the transaction of what it decides about. So what counts is how things are then, and when it throws, nothing was done and nothing is used up. */
  const take = () => {
    const now = find();
    if (!now || now.way !== "inbox" && !mayAsk(ctx, now.way)) throw over();
    if (look(ctx, now)?.digest !== digest) throw refuse(409, "It has changed since you saw it, so nothing was done. Look at it again.");
    if (!asks.take(id)) throw over();
    store.noteAnswer(answer === "once", `${row.way}:${row.agent ?? ""}`, target, until);
    if (answer === "once") assertExecutionAllowed(
      { action: change.action, target, provenance: "approved_plan", actor: row.way, approvalId: id, approvedAction: change.action, approvedTarget: target },
      (decision) => db.recordAudit({ ...decision, actor: row.way, summary: `${row.tool}, allowed by the user` }),
    );
    taken = true;
  };
  const done = (output: object) => asks.end(id, "done", change.keepMs, change.idOf?.(output as never));
  if (answer === "refuse") db.transaction(() => { take(); asks.end(id, "refused", DAY); });
  else if (change.make) db.transaction(() => { take(); done(change.make!(ctx, input, row, until)); });
  else try {
    done(await change.start!(ctx, input, take));
  } catch (error) {
    // It had begun, and what it did by then is not known. Another window's yes is not touched by this one.
    if (taken) asks.lose(id);
    throw error;
  }
  if (answer === "once" && row.way !== "inbox") try { store.noteFeature("used", { id: "agents-write", name: row.tool }, row.way); } catch (error) { console.error(`The log of permissions could not be written: ${(error as Error).message}`); }
  return { done: answer === "once", ...listAsks(ctx) };
}
