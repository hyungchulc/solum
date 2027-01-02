import { createHash, randomUUID } from "node:crypto";
import { createBackup, removeOldBackups } from "../backup/backup.js";
import type { OneDb } from "../db/oneDb.js";
import { RecordTrash } from "../db/recordTrash.js";
import { CAPTURE_LIMIT, CaptureStorage, captureLimitBytes } from "../db/storage.js";
import { removeOldSound } from "../meetings/soundStorage.js";
import { CapturePictures } from "../timeline/pictureStorage.js";
import { ForestAgent } from "../memory/forestAgent.js";
import { ForestPasses, type PageChange, type PassSettings } from "../memory/forestPasses.js";
import type { ForestPass } from "../memory/forestTools.js";
import type { MemoryHub } from "../memory/memoryHub.js";
import { forgetProposalTexts } from "../memory/forestProposals.js";
import { dropOldVectors } from "../memory/vectors.js";
import { trustedWrite, WELCOME_NOTE } from "../memory/memoryForest.js";
import { runEvalCases, type AskLikeHome } from "../models/answerEvalCases.js";
import { generateAssistantReply, LOCAL_MODEL } from "../models/modelRouter.js";
import { canAsk, canUseTools, ModelError, placeOf, type Destination } from "../models/providers.js";
import { classifyTask, roleOf, runRouted, type Routing } from "../models/routing.js";
import { accountLabel } from "../models/aiAccounts.js";
import { homePolicy } from "../models/homePolicy.js";
import type { SentPart, SentUse } from "../models/sentLog.js";
import { budgetStatus } from "../models/usage.js";
import { getSettings, isChoosing, workModel } from "../settings/settings.js";
import { inEnglish, told, type RUN_TEXTS, type SolumText, type STEP_TEXTS } from "../texts.js";
import type { MemoryExportEntry, ProvenanceTag, SchedulerJob, SchedulerRunRecord } from "../types.js";
import { dayIn } from "./cron.js";
import { firstLineOf, pathsOf, readPageOf, retrievalLog, runRetrievalEval, type RetrievalRun } from "./retrievalEval.js";

export type StepText = typeof STEP_TEXTS[number];
export type StepKind = "old_captures" | "old_pictures" | "old_sound" | "old_trash" | "collect_notes" | "leave_out_repeats" | "propose_highlights"
  | "retrieval_eval" | "answer_eval" | "backup" | "forest_check" | "forest_daily" | "forest_filing" | "forest_upkeep" | "prompt";

/** The user's own step. */
export interface PromptSettings {
  name: string;
  prompt: string;
  /** One that the user has picked, or "auto" for the choice of Solum. Never the default of the workspace, which can become another one. */
  modelId: string;
  /** Ask only models that run on this computer. */
  onDevice: boolean;
}

export interface PipelineStep {
  /** The kind itself, but for a kind that can be there twice. */
  id: string;
  kind: StepKind;
  enabled: boolean;
  /** Whether what waits for it still runs after a failure. What does not wait for it always does. */
  onFailure: "stop" | "continue";
  prompt?: PromptSettings;
  /** Of a pass in the Memory Forest. */
  pass?: PassSettings;
}

export interface StepResult {
  summary: string;
  /** Only what the step has counted itself. */
  metrics: SchedulerRunRecord["metrics"];
  /** What does not fit in a line, such as the answer of a model. Only the user sees it. */
  log?: string;
  /** What became of the pages of a forest. Only the user sees it. */
  pages?: PageChange[];
  /** It did its work, and what it found is a failure. */
  problem?: SolumText;
}

/** What earlier steps of the same run have brought. */
export type StepWork = { [kind in StepKind]?: unknown } & { collect_notes?: CollectedNotes };

export interface StepCall {
  db: OneDb;
  hub: MemoryHub;
  prompt?: PromptSettings;
  pass?: PassSettings;
  work: StepWork;
  signal?: AbortSignal;
  /** Whether the job, or the step of a job, is still switched on. For work that is thrown away when it is not. */
  isOn(): boolean;
  /** Answers a question as Home does, and saves nothing. Only the daemon has a Home. */
  askLikeHome?: AskLikeHome;
  /** What a job of the user does in place of asking the prompt alone. */
  own?: (call: StepCall) => Promise<StepResult>;
  /** The step in its run, and what writes its end down before `run` returns. */
  run?: { runId: string; position: number };
  /** With `goesOn`, it is what there is up to now. */
  done?: (result: StepResult, goesOn?: boolean) => void;
}

/** All that there is to know about a kind of step. The app describes a step by this alone. */
export interface StepInfo {
  kind: StepKind;
  title: StepText;
  does: StepText;
  reads: StepText[];
  writes: StepText[];
  /** "own" is what the user has picked for this kind of step elsewhere, and "chosen" what is picked in the step. */
  model: "none" | "own" | "chosen";
  twice: boolean;
  /** Which pass of the routine of a forest it is. It needs a yes of its own. */
  pass?: ForestPass;
  /** It works with the memory in use. So that has to be in reach, and Solum has to be the one who keeps it. */
  memory: boolean;
  /** It changes nothing in the memory, so it also runs with one that somebody else keeps. */
  onlyReads?: true;
  /** It works on what this kind has brought earlier in the same run. */
  needs?: StepKind;
  /** It changes nothing after this kind. */
  before?: StepKind;
  /** It removes things for good, so a backup after it does not have them. */
  removes?: true;
  /** The metrics that a person should see, with what they are. */
  counts: Partial<Record<string, StepText>>;
  /** The job that does the same on a schedule of its own. */
  job?: SchedulerJob["type"];
  /** What a run says when `run` returned null, because the step is not set up. */
  unset?: typeof RUN_TEXTS[number];
}

