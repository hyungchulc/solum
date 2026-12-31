import { createHash, randomUUID } from "node:crypto";
import type { OneDb } from "../db/oneDb.js";
import { workspaceKey } from "../db/workspaceKey.js";
import { isPrivatePlace } from "../privacy/privatePlace.js";
import type { Destination } from "../models/providers.js";
import { isChoosing } from "../settings/settings.js";
import { planQueue } from "./queuePlan.js";
import { withoutAccount } from "../models/accountIds.js";

/** Admission only. No model, inbox, tool, provider, process, claim, reservation or fallback is started here. */
const SCHEMA = `
CREATE TABLE IF NOT EXISTS task_admissions (
  id TEXT PRIMARY KEY,
  submission_id TEXT NOT NULL UNIQUE,
  workspace_key TEXT NOT NULL,
  request_digest TEXT NOT NULL,
  record_id TEXT NOT NULL UNIQUE,
  conversation_id TEXT,
  policy_revision TEXT NOT NULL,
  plan TEXT,
  state TEXT NOT NULL CHECK(state IN ('admitted','held','cancelled')),
  reason TEXT,
  uncertain INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS task_admissions_state ON task_admissions(state, created_at);
-- A Task is a user-editable projection, not execution authority. Editing the request or marking the task done/archived
-- cannot silently change admitted work. Trash/restore must never revive it, and the plan payload is removed on deletion.
CREATE TRIGGER IF NOT EXISTS task_admission_record_changed AFTER UPDATE OF type,title,body,status ON records
WHEN OLD.type <> NEW.type OR OLD.title <> NEW.title OR OLD.body <> NEW.body OR OLD.status <> NEW.status
BEGIN
  UPDATE task_admissions SET state='held',reason='record_changed',updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
  WHERE record_id=OLD.id AND state='admitted';
END;
CREATE TRIGGER IF NOT EXISTS task_admission_record_deleted AFTER DELETE ON records
BEGIN
  UPDATE task_admissions SET state='cancelled',reason='record_removed',plan=NULL,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
  WHERE record_id=OLD.id;
END;`;

export const TASK_ADMISSION_LIMITS = { workers: 16, recipients: 32, inputs: 32, text: 8_000, title: 200, id: 200, deadlineMs: 3_600_000 } as const;
export interface TaskBudget { maxTokens: number; /** Integer millionths of a USD; zero is zero, not unlimited. */ maxCostMicros: number }
export interface TaskInputRef { kind: "direct_request" | "record" | "attachment" | "worker_result"; id: string; digest: string }
export interface TaskRecipientGrant { destination: Destination; inputs: TaskInputRef[] }
export interface TaskModelPlan {
  destination: Destination;
  /** Exact alternatives approved in advance. An executor must still prove unsent before falling back. */
  fallback: Destination[];
  inputs: TaskInputRef[];
  budget: TaskBudget;
}
export interface TaskWorkerPlan extends TaskModelPlan {
  id: string; role: string; instruction: string; dependsOn: string[]; deadlineMs: number;
}
/** The last step: `main` puts what all workers returned together, in one request and within its own budget. */
export interface TaskAnswerStep { deadlineMs: number }
export interface TaskPlan {
  /** Model/role responsible for coordinating; workers may have different identities. */
  main: TaskModelPlan;
  /** Missing in a plan without that step, and then `main` is asked nothing. */
  answer?: TaskAnswerStep;
  workers: TaskWorkerPlan[];
  maxConcurrent: number;
  budget: TaskBudget;
  localOnly: boolean;
}
/** Must be produced by the trusted direct-user admission boundary, never parsed from a model or a Home body.
 * This is a snapshot/upper bound, not an execution grant; the future dispatcher must recheck current policy. */
export interface TaskAdmissionAuthority {
  provenance: "user_direct";
  workspace: string;
  policyRevision: string;
  localOnly: boolean;
  recipients: TaskRecipientGrant[];
  maxWorkers: number;
  maxConcurrent: number;
  budget: TaskBudget;
}
export interface TaskAdmissionRequest {
  submissionId: string; conversationId?: string; title: string;
  /** Direct request text only, not retrieved notes/history/model output. Stored once in the Task projection. */
  request: string;
  plan: TaskPlan;
}
export type TaskAdmissionState = "admitted" | "held" | "cancelled";
export type TaskAdmissionReason = "policy_changed" | "workspace_changed" | "record_changed" | "record_removed" | "uncertain" | "user";
export interface TaskAdmission {
  id: string; recordId: string; workspace: string; policyRevision: string; submissionId: string; requestDigest: string;
  conversationId?: string;
  state: TaskAdmissionState; reason?: TaskAdmissionReason; uncertain: boolean;
  /** Removed permanently when its Task is trashed/deleted; never restored from record properties. */
  plan: TaskPlan | null;
  /** It came of a private message, so all that goes out for it is covered. */
  privateMode?: true;
  createdAt: string; updatedAt: string;
}

