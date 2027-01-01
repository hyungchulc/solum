import { expect,it } from "vitest";
import { taskPlannerOffer,taskPlannerProposal,type TaskPlannerScope } from "./taskPlanner.js";
const budget={maxTokens:100,maxCostMicros:1000},scope:TaskPlannerScope={
  source:"direct_user_turn",workspace:"fixture-workspace",conversationId:"conversation",turnId:"direct-turn",directMessage:"Compare synthetic options",allowCreate:true,localOnly:false,
  main:{destination:{model:"codex",place:{at:"provider",name:"Codex"}},budget},
  recipients:[{id:"a",destination:{model:"claude",place:{at:"provider",name:"Claude"}},budget,maxWorkers:1},{id:"b",destination:{model:"codex",place:{at:"provider",name:"Codex"}},budget,maxWorkers:2}],
  maxWorkers:2,maxConcurrent:2,budget:{maxTokens:300,maxCostMicros:3000}
};
const decision={tool:"plan_task",title:"Compare",maxConcurrent:2,workers:[{id:"left",recipient:"a",role:"compare",instruction:"Evaluate option A",dependsOn:[],deadlineMs:5000,budget},{id:"right",recipient:"b",role:"compare",instruction:"Evaluate option B",dependsOn:[],deadlineMs:5000,budget}]};
it("only exposes the approved tool options and binds the host-owned user request, selected main and conversation",()=>{
  const current=()=>true,offer=taskPlannerOffer(scope,current),proposal=taskPlannerProposal(decision,scope,current);
  expect(offer.recipients.map(r=>r.id)).toEqual(["a","b"]);
  expect(JSON.stringify(offer)).not.toContain(scope.directMessage);
  expect(proposal).toMatchObject({request:scope.directMessage,conversationId:scope.conversationId,plan:{main:{destination:scope.main.destination},workers:[{destination:scope.recipients[0]!.destination},{destination:scope.recipients[1]!.destination}]}});
  expect(proposal.plan.workers.every(w=>w.inputs.length===1&&w.inputs[0]!.kind==="direct_request"&&w.inputs[0]!.id===proposal.submissionId&&!w.fallback.length)).toBe(true);
  expect(taskPlannerProposal({...decision,title:"Other"},scope,current).submissionId).toBe(proposal.submissionId);
  expect(taskPlannerProposal(decision,{...scope,turnId:"another"},current).submissionId).not.toBe(proposal.submissionId);
});
it("rejects any model-added authority, raw request, start grant, extra input, recipient, budget or invalid graph",()=>{
  const current=()=>true;
  for(const bad of [{...decision,request:"private"}, {...decision,approval:true},{...decision,payloadDigests:["fake"]},{...decision,tool:"start_task"},{...decision,maxConcurrent:3},
    {...decision,workers:[{...decision.workers[0],recipient:"unknown"}]},
    {...decision,workers:[{...decision.workers[0],thinking:"max"}]},
    {...decision,workers:[{...decision.workers[0],inputs:[{kind:"record",id:"other"}]}]},
    {...decision,workers:[{...decision.workers[0],budget:{maxTokens:101,maxCostMicros:1000}}]},
    {...decision,workers:[{...decision.workers[0],dependsOn:["unknown"]}]},
    {...decision,workers:decision.workers.map(w=>({...w,recipient:"a"}))}])expect(()=>taskPlannerProposal(bad,scope,current)).toThrow();
  expect(()=>taskPlannerProposal(decision,{...scope,budget:{maxTokens:299,maxCostMicros:3000}},current)).toThrow("aggregate");
});
it("does not offer or admit planning from stale/disabled/local-only scope",()=>{
  for(const [s,current] of [[scope,()=>false],[{...scope,allowCreate:false},()=>true],[{...scope,localOnly:true},()=>true]] as const){
    expect(()=>taskPlannerOffer(s,current)).toThrow();
    expect(()=>taskPlannerProposal(decision,s,current)).toThrow();
  }
});
it("named aliases do not multiply a provider's allowed worker capacity and Fast cannot be offered",()=>{
  const named={...scope,maxWorkers:4,maxConcurrent:4,budget:{maxTokens:500,maxCostMicros:5000},recipients:[
    {id:"default",destination:{model:"claude",place:{at:"provider" as const,name:"Claude"}},budget,maxWorkers:2},
    {id:"sonnet",destination:{model:"claude/sonnet",place:{at:"provider" as const,name:"Claude"}},budget,maxWorkers:2},
    {id:"opus",destination:{model:"claude/opus",place:{at:"provider" as const,name:"Claude"}},budget,maxWorkers:2},
    {id:"codex",destination:{model:"codex/fixture",place:{at:"provider" as const,name:"Codex"}},budget,maxWorkers:2},
  ]};
  const worker=(id:string,recipient:string)=>({id,recipient,role:"test",instruction:"Synthetic instruction",dependsOn:[],deadlineMs:1000,budget});
  const valid=taskPlannerProposal({...decision,maxConcurrent:2,workers:[worker("a","sonnet"),worker("b","codex")]},named,()=>true);
  expect(valid.plan.workers.map(w=>w.destination.model)).toEqual(["claude/sonnet","codex/fixture"]);
  expect(()=>taskPlannerProposal({...decision,maxConcurrent:3,workers:[worker("a","default"),worker("b","sonnet"),worker("c","opus")]},named,()=>true)).toThrow("provider");
  expect(()=>taskPlannerOffer({...named,recipients:[...named.recipients,{id:"fast",destination:{model:"codex/fixture/fast",place:{at:"provider",name:"Codex"}},budget,maxWorkers:1}]},()=>true)).toThrow("recipient");
});

it("gives a plan of several workers the last step of the host, and one worker none",()=>{
  const answer={budget:{maxTokens:900,maxCostMicros:7000},deadlineMs:60_000},wide={...scope,answer,budget:{maxTokens:1100,maxCostMicros:9000}},current=()=>true;
  const {plan}=taskPlannerProposal(decision,wide,current);
  expect(plan).toMatchObject({answer:{deadlineMs:60_000},main:{budget:answer.budget},budget:{maxTokens:1100,maxCostMicros:9000}});
  const one=taskPlannerProposal({...decision,workers:[decision.workers[0]]},wide,current).plan;
  expect(one.answer).toBeUndefined();expect(one.main.budget).toEqual(budget);
  // The model can neither ask for it nor change it, and it counts in the whole budget.
  expect(()=>taskPlannerProposal({...decision,answer:{deadlineMs:1}},wide,current)).toThrow();
  expect(()=>taskPlannerProposal(decision,{...wide,budget:{maxTokens:1099,maxCostMicros:9000}},current)).toThrow("aggregate");
  expect(taskPlannerProposal(decision,scope,current).plan).not.toHaveProperty("answer");
});