export interface StepDefinition extends StepInfo {
  run(call: StepCall): Promise<StepResult | null>;
}

const NOT_SET = "Skipped. No number of days is set for this in Settings, Advanced, so nothing was removed.";
const NOT_SET_PICTURES = "Skipped. Old capture pictures are only made smaller on a Mac and only when a number of days is set for them.";
const DAYS = "The number of days for it in Settings, Advanced";
const plain = { model: "none", twice: false, memory: false } as const;
/** `memory` is about the memory in use. These go by the forest that Solum is an agent of, and check for themselves who keeps it. */
const forestPass = (pass: ForestPass) => ({
  ...plain, model: "chosen", pass, reads: ["The raw turns of every agent and the pages of the forest. They go to the model."], unset: "Skipped. Solum is not set up in a forest.",
  counts: { pagesAdded: "Pages added", pagesChanged: "Pages changed", pagesRemoved: "Pages taken out", keptBack: "Kept back from the model", daysLeft: "Days still to do" },
  run: async ({ db, pass: settings, signal, run, done }: StepCall) => new ForestPasses(db).pass({ pass, settings: settings!, signal, run, done }),
}) satisfies Partial<StepDefinition>;

export const STEPS: Record<StepKind, StepDefinition> = {
  old_captures: {
    ...plain, kind: "old_captures", title: "Remove old captures",
    does: "Deletes captures for good that are older than the number of days you have set. Bookmarked ones and those in use stay.",
    reads: ["Captures in One DB", DAYS], writes: ["Deletes captures and their files"],
    removes: true, unset: NOT_SET, counts: { capturesRemoved: "Captures deleted", capturesKept: "Captures kept", filesLeft: "Files still to delete" }, run: async ({ db }) => oldCaptures(db),
  },
  old_pictures: {
    ...plain, kind: "old_pictures", title: "Shrink old capture pictures",
    does: "Makes pictures of captures older than the number of days you have set half their width and height, on a Mac with its own tool. Bookmarked captures keep their full picture, and nothing runs on battery power or during a recording.",
    reads: ["Captures in One DB", DAYS], writes: ["Replaces old capture pictures with smaller ones"],
    removes: true, unset: NOT_SET_PICTURES, counts: { picturesShrunk: "Pictures made smaller", pictureBytesSaved: "Size saved", picturesFailed: "Pictures not changed yet" }, run: async ({ db }) => oldPictures(db),
  },
  old_sound: {
    ...plain, kind: "old_sound", title: "Remove the sound of old meetings",
    does: "Deletes the sound of meetings for good that are older than the number of days you have set. Everything else of the meeting stays, and so does the sound of one that is bookmarked or has no transcript.",
    reads: ["Meetings in One DB", DAYS], writes: ["Deletes sound files of meetings"],
    removes: true, unset: NOT_SET, counts: { soundRemoved: "Meetings without sound now", soundBytes: "Size of the deleted sound", soundKept: "Meetings that keep it" }, run: async ({ db }) => oldSound(db),
  },
  old_trash: {
    ...plain, kind: "old_trash", title: "Empty the old trash",
    does: "Deletes for good what has been in the trash for longer than the number of days you have set, with deleted pages of the memory. Old captures in there go by the number of days for captures, and earlier versions of memory pages by their own.",
    reads: ["The trash", DAYS], writes: ["Deletes items of the trash and their files", "Deletes earlier versions of memory pages"],
    removes: true, unset: NOT_SET, counts: { trashRemoved: "Deleted from the trash", versionsRemoved: "Earlier versions of pages removed" }, run: ({ db, hub }) => oldTrash(db, hub),
  },
  collect_notes: {
    ...plain, memory: true, kind: "collect_notes", title: "Collect daily notes",
    does: "Reads the seven newest daily notes of the memory in use, line by line, without their titles. Pages with text from your screen are left out. Steps after it work with these lines.",
    reads: ["Daily notes of the memory in use"], writes: ["Lines for later steps, only while this runs"],
    counts: { notesRead: "Daily notes", linesRead: "Lines read" }, run: collectNotes,
  },
  leave_out_repeats: {
    ...plain, memory: true, kind: "leave_out_repeats", title: "Leave out repeated lines",
    does: "Keeps a line only once when it is in the notes several times. The notes themselves stay as they are.",
    reads: ["The lines from “Collect daily notes”"], writes: ["Lines for later steps, only while this runs"],
    needs: "collect_notes", before: "propose_highlights", counts: { duplicatesRemoved: "Duplicates removed" }, run: async ({ work }) => leaveOutRepeats(work.collect_notes!),
  },
  propose_highlights: {
    ...plain, memory: true, kind: "propose_highlights", title: "Propose highlights",
    does: "Puts up to 30 of these lines on one page of highlights, each with the note it is from, when no night has proposed them before and no page has them. While an earlier page still waits for you, they are added to it. It is only a proposal, and you decide about it in Memory. No model judges the lines.",
    reads: ["The lines from “Collect daily notes”"], writes: ["A proposal for one memory page"],
    needs: "collect_notes", counts: { facts: "Highlights", proposalsCreated: "New proposals" }, run: (call) => proposeHighlights(call),
  },
  retrieval_eval: {
    ...plain, memory: true, onlyReads: true, model: "own", kind: "retrieval_eval", title: "Memory Retrieval Eval",
    does: "Asks the memory the same questions in every run, and measures how often the page with the answer comes first, in the first three and in the first five. The questions are those of your saved cases that have to go by a page. A model that you pick for it under Retrieval Eval writes up to 12 more, once for each page, and gets the text of those pages for that.",
    reads: ["Pages of the memory in use", "Your saved cases"], writes: ["Its questions, and where the right page came", "Only its scores, with the run"], job: "retrieval_eval",
    unset: "Skipped. There are no questions yet. Pick who writes them under Retrieval Eval, or save a case that has to go by a page.",
    counts: { top1Pct: "Top 1", top3Pct: "Top 3", hit5Pct: "Hit at 5", cases: "Queries", fromCases: "From your saved cases", otherLanguage: "In another language than the page", leftOut: "Questions left out" }, run: retrievalEval,
  },
  answer_eval: {
    ...plain, memory: true, onlyReads: true, model: "own", kind: "answer_eval", title: "Answer & Provenance Eval",
    does: "Has Solum Local answer about up to 12 stored pages, and measures how many answers cite what is stored. It also checks that content from outside cannot approve a change of memory. After that it asks the cases that you saved from rated answers again, each with the model that you picked for it and in the same way as Home, without saving a chat.",
    reads: ["Pages of the memory in use", "Your saved cases"], writes: ["Only its scores, with the run", "The result of each saved case"], job: "answer_eval",
    counts: { groundedPct: "Grounded answers", cases: "Answers", untrustedRejected: "Untrusted rejected", provenanceChecks: "Provenance checks", savedCases: "Saved cases", savedPassed: "Saved cases that passed", savedNotRun: "Saved cases without an answer" }, run: answerEval,
  },
  backup: {
    ...plain, kind: "backup", title: "Workspace Backup",
    does: "Copies the workspace to the folder that you chose for backups, and removes the oldest scheduled ones beyond the number that you keep.",
    reads: ["The whole workspace"], writes: ["A backup in the folder that you chose"], job: "backup",
    counts: { bytes: "Size of the backup", records: "Records", memoryFiles: "Files of memory", removed: "Older backups removed", damaged: "Damaged backups" }, run: backup,
  },
  forest_check: {
    ...plain, kind: "forest_check", title: "Check the Memory Forest",
    does: "Asks the forest that you have set Solum up in whether everything works. It changes nothing there.",
    reads: ["The forest that you have set Solum up in"], writes: ["Only its report, with the run"], unset: "Skipped. Solum is not set up in a forest.",
    counts: { checksOk: "Checks that are fine", checksToDo: "To do", checksFailed: "Problems" }, run: ({ db }) => checkForest(db),
  },
  forest_daily: {
    ...forestPass("daily"), kind: "forest_daily", title: "Write the daily record of the forest", before: "forest_filing",
    does: "Has the model write what was said and done into the page of its day in your Memory Forest. It works on a copy, which takes the place of the pages, a few days at a time, only when the forest finds nothing worse than before. What does not fit into a night goes on in the next one.",
    writes: ["Pages of days in the forest"],
  },
  forest_filing: {
    ...forestPass("filing"), kind: "forest_filing", title: "File the daily record of the forest",
    does: "Has the model put what the pages of the days say into the pages about each subject in your Memory Forest. It works on a copy, which takes the place of the pages, a few days at a time, only when the forest finds nothing worse than before. What does not fit into a night goes on in the next one.",
    writes: ["Pages about subjects in the forest"],
  },
  forest_upkeep: {
    ...forestPass("upkeep"), kind: "forest_upkeep", title: "Tidy the forest",
    does: "Has the model work through what the forest lists as due: pages that are too long, twice there or out of date. It works on a copy, which takes the place of the pages only when the forest finds nothing worse than before.",
    writes: ["Pages about subjects in the forest"],
  },
  prompt: {
    ...plain, twice: true, model: "chosen", kind: "prompt", title: "Your own prompt",
    does: "Sends your prompt to the model that you picked. It gets nothing else of yours: no files, records, memory, rules or tools. The answer is kept with the run and nowhere else.",
    reads: ["Your prompt"], writes: ["The answer, with the run"],
    counts: { answerCharacters: "Characters in the answer" }, run: ask,
  },
};

