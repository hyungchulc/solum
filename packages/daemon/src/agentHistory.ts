import {
  detectAgentHistorySources, detectAvailableModels, goOnWithHistoryPages, historyMessages, historyRuns, LANGUAGES, LOCAL_MODEL, makeHistoryPages, pauseHistoryPages, previewHistoryPages, startHistoryPages, takeBackHistoryPages, unfinishedHistoryRun,
  type HistoryAsk, type HistoryComputer, type HistoryTakenBack, type MemoryHub, type OneDb,
} from "@solum/core";
import type { SolumContext } from "./app.js";
import { asObject, InputError, optBoolean, optString, reqEnum, reqString, type Input } from "./validate.js";

/**
 * Works on the pages from earlier conversations, or brings those into a connected forest, in the background (#622). It belongs to solumd, so it goes on when the window is
 * closed. What was at work when solumd ended goes on when it starts, with what the user has approved then. A stop of the user stays one.
 */
export class HistoryWork {
  private running?: { receipt: string; stop: AbortController; ended: Promise<void> };
  private closed = false;

  constructor(private readonly db: OneDb, private readonly hub: MemoryHub, readonly computer: HistoryComputer) {}

  /** For solumd at its start, once the memory of the user is connected. */
  recall(): void {
    const run = unfinishedHistoryRun(this.db);
    if (run?.state === "working") this.begin(run.receipt);
  }

  begin(receipt: string): void {
    if (this.closed || this.running) return;
    const stop = new AbortController();
    const ended = (async () => {
      const models = new Map((await detectAvailableModels().catch(() => [])).map(({ id, name }) => [id, name]));
      await makeHistoryPages(this.db, this.hub, receipt, stop.signal, { computer: this.computer, nameOf: (id) => models.get(id) ?? id });
    })().catch((error: Error) => console.error(error.message)).finally(() => {
      this.running = undefined;
      // Another one can have begun in the moment in which this one was over and not gone yet.
      if (!stop.signal.aborted && unfinishedHistoryRun(this.db)?.receipt !== receipt) this.recall();
    });
    this.running = { receipt, stop, ended };
  }

  async stop(receipt: string): Promise<void> {
    await this.end();
    pauseHistoryPages(this.db, receipt);
  }

  async takeBack(receipt: string): Promise<HistoryTakenBack> {
    if (this.running?.receipt === receipt) await this.end();
    // From here on it does not go on by itself, also when taking it back fails in the middle.
    pauseHistoryPages(this.db, receipt);
    return takeBackHistoryPages(this.db, this.hub, receipt);
  }

  private async end(): Promise<void> {
    this.running?.stop.abort();
    await this.running?.ended;
  }

  /** For the end of solumd, before the database closes. */
  async close(): Promise<void> {
    this.closed = true;
    await this.end();
  }
}

type Call = { ctx: SolumContext; params: string[]; body: Input };

const texts = (value: unknown, name: string): string[] => {
  if (!Array.isArray(value) || value.length > 10_000 || !value.every((item) => typeof item === "string")) throw new InputError(`${name} must be a list of texts.`);
  return value;
};

function askOf(body: Input): HistoryAsk {
  if (!Array.isArray(body.sources) || body.sources.length > 20) throw new InputError("sources must be a list.");
  const sources = body.sources.map((source: unknown) => {
    const one = asObject(source, "source"), path = optString(one, "path");
    return { id: reqString(one, "id"), ...(path !== undefined && { path }) };
  });
  const scope = body.scope === undefined ? {} : asObject(body.scope, "scope"), since = optString(scope, "since"), until = optString(scope, "until");
  return { sources, scope: {
    ...(since !== undefined && { since }), ...(until !== undefined && { until }),
    ...(scope.excludeTerms !== undefined && { excludeTerms: texts(scope.excludeTerms, "excludeTerms") }), ...(scope.excludeProjects !== undefined && { excludeProjects: texts(scope.excludeProjects, "excludeProjects") }),
  } };
}

/** None is named for a connected Agent Memory Forest, which gets the messages as they are. */
const makerOf = (body: Input) => {
  if (body.modelId === undefined) return undefined;
  const modelId = reqString(body, "modelId");
  return { modelId, ...(modelId !== LOCAL_MODEL && optBoolean(body, "onDevice") && { onDevice: true }) };
};

const runsOf = async ({ db, memoryHub }: SolumContext) => ({ runs: await historyRuns(db, memoryHub) });

/** What the messages of one folder are, word for word as they would go into a connected forest. */
export async function showHistoryMessages({ ctx, body }: Call) {
  const from = body.from;
  if (!Number.isSafeInteger(from) || (from as number) < 0) throw new InputError("from must be a number.");
  if (typeof body.folder !== "string") throw new InputError("folder must be a text.");
  return historyMessages(ctx.db, ctx.memoryHub, askOf(body), reqString(body, "receipt"), body.folder, from as number, ctx.historyWork.computer);
}

/** Which histories there are. Only names, sizes and first dates are looked at. */
export async function lookForHistories({ ctx, body }: Call) {
  const path = optString(body, "path");
  return { sources: await detectAgentHistorySources(ctx.historyWork.computer, path === undefined ? {} : { exports: [path] }) };
}

export const listHistoryRuns = ({ ctx }: Call) => runsOf(ctx);

export async function previewHistories({ ctx, body }: Call) {
  return { preview: await previewHistoryPages(ctx.db, ctx.memoryHub, askOf(body), reqEnum(body, "language", LANGUAGES), ctx.historyWork.computer) };
}

export async function startHistories({ ctx, body }: Call) {
  const receipt = reqString(body, "receipt"), language = reqEnum(body, "language", LANGUAGES);
  await startHistoryPages(ctx.db, ctx.memoryHub, askOf(body), receipt, { ...makerOf(body), language }, ctx.historyWork.computer);
  ctx.historyWork.begin(receipt);
  return runsOf(ctx);
}

export async function stopHistories({ ctx, params }: Call) {
  await ctx.historyWork.stop(params[0]!);
  return runsOf(ctx);
}

export async function goOnWithHistories({ ctx, params, body }: Call) {
  goOnWithHistoryPages(ctx.db, params[0]!, makerOf(body));
  ctx.historyWork.begin(params[0]!);
  return runsOf(ctx);
}

export async function takeBackHistories({ ctx, params }: Call) {
  const result = await ctx.historyWork.takeBack(params[0]!);
  return { ...(await runsOf(ctx)), result };
}
