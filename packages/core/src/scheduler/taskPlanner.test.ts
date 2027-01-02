import { expect,it } from "vitest";
import { taskPlannerOffer,taskPlannerProposal,type TaskPlannerScope } from "./taskPlanner.js";
const scope:TaskPlannerScope={
  source:"direct_user_turn",workspace:"fixture-workspace",conversationId:"conversation",turnId:"direct-turn",directMessage:"Compare synthetic options",allowCreate:true,localOnly:false,
  main:{destination:{model:"codex",place:{at:"provider",name:"Codex"}}},
  recipients:[{id:"a",destination:{model:"claude",place:{at:"provider",name:"Claude"}},maxWorkers:1},{id:"b",destination:{model:"codex",place:{at:"provider",name:"Codex"}},maxWorkers:2}],
  maxWorkers:2,maxConcurrent:2
};
const decision={tool:"plan_task",title:"Compare",workers:[{id:"left",recipient:"a",role:"compare",instruction:"Evaluate option A",dependsOn:[]},{id:"right",recipient:"b",role:"compare",instruction:"Evaluate option B",dependsOn:[]}]};
it("only exposes the approved tool options and binds the host-owned user request, selected main and conversation",()=>{
  const current=()=>true,offer=taskPlannerOffer(scope,current),proposal=taskPlannerProposal(decision,scope,current);
  expect(offer.recipients.map(r=>r.id)).toEqual(["a","b"]);
  expect(JSON.stringify(offer)).not.toContain(scope.directMessage);
  expect(proposal).toMatchObject({request:scope.directMessage,conversationId:scope.conversationId,plan:{main:{destination:scope.main.destination},workers:[{destination:scope.recipients[0]!.destination},{destination:scope.recipients[1]!.destination}]}});
  expect(proposal.plan.workers.every(w=>w.inputs.length===1&&w.inputs[0]!.kind==="direct_request"&&w.inputs[0]!.id===proposal.submissionId&&!w.fallback.length)).toBe(true);
  expect(taskPlannerProposal({...decision,title:"Other"},scope,current).submissionId).toBe(proposal.submissionId);
  expect(taskPlannerProposal(decision,{...scope,turnId:"another"},current).submissionId).not.toBe(proposal.submissionId);
});
it("rejects any model-added authority, raw request, start grant, extra input, recipient, limit or invalid graph",()=>{
  const current=()=>true;
  for(const bad of [{...decision,request:"private"}, {...decision,approval:true},{...decision,payloadDigests:["fake"]},{...decision,tool:"start_task"},{...decision,maxConcurrent:3},{...decision,due:"at five"},{...decision,due:"2027-02-30"},
    {...decision,workers:[{...decision.workers[0],deadlineMs:1}]},
    {...decision,workers:[{...decision.workers[0],recipient:"unknown"}]},
    {...decision,workers:[{...decision.workers[0],thinking:"max"}]},
    {...decision,workers:[{...decision.workers[0],inputs:[{kind:"record",id:"other"}]}]},
    {...decision,workers:[{...decision.workers[0],budget:{maxTokens:1,maxCostMicros:1}}]},
    {...decision,workers:[{...decision.workers[0],dependsOn:["unknown"]}]},
    {...decision,workers:decision.workers.map(w=>({...w,recipient:"a"}))}])expect(()=>taskPlannerProposal(bad,scope,current)).toThrow();
});
it("does not offer or admit planning from stale/disabled/local-only scope",()=>{
  for(const [s,current] of [[scope,()=>false],[{...scope,allowCreate:false},()=>true],[{...scope,localOnly:true},()=>true]] as const){
    expect(()=>taskPlannerOffer(s,current)).toThrow();
    expect(()=>taskPlannerProposal(decision,s,current)).toThrow();
  }
});
it("named aliases do not multiply a provider's allowed worker capacity and Fast cannot be offered",()=>{
  const named={...scope,maxWorkers:4,maxConcurrent:4,recipients:[
    {id:"default",destination:{model:"claude",place:{at:"provider" as const,name:"Claude"}},maxWorkers:2},
    {id:"sonnet",destination:{model:"claude/sonnet",place:{at:"provider" as const,name:"Claude"}},maxWorkers:2},
    {id:"opus",destination:{model:"claude/opus",place:{at:"provider" as const,name:"Claude"}},maxWorkers:2},
    {id:"codex",destination:{model:"codex/fixture",place:{at:"provider" as const,name:"Codex"}},maxWorkers:2},
  ]};
  const worker=(id:string,recipient:string)=>({id,recipient,role:"test",instruction:"Synthetic instruction",dependsOn:[]});
  const valid=taskPlannerProposal({...decision,workers:[worker("a","sonnet"),worker("b","codex")]},named,()=>true);
  expect(valid.plan.workers.map(w=>w.destination.model)).toEqual(["claude/sonnet","codex/fixture"]);
  expect(()=>taskPlannerProposal({...decision,workers:[worker("a","default"),worker("b","sonnet"),worker("c","opus")]},named,()=>true)).toThrow("provider");
  expect(()=>taskPlannerOffer({...named,recipients:[...named.recipients,{id:"fast",destination:{model:"codex/fixture/fast",place:{at:"provider",name:"Codex"}},maxWorkers:1}]},()=>true)).toThrow("recipient");
});

it("takes a named time along, and sets how many work at once and how long they have by itself",()=>{
  const current=()=>true,proposal=taskPlannerProposal({...decision,due:"2027-01-05T17:00:00.000Z"},scope,current);
  expect(proposal.dueAt).toBe("2027-01-05T17:00:00.000Z");
  expect(taskPlannerProposal({...decision,due:"2027-01-05"},scope,current).dueAt).toBe("2027-01-05");
  expect(taskPlannerProposal(decision,scope,current)).not.toHaveProperty("dueAt");
  expect([proposal.plan.maxConcurrent,proposal.plan.workers.map(({deadlineMs})=>deadlineMs)]).toEqual([2,[1_800_000,1_800_000]]);
});

it("gives a plan of several workers the last step of the host, and one worker none",()=>{
  const answer={deadlineMs:60_000},wide={...scope,answer},current=()=>true;
  expect(taskPlannerProposal(decision,wide,current).plan.answer).toEqual(answer);
  expect(taskPlannerProposal({...decision,workers:[decision.workers[0]]},wide,current).plan.answer).toBeUndefined();
  // The model can neither ask for it nor change it.
  expect(()=>taskPlannerProposal({...decision,answer:{deadlineMs:1}},wide,current)).toThrow();
  expect(taskPlannerProposal(decision,scope,current).plan).not.toHaveProperty("answer");
});