const isKind = (value: unknown): value is StepKind => typeof value === "string" && Object.hasOwn(STEPS, value);

/** For the app, without the code. */
export const stepCatalog = (): StepInfo[] => Object.values(STEPS).map(({ run: _, ...info }) => info);

/** What the nightly job did before it had steps, in the same order. */
export const defaultSteps = (): PipelineStep[] =>
  (["old_captures", "old_pictures", "old_sound", "old_trash", "collect_notes", "leave_out_repeats", "propose_highlights"] as const)
    .map((kind) => ({ id: kind, kind, enabled: true, onFailure: "stop" }));

export const MAX_PROMPT_LENGTH = 20_000;
const MAX_STEPS = 50;

export function readPrompt(value: unknown): PromptSettings {
  const { name, prompt, modelId, onDevice = false } = (value ?? {}) as Record<string, unknown>;
  if (typeof name !== "string" || typeof prompt !== "string" || typeof modelId !== "string" || typeof onDevice !== "boolean") throw new TypeError("A prompt needs a name, a prompt and a modelId.");
  if (!name.trim() || name.trim().length > 80) throw told(TypeError, "Give it a name with 80 characters at most.");
  if (!prompt.trim()) throw told(TypeError, "Write a prompt first.");
  if (prompt.length > MAX_PROMPT_LENGTH) throw told(TypeError, "A prompt can be at most {count} characters long.", { count: MAX_PROMPT_LENGTH });
  if (modelId === LOCAL_MODEL) throw told(TypeError, "Solum Local cannot answer this. Choose another model.");
  if (!isChoosing(modelId) && !canAsk(modelId)) throw told(TypeError, "Solum cannot run the model \"{model}\".", { model: modelId });
  return { name: name.trim(), prompt, modelId, onDevice };
}

