import type { InboxKind, InboxTask } from "../adapters/agentInbox.js";
import type { ResolvedTaskExecutionTarget, TaskRoutingReason } from "../db/taskRouting.js";
import type { Destination } from "../models/providers.js";

/** What solumd and the app say to each other about the start of a task in One DB. The rules are in `recordStart.ts` of solumd. */
export interface OwnWork {
  /** The run that a chat began. `pending`: it has not started yet, works or is being put together. */
  chat?: {runId:string; pending:boolean};
  run?:{runId:string;state:"running"|"done"|"failed"|"cancelled"|"interrupted";startedAt:string};
}
export interface StartModel { id: string; name: string; place: Destination["place"] }
export interface StartAgent { id: string; name: string; kind: InboxKind }
export interface StartPlan {
  target: ResolvedTaskExecutionTarget;
  reason: TaskRoutingReason;
  assignee?: string;
  /** For `local`: who could do it, and the first one does when the user says nothing else. */
  models?: StartModel[];
  /** Only a model on this computer may get it. */
  onlyHere?: boolean;
  /** For `cloud`. */
  agents?: StartAgent[];
}
export interface RecordWork extends OwnWork {
  agent?: { name: string; task: InboxTask; /** The record is not any more what the agent got. */ changed: boolean };
  /** Which of the two is the later one. */
  last?: "run" | "agent";
}
