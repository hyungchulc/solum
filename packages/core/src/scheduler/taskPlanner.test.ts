import { expect,it } from "vitest";
import { taskPlannerDecision,taskPlannerOffer,taskPlannerProposal,type TaskPlannerScope,type TaskRecipient } from "./taskPlanner.js";
const to=(model:string,name:string):TaskRecipient=>({id:model,name,destination:{model,place:{at:"provider",name}}});
const scope:TaskPlannerScope={
  source:"direct_user_turn",workspace:"fixture-workspace",conversationId:"conversation",turnId:"direct-turn",directMessage:"Compare synthetic options",allowCreate:true,localOnly:false,
  main:{destination:{model:"codex",place:{at:"provider",name:"Codex"}}},recipients:[to("claude","Claude"),to("codex","Codex")],maxWorkers:2
};
const part=(id:string,more:object={})=>({id,role:"compare",instruction:"Evaluate option "+id,dependsOn:[],...more});
const decision={tool:"plan_task",title:"Compare",workers:[part("left"),part("right")]};
const current=()=>true;
const proposal=(raw:unknown,of=scope)=>taskPlannerProposal(taskPlannerDecision(raw,of,current),of,of.recipients);
it("binds the host-owned user request, selected main and conversation, and shows nothing of them in the offer",()=>{
  const offer=taskPlannerOffer(scope,current),planned=proposal(decision);
  expect(offer.recipients).toEqual([{id:"claude",name:"Claude"},{id:"codex",name:"Codex"}]);
  expect(JSON.stringify(offer)).not.toContain(scope.directMessage);
  expect(planned).toMatchObject({request:scope.directMessage,conversationId:scope.conversationId,plan:{main:{destination:scope.main.destination},workers:[{destination:scope.recipients[0]!.destination},{destination:scope.recipients[1]!.destination}]}});
  expect(planned.plan.workers.every(w=>w.inputs.length===1&&w.inputs[0]!.kind==="direct_request"&&w.inputs[0]!.id===planned.submissionId&&!w.fallback.length)).toBe(true);
  expect(proposal({...decision,title:"Other"}).submissionId).toBe(planned.submissionId);
  expect(proposal(decision,{...scope,turnId:"another"}).submissionId).not.toBe(planned.submissionId);
});
it("rejects any model-added authority, raw request, start grant, extra input, recipient, limit or invalid graph",()=>{
  for(const bad of [{...decision,request:"private"}, {...decision,approval:true},{...decision,payloadDigests:["fake"]},{...decision,tool:"start_task"},{...decision,maxConcurrent:3},{...decision,due:"at five"},{...decision,due:"2027-02-30"},
    {...decision,answer:{deadlineMs:1}},{...decision,workers:[]},{...decision,workers:[part("a"),part("b"),part("c")]},
    ...[{deadlineMs:1},{recipient:"unknown"},{thinking:"max"},{inputs:[{kind:"record",id:"other"}]},{budget:{maxTokens:1,maxCostMicros:1}},{dependsOn:["unknown"]},{work:"max"},{web:"yes"},{role:" "},{instruction:""}].map(more=>({...decision,workers:[part("left",more)]}))])
    expect(()=>proposal(bad),JSON.stringify(bad)).toThrow();
});
it("does not offer or admit planning from stale/disabled/local-only scope",()=>{
  for(const [s,now] of [[scope,()=>false],[{...scope,allowCreate:false},current],[{...scope,localOnly:true},current]] as const){
    expect(()=>taskPlannerOffer(s,now)).toThrow();
    expect(()=>taskPlannerDecision(decision,s,now)).toThrow();
  }
});
it("keeps whom the user has named, and takes a part as one that needs the web unless it says otherwise",()=>{
  const {parts}=taskPlannerDecision({...decision,workers:[part("left",{recipient:"codex",work:"writing",web:false}),part("right")]},scope,current);
  expect(parts).toMatchObject([{named:{id:"codex"},work:"writing",web:false},{web:true}]);
  expect(parts[1]).not.toHaveProperty("named");expect(parts[1]).not.toHaveProperty("work");
});
it("offers every program that works without tools and the models of this computer, and never a paid-priority choice",()=>{
  const here:TaskRecipient={id:"ollama/small",name:"small",destination:{model:"ollama/small",place:{at:"here"}}};
  const programs=["claude/opus","codex/fixture","agy","agy/gemini-fixture","grok","cursor-agent","opencode/deepseek-v4.1-flash-free"].map(model=>to(model,model));
  expect(taskPlannerOffer({...scope,recipients:[...programs,here]},current).recipients).toHaveLength(8);
  for(const model of ["codex/fixture/fast","opencode","opencode/unknown","ollama","ollama/small","solum-local","auto","claude/gpt"])
    expect(()=>taskPlannerOffer({...scope,recipients:[to(model,model)]},current),model).toThrow("recipient");
});
it("takes a named time along, and lets all parts work at once",()=>{
  const planned=proposal({...decision,due:"2027-01-05T17:00:00.000Z"});
  expect(planned.dueAt).toBe("2027-01-05T17:00:00.000Z");
  expect(proposal({...decision,due:"2027-01-05"}).dueAt).toBe("2027-01-05");
  expect(proposal(decision)).not.toHaveProperty("dueAt");
  expect([planned.plan.maxConcurrent,planned.plan.workers.map(({deadlineMs})=>deadlineMs)]).toEqual([2,[1_800_000,1_800_000]]);
});

it("gives a plan of several workers the last step of the host, and one worker none",()=>{
  const wide={...scope,answer:{deadlineMs:60_000}};
  expect(proposal(decision,wide).plan.answer).toEqual(wide.answer);
  expect(proposal({...decision,workers:[part("left")]},wide).plan.answer).toBeUndefined();
  expect(proposal(decision).plan).not.toHaveProperty("answer");
});
