import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { runnable } from "../../../../scripts/testing/stand-in.mjs";
import { OneDb } from "../db/oneDb.js";
import { TaskAdmissions, type TaskAdmission } from "./taskAdmission.js";
import { askTaskAnswer, taskJoiners } from "./taskAnswer.js";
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
  const ref = { kind: "direct_request" as const, id: "s" };
  const route = { destination: { model: "claude", place: { at: "provider" as const, name: "Claude" } }, fallback: [], inputs: [ref] };
  const workers = ["a", "b"].map((id) => ({ id, role: id, instruction: "Part", dependsOn: [], deadlineMs: 1000, ...route }));
  run = new TaskAdmissions(db).admit({ submissionId: "s", title: "Compare", request: "Compare", plan: { main: route, workers, maxConcurrent: 1, localOnly: false, answer: { deadlineMs: 1500 } } });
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
  await expect(ask()).rejects.toThrow("Claude Code was stopped.");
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
  const ask = async () => {
    expect((await askTaskAnswer(db, run, run.plan!.main, [], { signal: new AbortController().signal, admit() {} })).reply).toBe("Together");
    return JSON.parse(readFileSync(got, "utf8")) as { prompt: string; instructions: string };
  };
  const on = await ask();
  expect(on.instructions).toContain(PERSONAL_TOUCHES_RULE);
  expect(JSON.parse(on.prompt)).toMatchObject({ request: "Compare", onUserComputer: expect.stringMatching(/^[A-Z][a-z]+day, \d{4}-\d{2}-\d{2}, \d{2}:\d{2} \(.+\)$/) });
  // Switched off, nothing of the kind comes in any language.
  updateSettings(db, { general: { personalTouches: false } });
  expect((await ask()).instructions).not.toContain(PERSONAL_TOUCHES_RULE);
});
