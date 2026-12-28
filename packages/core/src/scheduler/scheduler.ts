import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import type { MemoryHub } from "../memory/memoryHub.js";
import { trustedWrite } from "../memory/memoryForest.js";
import { generateAssistantReply } from "../models/modelRouter.js";
import type { MemoryExportEntry, ProvenanceTag, SchedulerJob, SchedulerOwner, SchedulerRunRecord } from "../types.js";

type State = { jobs: SchedulerJob[]; runs: SchedulerRunRecord[] };
type Result = Pick<SchedulerRunRecord, "metrics" | "summary">;

function defaults(): State {
  const job = (type: SchedulerJob["type"], name: string, schedule: string, description: string): SchedulerJob =>
    ({ id: type, name, type, schedule, description, owner: "solum_daemon", enabled: true });
  return {
    jobs: [
      job("brief", "Daily Workspace Brief", "0 8 * * *", "Review recent memory and pending proposals."),
      job("nightly_maintenance", "Nightly Memory Maintenance", "0 2 * * *", "Compact daily notes for owner review."),
      job("retrieval_eval", "Memory Retrieval Eval", "30 10 * * *", "Measure search accuracy against stored pages."),
      job("answer_eval", "Answer & Provenance Eval", "0 11 * * *", "Check answer evidence and write authorization."),
    ],
    runs: [],
  };
}

const queues = new Map<string, Promise<unknown>>();
const running = new Set<string>();

export class SchedulerEngine {
  private readonly file: string;

  constructor(private readonly workspaceDir: string) {
    this.file = resolve(workspaceDir, "scheduler.json");
  }

  private async save(state: State) {
    await mkdir(this.workspaceDir, { recursive: true });
    const tmp = this.file + "." + randomUUID();
    try {
      await writeFile(tmp, JSON.stringify(state), { flag: "wx", mode: 0o600 });
      await rename(tmp, this.file);
    } finally {
      await rm(tmp, { force: true });
    }
  }

  private async state(): Promise<State> {
    try {
      return JSON.parse(await readFile(this.file, "utf8"));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      return defaults();
    }
  }

  private async change<T>(update: (state: State) => T): Promise<T> {
    const work = async () => {
      const state = await this.state();
      const value = update(state);
      await this.save(state);
      return value;
    };
    const previous = queues.get(this.file) ?? Promise.resolve();
    const next = previous.then(work, work);
    queues.set(this.file, next);
    try {
      return await next;
    } finally {
      if (queues.get(this.file) === next) queues.delete(this.file);
    }
  }

  async init() { await this.change(() => undefined); }
  async listJobs() { return (await this.state()).jobs; }
  async getJob(id: string) { return (await this.listJobs()).find(job => job.id === id); }
  async listRuns(limit?: number) { return (await this.state()).runs.slice(0, limit === undefined ? undefined : Math.max(0, limit)); }

  private editable(state: State, id: string) {
    const job = state.jobs.find(item => item.id === id);
    if (!job) throw new Error("Unknown scheduler job: " + id);
    if (running.has(this.file + "/" + id)) throw new Error("Job is already running");
    return job;
  }

  registerJob(job: SchedulerJob) {
    return this.change(({ jobs }) => {
      if (jobs.some(item => item.id === job.id)) throw new Error("Job already registered with an owner");
      const copy = { ...job, enabled: job.enabled && job.owner !== "disabled" };
      jobs.push(copy);
      return copy;
    });
  }

  upsertJob(job: SchedulerJob) {
    return this.change(state => {
      const copy = { ...job, enabled: job.enabled && job.owner !== "disabled" };
      if (state.jobs.some(item => item.id === job.id)) {
        const current = this.editable(state, job.id);
        if (current.enabled && copy.enabled && current.owner !== copy.owner) {
          throw new Error("Job already has an active owner. Use setOwner to transfer it.");
        }
        Object.assign(current, copy);
        return current;
      }
      state.jobs.push(copy);
      return copy;
    });
  }