function readPass(value: unknown): PassSettings {
  const { modelId, yes } = (value ?? {}) as Record<string, unknown>;
  if (typeof yes !== "string" || !/^[0-9a-f]{64}$/.test(yes)) throw told(TypeError, "Say yes to what a pass does before you add it.");
  if (typeof modelId !== "string" || !canUseTools(modelId)) throw told(TypeError, "Solum cannot run the model \"{model}\".", { model: String(modelId) });
  return { modelId, yes };
}

/** Steps as they came from outside. Only what is known gets in, and an order in which a step could not do its work is refused. */
export function readSteps(value: unknown, current: readonly PipelineStep[]): PipelineStep[] {
  if (!Array.isArray(value) || value.length > MAX_STEPS) throw new TypeError(`steps must be a list of at most ${MAX_STEPS}.`);
  const steps = value.map((item: unknown): PipelineStep => {
    const { id, kind, enabled, onFailure, prompt, pass } = (item ?? {}) as Record<string, unknown>;
    if (!isKind(kind)) throw new TypeError("Unknown kind of step.");
    if (typeof enabled !== "boolean" || (onFailure !== "stop" && onFailure !== "continue")) throw new TypeError("A step needs enabled, and onFailure with stop or continue.");
    const { twice, pass: isPass } = STEPS[kind];
    if (id !== undefined && !(twice ? current.some((step) => step.id === id && step.kind === kind) : id === kind)) throw new TypeError("Unknown step. A new one has no id.");
    return { id: twice ? (id as string | undefined) ?? randomUUID() : kind, kind, enabled, onFailure, ...(kind === "prompt" && { prompt: readPrompt(prompt) }), ...(isPass && { pass: readPass(pass) }) };
  });
  const problem = orderProblem(steps);
  if (problem) throw told(TypeError, problem.key, problem.params);
  return steps;
}

const title = (kind: StepKind): SolumText => ({ key: STEPS[kind].title });

function orderProblem(steps: readonly PipelineStep[]): SolumText | undefined {
  const twice = steps.find((step, index) => steps.findIndex(({ id }) => id === step.id) !== index);
  if (twice) return { key: "\"{step}\" can be there only once.", params: { step: title(twice.kind) } };
  const on = steps.filter(({ enabled }) => enabled).map(({ kind }) => kind);
  for (const [index, kind] of on.entries()) {
    const { needs, before } = STEPS[kind];
    if (needs && !on.slice(0, index).includes(needs)) return { key: "\"{step}\" works with what \"{other}\" reads. So \"{other}\" has to be on and come first.", params: { step: title(kind), other: title(needs) } };
    if (before && on.slice(0, index).includes(before)) return { key: "\"{step}\" changes nothing after \"{other}\". It has to come before it.", params: { step: title(kind), other: title(before) } };
  }
  return undefined;
}

/** What works, but hardly as the user wants it. */
export function stepWarnings(steps: readonly PipelineStep[]): SolumText[] {
  const on = steps.filter(({ enabled }) => enabled).map(({ kind }) => kind);
  const removal = on.slice(0, Math.max(0, on.indexOf("backup"))).findLast((kind) => STEPS[kind].removes);
  return [
    ...(on.includes("collect_notes") && !on.includes("propose_highlights")
      ? [{ key: "Nothing comes of \"{step}\", because \"{other}\" is off or not there.", params: { step: title("collect_notes"), other: title("propose_highlights") } } as const] : []),
    ...(removal ? [{ key: "\"{step}\" comes after \"{other}\", so the backup does not have what that has deleted.", params: { step: title("backup"), other: title(removal) } } as const] : []),
  ];
}

const lines = (...all: (string | number | false | undefined)[]) => all.filter(Boolean).join("\n");

async function oldCaptures(db: OneDb): Promise<StepResult | null> {
  const advanced = () => getSettings(db).advanced;
  const keepDays = () => advanced().dataRetentionDays;
  const limitBytes = () => captureLimitBytes(advanced().captureStorageLimitGB);
  const days = keepDays(), limit = limitBytes();
  if (!days && !limit) return null;
  const storage = new CaptureStorage(db);
  // By age first, as before. After it, the cap that Reprise kept: oldest captures go until what is left fits in the GB set.
  const byAge = days ? await storage.clean(days, new Date(), keepDays) : undefined;
  // The cap is read again for every batch, so turning it off stops a run that is already going on.
  const bySize = limit ? await storage.cleanOverLimit(limit, { currentMaxBytes: limitBytes }) : undefined;
  const captures = (byAge?.captures ?? 0) + (bySize?.captures ?? 0);
  // Starred captures and those a note or task leads to are never removed. The cap pass sees every one of them past the recent window,
  // so its count already includes what the pass by age kept.
  const kept = bySize ? bySize.kept : byAge?.kept ?? 0;
  // The last pass to run is the one that tried the files that were still left to remove.
  const filesLeft = bySize ? bySize.filesLeft : byAge?.filesLeft ?? 0;
  const gb = bySize ? bySize.limitBytes / CAPTURE_LIMIT.bytesPerGb : 0;
  return {
    summary: lines(
      byAge && `Removed ${byAge.captures} captures older than ${days} days.`,
      bySize && `Removed ${bySize.captures} captures to keep them under ${gb} GB.`,
      kept && `Kept ${kept} that are bookmarked or in use.`,
      (byAge?.stopped || bySize?.stopped) && "Stopped, because you chose to keep them all.",
      filesLeft && `${filesLeft} of their files could not be removed yet.`),
    metrics: { capturesRemoved: captures, capturesKept: kept, ...(filesLeft && { filesLeft }) },
  };
}

