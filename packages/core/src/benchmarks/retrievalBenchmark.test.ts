import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseBenchmark, runRetrievalBenchmark } from "./retrievalBenchmark.js";

let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "solum-bench-test-")); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));
const date = "2026/03/19 (Thu) 09:00";
const history = [
  [{ role: "user", content: "I keep my ceramic kilns in the violet workshop.", has_answer: true }],
  [{ role: "assistant", content: "The silver bike is parked east of the library." }],
  [{ role: "user", content: "I grew strawberries in the garden." }],
];
const lme = (more: object = {}) => ({
  question_id: "synthetic_1", question_type: "single-session-user", question: "Where are my ceramic kilns?",
  answer: "Gold answer must never become a memory page", question_date: date,
  haystack_dates: [date,date,date], haystack_session_ids: ["answer_s1","s2","s3"], haystack_sessions: history,
  answer_session_ids: ["answer_s1"], ...more,
});
const locomo = [{
  sample_id: "synthetic",
  conversation: {
    speaker_a: "Ana", speaker_b: "Ben",
    session_2_date_time: "10:00 am on 20 Mar, 2026",
    session_2: [{ speaker: "Ben", dia_id: "D2:1", text: "I moved the ceramic kilns to the violet workshop." }],
    session_1_date_time: "9:00 am on 19 Mar, 2026",
    session_1: [{ speaker: "Ana", dia_id: "D1:1", text: "The silver bike is near the library.", img_url: "https://example.invalid/never.png" },
      { speaker: "Ben", dia_id: "D1:2", text: "We grew strawberries." }],
  },
  qa: [
    { question: "Where are the ceramic kilns now?", answer: "gold", category: 2, evidence: ["D2:1"] },
    { question: "Where is the silver bike, and who moved the kilns?", answer: "gold", category: 1, evidence: ["D1:1","D2:1","D1:2"] },
    { question: "Which dragon ate the bike?", adversarial_answer: "unknown", category: 5, evidence: [] },
    { question: "Unannotated", answer: "unknown", category: 3 },
  ],
}];
const file = (name: string, value: unknown) => { const path = join(dir, name); writeFileSync(path, JSON.stringify(value)); return path; };
const stable = <T extends { p50SearchMs: number | null }>(metrics: T) => { const { p50SearchMs, ...rest } = metrics; return rest; };

