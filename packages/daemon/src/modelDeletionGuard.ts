import {
  buildModelReferenceSummary, canonicalLocalModelName, findModelReferences, isLocalModelReference, ModelError,
  setModelUseGate, type ModelReferenceKind, type ModelReferenceLocation, type ModelReferenceSummary,
} from "@solum/core";
import type { SolumContext } from "./app.js";
import { HttpError } from "./refuse.js";

export interface ModelDeletionGuard {
  withExclusiveDelete<T>(model: string, perform: (verify: () => void) => Promise<T>): Promise<T>;
  /** Safe labels and counts only; never chat titles, messages, prompts or Task text. */
  references?(model: string): ModelReferenceSummary;
}

const LABELS: Record<ModelReferenceKind, string> = {
  settings: "setting",
  home_conversation: "Home entry",
  conversations: "chat",
  waiting_messages: "waiting message",
  scheduled_jobs: "scheduled reference",
  tasks: "Task reference",
  answer_cases: "saved case",
  earlier_conversations: "reading of earlier conversation",
};

function referenceMessage(summary: ModelReferenceSummary): string {
  if (!summary.complete) return "Solum cannot tell whether saved work or settings use this model, so nothing was deleted.";
  const nonSettings = (Object.entries(summary.counts) as [ModelReferenceKind, number][]).some(([kind, count]) => kind !== "settings" && count > 0);
  if (summary.counts.settings > 0 && !nonSettings) return "The settings of this workspace use this model. Choose another one there first, then delete it.";
  const parts = (Object.entries(summary.counts) as [ModelReferenceKind, number][])
    .filter(([, count]) => count > 0)
    .map(([kind, count]) => `${count} ${LABELS[kind]}${count === 1 ? "" : "s"}`);
  const shown = parts.slice(0, 5).join(", "), more = parts.length > 5 ? `, and ${parts.length - 5} more kinds` : "";
  return `Saved work or settings still use this model (${shown}${more}). Choose another model there first, then delete it.`;
}

/** A 409 that carries the same safe, count-only reference summary clients can inspect before asking again. */
export class ModelDeletionBlocked extends HttpError {
  constructor(readonly references: ModelReferenceSummary) {
    super(409, referenceMessage(references), { references });
  }
}

class RuntimeModelDeletionGuard implements ModelDeletionGuard {
  /** Model names whose delete is in its exclusive section. New model sends for these fail before anything is written. */
  private readonly deleting = new Set<string>();
  /** Model sends that began before a delete did. A delete refuses while any of these is still running. */
  private readonly active = new Map<string, number>();

  constructor(private readonly ctx: SolumContext) {}

  private keyOf(model: string | null): string | null {
    return model ? model.toLowerCase() : null;
  }

  async withUse<T>(modelId: string, run: () => Promise<T>): Promise<T> {
    // Every production model call goes through runRouted, and Ollama model ids carry this prefix.
    if (!modelId.startsWith("ollama/")) return run();
    const key = this.keyOf(canonicalLocalModelName(modelId.slice("ollama/".length)));
    if (!key) return run();
    if (this.deleting.has(key)) {
      throw Object.assign(new ModelError("Solum is deleting this model right now. Nothing was sent; try again after it is gone."), { unsent: true as const });
    }
    this.active.set(key, (this.active.get(key) ?? 0) + 1);
    try {
      return await run();
    } finally {
      const left = (this.active.get(key) ?? 1) - 1;
      if (left > 0) this.active.set(key, left);
      else this.active.delete(key);
    }
  }

  references(model: string): ModelReferenceSummary {
    const fromDb = findModelReferences(this.ctx.db, model);
    const target = fromDb.model;
    const key = this.keyOf(canonicalLocalModelName(target));
    const extra: ModelReferenceLocation[] = [];
    if (key) {
      const liveChats = this.ctx.live.current().filter((item) =>
        item.kind === "chat" && typeof item.model === "string" && isLocalModelReference(item.model, target)).length;
      if (liveChats) extra.push({ kind: "conversations", location: "live_chat", count: liveChats });
      const runningJobs = this.ctx.scheduler.runningJobs().filter((job) =>
        typeof job.model === "string" && isLocalModelReference(job.model, target)).length;
      if (runningJobs) extra.push({ kind: "scheduled_jobs", location: "running_job", count: runningJobs });
      const active = this.active.get(key) ?? 0;
      if (active) extra.push({ kind: "conversations", location: "active_request", count: active });
    }
    return buildModelReferenceSummary(target, [...fromDb.locations, ...extra], fromDb.unread);
  }

  async withExclusiveDelete<T>(model: string, perform: (verify: () => void) => Promise<T>): Promise<T> {
    const name = canonicalLocalModelName(model);
    if (!name) throw new HttpError(409, "Only a model on this computer can be deleted here. Nothing was deleted.");
    const key = this.keyOf(name)!;
    if (this.deleting.has(key)) throw new HttpError(409, "This model is already being deleted. Wait for that to finish.");
    this.deleting.add(key);
    const check = () => {
      const summary = this.references(name);
      if (!summary.complete || summary.total > 0) throw new ModelDeletionBlocked(summary);
    };
    try {
      check();
      return await perform(check);
    } finally {
      this.deleting.delete(key);
    }
  }
}

/** Wires the exclusive delete section into the context and into every runRouted model send. */
export function installModelDeletionGuard(ctx: SolumContext): ModelDeletionGuard {
  const guard = new RuntimeModelDeletionGuard(ctx);
  setModelUseGate(ctx.db, { withUse: (modelId, run) => guard.withUse(modelId, run) });
  return guard;
}

export function referencesForDeletion(ctx: SolumContext, model: string): ModelReferenceSummary {
  return ctx.modelDeletionGuard?.references?.(model) ?? findModelReferences(ctx.db, model);
}

export function assertNoModelReferences(summary: ModelReferenceSummary): void {
  if (!summary.complete || summary.total > 0) throw new ModelDeletionBlocked(summary);
}
