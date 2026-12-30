import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { runnable } from "../../../../scripts/testing/stand-in.mjs";
import { OneDb } from "../db/oneDb.js";
import { workspaceKey } from "../db/workspaceKey.js";
import { TaskAdmissions, type TaskAdmission } from "./taskAdmission.js";
import { askTaskAnswer, taskAnswerPayload } from "./taskAnswer.js";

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
  const route = { destination: { model: "claude", place: { at: "provider" as const, name: "Claude" } }, fallback: [], inputs: [ref], budget: { maxTokens: 100, maxCostMicros: 100 } }, budget = { maxTokens: 300, maxCostMicros: 300 };
  const workers = ["a", "b"].map((id) => ({ id, role: id, instruction: "Part", dependsOn: [], deadlineMs: 1000, ...route }));
  run = new TaskAdmissions(db).admit({ submissionId: "s", title: "Compare", request: "Compare", plan: { main: route, workers, maxConcurrent: 1, budget, localOnly: false, answer: { deadlineMs: 1500 } } },
    { provenance: "user_direct", workspace: workspaceKey(db), policyRevision: "p", localOnly: false, recipients: [{ destination: route.destination, inputs: [ref] }], maxWorkers: 4, maxConcurrent: 4, budget });
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); db.close(); rmSync(root, { recursive: true, force: true, maxRetries: 10 }); });

it("gives the last step its deadline in working time: a sleep does not use it up, and a model that takes too long is stopped", async () => {
  const ask = () => askTaskAnswer(db, taskAnswerPayload(db, run)!, run.plan!, [], { signal: new AbortController().signal, admit() {} });
  const answer = ask(), up = os.uptime;
  await vi.waitFor(() => expect(existsSync(join(root, "asked"))).toBe(true), { timeout: 5_000 });
  vi.spyOn(os, "uptime").mockImplementation(() => up() + 3_600);
  writeFileSync(join(root, "go"), "");
  expect((await answer).reply).toBe("Together");
  rmSync(join(root, "go"));
  await expect(ask()).rejects.toThrow("Claude was stopped.");
});