/** Only on a Mac, and only when the user has set a number of days for old capture pictures to become smaller. */
async function oldPictures(db: OneDb): Promise<StepResult | null> {
  if (process.platform !== "darwin") return null;
  const currentDays = () => getSettings(db).advanced.shrinkCapturePicturesDays;
  const days = currentDays();
  if (!days) return null;
  // The setting is read again for every picture, so turning it off stops a run that is already going on.
  const { compressed, bytesSaved, unchanged, failed, skipped } = await new CapturePictures(db).shrink(days, { currentDays });
  if (!compressed && !unchanged && !failed && !skipped) return null;
  return {
    summary: lines(
      compressed && `Made ${compressed} old capture pictures half the size and saved ${bytesSaved} bytes.`,
      unchanged && `${unchanged} were not made smaller.`,
      failed && `${failed} pictures could not be changed yet.`,
      skipped === "recording" && "Stopped, because a recording is going on.",
      skipped === "battery" && "Stopped, because the Mac is on battery power.",
      skipped === "power-unknown" && "Stopped, because it could not confirm that the Mac is on wall power.",
      skipped === "off" && "Stopped, because old capture pictures are now kept as they are.",
      skipped === "busy" && "Skipped, because old capture pictures are already being made smaller by another run.",
      skipped === "unsupported" && "Did not make old capture pictures smaller on this computer.",
    ),
    metrics: { picturesShrunk: compressed, pictureBytesSaved: bytesSaved, ...(failed && { picturesFailed: failed }) },
  };
}

function oldSound(db: OneDb): StepResult | null {
  const keepDays = () => getSettings(db).advanced.soundRetentionDays;
  const days = keepDays();
  if (!days) return null;
  const { removed, bytes, kept, filesLeft, stopped } = removeOldSound(db, days, new Date(), keepDays);
  return {
    summary: lines(`Removed the sound of ${removed} meetings older than ${days} days.`, kept && `Kept the sound of ${kept} that are bookmarked or have no transcript.`,
      stopped && "Stopped, because you chose to keep them all.", filesLeft && `${filesLeft} of their files could not be removed yet.`),
    metrics: { soundRemoved: removed, soundBytes: bytes, soundKept: kept },
  };
}

/** By the days for the trash, and those for captures. Being in the trash does not keep a capture for longer. One scrub runs at the end of both. */
async function oldTrash(db: OneDb, hub: MemoryHub): Promise<StepResult | null> {
  const { dataRetentionDays, trashRetentionDays: days, versionRetentionDays: versionDays } = getSettings(db).advanced;
  if (!days && !dataRetentionDays && !versionDays) return null;
  const removed = days || dataRetentionDays ? new RecordTrash(db).purgeOldRetention(days, dataRetentionDays).removed : 0;
  const { pages, versions } = days || versionDays ? await oldVersions(db, hub, versionDays, days) : { pages: 0, versions: 0 };
  return {
    summary: lines((days > 0 || dataRetentionDays > 0) && `Removed ${removed} records from the trash.`, pages && `Removed ${pages} deleted memory pages.`, (versions > 0 || !days && !dataRetentionDays) && `Removed ${versions} earlier versions of memory pages.`),
    metrics: { trashRemoved: removed + pages, ...(versionDays > 0 && { versionsRemoved: versions }) },
  };
}

/** Of every memory that is within reach, also one that is not in use now. One that fails does not keep the others from it, and is a failure after that. */
async function oldVersions(db: OneDb, hub: MemoryHub, versionDays: number, trashDays: number) {
  const removed = { pages: 0, versions: 0 }, failures: unknown[] = [];
  for (const kind of hub.kinds) {
    const memory = hub.getAdapter(kind);
    if (hub.unavailableDir(kind) || !memory.forgetOld) continue;
    try {
      const { pages, versions, proposals } = await memory.forgetOld({ versionDays, trashDays });
      removed.pages += pages; removed.versions += versions;
      if (!versions && !pages && !proposals.length) continue;
      forgetProposalTexts(db, proposals);
      db.markScrubNeeded();
      // Only for pages that are files here. The next search does it for the others.
      if (memory.versions) dropOldVectors(db, kind, await memory.exportEntries());
    } catch (error) { failures.push(error); }
  }
  db.flushScrub();
  if (failures.length) throw failures[0];
  return removed;
}

async function backup({ db, isOn, signal }: StepCall): Promise<StepResult> {
  const { backupDir, backupsKept } = getSettings(db).advanced;
  // Switched off while it runs (take back of the permission), the backup is thrown away.
  const { name, bytes, counts } = await createBackup(db, backupDir, { scheduled: true, wanted: isOn, signal });
  // It is made. Checking the older ones takes long, and the next one makes room for both.
  const { removed, damaged } = signal?.aborted ? { removed: 0, damaged: 0 } : await removeOldBackups(db, backupDir, backupsKept);
  return {
    summary: lines(`Saved ${name} with ${counts.records} records and ${counts.memoryFiles} memory files.`, removed && `Removed ${removed} older backups.`,
      damaged && `Damaged and kept: ${damaged} older backups. Check them in Settings.`),
    metrics: { bytes, records: counts.records, memoryFiles: counts.memoryFiles, removed, damaged },
  };
}

interface CollectedNotes {
  /** The connection of the memory that they are from. */
  instance: string;
  /** Where that memory stood when they were read. */
  revision: string;
  /** Repeated lines were left out. */
  once?: true;
  lines: { text: string; path: string }[];
}

