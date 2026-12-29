import {
  assembleLiveActivity, Recordings, type LiveActivity, type LiveProject, type LiveWork,
} from "@solum/core";
import type { SolumContext } from "./app.js";

const projectsOf = (db: SolumContext["db"]): LiveProject[] =>
  db.listRecords({ type: "project", status: "in_progress" }).map(({ id, title }) => ({ id, title }));

const modelName = (id: string) => id === "auto" ? "Auto" : id;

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
        id: "inbox-" + task.id, kind: "inbox", agent: agent.name, task: task.text,
        status: task.state === "claimed" ? "running" : task.state === "waiting" ? "waiting" : task.state === "failed" ? "failed" : "done",
        startedAt: task.createdAt, ...(task.finishedAt && { finishedAt: task.finishedAt }),
      };
      if (task.state === "waiting" || task.state === "claimed") live.push(item);
      else if ((task.state === "done" || task.state === "failed") && task.finishedAt && Date.parse(task.finishedAt) >= since) recent.push(item);
    }
  }
  return { live, recent };
}

function queueWork(ctx: SolumContext): LiveWork[] {
  // A held message waits for the user, not for a model, so it is not work that is under way.
  return ctx.chatQueue.open().filter((item) => item.state !== "held").map((item) => ({
    id: "queue-" + item.id, kind: "queue" as const, agent: modelName(item.modelId ?? item.chosen), model: item.modelId ?? item.chosen,
    task: item.message, status: item.state === "sending" ? "running" as const : "waiting" as const, startedAt: item.createdAt,
  }));
}

function jobWork(ctx: SolumContext): LiveWork[] {
  return ctx.scheduler.runningJobs().map((job) => ({
    id: "job-" + job.id, kind: "job" as const, agent: "Solum", ...(job.model && { model: job.model }),
    task: job.step ? `${job.name}: ${job.step}` : job.name,
    status: "running" as const, startedAt: job.startedAt,
  }));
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
  return assembleLiveActivity(live, [...ctx.live.recent(), ...inbox.recent,...tasks.recent], projects);
}