describe("local retrieval benchmark", () => {
  it("maps LongMemEval evidence to chronological sessions, preserving date and roles but not gold labels or answers in turn text", () => {
    const [entry] = parseBenchmark([lme()], "longmemeval");
    expect(entry).toMatchObject({ id: "synthetic_1", evidence: ["answer_s1"], abstention: false,
      sessions: [{ id: "answer_s1", date, turns: [{ speaker: "user", text: history[0]![0]!.content }] },
        { id: "s2", date, turns: [{ speaker: "assistant", text: history[1]![0]!.content }] },
        { id: "s3", date, turns: [{ speaker: "user", text: history[2]![0]!.content }] }] });
    expect(JSON.stringify(entry!.sessions)).not.toMatch(/has_answer|Gold answer/);
  });
  it("maps LoCoMo evidence dialog IDs to deduplicated sessions in chronological order, and separates abstention/unannotated", () => {
    const cases = parseBenchmark(locomo, "locomo");
    expect(cases[0]!.sessions.map(x => x.id)).toEqual(["session_1", "session_2"]);
    expect(cases[0]!.sessions[0]!.turns[0]).toEqual({ speaker: "Ana", text: "The silver bike is near the library." });
    expect(cases.map(x => [x.category,x.evidence,x.abstention])).toEqual([
      ["2",["session_2"],false],["1",["session_1","session_2"],false],["5",[],true],["3",[],false],
    ]);
  });
  it("runs actual memory retrieval in fresh isolated folders, reports evidence metrics deterministically and hashes input bytes", async () => {
    const path = file("longmemeval.json", [lme(), lme({ question_id: "synthetic_2", question_type: "multi-session",
      question: "Where are my ceramic kilns and silver bike?", answer_session_ids: ["answer_s1","s2"] }),
      lme({ question_id: "synthetic_3_abs", question: "What is the dragon's favorite number?", answer_session_ids: [] }),
      lme({ question_id: "synthetic_4", question: "Unannotated", answer_session_ids: [] })]);
    const before = readFileSync(path), a = await runRetrievalBenchmark(path, "longmemeval"), b = await runRetrievalBenchmark(path, "longmemeval");
    expect(a.dataset).toMatchObject({ sha256: createHash("sha256").update(before).digest("hex"), availableQuestions:4,evaluatedQuestions:4 });
    expect(a).toMatchObject({ schemaVersion:1, retrieval:{unit:"session",embeddings:false}, metrics:{questions:4,evidenceQuestions:2,abstentionQuestions:1,unannotatedQuestions:1,hitAt1:1,hitAt3:1,hitAt5:1,recallAt5:1,allEvidenceAt5:1,mrrAt5:1} });
    expect(stable(a.metrics)).toEqual(stable(b.metrics));
    expect(Object.keys(a.byCategory)).toEqual(Object.keys(b.byCategory));
    for (const category of Object.keys(a.byCategory)) expect(stable(a.byCategory[category]!)).toEqual(stable(b.byCategory[category]!));
    expect(a.metrics.p50SearchMs).toBeGreaterThanOrEqual(0);
    expect(JSON.stringify(a)).not.toMatch(/Gold answer|violet workshop|answer_s1|ceramic kilns/);
    expect(readFileSync(path)).toEqual(before);
  });
  it("keeps repeated upstream session IDs as occurrences, but never counts the same evidence twice", async () => {
    const repeated = lme({ haystack_session_ids: ["answer_s1","answer_s1","s3"],
      haystack_sessions: [history[0],history[0],history[2]], answer_session_ids: ["answer_s1"] });
    expect(parseBenchmark([repeated],"longmemeval")[0]!.sessions).toHaveLength(3);
    const run = await runRetrievalBenchmark(file("repeated.json",[repeated]),"longmemeval");
    expect(run.metrics).toMatchObject({recallAt5:1,allEvidenceAt5:1,hitAt5:1});
  });
  it("runs LoCoMo text-only from disk, supports limit and no-evidence denominator", async () => {
    const path = file("locomo.json", locomo), run = await runRetrievalBenchmark(path,"locomo",{mode:"keyword"});
    expect(run.metrics).toMatchObject({questions:4,evidenceQuestions:2,abstentionQuestions:1,unannotatedQuestions:1,hitAt5:1,recallAt5:1,allEvidenceAt5:1});
    expect(run.byCategory["5"]).toMatchObject({questions:1,evidenceQuestions:0,hitAt1:null,p50SearchMs:null});
    expect((await runRetrievalBenchmark(path,"locomo",{limit:1})).dataset).toMatchObject({availableQuestions:4,evaluatedQuestions:1});
  });
  it("rejects invalid inputs and misleading evidence references, duplicates and invalid options", async () => {
    for (const fixture of [
      [lme({haystack_dates:[]})], [lme({answer_session_ids:["missing"]})],
      [lme(),lme()],
      [lme({haystack_sessions:[[{role:"system",content:"not a turn"}],[],[]]})],
    ]) expect(()=>parseBenchmark(fixture,"longmemeval")).toThrow();
    const invalid = JSON.parse(JSON.stringify(locomo));
    invalid[0].qa[0].evidence=["D9:9"];
    expect(()=>parseBenchmark(invalid,"locomo")).toThrow("unknown evidence dialog");
    const path = file("data.json",[lme()]);
    await expect(runRetrievalBenchmark(path,"longmemeval",{limit:0})).rejects.toThrow("Limit");
    await expect(runRetrievalBenchmark(dir,"longmemeval")).rejects.toThrow("regular");
    writeFileSync(path, "{broken synthetic text");
    await expect(runRetrievalBenchmark(path,"longmemeval")).rejects.toThrow("Invalid benchmark JSON");
  });
});
