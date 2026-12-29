import { expect, it } from "vitest";
import { prepareAnswerDiagnostic } from "./answerDiagnostic.js";

const date = "2026/03/19 (Thu) 09:00";
const session = (content: string) => [{ role:"user",content,has_answer:true }];
const row = (id:string,category:string,question:string,answer:string|string[],contents:string[],evidence:number[]) => ({
  question_id:id,question_type:category,question,answer,question_date:date,
  haystack_dates:contents.map((_,i)=>i===0?"2026/03/18 (Wed) 09:00":date),
  haystack_session_ids:contents.map((_,i)=>"answer_label_"+i),haystack_sessions:contents.map(session),
  answer_session_ids:evidence.map(i=>"answer_label_"+i),
});
const fixture = [
  row("private-direct-id","single-session-user","What color is the ceramic kiln?",["violet","purple"],["The ceramic kiln is violet.","The silver bicycle is by the library."],[0]),
  row("private-multi-id","multi-session","Where are the ceramic kiln and silver bicycle?",["workshop and library","library and workshop"],["The ceramic kiln is in the workshop.","The silver bicycle is next to the library."],[0,1]),
  row("private-temporal-id","knowledge-update","What is the current greenhouse setting as of March 19?",["23 degrees","23"],["The old greenhouse setting was 18 degrees.","New greenhouse setting is 23 degrees."],[1]),
  row("private-false_abs","temporal-reasoning","What is the dragon's favorite greenhouse setting?","GOLD_ONLY_DO_NOT_SEND",["The greenhouse setting is 23 degrees."],[]),
];
const options={limit:4,maxContextChars:4000,mode:"hybrid" as const};
it("prepares comparable, gold-blind requests from actual retrieved excerpts, evidence-only sessions and no context",async()=>{
  const plan=await prepareAnswerDiagnostic(fixture,options);
  const {requests}=plan.bundle;
  expect(requests).toHaveLength(12);
  expect(new Set(requests.map(x=>x.id)).size).toBe(12);
  expect(requests.every(r=>r.modelInput.questionDate===date)).toBe(true);
  expect(requests.every(r=>r.modelInput.instructions.includes("abstain"))).toBe(true);
  for (const r of requests) {
    expect(Object.keys(r).sort()).toEqual(["id","modelInput"]);
    expect(Object.keys(r.modelInput).sort()).toEqual(["context","instructions","question","questionDate"]);
    expect(JSON.stringify(r.modelInput)).not.toContain(r.id);
  }
  expect(JSON.stringify(plan)).not.toMatch(/private-direct-id|private-multi-id|private-temporal-id|private-false_abs|answer_label_|has_answer|GOLD_ONLY_DO_NOT_SEND|"condition"|"evidence"|"category"/);
  expect(requests.filter(r=>r.modelInput.context.length===0).length).toBeGreaterThanOrEqual(4);
  for(const r of requests) expect(JSON.stringify(r.modelInput.context).length).toBeLessThanOrEqual(options.maxContextChars);
  const next=await prepareAnswerDiagnostic(fixture,options);
  expect(next.bundle).toEqual(plan.bundle);
});

it("keeps strict answer accuracy, abstention, evidence actually supplied and cited coverage separate",async()=>{
  const plan=await prepareAnswerDiagnostic(fixture,options);
  const results=plan.bundle.requests.map(r=>{
    const text=r.modelInput.context.map(x=>x.text).join(" "), citations=r.modelInput.context.map(x=>x.source);
    if (r.modelInput.question.includes("dragon")) return {id:r.id,answer:"",abstained:true,citations:[]};
    if (r.modelInput.question.includes("color") && text.includes("violet")) return {id:r.id,answer:"  PURPLE ",abstained:false,citations};
    if (r.modelInput.question.includes("bicycle") && text.includes("workshop") && text.includes("library")) return {id:r.id,answer:"workshop and library",abstained:false,citations};
    if (r.modelInput.question.includes("current greenhouse") && text.includes("23 degrees")) return {id:r.id,answer:"23",abstained:false,citations};
    return {id:r.id,answer:"",abstained:true,citations:[]};
  });
  const report=plan.grade({model:"synthetic deterministic fixture",responses:results});
  expect(report.conditions.oracle).toMatchObject({questions:4,answerableQuestions:3,answerableCorrect:3,abstentionQuestions:1,abstentionCorrect:1,evidenceQuestions:3,allEvidenceSessionsInContext:3,allEvidenceSessionsCited:3});
  expect(report.conditions.none).toMatchObject({questions:4,answerableCorrect:0,abstentionCorrect:1,allEvidenceSessionsInContext:0,allEvidenceSessionsCited:0});
  expect(report.conditions.retrieved.questions).toBe(4);
  expect(report.byCategory["single-session-user"]?.oracle.answerableCorrect).toBe(1);
  expect(JSON.stringify(report)).not.toMatch(/GOLD_ONLY_DO_NOT_SEND|answer_label_|private-direct-id/);
  const bad=results.map((r,i)=>i===0?{...r,citations:["not-supplied"]}:r);
  expect(Object.values(plan.grade({model:"synthetic",responses:bad}).conditions).reduce((n,m)=>n+m.invalidCitationQuestions,0)).toBe(1);
  expect(()=>plan.grade({model:"synthetic",responses:results.slice(1)})).toThrow(/exactly one/);
  expect(()=>plan.grade({model:"synthetic",responses:[...results,results[0]]})).toThrow(/duplicate/);
  expect(()=>plan.grade({model:"synthetic",responses:results.map((r,i)=>i===0?{...r,id:"unknown"}:r)})).toThrow(/unknown/);
});

it("records context budget omissions without pretending partial excerpts prove all facts",async()=>{
  const large=row("private-large","single-session-user","Where is the ceramic kiln?","violet workshop",["The ceramic kiln is in the violet workshop. "+ "filler ".repeat(500)],[0]);
  const p=await prepareAnswerDiagnostic([large],{...options,limit:1,maxContextChars:128});
  const report=p.grade({model:"synthetic",responses:p.bundle.requests.map(r=>({id:r.id,answer:"violet workshop",abstained:false,citations:r.modelInput.context.map(x=>x.source)}))});
  expect(report.conditions.oracle.truncatedContextQuestions).toBe(1);
  expect(report.conditions.oracle.allFullEvidenceSessionsInContext).toBe(0);
  expect(report.conditions.none.answerableCorrect).toBe(1); // correctness is not groundedness
  expect(report.conditions.none.allEvidenceSessionsCited).toBe(0);
});
