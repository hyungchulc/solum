import { createHash } from "node:crypto";
import type { Effort } from "../types.js";
import type { Destination } from "../models/providers.js";
import { taskDeadline, taskWorkerHere, taskWorkerProvider } from "./taskWorkerRoute.js";
import { taskAdmissionProposal, type TaskAdmissionRequest, type TaskModelPlan, type TaskThinking } from "./taskAdmission.js";

/** Somebody who can do a part of a Task. */
export interface TaskRecipient {
  id: string;
  /** What the user could call it by, for the one who plans. */
  name: string;
  destination: Destination;
  efforts?: readonly Effort[];
}
/** A capability built by the trusted direct-chat boundary, not by the LLM or an inbound tool.
 * No automatic creation unless the user opted in for this exact current direct conversation/turn.
 * External sends still require independently approved exact payloads at dispatch time. */
export interface TaskPlannerScope {
  source: "direct_user_turn";
  workspace: string;
  conversationId: string;
  /** Stable host-owned direct turn identity, not a model-generated id. */
  turnId: string;
  directMessage: string;
  allowCreate: boolean;
  localOnly: boolean;
  main: {destination:Destination};
  /** That `main` puts the results of several workers together. The model decides nothing about this step. */
  answer?: {deadlineMs:number};
  /** Everybody who may do a part. */
  recipients: TaskRecipient[];
  maxWorkers: number;
}
export type CurrentPlannerScope = (scope:Readonly<TaskPlannerScope>)=>boolean;

const WORK = ["quick_lookup", "analysis", "writing", "summary", "coding", "complex"] as const;
/** One part as the model has planned it. Who does it is not its choice, unless the user has named somebody. */
export interface TaskPart {
  id: unknown; role: string; instruction: string; dependsOn: unknown;
  work?: typeof WORK[number];
  /** It has to be looked up, so its worker needs a search. */
  web: boolean;
  /** The one of the recipients that the user has named for it. */
  named?: TaskRecipient;
}
export interface TaskPlannerDecision {title:unknown;due?:unknown;parts:TaskPart[]}
/** Who does a part. */
export interface TaskPartWorker {destination:Destination;thinking?:TaskThinking}

const hash=(value:string)=>createHash("sha256").update(value).digest("hex");
const object=(value:unknown,keys:string[],optional:string[]=[])=>{
  if(!value||typeof value!=="object"||Array.isArray(value)||keys.some(key=>!Object.hasOwn(value,key))||Object.keys(value).some(key=>!keys.includes(key)&&!optional.includes(key)))
    throw new TypeError("Invalid Task planner fields.");
  return value as Record<string,unknown>;
};
const smallText=(value:unknown,max:number)=>{
  if(typeof value!=="string"||!value.trim()||value.length>max||value.includes("\0"))throw new TypeError("Invalid Task planner text.");
  return value;
};
const integer=(value:unknown,max:number,min=0)=>{
  if(typeof value!=="number"||!Number.isSafeInteger(value)||value<min||value>max)throw new TypeError("Invalid Task planner bound.");
  return value;
};
const supported=(destination:Destination)=>!!taskWorkerProvider(destination)||taskWorkerHere(destination);

function checkedScope(raw:TaskPlannerScope,current:CurrentPlannerScope):TaskPlannerScope {
  const scope=structuredClone(raw);
  if(scope.source!=="direct_user_turn"||scope.allowCreate!==true||scope.localOnly!==false||!current(scope))throw new TypeError("Task planning is not enabled for this direct turn.");
  smallText(scope.workspace,200);smallText(scope.conversationId,200);smallText(scope.turnId,200);smallText(scope.directMessage,8000);
  integer(scope.maxWorkers,4,1);
  if(scope.answer)integer(scope.answer.deadlineMs,3_600_000,1);
  if(!Array.isArray(scope.recipients)||!scope.recipients.length||scope.recipients.length>100)throw new TypeError("No approved Task recipient.");
  const ids=new Set<string>(),destinations=new Set<string>();
  for(const recipient of scope.recipients) {
    const id=smallText(recipient.id,200),key=JSON.stringify(recipient.destination);
    if(ids.has(id)||destinations.has(key)||!supported(recipient.destination))throw new TypeError("Invalid approved Task recipient.");
    ids.add(id);destinations.add(key);
  }
  return scope;
}

