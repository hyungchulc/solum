import { mkdtemp, readFile, rm, writeFile, readdir, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { prepareAnswerDiagnostic } from "./answerDiagnostic.js";
import { runAnswerAdapter } from "./answerAdapter.js";

const posix = process.platform !== "win32";
const date = "2026/03/19 (Thu) 09:00";
const fixture = [{
  question_id: "private_question", question_type: "single-session-user", question: "What color is the ceramic kiln?",
  question_date: date, answer: "violet", haystack_dates: [date], haystack_session_ids: ["answer_private_session"],
  haystack_sessions: [[{role: "user", content: "The ceramic kiln is violet.", has_answer: true}]], answer_session_ids: ["answer_private_session"],
}];

async function within(fn: (root: string) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), "solum-adapter-test-"));
  try { await fn(root); } finally { await rm(root, {recursive:true, force:true}); }
}
async function setup(root: string, behavior = "") {
  const plan = await prepareAnswerDiagnostic(fixture, {limit: 1, maxContextChars: 2000, mode: "keyword"});
  const datasetSha256 = "a".repeat(64), bundle = {...plan.bundle, datasetSha256};
  const file = join(root, "requests.json"), adapter = join(root, "fixture-adapter"), calls = join(root, "synthetic-calls");
  await writeFile(file, JSON.stringify(bundle));
  // This trusted synthetic adapter checks the real child input/environment and uses only a local log for tests.
  const executable = [
    "#!" + process.execPath,
    'const fs = require("node:fs");',
    'const p = JSON.parse(fs.readFileSync(0, "utf8"));',
    'if (Object.keys(p).sort().join() !== "context,instructions,question,questionDate" || typeof p.question !== "string") process.exit(3);',
    'if (process.env.PATH !== "" || process.env.SOLUM_TEST_PARENT_ONLY || process.cwd() !== fs.realpathSync(process.env.HOME)) process.exit(4);',
    'if (/private_question|answer_private_session|has_answer|datasetSha256|modelInput/.test(JSON.stringify(p))) process.exit(5);',
    'fs.writeFileSync("one-use", "fresh", {flag:"wx"});',
    'fs.appendFileSync(' + JSON.stringify(calls) + ', JSON.stringify({cwd:process.cwd(),input:p})+"\\n");',
    behavior,
    'const found = p.context.some(c => c.text.includes("violet"));',
    'console.log(JSON.stringify({answer:found?"violet":"",abstained:!found,citations:found?p.context.map(c=>c.source):[]}));',
  ].join("\n");
  await writeFile(adapter, executable, {mode:0o700});
  const options = {adapter, model: "synthetic fixture, temperature 0", timeoutMs: 5000};
  const checkpoint = join(root, "checkpoint");
  const log = async () => (await readFile(calls, "utf8")).trim().split("\n").map(line => JSON.parse(line));
  return {plan, datasetSha256, bundle, file, adapter, options, checkpoint, log};
}

it.skipIf(!posix)("passes only modelInput to a fresh local executable process and attaches IDs for the grader; a completed checkpoint is reused", () => within(async root => {
  const f = await setup(root);
  const previous = process.env.SOLUM_TEST_PARENT_ONLY;
  process.env.SOLUM_TEST_PARENT_ONLY = "synthetic-not-inherited";
  try {
    const result = await runAnswerAdapter(f.file, f.checkpoint, f.options);
    expect(result).toMatchObject({schemaVersion:1, datasetSha256:f.datasetSha256, model:f.options.model});
    expect(result.responses).toHaveLength(3);
    const called = await f.log();
    expect(called).toHaveLength(3);
    expect(new Set(called.map(x => x.cwd)).size).toBe(3);
    expect(called.map(x => x.input)).toEqual(f.bundle.requests.map(r => r.modelInput));
    expect(result.responses.map(r=>r.id)).toEqual(f.bundle.requests.map(r=>r.id));
    expect(f.plan.grade(result).conditions.oracle.answerableCorrect).toBe(1);
    expect(f.plan.grade(result).conditions.none.answerableCorrect).toBe(0);
    expect(await runAnswerAdapter(f.file, f.checkpoint, f.options)).toEqual(result);
    expect(await f.log()).toHaveLength(3);
    const names = await readdir(f.checkpoint);
    expect(names).toHaveLength(7);
    expect(names).not.toContain("run.lock");
    await expect(runAnswerAdapter(f.file, f.checkpoint, {...f.options, model:"different settings"})).rejects.toThrow(/manifest/);
    const originalAdapter = await readFile(f.adapter);
    await writeFile(f.adapter, Buffer.concat([originalAdapter, Buffer.from("\n")]));
    await expect(runAnswerAdapter(f.file, f.checkpoint, f.options)).rejects.toThrow(/manifest/);
    await writeFile(f.adapter, originalAdapter);
    await writeFile(f.file, JSON.stringify(f.bundle)+"\n");
    await expect(runAnswerAdapter(f.file, f.checkpoint, f.options)).rejects.toThrow(/manifest/);
    expect(await f.log()).toHaveLength(3);
  } finally { if (previous === undefined) delete process.env.SOLUM_TEST_PARENT_ONLY; else process.env.SOLUM_TEST_PARENT_ONLY = previous; }
}));