type Json = Record<string, unknown>;
const hash = (s: string) => createHash("sha256").update(s).digest("hex");
function object(value: unknown, keys: readonly string[], optional: readonly string[] = []): Json {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new TypeError("Task admission needs an object.");
  const obj = value as Json;
  if (Object.keys(obj).some(key => !keys.includes(key) && !optional.includes(key)) || keys.some(key => !Object.hasOwn(obj, key))) throw new TypeError("Invalid task admission fields.");
  return obj;
}
const string = (value: unknown, max: number): string => {
  if (typeof value !== "string" || !value.trim() || value.length > max || value.includes("\0")) throw new TypeError("Invalid task admission text.");
  return value;
};
const bounded = (value: unknown, max: number, min = 0): number => {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min || value > max) throw new TypeError("Invalid task admission bound.");
  return value;
};
const flag = (value: unknown): boolean => { if (typeof value !== "boolean") throw new TypeError("Invalid task admission flag."); return value; };
const array = (value: unknown, max: number): unknown[] => { if (!Array.isArray(value) || value.length > max) throw new TypeError("Invalid task admission list."); return value; };
const id = (value: unknown) => string(value, TASK_ADMISSION_LIMITS.id);
const budget = (value: unknown): TaskBudget => { const b = object(value, ["maxTokens", "maxCostMicros"]); return { maxTokens: bounded(b.maxTokens, 1_000_000_000_000), maxCostMicros: bounded(b.maxCostMicros, 1_000_000_000_000) }; };
const within = (value: TaskBudget, cap: TaskBudget) => value.maxTokens <= cap.maxTokens && value.maxCostMicros <= cap.maxCostMicros;
const inputKey = (ref: TaskInputRef) => JSON.stringify(ref);
const recipientKey = (to: Destination) => JSON.stringify(to);
function inputOf(value: unknown): TaskInputRef {
  const row = object(value, ["kind", "id", "digest"]);
  if (!["direct_request", "record", "attachment", "worker_result"].includes(row.kind as string) || typeof row.digest !== "string" || !/^[a-f0-9]{64}$/.test(row.digest)) throw new TypeError("Invalid task input reference.");
  return { kind: row.kind as TaskInputRef["kind"], id: id(row.id), digest: row.digest };
}
function inputsOf(value: unknown): TaskInputRef[] {
  const inputs = array(value, TASK_ADMISSION_LIMITS.inputs).map(inputOf);
  if (new Set(inputs.map(inputKey)).size !== inputs.length) throw new TypeError("Duplicate task input reference.");
  return inputs;
}
function destinationOf(value: unknown): Destination {
  const row = object(value, ["model", "place"]), model = id(row.model);
  // Auto, Quota, Auto+Quota and bare Ollama are selectors, not exact model identities.
  if (!/^[A-Za-z0-9][A-Za-z0-9._:/-]*$/.test(withoutAccount(model)) || isChoosing(model) || model === "ollama") throw new TypeError("A task needs an exact model identity.");
  const place = object(row.place, ["at"], ["name"]);
  if (place.at === "here" && !Object.hasOwn(place, "name")) return { model, place: { at: "here" } };
  if (place.at === "provider" || place.at === "host" || place.at === "program") return { model, place: { at: place.at, name: id(place.name) } };
  throw new TypeError("A task needs a known destination.");
}
function modelOf(row: Json): TaskModelPlan {
  const destination = destinationOf(row.destination), fallback = array(row.fallback, TASK_ADMISSION_LIMITS.recipients).map(destinationOf);
  if (new Set([destination, ...fallback].map(recipientKey)).size !== fallback.length + 1) throw new TypeError("Duplicate task recipient.");
  return { destination, fallback, inputs: inputsOf(row.inputs), budget: budget(row.budget) };
}
const modelFields = ["destination", "fallback", "inputs", "budget"] as const;
function planOf(value: unknown): TaskPlan {
  const row = object(value, ["main", "workers", "maxConcurrent", "budget", "localOnly"], ["answer"]);
  const main = modelOf(object(row.main, modelFields)), workers = array(row.workers, TASK_ADMISSION_LIMITS.workers).map(value => {
    const worker = object(value, [...modelFields, "id", "role", "instruction", "dependsOn", "deadlineMs"]);
    const dependsOn = array(worker.dependsOn, TASK_ADMISSION_LIMITS.workers).map(id);
    if (new Set(dependsOn).size !== dependsOn.length) throw new TypeError("Duplicate worker dependency.");
    return { id: id(worker.id), role: string(worker.role, TASK_ADMISSION_LIMITS.title), instruction: string(worker.instruction, TASK_ADMISSION_LIMITS.text), dependsOn, deadlineMs: bounded(worker.deadlineMs, TASK_ADMISSION_LIMITS.deadlineMs, 1), ...modelOf(worker) };
  });
  if (!workers.length) throw new TypeError("A task plan needs at least one worker.");
  const maxConcurrent = bounded(row.maxConcurrent, TASK_ADMISSION_LIMITS.workers, 1), cap = budget(row.budget);
  const sum = [main, ...workers].reduce((n, { budget }) => ({ maxTokens: n.maxTokens + budget.maxTokens, maxCostMicros: n.maxCostMicros + budget.maxCostMicros }), { maxTokens: 0, maxCostMicros: 0 });
  if (!within(sum, cap)) throw new TypeError("Task workers exceed the aggregate budget.");
  const lane = (worker: TaskWorkerPlan) => hash(recipientKey(worker.destination));
  const graph = planQueue(workers.map(worker => ({ id: worker.id, lane: lane(worker), dependsOn: worker.dependsOn, state: "queued" })), { concurrent: maxConcurrent, lanes: Object.fromEntries(workers.map(worker => [lane(worker), maxConcurrent])) });
  if (graph.waiting.some(({ reason }) => reason === "dependency_missing" || reason === "dependency_cycle")) throw new TypeError("Invalid task dependency graph.");
  const answer = row.answer === undefined ? undefined : { deadlineMs: bounded(object(row.answer, ["deadlineMs"]).deadlineMs, TASK_ADMISSION_LIMITS.deadlineMs, 1) };
  if (answer && (main.fallback.length || !main.budget.maxTokens || !main.budget.maxCostMicros)) throw new TypeError("The last step of a task needs one model and a budget.");
  return { main, workers, maxConcurrent, budget: cap, localOnly: flag(row.localOnly), ...(answer && { answer }) };
}
function authorityOf(value: unknown): TaskAdmissionAuthority {
  const row = object(value, ["provenance", "workspace", "policyRevision", "localOnly", "recipients", "maxWorkers", "maxConcurrent", "budget"]);
  if (row.provenance !== "user_direct") throw new TypeError("Only a direct user request can admit a task.");
  const recipients = array(row.recipients, TASK_ADMISSION_LIMITS.recipients).map(value => {
    const grant = object(value, ["destination", "inputs"]);
    return { destination: destinationOf(grant.destination), inputs: inputsOf(grant.inputs) };
  });
  if (new Set(recipients.map(({ destination }) => recipientKey(destination))).size !== recipients.length) throw new TypeError("Duplicate task recipient grant.");
  return { provenance: "user_direct", workspace: id(row.workspace), policyRevision: id(row.policyRevision), localOnly: flag(row.localOnly), recipients, maxWorkers: bounded(row.maxWorkers, TASK_ADMISSION_LIMITS.workers, 1), maxConcurrent: bounded(row.maxConcurrent, TASK_ADMISSION_LIMITS.workers, 1), budget: budget(row.budget) };
}
function validatePlan(plan: TaskPlan, authority: TaskAdmissionAuthority, request: string, submission: string) {
  if ((authority.localOnly && !plan.localOnly) || plan.workers.length > authority.maxWorkers || plan.maxConcurrent > authority.maxConcurrent || !within(plan.budget, authority.budget)) throw new TypeError("Task plan exceeds the approved scope.");
  const grants = new Map(authority.recipients.map(({ destination, inputs }) => [recipientKey(destination), new Set(inputs.map(inputKey))]));
  for (const model of [plan.main, ...plan.workers]) {
    for (const recipient of [model.destination, ...model.fallback]) {
      const allowed = grants.get(recipientKey(recipient));
      if (!allowed || (plan.localOnly && recipient.place.at !== "here") || model.inputs.some(input => !allowed.has(inputKey(input)))) throw new TypeError("Task plan names an unapproved recipient or input.");
    }
    if (model.inputs.some(input => input.kind === "direct_request" && (input.id !== submission || input.digest !== hash(request)))) throw new TypeError("Task input does not match the direct request.");
  }
  for (const worker of plan.workers) if (worker.inputs.some(input => input.kind === "worker_result" && !worker.dependsOn.includes(input.id))) throw new TypeError("Worker result input has no dependency.");
}
function fromRow(row: Record<string, unknown>): TaskAdmission {
  return { id: row.id as string, recordId: row.record_id as string, workspace: row.workspace_key as string, policyRevision: row.policy_revision as string,
    submissionId: row.submission_id as string, requestDigest: row.request_digest as string, ...(row.conversation_id !== null && {conversationId: row.conversation_id as string}),
    state: row.state as TaskAdmissionState, ...(row.reason !== null && { reason: row.reason as TaskAdmissionReason }), uncertain: row.uncertain === 1, ...(row.private_mode === 1 && { privateMode: true }),
    plan: row.plan === null ? null : planOf(JSON.parse(row.plan as string)), createdAt: row.created_at as string, updatedAt: row.updated_at as string };
}