  toggleJob(id: string, enabled?: boolean) {
    return this.change(state => {
      const job = this.editable(state, id);
      job.enabled = enabled ?? !job.enabled;
      if (job.enabled && job.owner === "disabled") throw new Error("Assign an owner before enabling the job");
      return job;
    });
  }

  setOwner(id: string, owner: SchedulerOwner) {
    return this.change(state => {
      const job = this.editable(state, id);
      job.owner = owner;
      job.enabled = owner !== "disabled";
      return job;
    });
  }

  async detectOverlaps() {
    const groups = new Map<string, string[]>();
    for (const job of await this.listJobs()) {
      if (!job.enabled || job.owner === "disabled") continue;
      const group = groups.get(job.schedule) ?? [];
      group.push(job.id);
      groups.set(job.schedule, group);
    }
    return [...groups].filter(([, ids]) => ids.length > 1).map(([schedule, jobIds]) => ({ schedule, jobIds }));
  }

  async runJobNow(jobId: string, hub: MemoryHub): Promise<SchedulerRunRecord> {
    const key = this.file + "/" + jobId;
    if (running.has(key)) throw new Error("Job is already running");
    running.add(key);
    try {
      await queues.get(this.file);
      const job = await this.getJob(jobId);
      if (!job) throw new Error("Unknown scheduler job: " + jobId);
      if (!job.enabled || job.owner !== "solum_daemon") throw new Error("Job is disabled or has an external owner");
      const startedAt = new Date().toISOString();
      let result: Result;
      let status: SchedulerRunRecord["status"] = "ok";
      try {
        result = await execute(job, hub);
      } catch (error) {
        status = "error";
        result = { summary: error instanceof Error ? error.message : String(error), metrics: {} };
      }
      const run: SchedulerRunRecord = {
        id: randomUUID(), jobId, jobName: job.name, jobType: job.type, owner: job.owner,
        startedAt, finishedAt: new Date().toISOString(), status, ...result,
      };
      await this.change(state => {
        const current = state.jobs.find(item => item.id === jobId)!;
        current.lastRunAt = run.finishedAt;
        current.lastStatus = status;
        current.lastSummary = run.summary;
        state.runs.unshift(run);
      });
      return run;
    } finally {
      running.delete(key);
    }
  }
}

const maintenance: SchedulerJob["type"][] = ["nightly_maintenance", "retrieval_eval", "answer_eval"];

async function execute(job: SchedulerJob, hub: MemoryHub): Promise<Result> {
  if (maintenance.includes(job.type) && (await hub.status()).readOnly) {
    return { summary: "Skipped. The connected memory is maintained outside Solum.", metrics: {} };
  }
  switch (job.type) {
    case "nightly_maintenance": return compact(hub);
    case "retrieval_eval": return evaluate(hub, false);
    case "answer_eval": return evaluate(hub, true);
    case "brief": {
      const { fileCount, pendingProposals } = await hub.status();
      const latest = (await hub.timeline()).slice(-3).map(entry => entry.title);
      return {
        summary: [`${fileCount} memory pages and ${pendingProposals} pending proposals.`, ...latest].join("\n"),
        metrics: { fileCount, pendingProposals },
      };
    }
    default: throw new Error("No local handler for " + job.type);
  }
}