it.skipIf(!posix)("never automatically replays an uncertain attempt, including an adapter failure after output", () => within(async root => {
  const f = await setup(root, 'console.log(JSON.stringify({answer:"violet",abstained:false,citations:[]}));process.exit(9);');
  await expect(runAnswerAdapter(f.file, f.checkpoint, f.options)).rejects.toThrow(/did not exit successfully/);
  expect(await f.log()).toHaveLength(1);
  expect((await readdir(f.checkpoint)).some(name=>name.endsWith(".pending"))).toBe(true);
  await expect(runAnswerAdapter(f.file, f.checkpoint, f.options)).rejects.toThrow(/uncertain/);
  expect(await f.log()).toHaveLength(1);
}));

it.skipIf(!posix)("rejects adapter output with runner IDs or other metadata, leaving the failed attempt unreplayed", () => within(async root => {
  const f = await setup(root, 'console.log(JSON.stringify({id:"forbidden",answer:"violet",abstained:false,citations:[]}));process.exit(0);');
  await expect(runAnswerAdapter(f.file, f.checkpoint, f.options)).rejects.toThrow(/exactly answer/);
  await expect(runAnswerAdapter(f.file, f.checkpoint, f.options)).rejects.toThrow(/uncertain/);
  expect(await f.log()).toHaveLength(1);
}));

it.skipIf(!posix)("refuses malformed bundles and mismatched checkpoint response IDs before another invocation", () => within(async root => {
  const f = await setup(root);
  const bad = structuredClone(f.bundle);
  bad.requests[1]!.id = "../private";
  await writeFile(f.file, JSON.stringify(bad));
  await expect(runAnswerAdapter(f.file, f.checkpoint, f.options)).rejects.toThrow(/Invalid answer-diagnostic bundle/);
  await writeFile(f.file, JSON.stringify(f.bundle));
  await runAnswerAdapter(f.file, f.checkpoint, f.options);
  const [a,b] = f.bundle.requests;
  const aPath = join(f.checkpoint, a!.id + ".answer.json"), bPath = join(f.checkpoint, b!.id + ".answer.json");
  await writeFile(aPath, await readFile(bPath));
  await expect(runAnswerAdapter(f.file, f.checkpoint, f.options)).rejects.toThrow(/does not match/);
  expect(await f.log()).toHaveLength(3);
}));

it.skipIf(!posix)("timeout and a pre-existing lock do not trigger retries", () => within(async root => {
  const f = await setup(root, 'setTimeout(()=>{},10000);');
  await expect(runAnswerAdapter(f.file, f.checkpoint, {...f.options, timeoutMs:500})).rejects.toThrow(/timed out/);
  expect(await f.log()).toHaveLength(1);
  await writeFile(join(f.checkpoint,"run.lock"),"interrupted owner");
  await expect(runAnswerAdapter(f.file, f.checkpoint, {...f.options, timeoutMs:500})).rejects.toThrow(/locked by an active or interrupted run/);
  await expect(runAnswerAdapter(f.file, f.checkpoint, {...f.options, timeoutMs:500})).rejects.toThrow(/locked by an active or interrupted run/);
  expect(await f.log()).toHaveLength(1);
}));

it.skipIf(!posix)("a partial checkpoint skips completed IDs and a concurrent second caller cannot duplicate attempts", () => within(async root => {
  const f = await setup(root);
  const results = await Promise.allSettled([
    runAnswerAdapter(f.file, f.checkpoint, f.options),
    runAnswerAdapter(f.file, f.checkpoint, f.options),
  ]);
  expect(results.filter(r => r.status === "fulfilled")).toHaveLength(1);
  expect(await f.log()).toHaveLength(3);
  // Simulate the durable state after stopping between requests, not an uncertain attempt.
  for (const {id} of f.bundle.requests.slice(1)) {
    await unlink(join(f.checkpoint,id+".pending"));
    await unlink(join(f.checkpoint,id+".answer.json"));
  }
  await runAnswerAdapter(f.file, f.checkpoint, f.options);
  expect((await f.log()).slice(3).map(row => row.input)).toEqual(f.bundle.requests.slice(1).map(r => r.modelInput));
}));
