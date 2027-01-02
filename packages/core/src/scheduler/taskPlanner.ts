import { createHash } from "node:crypto";
import type { Effort } from "../types.js";
import type { Destination } from "../models/providers.js";
import { taskDeadline, taskWorkerProvider } from "./taskWorkerRoute.js";
import { taskAdmissionProposal, type TaskAdmissionRequest, type TaskModelPlan } from "./taskAdmission.js";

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
  /** Opaque selectable ids mapped to already allowed worker destinations. */
  recipients: {id:string;destination:Destination;maxWorkers:number;efforts?:readonly Effort[]}[];
  maxWorkers: number;
  maxConcurrent: number;
}
export type CurrentPlannerScope = (scope:Readonly<TaskPlannerScope>)=>boolean;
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
const supported=(destination:Destination)=>!!taskWorkerProvider(destination);

function checkedScope(raw:TaskPlannerScope,current:CurrentPlannerScope):TaskPlannerScope {
  const scope=structuredClone(raw);
  if(scope.source!=="direct_user_turn"||scope.allowCreate!==true||scope.localOnly!==false||!current(scope))throw new TypeError("Task planning is not enabled for this direct turn.");
  smallText(scope.workspace,200);smallText(scope.conversationId,200);smallText(scope.turnId,200);smallText(scope.directMessage,8000);
  integer(scope.maxWorkers,4,1);integer(scope.maxConcurrent,4,1);
  if(scope.answer)integer(scope.answer.deadlineMs,3_600_000,1);
  if(!Array.isArray(scope.recipients)||!scope.recipients.length||scope.recipients.length>16)throw new TypeError("No approved Task recipient.");
  const ids=new Set<string>(),destinations=new Set<string>();
  for(const recipient of scope.recipients) {
    const id=smallText(recipient.id,200),key=JSON.stringify(recipient.destination);
    if(ids.has(id)||destinations.has(key)||!supported(recipient.destination))throw new TypeError("Invalid approved Task recipient.");
    ids.add(id);destinations.add(key);
    integer(recipient.maxWorkers,2,1);
  }
  return scope;
}

/** The selected LLM can decide whether and how to split work by emitting this typed tool. The offer contains no
 * message/history/attachments or permissions to execute; the host supplies the current direct request separately.
 * The tool is unavailable for meetings/imported chats/inbound agents and local-only turns in this implementation. */
export function taskPlannerOffer(scope:TaskPlannerScope,current:CurrentPlannerScope) {
  const valid=checkedScope(scope,current);
  return {
    tool:"plan_task",description:"Create a local inert Task proposal for work the user asks to delegate. Select only listed recipients. This does not run workers or send data. Do not claim work has started.",
    input:{tool:"plan_task",title:"nonempty title",due:"only for a time that the user named: YYYY-MM-DD or YYYY-MM-DDTHH:MM",workers:[{id:"unique worker id",recipient:"one allowed recipient id",role:"role",instruction:"bounded task instructions based only on current direct request",dependsOn:["worker id"]}]},
    recipients:valid.recipients.map(({id,destination,maxWorkers})=>({id,destination,maxWorkers})),
    maxWorkers:valid.maxWorkers,
  } as const;
}

/** A model chooses worker roles/approved recipient refs/dependencies, never source text, workspace, authority,
 * submission id, main route, fallback, extra input refs, execution approval or actual dispatch.
 * One direct turn yields at most one immutable Task admission; changed model plan replay does not create another. */
export function taskPlannerProposal(raw:unknown,rawScope:TaskPlannerScope,current:CurrentPlannerScope):TaskAdmissionRequest {
  const scope=checkedScope(rawScope,current),row=object(raw,["tool","title","workers"],["due"]);
  if(row.tool!=="plan_task"||!Array.isArray(row.workers)||!row.workers.length||row.workers.length>scope.maxWorkers)throw new TypeError("Invalid Task planner decision.");
  const submissionId="planner:"+hash(JSON.stringify([scope.workspace,scope.conversationId,scope.turnId]));
  const ref={kind:"direct_request" as const,id:submissionId,digest:hash(scope.directMessage)};
  // One worker leaves nothing to put together.
  const answer=row.workers.length>1?scope.answer:undefined;
  const main:TaskModelPlan={destination:scope.main.destination,fallback:[],inputs:[ref]};
  const counts=new Map<string,number>(),providers=new Map<string,number>();
  const workers=row.workers.map(raw=>{
    const worker=object(raw,["id","recipient","role","instruction","dependsOn"]);
    const recipient=scope.recipients.find(item=>item.id===worker.recipient);
    if(!recipient)throw new TypeError("Unapproved Task worker recipient.");
    const count=(counts.get(recipient.id)??0)+1;
    if(count>recipient.maxWorkers)throw new TypeError("Too many workers for approved recipient.");
    counts.set(recipient.id,count);
    const provider=taskWorkerProvider(recipient.destination)!;
    const totalProvider=(providers.get(provider)??0)+1;
    if(totalProvider>2)throw new TypeError("Too many workers for approved provider.");
    providers.set(provider,totalProvider);
    return {id:worker.id,role:worker.role,instruction:worker.instruction,dependsOn:worker.dependsOn,deadlineMs:taskDeadline(recipient.destination),
      destination:recipient.destination,inputs:[ref],fallback:[]};
  });
  return taskAdmissionProposal({submissionId,conversationId:scope.conversationId,title:row.title,request:scope.directMessage,...(row.due!==undefined&&{dueAt:row.due}),
    plan:{main,workers,maxConcurrent:Math.min(workers.length,scope.maxConcurrent),localOnly:scope.localOnly,...(answer&&{answer:{deadlineMs:answer.deadlineMs}})}});
}
