import { mkdtempSync, rmSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { OneDb } from "../db/oneDb.js";
import { SchedulerEngine } from "../scheduler/scheduler.js";
import { recordBenchmarkRun } from "./benchmarkHistory.js";
import { runRetrievalBenchmark } from "./retrievalBenchmark.js";

let root: string;
beforeEach(() => { root = mkdtempSync(join(tmpdir(), "solum-bench-history-")); });
afterEach(() => rmSync(root, { recursive: true, force: true }));

it("records a manual isolated benchmark twice without registering a scheduled job or copying the source", async () => {
  const dir = join(root, "workspace"), db = new OneDb({ workspaceDir: dir }), engine = new SchedulerEngine(db);
  try {
    await engine.init();
    const before = await engine.listJobs(), file = join(root, "synthetic-private-filename.json");
    writeFileSync(file, JSON.stringify([{ question_id: "synthetic-id", question_type: "synthetic category private",
      question: "What is the synthetic canary?", answer: "synthetic gold answer", question_date: "2026/01/01",
      haystack_dates: ["2026/01/01"], haystack_session_ids: ["s"], haystack_sessions: [[{ role: "user", content: "The synthetic canary is blue." }]], answer_session_ids: ["s"] }]));
    const output = await runRetrievalBenchmark(file, "longmemeval");
    const start = new Date("2026-12-29T01:00:00Z"), end = new Date("2026-12-29T01:01:00Z");
    recordBenchmarkRun(dir, output, start, end);
    recordBenchmarkRun(dir, output, start, end);
    const runs = await engine.listRuns(10, "benchmark_eval");
    expect(runs).toHaveLength(2);
    expect(runs[0]).toMatchObject({jobId:"benchmark_eval",jobType:"benchmark_eval",status:"ok",metrics:{schemaVersion:1,datasetFormat:"longmemeval",datasetSha256:output.dataset.sha256,questions:1,evidenceQuestions:1,hitAt1:1,hitAt3:1,hitAt5:1}});
    expect(runs[0]!.metrics).toEqual(runs[1]!.metrics);
    expect(JSON.stringify(runs)).not.toMatch(/synthetic-private-filename|synthetic category private|synthetic gold answer|The synthetic canary/);
    expect(await engine.listJobs()).toEqual(before);
    expect(await engine.getJob("benchmark_eval")).toBeUndefined();
    expect((await engine.nextRuns()).benchmark_eval).toBeUndefined();
    expect(db.sqlite.prepare("SELECT count(*) n FROM records").get()?.n).toBe(0);
    expect(await engine.listRuns(10, "retrieval_eval")).toEqual([]);
  } finally { db.close(); }
});

it("does not create a workspace or database for a mistyped path", async () => {
  const file = join(root,"fixture.json"); writeFileSync(file,JSON.stringify([{question_id:"s_abs",question_type:"abstention",question:"Synthetic?",question_date:"2026/01/01",haystack_dates:["2026/01/01"],haystack_session_ids:["s"],haystack_sessions:[[{role:"user",content:"Synthetic"}]],answer_session_ids:[]}]));
  const output = await runRetrievalBenchmark(file,"longmemeval");
  const missing = join(root,"missing");
  expect(() => recordBenchmarkRun(missing,output,new Date(),new Date())).toThrow();
  expect(existsSync(missing)).toBe(false);
});


it("does not record against a pending restore, and omits scores with no evidence denominator", async () => {
  const dir = join(root, "workspace"), db = new OneDb({workspaceDir:dir}), engine = new SchedulerEngine(db);
  try {
    await engine.init();
    const file = join(root, "fixture.json");
    writeFileSync(file, JSON.stringify([{question_id:"s_abs",question_type:"abstention",question:"Synthetic?",question_date:"2026/01/01",haystack_dates:["2026/01/01"],haystack_session_ids:["s"],haystack_sessions:[[{role:"user",content:"Synthetic"}]],answer_session_ids:[]}]));
    const output = await runRetrievalBenchmark(file,"longmemeval");
    mkdirSync(join(dir,"restore"));
    writeFileSync(join(dir,"restore","state.json"), JSON.stringify({step:"ready",copy:"synthetic"}));
    expect(() => recordBenchmarkRun(dir,output,new Date(),new Date())).toThrow("pending Solum restore");
    expect(await engine.listRuns(10, "benchmark_eval")).toEqual([]);
    rmSync(join(dir,"restore"),{recursive:true});
    recordBenchmarkRun(dir,output,new Date(),new Date());
    const [run]=await engine.listRuns(10, "benchmark_eval");
    expect(run!.metrics).toMatchObject({questions:1,evidenceQuestions:0,abstentionQuestions:1});
    expect(run!.metrics).not.toHaveProperty("hitAt1");
    expect(run!.metrics).not.toHaveProperty("p50SearchMs");
  } finally { db.close(); }
});
