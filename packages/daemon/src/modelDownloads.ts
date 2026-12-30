import { randomUUID } from "node:crypto";
import {
  freeForModels, hasOllamaModel, MODEL_DOWNLOADS_KEY, ModelError, ollamaHere, pullOllamaModel, sameModel, textOf, told,
  type ModelDownload, type OllamaModelName, type OneDb, type PullProgress,
} from "@solum/core";

const KEPT = 20, AT_ONCE = 3;
const SAVE_MS = 5000;
/** The texts and settings that come after the model itself. Nobody has to be asked about those again. */
const SMALL = 50 * 1024 * 1024;

const changed = () => told(Error, "Stale request: this download has changed meanwhile. Look at it again.");
const rest = ({ totalBytes, doneBytes }: PullProgress) => totalBytes === null ? 0 : totalBytes - (doneBytes ?? 0);

/** Ends a download that is larger than what the user has agreed to. */
class Asks extends Error {}

/**
 * Downloads of models, which Ollama makes. They belong to solumd, so they go on when the window is closed, and every window shows the
 * same. Ollama tells a size only once it has begun, so a part of it can be there before the question. Solum lets it begin, ends it as
 * soon as the size is there, and goes on after a yes to that size, at the same address of Ollama only. What became of the last ones is in the database, so that solumd can say so after a restart. It begins none
 * by itself.
 */
export class ModelDownloads {
  private jobs: ModelDownload[] = [];
  private readonly running = new Map<string, { stop: AbortController; ended: Promise<void> }>();
  private savedAt = 0;
  private closed = false;

  constructor(private readonly db: OneDb, private readonly free: () => Promise<number | null> = freeForModels) {}

  /** For solumd at its start: what was running then was ended with it. */
  recall(): void {
    const stored = this.db.getSetting<ModelDownload[]>(MODEL_DOWNLOADS_KEY);
    this.jobs = (Array.isArray(stored) ? stored : []).map(job=>({...job,revision:randomUUID(),...(job.state==="running"&&{state:"interrupted" as const})}));
  }

  /** The newest first. */
  list(): ModelDownload[] {
    return this.jobs.map((job) => ({ ...job })).reverse();
  }

  isGetting(model: string): boolean {
    return this.jobs.some((job) => this.running.has(job.id) && sameModel(job.model, model));
  }

  async start({ name, host }: OllamaModelName,expectedEndpoint?:string): Promise<ModelDownload> {
    const address = ollamaHere(expectedEndpoint);
    this.mayRun(name);
    const job: ModelDownload = {
      id: randomUUID(), model: name, host, address,revision:randomUUID(), state: "running", step: "looking", totalBytes: null, doneBytes: null, firstPart: null, agreed: null, freeBytes: null,
      startedAt: new Date().toISOString(),
    };
    // Only the last try counts. This also takes away one that waits for an answer.
    this.jobs = [...this.jobs.filter((other) => !sameModel(other.model, name)), job];
    // Never evict live jobs from stop/duplicate and deletion checks.
    while(this.jobs.length>KEPT){
      const index=this.jobs.findIndex(other=>other!==job&&!this.running.has(other.id));
      if(index<0)break;
      this.jobs.splice(index,1);
    }
    this.run(job);
    return { ...job };
  }

  /** `seen` is the size in the question that the user has answered. It says nothing about a download that had its yes already. */
  async goOn(id: string, seen: number | null | undefined,expectedRevision?:string,check?:()=>void): Promise<ModelDownload> {
    const job = this.find(id);
    const { state,revision } = job, asked = state === "asks";
    if(expectedRevision!==undefined&&expectedRevision!==revision)throw changed();
    if (state === "running" || state === "done" || (asked && seen !== job.totalBytes)) throw changed();
    this.mayGoOn(job);
    const free = await this.free();
    // Others can have asked for the same while Solum was looking.
    if (!this.jobs.includes(job) || job.state !== state || job.revision!==revision || (asked && seen !== job.totalBytes)) throw changed();
    this.mayGoOn(job);check?.();
    job.freeBytes = free;
    const others = this.jobs.filter((other) => this.running.has(other.id)).reduce((sum, other) => sum + rest(other), 0);
    if (free !== null && rest(job) + others > free) {
      this.save();
      throw told(ModelError, "There is not enough free space for this model.");
    }
    if (asked) job.agreed = job.totalBytes ?? "unknown";
    job.state = "running";job.revision=randomUUID();
    job.step = "looking";
    delete job.error;
    delete job.errorText;
    delete job.endedAt;
    this.run(job);
    return { ...job };
  }

