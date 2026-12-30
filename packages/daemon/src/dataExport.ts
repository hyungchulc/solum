import { randomUUID } from "node:crypto";
import { exportAll, isPluginKind, LANGUAGES, planExport, PLUGIN_DIRS_KEY, textOf, told, type ElsewhereMemory, type ExportOptions, type ExportPlan, type ExportState, type OneDb } from "@solum/core";
import type { SolumContext } from "./app.js";
import { requireWorkspace } from "./noteTransfer.js";
import { InputError, optEnum, reqString, type Input } from "./validate.js";

/** The export of everything. It goes on when the window that began it is closed, and lives only in memory. */
export class DataExport {
  private state: ExportState | undefined;
  private stopping = new AbortController();
  private done: Promise<void> = Promise.resolve();
  private closed = false;

  constructor(private readonly db: OneDb) {}

  /** The last one, also after it has ended. */
  current(): ExportState | null {
    return this.state ? { ...this.state } : null;
  }

  async start(options: ExportOptions): Promise<ExportState> {
    const { bytes } = await planExport(this.db);
    // After the wait, so that two that come together do not both start.
    if (this.closed || this.state?.running) throw told(Error, "Stale request: an export of everything is running already.");
    const { signal } = (this.stopping = new AbortController());
    const state: ExportState = this.state = { id: randomUUID(), running: true, step: "files", written: { files: 0, bytes: 0 }, expected: bytes };
    this.done = (async () => {
      try {
        state.result = await exportAll(this.db, { ...options, signal, onStep: (step) => { state.step = step; }, onProgress: (written) => { state.written = written; }, onLeft: (folder) => { state.left = folder; } });
      } catch (error) {
        const text = textOf(error);
        if (signal.aborted) state.stopped = true;
        else {
          state.error = (error as Error).message;
          if (text) state.errorText = text;
        }
      } finally {
        state.running = false;
      }
    })();
    return this.current()!;
  }

  /** Resolves when it has ended. A window that has not seen the end of its export stops no newer one. */
  async stop(id: string): Promise<ExportState | null> {
    if (this.state?.id !== id) throw told(Error, "Stale request: this export has ended, and another one may be running.");
    this.stopping.abort();
    await this.done;
    return this.current();
  }

  /** For the end of solumd, before the database closes. */
  async close(): Promise<void> {
    this.closed = true;
    this.stopping.abort();
    await this.done;
  }
}

export async function exportPlan(ctx: SolumContext): Promise<{ plan: ExportPlan }> {
  return { plan: await planExport(ctx.db) };
}

/** `copy` names the folders elsewhere that the user has ticked, as they were shown. */
export async function startExport(ctx: SolumContext, body: Input): Promise<{ export: ExportState }> {
  requireWorkspace(ctx, body);
  const { copy = [] } = body, { memoryHub } = ctx;
  if (!Array.isArray(copy) || !copy.every((item): item is ElsewhereMemory => typeof item?.system === "string" && typeof item.dir === "string" && (item.leadsTo === undefined || typeof item.leadsTo === "string"))) throw new InputError("copy must be a list of folders with system and dir.");
  const plugins = Object.keys(ctx.db.getSetting<Record<string, string>>(PLUGIN_DIRS_KEY) ?? {}).map((id) => {
    const kind = memoryHub.kinds.filter(isPluginKind).find((known) => known === `custom:${id}` && !memoryHub.unavailableDir(known));
    return { id, ...(kind && { pages: () => memoryHub.getAdapter(kind).exportEntries() }) };
  });
  return { export: await ctx.dataExport.start({ folder: reqString(body, "folder"), language: optEnum(body, "language", LANGUAGES), copy: copy.map(({ system, dir, leadsTo }) => ({ system, dir, ...(leadsTo !== undefined && { leadsTo }) })), plugins }) };
}