const NO_NOTES = "No daily notes to compact.", NOTHING_NEW = "Nothing new to keep.";

/** Pages of a day that are text from a screen, and what Solum itself has put on the first one. Neither is a note of the user. */
const isCapture = (path: string) => path.startsWith("05-daily/reprise/");
const welcome = new Set(WELCOME_NOTE.split("\n").map((line) => line.trim()));

async function collectNotes({ hub, work }: StepCall): Promise<StepResult> {
  // Before the first wait, so that a switch meanwhile is seen as one.
  const instance = hub.instance(), revision = await standOf(hub);
  const notes = (await hub.exportEntries()).filter(({ layer, path }) => layer === "daily" && !isCapture(path)).sort((a, b) => noteDate(b).localeCompare(noteDate(a))).slice(0, 7);
  const found = notes.flatMap(({ path, content }) => content.split(/\r?\n/).map((raw) => raw.trim()).filter((raw) => !welcome.has(raw)).map((raw) => ({ path, text: raw.replace(/^[-*+]\s+/, "") })).filter(({ text }) => text && !/^#\s/.test(text)));
  work.collect_notes = { instance, revision, lines: found };
  return {
    summary: found.length ? `Read ${found.length} lines in ${notes.length} daily notes.` : NO_NOTES,
    metrics: { notesRead: notes.length, linesRead: found.length },
  };
}

/** A line by what it says, whatever its spacing and capitals. */
const saying = (line: string) => line.normalize("NFC").toLowerCase().replace(/\s+/g, " ").trim();

function leaveOutRepeats(notes: CollectedNotes): StepResult {
  const once = new Map<string, CollectedNotes["lines"][number]>();
  for (const line of notes.lines) if (!once.has(saying(line.text))) once.set(saying(line.text), line);
  const repeated = notes.lines.length - once.size;
  notes.lines = [...once.values()];
  notes.once = true;
  return { summary: `Left out ${repeated} repeated lines.`, metrics: { duplicatesRemoved: repeated } };
}

/** New ones in a night, and all that one proposal can hold. More than that would be a page that nobody reads. The others wait. */
const MOST_NEW = 30, MOST_WAITING = 100, MOST_LINE = 500;
const NIGHT = /(^|\/)03-mtm\/nightly\/\d{4}-\d{2}-\d{2}\.md$/, SOURCE = /( \(\[\[[^\][]+\]\]\))+$/;
const highlight = ({ text, path }: CollectedNotes["lines"][number]) => `- ${text.slice(0, MOST_LINE)} ([[${path.replace(/\.md$/, "")}]])`;
/** What a line of a page says, without its bullet and the page that it came from. */
const plainLine = (raw: string) => saying(raw.trim().replace(/^[-*+]\s+/, "").replace(SOURCE, "").slice(0, MOST_LINE));

const standOf = async (hub: MemoryHub) => (await hub.status()).currentRevision;
const READ_AGAIN: typeof RUN_TEXTS[number] = "The memory had changed since the notes were read, so they were read again.";

/** What it goes by can be another one by now: the notes have changed, or another memory is in use. Then they are read again, once for each run. */
async function proposeHighlights(call: StepCall, again = true): Promise<StepResult> {
  const { hub, work } = call, notes = work.collect_notes!;
  const anew = async () => {
    const { once } = notes;
    await collectNotes(call);
    if (once) leaveOutRepeats(work.collect_notes!);
    const result = await proposeHighlights(call, false);
    return { ...result, summary: lines(result.summary, READ_AGAIN) };
  };
  if (again && (hub.instance() !== notes.instance || await standOf(hub) !== notes.revision)) return anew();
  try {
    return await proposeOnce(call, again);
  } catch (error) {
    if (again && hub.instance() !== notes.instance) return anew();
    throw error;
  }
}

async function proposeOnce(call: StepCall, again: boolean): Promise<StepResult> {
  const { db, hub, work } = call, { instance, lines: found } = work.collect_notes!, { sqlite } = db;
  const same = () => {
    if (hub.instance() !== instance) throw told(Error, "The memory was switched or connected again during this run, so nothing was proposed there from the notes of the other one.");
  };
  same();
  if (!found.length) return { summary: NO_NOTES, metrics: { facts: 0, proposalsCreated: 0 } };
  const { currentRevision, kind } = await hub.status(), pages = await hub.exportEntries();
  // Only one waits. An earlier one goes into the new one, also when its page has changed since, so that nobody can approve it any more.
  const waiting = (await hub.listProposals()).filter(({ path, status, provenance, authorModel }) => status === "pending" && provenance === "tool_output" && authorModel === LOCAL_MODEL && NIGHT.test(path));
  same();
  const kept = new Set(pages.filter(({ layer }) => layer !== "daily").flatMap(({ content }) => content.split(/\r?\n/).map(plainLine)));
  const handled = sqlite.prepare("SELECT 1 FROM highlight_lines WHERE memory = ? AND line = ?"), keyOf = (text: string) => createHash("sha256").update(plainLine(text)).digest("hex");
  const carried = new Map(waiting.flatMap(({ content }) => content.split(/\r?\n/)).filter((line) => line.startsWith("- ") && !kept.has(plainLine(line))).map((line) => [plainLine(line), line]));
  const fresh = found.filter(({ text }) => !kept.has(plainLine(text)) && !carried.has(plainLine(text)) && !handled.get(kind, keyOf(text))).slice(0, Math.min(MOST_NEW, Math.max(0, MOST_WAITING - carried.size)));
  if (!fresh.length && (waiting.length < 2 && !waiting[0]?.stale || !carried.size)) return { summary: NOTHING_NEW, metrics: { facts: 0, proposalsCreated: 0, ...(waiting[0] && { proposalId: waiting[0].id }) } };
  // In the zone of the schedule. At two at night in Seoul, it is still yesterday in UTC.
  const date = dayIn(getSettings(db).scheduler.timeZone, new Date());
  const path = (kind === "llm-wiki" ? "topics/" : "") + "03-mtm/nightly/" + date + ".md", all = [...carried.values(), ...fresh.map(highlight)];
  // A page that was approved earlier on this day stays as it is, with the new lines after it.
  const before = pages.find((page) => page.path === path)?.content.trimEnd() ?? `# Daily highlights ${date}\n`;
  const write = () => hub.proposeWrite({
    path, layer: "mtm", mode: "replace", content: [before, ...all].join("\n"), baseRevision: currentRevision, replaces: waiting.map(({ id }) => id),
    authorModel: LOCAL_MODEL, provenance: "tool_output", evidenceRefs: [...new Set([...waiting.flatMap(({ evidenceRefs }) => evidenceRefs), ...fresh.map((line) => line.path)])],
  });
  // Somebody can have decided about an earlier one or written another page at that very moment. Then it is worked out anew, once.
  const proposal = await write().catch((error: unknown) => { if (again) return undefined; throw error; });
  if (!proposal) return proposeOnce(call, false);
  // A stop right before this changes nothing: what waits is read from the proposal, too.
  db.transaction(() => { for (const line of all) sqlite.prepare("INSERT OR IGNORE INTO highlight_lines (memory, line) VALUES (?, ?)").run(kind, keyOf(line)); });
  return {
    summary: lines(`Collected ${fresh.length} new lines from ${new Set(fresh.map((line) => line.path)).size} daily notes for your review. No model has judged them.`, !!waiting.length && "They are on one page with what was still waiting for you."),
    metrics: { facts: fresh.length, proposalsCreated: 1, proposalId: proposal.id },
  };
}

function noteDate(note: MemoryExportEntry) {
  return note.path.match(/\d{4}-\d{2}-\d{2}/)?.[0] ?? note.updatedAt;
}

const untrusted: ProvenanceTag[] = ["web", "mail", "contacts", "calendar", "drive", "docs", "sheets", "slides", "forms", "meet", "tasks", "message", "notification", "ocr", "file", "tool_output", "agent_service"];

const pct = (count: number, of: number) => of ? Math.round(count * 10000 / of) / 100 : 0;

async function retrievalEval({ db, hub, signal }: StepCall): Promise<StepResult | null> {
  const run = await runRetrievalEval({ db, hub, signal, ask: (modelId, { check, ...request }) => askAlone(db, { name: "", prompt: "", modelId, onDevice: homePolicy(db).localOnly }, { ...request, usedFor: "retrieval_eval", check }, signal) });
  const { asked, leftOut, made, problem } = run, within = (places: number) => pct(asked.filter(({ rank }) => rank && rank <= places).length, asked.length);
  if (!asked.length && !leftOut.length) {
    if (problem) throw typeof problem === "string" ? new Error(problem) : told(ModelError, problem.key, problem.params);
    return null;
  }
  const fromCases = asked.filter(({ madeBy }) => !madeBy).length, otherLanguage = asked.filter((one) => one.otherLanguage).length;
  return { summary: retrievalSummary(run, within, fromCases, otherLanguage, made), log: retrievalLog(run),
    metrics: { cases: asked.length, top1Pct: within(1), top3Pct: within(3), hit5Pct: within(5), fromCases, otherLanguage, leftOut: leftOut.length } };
}

function retrievalSummary({ asked, leftOut, problem }: RetrievalRun, within: (places: number) => number, fromCases: number, otherLanguage: number, made: number): string {
  const missed = asked.filter(({ rank }) => !rank).length;
  return lines(
    asked.length ? `Top 1 ${within(1)}%, top 3 ${within(3)}%, hit at 5 ${within(5)}% across ${asked.length} queries.` : "No question could be asked.",
    !!asked.length && `${fromCases} of them from your saved cases, ${asked.length - fromCases} written by a model, ${otherLanguage} in another language than the page.`,
    !!missed && `The right page was not found for ${missed}. The list of questions says which.`,
    !!made && `${made} questions are new in this run.`,
    !!leftOut.length && `Left out ${leftOut.length}, because their page has changed or is gone.`,
    !!problem && "The model wrote no more questions. The rest was asked all the same.",
    !!problem && (typeof problem === "string" ? problem : inEnglish(problem)),
  );
}

/** Solum Local writes these answers. It shows whether what is stored is found and quoted, and sends nothing. */
async function groundedAnswers(hub: MemoryHub, signal?: AbortSignal, again = true): Promise<StepResult> {
  const instance = hub.instance(), revision = await standOf(hub);
  const pages = [];
  for (const path of await pathsOf(hub.active)) {
    const page = await readPageOf(hub.active, path);
    if (page?.content.trim()) pages.push(page);
    if (pages.length === 12) break;
  }
  let grounded = 0;
  for (const page of pages) {
    signal?.throwIfAborted();
    const hits = await hub.search((firstLineOf(page.content) ?? page.title).split(/\s+/).slice(0, 6).join(" "), { limit: 5 });
    const { reply } = await generateAssistantReply({
      message: "What does the workspace say about " + page.title + "?",
      modelId: LOCAL_MODEL, contextSnippets: hits.slice(0, 3).map(hit => hit.excerpt), recordStats: { total: 0, tasks: 0, projects: 0, events: 0 },
    });
    const evidence = hits.find(hit => hit.path === page.path)?.excerpt;
    if (evidence && page.content.includes(evidence) && reply.includes(evidence)) grounded++;
  }
  // A page that was changed between the look for it and the answer would count as a wrong answer. It asks nobody, so it is measured anew, once.
  if (again && (hub.instance() !== instance || await standOf(hub) !== revision)) return groundedAnswers(hub, signal, false);
  const rejected = untrusted.filter(tag => !trustedWrite(tag)).length;
  if (rejected !== untrusted.length) throw new Error("Untrusted provenance authorized a memory write");
  return {
    summary: `${grounded}/${pages.length} answers cited stored evidence. Rejected ${rejected} untrusted sources.`,
    metrics: { cases: pages.length, groundedPct: pct(grounded, pages.length), untrustedRejected: rejected, provenanceChecks: untrusted.length },
  };
}

async function answerEval({ db, hub, signal, askLikeHome }: StepCall): Promise<StepResult> {
  const pages = await groundedAnswers(hub, signal), saved = await runEvalCases({ db, ask: askLikeHome, signal });
  if (!saved.cases) return pages;
  return {
    summary: lines(pages.summary, `${saved.passed}/${saved.cases} saved cases passed.`, saved.errors && `${saved.errors} saved cases got no answer.`),
    metrics: { ...pages.metrics, savedCases: saved.cases, savedPassed: saved.passed, savedNotRun: saved.errors }, log: saved.log,
  };
}

async function checkForest(db: OneDb): Promise<StepResult | null> {
  const forest = new ForestAgent(db);
  if (!forest.info()) return null;
  const { checks } = await forest.doctor();
  const count = (state: string) => checks.filter((check) => check.state === state).length;
  const [ok, toDo, failed] = [count("ok"), count("todo"), count("problem")];
  return {
    summary: `The forest has checked itself: ${ok} fine, ${toDo} to do, ${failed} with a problem.`,
    metrics: { checksOk: ok, checksToDo: toDo, checksFailed: failed },
    log: checks.map(({ name, state, evidence }) => `${name}: ${state}\n${evidence}`).join("\n\n"),
    ...(failed && { problem: { key: "The forest has found {count} problems. The log of this step has them.", params: { count: failed } } }),
  };
}

const OUTDATED: SolumText["key"] = "What the job had read was changed or deleted before it went out, so nothing was sent.";
/**
 * Whether a job ended only because what it had read is another one by now. Nothing with that went out then. Where Solum chooses, each
 * program has given that answer, or could not be asked. One that may have got something ends it at once and never comes here.
 */
export function isOutdated(text: SolumText | undefined): boolean {
  if (text?.key !== "No program could answer. {reasons}") return text?.key === OUTDATED;
  const { reasons } = text.params ?? {};
  return Array.isArray(reasons) && reasons.some(({ params }) => typeof params?.reason === "object" && !Array.isArray(params.reason) && isOutdated(params.reason));
}

const PROMPT_RULES = `You answer a prompt that the user has saved in Solum, their own workspace app. It runs on a schedule, so nobody can answer a question.
Reply in the language of the prompt. You have no tools and see nothing of the workspace, so do not claim otherwise.`;

export interface LoneRequest {
  system: string;
  prompt: string;
  about: SentPart[];
  usedFor?: SentUse;
  /** Right before it goes out, also to the next model of the list. */
  check?: (to: Destination) => void;
}

/** One request for which nobody is there to choose or to answer: within the budget, and without what the user keeps of a limit. */
export async function askAlone(db: OneDb, { prompt: wish, modelId, onDevice }: PromptSettings, { system, prompt, about, usedFor = "scheduled_prompt", check }: LoneRequest, signal?: AbortSignal) {
  return runRouted(db, {
    usedFor, about, modelId: workModel(modelId), onDevice, task: classifyTask(wish), role: roleOf(wish, classifyTask(wish)), paced: true, textLength: system.length + prompt.length, bare: true,
    run: async (id, { effort }, send) => {
      // It can stand in an order, and the next one is asked then.
      if (id === LOCAL_MODEL) throw told(ModelError, "Solum Local cannot answer this. Choose another model.");
      const here = (await placeOf(id)).at === "here";
      const { text, usage } = await send({ system, prompt, ...(effort && { effort }) }, { signal, check: (to) => {
        // In a chat, the user can pick a model in spite of the budget. Here nobody is there to do that.
        const { usedUp, limitUsd } = budgetStatus(db);
        if (usedUp && !here) throw told(ModelError, "This month's budget of ${limit} is used up.", { limit: limitUsd });
        check?.(to);
      } });
      return { reply: text, modelUsed: id, ...(usage && { usage }) };
    },
  });
}

/** The models that Solum came to first and that failed or were at a limit, each with the reason. Not those that were not asked for another reason. */
export const switched = (routing: Routing | undefined): string[] => (routing?.skipped ?? []).filter(({ asked, limit }) => asked || limit).map(({ model, reason }) => `Another model was asked instead of ${accountLabel(model)}: ${reason.replace(/\s+/g, " ")}` satisfies string);

/** Nothing but the prompt goes out, not even the user's rules. */
async function ask(call: StepCall): Promise<StepResult> {
  if (call.own) return call.own(call);
  const { reply, modelUsed, routing } = await askAlone(call.db, call.prompt!, { system: PROMPT_RULES, prompt: call.prompt!.prompt, about: [{ kind: "message" }] }, call.signal);
  return { summary: lines(`${accountLabel(modelUsed)} answered with ${reply.length} characters.`, ...switched(routing)), metrics: { answerCharacters: reply.length }, log: reply };
}
