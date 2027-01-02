import { createHash } from "node:crypto";
import { accountPlace, atAccount, homePolicy, privateMode, providerOfChoice, taskWorkerProvider, told, type Destination, type OwnJob, type OwnJobReach } from "@solum/core";
import type { SolumContext } from "./app.js";
import { MAIN, SUPPORTED, WORKER } from "./homeTaskPlanner.js";

/** Only one that the user has named, as it would answer now. A choice by Solum is no worker. */
function workerOf(modelId: string): Destination | undefined {
  const company = SUPPORTED[providerOfChoice(modelId)];
  if (!company) return undefined;
  const model = atAccount(modelId), to: Destination = { model, place: { at: "provider", name: accountPlace(model, company) } };
  return taskWorkerProvider(to) ? to : undefined;
}

/** What the user's own jobs can reach outside of the scheduler: the chats that are connected, and the Tasks of the app. */
export function ownJobReach(ctx: Pick<SolumContext, "db" | "channels" | "taskLifecycle">): OwnJobReach {
  const checkTask = (modelId: string) => {
    if (!ctx.taskLifecycle) throw told(TypeError, "Tasks can be put down only in the Solum app.");
    if (homePolicy(ctx.db).localOnly || privateMode(ctx.db).localOnly) throw told(TypeError, "Your privacy settings keep everything on this computer, so no Task can be put down.");
    if (!workerOf(modelId)) throw told(TypeError, "A Task needs Claude or Codex by name. Choose one of them for this job.");
  };
  return {
    chats: () => ctx.channels.jobChats(),
    send: (chat, text, about, signal) => ctx.channels.post(chat, text, about, signal),
    checkTask,
    putTask({ id, prompt, modelId, name }: OwnJob, runId, title) {
      checkTask(modelId);
      const tasks = ctx.taskLifecycle!, of = `job:${id}:`, submissionId = of + runId;
      if (tasks.waits(of)) return undefined;
      const ref = { kind: "direct_request" as const, id: submissionId, digest: createHash("sha256").update(prompt).digest("hex") }, destination = workerOf(modelId)!;
      // The prompt is the user's own, and they said yes to it. No model has written anything of this plan.
      return tasks.admit({ submissionId, title, request: prompt, plan: {
        main: { destination, fallback: [], inputs: [ref], budget: { ...MAIN } }, maxConcurrent: 1, localOnly: false,
        workers: [{ id: "job", role: name, instruction: "Do what the request says.", dependsOn: [], deadlineMs: 900_000, destination, fallback: [], inputs: [ref], budget: { ...WORKER } }],
        budget: { maxTokens: MAIN.maxTokens + WORKER.maxTokens, maxCostMicros: MAIN.maxCostMicros + WORKER.maxCostMicros },
      } });
    },
  };
}