/** Pure canonical proposal parsing for a trusted direct-user admission boundary. It grants nothing and does not write. */
export function taskAdmissionProposal(raw: unknown): TaskAdmissionRequest {
  const row = object(raw, ["submissionId", "title", "request", "plan"], ["conversationId"]);
  return {
    submissionId: id(row.submissionId), title: string(row.title, TASK_ADMISSION_LIMITS.title),
    request: string(row.request, TASK_ADMISSION_LIMITS.text), plan: planOf(row.plan),
    ...(row.conversationId !== undefined && { conversationId: id(row.conversationId) }),
  };
}

/** The admission ledger is durable even when its Task is removed. No method can launch or resume a run. */
export class TaskAdmissions {
  constructor(private readonly db: OneDb, private readonly now = () => new Date()) {
    db.sqlite.exec(SCHEMA);
    if (!db.sqlite.prepare("SELECT 1 FROM pragma_table_info('task_admissions') WHERE name = 'private_mode'").get()) db.sqlite.exec("ALTER TABLE task_admissions ADD COLUMN private_mode INTEGER NOT NULL DEFAULT 0");
  }
  private at() { return this.now().toISOString(); }
  private settle(workspace: string) {
    this.db.sqlite.prepare("UPDATE task_admissions SET state='held',reason='workspace_changed',updated_at=? WHERE state='admitted' AND workspace_key<>?").run(this.at(),workspace);
  }
  private row(id: string) { return this.db.sqlite.prepare("SELECT * FROM task_admissions WHERE id=?").get(id); }
  /** Call only at a verified direct-user boundary with a caller-owned policy snapshot. The record and ledger commit together. */
  admit(raw: TaskAdmissionRequest, approved: TaskAdmissionAuthority): TaskAdmission {
    return this.admitAnd(raw, approved, () => true, run => run);
  }
  /** Trusted local transaction continuation; Task and chat receipt commit or roll back together. */
  admitAnd<T>(raw:TaskAdmissionRequest,approved:TaskAdmissionAuthority,current:()=>boolean,use:(run:TaskAdmission)=>T):T {
    const authority = authorityOf(approved), row = object(raw, ["submissionId", "title", "request", "plan"], ["conversationId"]);
    const submission = id(row.submissionId), title = string(row.title, TASK_ADMISSION_LIMITS.title), request = string(row.request, TASK_ADMISSION_LIMITS.text);
    const conversation = row.conversationId === undefined ? undefined : id(row.conversationId), plan = planOf(row.plan);
    const digest = hash(JSON.stringify([conversation ?? null, title, request, plan]));
    return this.db.transaction(() => {
      if(!current())throw new TypeError("Task admission turn changed.");
      const workspace = workspaceKey(this.db);
      if (workspace !== authority.workspace) throw new TypeError("Task admission workspace changed.");
      this.settle(workspace);
      const prior = this.db.sqlite.prepare("SELECT * FROM task_admissions WHERE submission_id=?").get(submission);
      if (prior) {
        if (prior.workspace_key !== workspace || prior.request_digest !== digest) throw new TypeError("Task submission already belongs to another request or workspace generation.");
        // A replay is a lookup of the original admission, never another authorization. A changed revision or a narrowed
        // scope holds it even when the old plan would not pass today's checks; never replace its recipient plan.
        let changed = prior.policy_revision !== authority.policyRevision;
        try { validatePlan(plan, authority, request, submission); } catch { changed = true; }
        if (changed && prior.state === "admitted") this.db.sqlite.prepare("UPDATE task_admissions SET state='held',reason='policy_changed',updated_at=? WHERE id=?").run(this.at(),prior.id as string);
        return use(fromRow(this.row(prior.id as string)!));
      }
      validatePlan(plan, authority, request, submission);
      // A supplied conversation ID must belong to this workspace. A new Home request may legitimately have no ID yet.
      if (conversation && (!this.db.sqlite.prepare("SELECT 1 FROM sqlite_schema WHERE name='conversations'").get() || !this.db.sqlite.prepare("SELECT 1 FROM conversations WHERE id=?").get(conversation)))
        throw new TypeError("Task conversation is not in this workspace.");
      const run = randomUUID(), record = this.db.createRecord({ type: "task", title, body: request, status: "todo", provenance: "user_direct", properties: { taskAdmissionId: run } });
      const at = this.at();
      this.db.sqlite.prepare(`INSERT INTO task_admissions(id,submission_id,workspace_key,request_digest,record_id,conversation_id,policy_revision,plan,state,created_at,updated_at,private_mode) VALUES(?,?,?,?,?,?,?,?, 'admitted',?,?,?)`)
        .run(run,submission,workspace,digest,record.id,conversation??null,authority.policyRevision,JSON.stringify(plan),at,at,Number(isPrivatePlace()));
      return use(fromRow(this.row(run)!));
    });
  }
  /** Internal dispatcher boundary: fresh policy and immutable Task identity are checked under the same transaction as
   * a claim or last pre-dispatch transition. `use` performs database work only, never I/O or an asynchronous call. */
  withCurrent<T>(id: string, currentAuthority: () => TaskAdmissionAuthority, use: (run: TaskAdmission & { plan: TaskPlan }) => T): T | null {
    return this.db.transaction(() => {
      const workspace = workspaceKey(this.db); this.settle(workspace);
      const row = this.row(id); if (!row || row.state !== "admitted") return null;
      const run = fromRow(row), record = this.db.getRecord(run.recordId), plan = run.plan;
      if (!record || record.type !== "task" || !plan || hash(JSON.stringify([run.conversationId ?? null, record.title, record.body, plan])) !== run.requestDigest) {
        this.db.sqlite.prepare("UPDATE task_admissions SET state='held',reason='record_changed',updated_at=? WHERE id=?").run(this.at(),id); return null;
      }
      try {
        const authority = authorityOf(currentAuthority());
        if (authority.workspace !== workspace || authority.policyRevision !== run.policyRevision) throw new TypeError("Task policy changed.");
        validatePlan(plan,authority,record.body,run.submissionId);
      } catch {
        this.db.sqlite.prepare("UPDATE task_admissions SET state='held',reason='policy_changed',updated_at=? WHERE id=?").run(this.at(),id); return null;
      }
      return use({ ...run, plan });
    });
  }

