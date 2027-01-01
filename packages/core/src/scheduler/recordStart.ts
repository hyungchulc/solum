import type { InboxKind, InboxTask } from "../adapters/agentInbox.js";
import type { ResolvedTaskExecutionTarget, TaskRoutingReason } from "../db/taskRouting.js";
import type { Destination } from "../models/providers.js";
import type { SolumText } from "../texts.js";

/** What solumd and the app say to each other about the start of a task in One DB. The rules are in `recordStart.ts` of solumd. */
export interface OwnWork {
  /** Only the admission of this record and workspace can identify a chat proposal. */
  chat?: {runId:string; pending:boolean};
  /** A plan that waits for the user's yes. */
  proposal?:{runId:string;model:string};
  run?:{runId:string;state:"running"|"done"|"failed"|"cancelled"|"uncertain"|"reviewed";startedAt:string};
}
export interface StartModel { id: string; name: string; place: Destination["place"]; /** What the last known limits say about it. */ why?: SolumText }
export interface StartAgent { id: string; name: string; kind: InboxKind; /** A yes counts for this agent, this text and this moment. */ digest: string }
export interface StartPlan {
  target: ResolvedTaskExecutionTarget;
  reason: TaskRoutingReason;
  assignee?: string;
  /** For `local`: a proposal that waits for a yes to its exact payload. Without one no model can take it. */
  models?: StartModel[];
  /** Only a model on this computer may get it. */
  onlyHere?: boolean;
  proposal?: { runId: string; model: string };
  /** For `cloud`. */
  agents?: StartAgent[];
  text?: string;
}
export interface RecordWork extends OwnWork {
  agent?: { name: string; task: InboxTask; /** The record is not any more what the agent got. */ changed: boolean };
  /** Which of the two is the later one. */
  last?: "run" | "agent";
}
