/** Live work that the Dashboard and the shell show while agents, jobs and chats are under way. */

export type LiveStatus = "running" | "waiting" | "done" | "failed" | "held" | "cancelled" | "uncertain";

export type LiveKind = "chat" | "queue" | "tool" | "job" | "inbox" | "import" | "recording" | "channel" | "task" | "task_worker";

/** Why something waits, as it is known at this moment. */
export type LiveWait =
  /** For work that it needs, or that is at the same place. */
  | { why: "after"; names: string[] }
  /** For a place: so many may be at work at one time. */
  | { why: "room"; most: number }
  /** For an agent elsewhere to come for it. */
  | { why: "agent"; name: string; /** When it was last here. */ seenAt?: string }
  /** For a job that runs now. */
  | { why: "job"; job: { id: string; type: string; name: string } }
  | { why: "no_room" | "safe_mode" | "incognito" };

export interface LiveWork {
  id: string;
  kind: LiveKind;
  /** The model, the agent or Solum itself. */
  agent: string;
  model?: string;
  task: string;
  /** Of an incognito chat. Then `task` is empty. */
  incognito?: true;
  status: LiveStatus;
  waits?: LiveWait;
  /** Only some of the workers of a Task have given a result. */
  partial?: true;
  projectId?: string;
  projectTitle?: string;
  projectMatch?: "link" | "name";
  /** Durable Task projection identity and actual phase. No worker instructions, inputs or output text. */
  taskRunId?: string;
  taskRecordId?: string;
  /** A worker crossed the dispatch boundary, not proof a provider accepted it. */
  actuallyStarted?: boolean;
  /** Exact local detail identifiers, not execution authority. */
  inboxTaskId?: string;
  jobId?: string;
  jobRunId?: string;
  stoppable?: boolean;
  workerId?: string;
  taskPhase?: "awaiting_approval" | "queued" | "reserved" | "sending" | "succeeded" | "failed" | "held" | "cancelled" | "uncertain";
  overBudget?: boolean;
  startedAt: string;
  finishedAt?: string;
}

export interface LiveProject {
  id: string;
  title: string;
}

export interface LiveGroup {
  projectId?: string;
  title: string;
  items: LiveWork[];
}

export interface LiveActivity {
  running: number;
  waiting: number;
  /** Held or uncertain Task work needing review; never counted as active running. */
  attention?: number;
  items: LiveWork[];
  groups: LiveGroup[];
  /** Only projects with a positively linked running background worker. */
  projects: LiveProject[];
  recent: LiveWork[];
  /** Solum keeps this Mac from falling asleep by itself now. */
  awake?: true;
}

export const emptyLiveActivity = (): LiveActivity => ({
  running: 0, waiting: 0, items: [], groups: [], projects: [], recent: [],
});

const CLIP = 160;
export const clipTask = (text: string) => {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > CLIP ? line.slice(0, CLIP - 1) + "…" : line;
};

/** Longest project title that the task names, so "Website refresh copy" does not steal "Website". */
export function projectOf(task: string, projects: readonly LiveProject[]): LiveProject | undefined {
  const hay = task.toLowerCase();
  return [...projects].sort((a, b) => b.title.length - a.title.length).find((project) => project.title && hay.includes(project.title.toLowerCase()));
}

export function withProject(item: LiveWork, projects: readonly LiveProject[]): LiveWork {
  if (item.projectId || item.taskRunId) return item;
  const project = projectOf(item.task, projects);
  return project ? { ...item, projectId: project.id, projectTitle: project.title, projectMatch: "name" } : item;
}

export function groupLiveWork(items: readonly LiveWork[], projects: readonly LiveProject[]): LiveGroup[] {
  const groups = new Map<string, LiveGroup>();
  for (const project of projects) groups.set(project.id, { projectId: project.id, title: project.title, items: [] });
  const other: LiveWork[] = [];
  for (const item of items) {
    const placed = withProject(item, projects);
    if (placed.projectId && groups.has(placed.projectId)) groups.get(placed.projectId)!.items.push(placed);
    else other.push(placed);
  }
  const filled = [...groups.values()].filter((group) => group.items.length);
  if (other.length) filled.push({ title: "", items: other });
  return filled;
}

export function assembleLiveActivity(live: readonly LiveWork[], recent: readonly LiveWork[], projects: readonly LiveProject[]): LiveActivity {
  // Foreground conversations, their tool calls and queued messages belong to Home, not delegated work.
  // An incognito chat is shown as "Incognito" with its model while it is answered; its words are not there.
  const items = live.filter(item=>item.incognito===true||!["chat","tool","queue"].includes(item.kind)).map((item) => withProject(item, projects));
  const background=(item:LiveWork)=>item.kind==="task_worker"||item.kind==="job"||item.kind==="inbox";
  const done = recent.filter(item=>background(item)&&(item.kind!=="task_worker"||item.actuallyStarted===true)).map((item) => withProject(item, projects)).sort((a,b)=>(b.finishedAt??"").localeCompare(a.finishedAt??"")).slice(0,12);
  const runningProjects=new Set(items.filter(item=>background(item)&&item.status==="running"&&item.projectMatch==="link").map(item=>item.projectId));
  return {
    running: items.filter((item) => item.status === "running").length,
    waiting: items.filter((item) => item.status === "waiting").length,
    ...(items.some(item=>item.status==="uncertain"||item.status==="held")&&{attention:items.filter(item=>item.status==="uncertain"||item.status==="held").length}),
    items,
    groups: groupLiveWork(items, projects),
    projects: projects.filter(project=>runningProjects.has(project.id)),
    recent: done,
  };
}

const RECENT = 12, RECENT_MS = 10 * 60_000;

/** Work that is under way in this process, plus the last finishes so done and failed stay visible for a moment. */
export class LiveBoard {
  private readonly live = new Map<string, LiveWork>();
  private readonly finished: LiveWork[] = [];
  private seq = 0;

  begin(input: Omit<LiveWork, "id" | "startedAt"> & { id?: string; startedAt?: string }): string {
    const id = input.id ?? `live-${++this.seq}`;
    this.live.set(id, {
      id, kind: input.kind, agent: input.agent, task: clipTask(input.task), status: input.status,
      startedAt: input.startedAt ?? new Date().toISOString(),
      ...(input.model && { model: input.model }),
      ...(input.incognito && { incognito: true as const }),
      ...(input.projectId && { projectId: input.projectId }),
      ...(input.projectTitle && { projectTitle: input.projectTitle }),
    });
    return id;
  }

  update(id: string, patch: Partial<Pick<LiveWork, "agent" | "model" | "task" | "status">>): void {
    const item = this.live.get(id);
    if (!item) return;
    this.live.set(id, { ...item, ...patch, ...(patch.task !== undefined && { task: clipTask(patch.task) }) });
  }

  end(id: string, status: Extract<LiveStatus, "done" | "failed" | "waiting">, now = new Date()): void {
    const item = this.live.get(id);
    if (!item) return;
    this.live.delete(id);
    if (status === "waiting") return;
    this.finished.unshift({ ...item, status, finishedAt: now.toISOString() });
    if (this.finished.length > RECENT) this.finished.length = RECENT;
  }

  /** Without a trace among what has just finished. */
  drop(id: string): void {
    this.live.delete(id);
  }

  current(): LiveWork[] {
    return [...this.live.values()];
  }

  /** Only the last few minutes stay, so work that finished long ago does not read as just finished. */
  recent(now = Date.now()): LiveWork[] {
    return this.finished.filter(({ finishedAt }) => finishedAt !== undefined && now - Date.parse(finishedAt) <= RECENT_MS);
  }
}