  /** Read-only observation for live activity. Never settles, claims or grants a copied/stale admission. */
  peek(id:string):TaskAdmission|null {
    const row=this.row(id);
    return row?fromRow(row):null;
  }
  read(id: string): TaskAdmission | null {
    return this.db.transaction(() => { this.settle(workspaceKey(this.db)); const row = this.row(id); return row ? fromRow(row) : null; });
  }
  /** A future caller may record uncertainty, but this store never claims or retries work. */
  holdUncertain(id: string): TaskAdmission | null {
    return this.db.transaction(() => {
      this.settle(workspaceKey(this.db));
      this.db.sqlite.prepare("UPDATE task_admissions SET uncertain=1,state=CASE WHEN state='cancelled' THEN state ELSE 'held' END,reason=CASE WHEN state='cancelled' THEN reason ELSE 'uncertain' END,updated_at=? WHERE id=?").run(this.at(),id);
      const row = this.row(id); return row ? fromRow(row) : null;
    });
  }
  cancel(id: string): TaskAdmission | null {
    return this.db.transaction(() => {
      this.settle(workspaceKey(this.db));
      const row = this.row(id); if (!row) return null;
      if (row.state !== "cancelled") {
        this.db.sqlite.prepare("UPDATE task_admissions SET state='cancelled',reason='user',updated_at=? WHERE id=?").run(this.at(),id);
        // Projection only. Its editable state cannot resume the cancelled admission.
        if (this.db.getRecord(row.record_id as string)?.type === "task") this.db.updateRecord(row.record_id as string,{status:"archived"});
      }
      return fromRow(this.row(id)!);
    });
  }
}