/** The selected LLM can decide whether and how to split work by emitting this typed tool. The offer contains no
 * message/history/attachments or permissions to execute; the host supplies the current direct request separately.
 * The tool is unavailable for meetings/imported chats/inbound agents and local-only turns in this implementation. */
export function taskPlannerOffer(scope:TaskPlannerScope,current:CurrentPlannerScope) {
  const valid=checkedScope(scope,current);
  return {
    tool:"plan_task",description:"Create a local inert Task proposal for work the user asks to delegate. This does not run workers or send data. Do not claim work has started.",
    input:{tool:"plan_task",title:"nonempty title",due:"only for a time that the user named: YYYY-MM-DD or YYYY-MM-DDTHH:MM",
      workers:[{id:"unique worker id",role:"role",instruction:"bounded task instructions based only on current direct request",dependsOn:["worker id"],work:WORK.join(" | "),web:"true | false",
        recipient:"only when the user's message itself names who does this part: the id of exactly that one in recipients"}]},
    recipients:valid.recipients.map(({id,name})=>({id,name})),
    maxWorkers:valid.maxWorkers,
  } as const;
}

/** A model chooses the parts and their roles and order, never source text, workspace, authority,
 * submission id, main route, fallback, extra input refs, execution approval or actual dispatch. */
export function taskPlannerDecision(raw:unknown,rawScope:TaskPlannerScope,current:CurrentPlannerScope):TaskPlannerDecision {
  const scope=checkedScope(rawScope,current),row=object(raw,["tool","title","workers"],["due"]);
  if(row.tool!=="plan_task"||!Array.isArray(row.workers)||!row.workers.length||row.workers.length>scope.maxWorkers)throw new TypeError("Invalid Task planner decision.");
  return {title:row.title,...(row.due!==undefined&&{due:row.due}),parts:row.workers.map((raw):TaskPart=>{
    const {id,role,instruction,dependsOn,work,web,recipient}=object(raw,["id","role","instruction","dependsOn"],["work","web","recipient"]);
    if(work!==undefined&&!WORK.some(known=>known===work)||web!==undefined&&typeof web!=="boolean")throw new TypeError("Invalid Task worker category.");
    const named=recipient===undefined?undefined:scope.recipients.find(one=>one.id===recipient);
    if(recipient!==undefined&&!named)throw new TypeError("Unapproved Task worker recipient.");
    // One that does not say so can need the web: an answer that nobody has looked up is worse than a search too many.
    return {id,role:smallText(role,200),instruction:smallText(instruction,8000),dependsOn,...(work!==undefined&&{work:work as TaskPart["work"]}),web:web!==false,...(named&&{named})};
  })};
}

/** One direct turn yields at most one immutable Task admission; changed model plan replay does not create another. */
export function taskPlannerProposal({title,due,parts}:TaskPlannerDecision,scope:TaskPlannerScope,workers:readonly TaskPartWorker[]):TaskAdmissionRequest {
  const submissionId="planner:"+hash(JSON.stringify([scope.workspace,scope.conversationId,scope.turnId]));
  const ref={kind:"direct_request" as const,id:submissionId,digest:hash(scope.directMessage)};
  // One worker leaves nothing to put together.
  const answer=parts.length>1?scope.answer:undefined;
  const main:TaskModelPlan={destination:scope.main.destination,fallback:[],inputs:[ref]};
  const planned=parts.map(({id,role,instruction,dependsOn},i)=>{
    const {destination,thinking}=workers[i]!;
    return {id,role,instruction,dependsOn,deadlineMs:taskDeadline(destination),destination,...(thinking&&{thinking}),inputs:[ref],fallback:[]};
  });
  return taskAdmissionProposal({submissionId,conversationId:scope.conversationId,title,request:scope.directMessage,...(due!==undefined&&{dueAt:due}),
    plan:{main,workers:planned,maxConcurrent:parts.length,localOnly:scope.localOnly,...(answer&&{answer:{deadlineMs:answer.deadlineMs}})}});
}
