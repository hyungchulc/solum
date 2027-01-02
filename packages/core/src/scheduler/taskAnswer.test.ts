import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { runnable } from "../../../../scripts/testing/stand-in.mjs";
import { OneDb } from "../db/oneDb.js";
import { workspaceKey } from "../db/workspaceKey.js";
import { TaskAdmissions, type TaskAdmission } from "./taskAdmission.js";
import { askTaskAnswer, taskAnswerPayload, taskJoiners } from "./taskAnswer.js";
import { updateSettings } from "../settings/settings.js";
import { PERSONAL_TOUCHES_RULE } from "../models/personalTouches.js";

let root: string, db: OneDb, run: TaskAdmission;
beforeEach(() => {
  root = mkdtempSync(join(os.tmpdir(), "solum-task-answer-"));
  const bin = join(root, "bin");
  mkdirSync(bin);
  // Answers once the file `go` is there.
  writeFileSync(join(bin, "claude"), `#!${process.execPath}
if (process.argv.includes("--help")) { console.log("--model <model>"); process.exit(0); }
const fs = require("node:fs"); fs.readFileSync(0); fs.writeFileSync(${JSON.stringify(join(root, "asked"))}, "");
setInterval(() => { if (fs.existsSync(${JSON.stringify(join(root, "go"))})) { console.log(JSON.stringify({ type: "result", is_error: false, result: "Together", usage: { input_tokens: 1, output_tokens: 1 } })); process.exit(0); } }, 20);`);
  runnable(join(bin, "claude"));
  vi.stubEnv("PATH", bin);
  db = new OneDb({ workspaceDir: join(root, "workspace") });
  const ref = { kind: "direct_request" as const, id: "s", digest: createHash("sha256").update("Compare").digest("hex") };
  const route = { destination: { model: "claude", place: { at: "provider" as const, name: "Claude" } }, fallback: [], inputs: [ref] };
  const workers = ["a", "b"].map((id) => ({ id, role: id, instruction: "Part", dependsOn: [], deadlineMs: 1000, ...route }));
  run = new TaskAdmissions(db).admit({ submissionId: "s", title: "Compare", request: "Compare", plan: { main: route, workers, maxConcurrent: 1, localOnly: false, answer: { deadlineMs: 1500 } } },
    { provenance: "user_direct", workspace: workspaceKey(db), policyRevision: "p", localOnly: false, recipients: [{ destination: route.destination, inputs: [ref] }], maxWorkers: 4, maxConcurrent: 4 });
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); db.close(); rmSync(root, { recursive: true, force: true, maxRetries: 10 }); });

it("gives the last step its deadline in working time: a sleep does not use it up, and a model that takes too long is stopped", async () => {
  const ask = () => askTaskAnswer(db, run, run.plan!.main, [], { signal: new AbortController().signal, admit() {} });
  const answer = ask(), up = os.uptime;
  await vi.waitFor(() => expect(existsSync(join(root, "asked"))).toBe(true), { timeout: 5_000 });
  vi.spyOn(os, "uptime").mockImplementation(() => up() + 3_600);
  writeFileSync(join(root, "go"), "");
  expect((await answer).reply).toBe("Together");
  rmSync(join(root, "go"));
  await expect(ask()).rejects.toThrow("Claude was stopped.");
});

it("has the model of the chat first, and then each one that has given a result", () => {
  const to = (model: string) => ({ destination: { model, place: { at: "provider" as const, name: model } } }), route = { fallback: [], inputs: [] };
  const workers = ["claude", "codex", "grok", "codex"].map((model, index) => ({ id: String(index), role: "r", instruction: "i", dependsOn: [], deadlineMs: 1, thinking: "low" as const, ...to(model), ...route }));
  const plan = { ...run.plan!, main: { ...to("claude"), ...route, thinking: "high" as const }, workers };
  const receipts = workers.map(({ id }) => ({ workerId: id, state: id === "2" ? "failed" as const : "succeeded" as const, late: false }));
  expect(taskJoiners(plan, receipts).map(({ destination, thinking }) => [destination.model, thinking])).toEqual([["claude", "high"], ["codex", "low"]]);
  expect(taskJoiners(plan, [])).toHaveLength(1);
});

it("may end the answer of a long piece of work with a short line of its own, with the time where the user is, only while Personal touches are on (#952)", async () => {
  const bin = process.env.PATH!, got = join(root, "got.json");
  writeFileSync(join(bin, "claude"), `#!${process.execPath}
if (process.argv.includes("--help")) { console.log("--model <model>"); process.exit(0); }
const fs = require("node:fs");
fs.writeFileSync(${JSON.stringify(got)}, JSON.stringify({ prompt: fs.readFileSync(0, "utf8"), instructions: fs.readFileSync("instructions.txt", "utf8") }));
console.log(JSON.stringify({ type: "result", is_error: false, result: "Together", usage: { input_tokens: 1, output_tokens: 1 } }));`);
  runnable(join(bin, "claude"));
  const on = taskAnswerPayload(db, run)!;
  expect(on.system).toContain(PERSONAL_TOUCHES_RULE);
  // The prompt that is approved keeps its shape, with the time as a marked place that is filled in when the answer is written.
  expect(JSON.parse(on.prompt)).toMatchObject({ onUserComputer: "[the time where the user is when this answer is written]" });
  const answer = await askTaskAnswer(db, run, run.plan!.main, [], { signal: new AbortController().signal, admit() {} });
  expect(answer.reply).toBe("Together");
  const asked = JSON.parse(readFileSync(got, "utf8")) as { prompt: string; instructions: string };
  expect(asked.instructions).toContain(PERSONAL_TOUCHES_RULE);
  expect(JSON.parse(asked.prompt)).toMatchObject({ onUserComputer: expect.stringMatching(/^[A-Z][a-z]+day, \d{4}-\d{2}-\d{2}, \d{2}:\d{2} \(.+\)$/) });
  // Switched off, the last step gets neither, so nothing of the kind comes in any language.
  updateSettings(db, { general: { personalTouches: false } });
  const off = taskAnswerPayload(db, run)!;
  expect(off.system).not.toContain(PERSONAL_TOUCHES_RULE);
  expect(off.system).not.toBe(on.system);
  expect(off.digest).not.toBe(on.digest);
});