  /** Resolves when Solum has let go of it. */
  async stop(id: string,expectedRevision?:string): Promise<ModelDownload> {
    const job = this.find(id), work = this.running.get(id);
    if(expectedRevision!==undefined&&expectedRevision!==job.revision)throw changed();
    if (work) {
      work.stop.abort();
      await work.ended;
    } else if (job.state === "asks") this.end(job, "stopped");
    return { ...job };
  }

  /** Takes it off the list. Ollama keeps what has come of it. */
  forget(id: string,expectedRevision?:string): void {
    const job = this.find(id);
    if(expectedRevision!==undefined&&expectedRevision!==job.revision)throw changed();
    if (this.running.has(id)) throw changed();
    this.jobs = this.jobs.filter((other) => other !== job);
    this.save();
  }

  /** For the end of solumd, before the database closes. */
  async close(): Promise<void> {
    this.closed = true;
    const work = [...this.running.values()];
    for (const { stop } of work) stop.abort();
    await Promise.all(work.map(({ ended }) => ended));
  }

  private find(id: string): ModelDownload {
    const job = this.jobs.find((each) => each.id === id);
    if (!job) throw changed();
    return job;
  }

  private mayRun(model: string) {
    if (this.closed) throw changed();
    if (this.isGetting(model)) throw told(Error, "Stale request: this model is being downloaded already.");
    if (this.running.size >= AT_ONCE) throw told(Error, "Stale request: {count} models are being downloaded. Wait until one of them has ended.", { count: AT_ONCE });
  }

  private mayGoOn({ model, address }: ModelDownload) {
    if (!address || address !== ollamaHere()) throw told(Error, "Stale request: this download began at another Ollama ({address}) than the one that Solum asks now. Take it off the list and get the model again.", { address: address ? new URL(address).host : "?" });
    this.mayRun(model);
  }

  private run(job: ModelDownload) {
    const stop = new AbortController();
    const onProgress = (progress: PullProgress) => {
      // The yes was to another version than what this name leads to now.
      if (job.agreed !== null && job.firstPart && progress.firstPart && job.firstPart !== progress.firstPart) job.agreed = null;
      Object.assign(job, progress, { firstPart: progress.firstPart ?? job.firstPart });
      const { agreed, totalBytes, step } = job;
      if (step === "downloading" && agreed !== "unknown" && (agreed === null ? totalBytes === null || rest(job) > 0 : (totalBytes ?? Infinity) > agreed + SMALL)) throw new Asks();
      if (Date.now() - this.savedAt > SAVE_MS) this.save();
    };
    const work = async () => {
      try {
        await pullOllamaModel(job, onProgress, stop.signal);
        const there = await hasOllamaModel(job.address, (name) => sameModel(name, job.model), stop.signal);
        if (there === false) throw told(ModelError, "Ollama says that it is done, but the model is not in its list.");
        this.end(job, there ? "done" : "unclear");
      } catch (error) {
        if (stop.signal.aborted) this.end(job, this.closed ? "interrupted" : "stopped");
        else if (error instanceof Asks) {
          job.freeBytes = await this.free();
          this.end(job, stop.signal.aborted ? this.closed ? "interrupted" : "stopped" : "asks");
        } else {
          const text = textOf(error);
          if (!(error instanceof ModelError)) console.error(error);
          job.error = error instanceof ModelError ? error.message : "Internal error.";
          if (text) job.errorText = text;
          this.end(job, "failed");
        }
      } finally {
        this.running.delete(job.id);
      }
    };
    this.running.set(job.id, { stop, ended: work() });
    this.save();
  }

  private end(job: ModelDownload, state: ModelDownload["state"]) {
    job.state = state;job.revision=randomUUID();
    if (state === "asks") delete job.endedAt;
    else job.endedAt = new Date().toISOString();
    this.save();
  }

  private save() {
    this.savedAt = Date.now();
    try {
      this.db.setSetting(MODEL_DOWNLOADS_KEY, this.jobs);
    } catch (error) {
      // Such as on a drive that has just become full. The download itself goes its own way.
      console.error(`The list of downloads could not be saved: ${(error as Error).message}`);
    }
  }
}
