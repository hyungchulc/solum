import {
  assembleLiveActivity, finishedWork, isChoosing, Recordings, type LiveActivity, type LiveProject, type LiveWork,
} from "@solum/core";
import type { SolumContext } from "./app.js";
import { existingHomeConversation } from "./homeConversation.js";
import { HttpError } from "./refuse.js";
import { optString, type Input } from "./validate.js";

const projectsOf = (db: SolumContext["db"]): LiveProject[] =>
  db.listRecords({ type: "project" }).map(({ id, title }) => ({ id, title }));

const modelName = (id: string) => isChoosing(id) ? "Solum" : id;

/** An answer takes minutes at most. One that seems to take longer waits for the user, and holds up nothing then. */
const LONGEST_ANSWER_MS = 10 * 60_000;
/** The models that answer the user in a chat or a messenger at this moment. */
export const chatsNow = ({ live }: Pick<SolumContext, "live">): string[] => live.current()
  .filter(({ kind, status, startedAt }) => (kind === "chat" || kind === "channel") && status === "running" && Date.now() - Date.parse(startedAt) < LONGEST_ANSWER_MS).map(({ model }) => model ?? "quota");

/** Newest first, across every page, so an older waiting task is not hidden behind finished ones. */
function inboxTasks(ctx: SolumContext, agentId: string) {
  const tasks = [];
  let before: number | undefined;
  do {
    const page = ctx.inbox.tasks(agentId, { before });
    tasks.push(...page.tasks);
    before = page.next;
  } while (before !== undefined);
  return tasks;
}

function inboxWork(ctx: SolumContext): { live: LiveWork[]; recent: LiveWork[] } {
  const live: LiveWork[] = [], recent: LiveWork[] = [];
  const since = Date.now() - 10 * 60_000;
  for (const agent of ctx.inbox.agents()) {
    for (const task of inboxTasks(ctx, agent.id)) {
      const item: LiveWork = {
        id: "inbox-" + task.id, kind: "inbox", agent: agent.name, task: task.text, inboxTaskId:task.id,
        status: task.state === "claimed" ? "running" : task.state === "waiting" ? "waiting" : task.state === "silent" ? "silent" : task.state === "failed" ? "failed" : task.state==="cancelled"?"cancelled":"done",
        startedAt: task.createdAt, ...(task.state === "waiting" && { waits: { why: "agent" as const, name: agent.name, ...(agent.lastSeenAt && { seenAt: agent.lastSeenAt }) } }), ...(task.finishedAt && { finishedAt: task.finishedAt }),
      };
      if (["waiting", "claimed", "silent"].includes(task.state)) live.push(item);
      else if ((task.state === "done" || task.state === "failed" || task.state==="cancelled") && task.claims>0 && task.finishedAt && Date.parse(task.finishedAt) >= since) recent.push(item);
    }
  }
  return { live, recent };
}

function queueWork(ctx: SolumContext): LiveWork[] {
  // A held message waits for the user, not for a model, so it is not work that is under way.
  return ctx.chatQueue.open().filter((item) => item.state !== "held").map((item) => ({
    id: "queue-" + item.id, kind: "queue" as const, agent: modelName(item.modelId ?? item.chosen), model: item.modelId ?? item.chosen,
    task: item.message, status: item.state === "sending" ? "running" as const : "waiting" as const, startedAt: item.createdAt,
  })).concat((existingHomeConversation(ctx)?.store.next.offline() ?? []).map((item) => ({
    id: "queue-" + item.id, kind: "queue" as const, agent: modelName(item.chosen), model: item.chosen, task: item.message, status: "waiting" as const, startedAt: item.createdAt,
  })));
}

function jobWork(ctx: SolumContext): LiveWork[] {
  const waiting = (ctx.scheduler.waitingJobs?.() ?? []).map(({ id, name, since, waits }) => ({ id: "job-due-" + id, kind: "job" as const, jobId: id, agent: "Solum", task: name, status: "waiting" as const, waits, startedAt: since }));
  return [...ctx.scheduler.runningJobs().filter(job=>job.owned===true).map((job) => ({
    id: "job-" + (job.runId??job.id), kind: "job" as const, jobId:job.id,...(job.runId&&{jobRunId:job.runId}),stoppable:job.stoppable===true, agent: "Solum", ...(job.model && { model: job.model }),
    task: job.step ? `${job.name}: ${job.step}` : job.name,
    status: "running" as const, startedAt: job.startedAt,
  })), ...waiting];
}

/** Everything that is running or waiting now, grouped by the projects it names. */
export function liveActivity(ctx: SolumContext): LiveActivity {
  const projects = projectsOf(ctx.db);
  const inbox = inboxWork(ctx);
  const tasks=ctx.taskLifecycle?.activity(projects)??{live:[],recent:[]};
  const recording = new Recordings(ctx.db).state();
  const importing = ctx.repriseImport.current();
  const live: LiveWork[] = [
    ...ctx.live.current(),
    ...queueWork(ctx),
    ...jobWork(ctx),
    ...inbox.live,
    ...tasks.live,
    // A recording whose lease stopped delivering is left behind, not active work.
    ...(recording?.alive ? [{ id: "recording-" + recording.recordId, kind: "recording" as const, agent: "Solum", task: recording.title, status: "running" as const, startedAt: recording.startedAt }] : []),
    ...(importing?.running ? [{ id: "import-" + importing.id, kind: "import" as const, agent: "Solum", task: "Import from Reprise", status: "running" as const, startedAt: new Date().toISOString() }] : []),
  ];
  const jobs=(ctx.scheduler.activityRuns?.()??[]).map(run=>({
    id:"job-"+run.id,kind:"job" as const,jobId:run.jobId,jobRunId:run.id,agent:"Solum",task:run.jobName,
    status:run.status==="ok"?"done" as const:run.status==="error"?"failed" as const:"cancelled" as const,startedAt:run.startedAt,finishedAt:run.finishedAt,
  }));
  return { ...assembleLiveActivity(live, [...jobs, ...inbox.recent,...tasks.recent], projects), ...(ctx.keepAwake?.on && ctx.taskLifecycle?.works() && { awake: true as const }) };
}

/** What is over, also from before Solum was started. One page. */
export function finishedActivity(ctx: SolumContext, query: Input) {
  const before = optString(query, "before");
  if (Object.keys(query).some((key) => key !== "before") || before !== undefined && (Number.isNaN(Date.parse(before)) || new Date(before).toISOString() !== before)) throw new HttpError(400, "before is a time as a page gave it.");
  return finishedWork(ctx.db, { ...(before && { before }) });
}