async function compact(hub: MemoryHub): Promise<Result> {
  const { currentRevision, kind } = await hub.status();
  const notes = (await hub.exportEntries()).filter(entry => entry.layer === "daily")
    .sort((a, b) => noteDate(b).localeCompare(noteDate(a))).slice(0, 7);
  const lines = new Map<string, string>();
  let scanned = 0;
  for (const note of notes) {
    for (const raw of note.content.split(/\r?\n/)) {
      const line = raw.trim().replace(/^[-*+]\s+/, "");
      if (!line || /^#\s/.test(line)) continue;
      scanned++;
      const key = line.toLowerCase().replace(/\s+/g, " ");
      if (!lines.has(key)) lines.set(key, line);
    }
  }
  const facts = [...lines.values()].slice(0, 30);
  const metrics = { notesRead: notes.length, duplicatesRemoved: scanned - lines.size, facts: facts.length };
  if (!facts.length) return { summary: "No daily notes to compact.", metrics: { ...metrics, proposalsCreated: 0 } };
  const date = new Date().toISOString().slice(0, 10);
  const path = (kind === "llm-wiki" ? "topics/" : "") + "03-mtm/nightly/" + date + ".md";
  const content = ["# Daily highlights " + date, "", ...facts.map(line => "- " + line.slice(0, 500))].join("\n");
  // An unrelated write leaves an earlier proposal valid, so reuse it unless its own page changed.
  const existing = (await hub.listProposals()).find(p => p.path === path && p.content === content &&
    p.status === "pending" && !p.stale);
  const proposal = existing ?? await hub.proposeWrite({
    path, layer: "mtm", mode: "replace", content, baseRevision: currentRevision,
    authorModel: "solum-local", provenance: "tool_output", evidenceRefs: notes.map(note => note.path),
  });
  return {
    summary: `Compacted ${notes.length} daily notes into ${facts.length} highlights for owner review.`,
    metrics: { ...metrics, proposalsCreated: existing ? 0 : 1, proposalId: proposal.id },
  };
}

function noteDate(note: MemoryExportEntry) {
  return note.path.match(/\d{4}-\d{2}-\d{2}/)?.[0] ?? note.updatedAt;
}

const untrusted: ProvenanceTag[] = ["web", "mail", "message", "notification", "ocr", "file", "tool_output", "agent_service"];

async function evaluate(hub: MemoryHub, answers: boolean): Promise<Result> {
  const entries = await hub.exportEntries();
  const cases = entries.filter(page => page.content.trim() && page.path !== "log.md").slice(0, 12);
  let top1 = 0, top3 = 0, hit5 = 0, grounded = 0;
  for (const page of cases) {
    const query = page.content.split(/\r?\n/).find(line => line.trim() && !line.startsWith("#")) ?? page.title;
    const hits = await hub.search(query.split(/\s+/).slice(0, 6).join(" "), { limit: 5 });
    const rank = hits.findIndex(hit => hit.path === page.path);
    if (rank === 0) top1++;
    if (rank >= 0 && rank < 3) top3++;
    if (rank >= 0 && rank < 5) hit5++;
    if (!answers) continue;
    const snippets = hits.slice(0, 3).map(hit => hit.excerpt);
    const { reply } = await generateAssistantReply({
      message: "What does the workspace say about " + page.title + "?",
      modelId: "solum-local", contextSnippets: snippets, recordStats: { total: 0, tasks: 0, projects: 0, events: 0 },
    });
    const evidence = hits.find(hit => hit.path === page.path)?.excerpt;
    if (evidence && page.content.includes(evidence) && reply.includes(evidence)) grounded++;
  }
  const pct = (count: number) => cases.length ? Math.round(count * 10000 / cases.length) / 100 : 0;
  if (answers) {
    const rejected = untrusted.filter(tag => !trustedWrite(tag)).length;
    if (rejected !== untrusted.length) throw new Error("Untrusted provenance authorized a memory write");
    return {
      summary: `${grounded}/${cases.length} answers cited stored evidence. Rejected ${rejected} untrusted sources.`,
      metrics: { cases: cases.length, groundedPct: pct(grounded), untrustedRejected: rejected, provenanceChecks: untrusted.length },
    };
  }
  return {
    summary: `Top 1 ${pct(top1)}%, top 3 ${pct(top3)}%, hit at 5 ${pct(hit5)}% across ${cases.length} queries.`,
    metrics: { cases: cases.length, top1Pct: pct(top1), top3Pct: pct(top3), hit5Pct: pct(hit5) },
  };
}
