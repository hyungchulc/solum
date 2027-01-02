import { beginIncognito, endIncognito, INCOGNITO_FILE_BYTES, INCOGNITO_KEY, incognitoSession, isIncognito, readSettingFromDatabase, RecordSearch, Recordings, type OneDb, type AttachmentMeta, type Discarded, type IncognitoEnded, type IncognitoState } from "@solum/core";
import { expireCall, type SolumContext } from "./app.js";
import { existingHomeConversation } from "./homeConversation.js";
import { NEXT_HELD } from "./homeNext.js";
import { refuse } from "./refuse.js";
import { optBoolean, reqString, type Input } from "./validate.js";

export function incognitoState({ db, incognito }: SolumContext): IncognitoState {
  const session = incognitoSession(db);
  return { ...(session && { session: { ...session, ...(session.since < incognito.startedAt && { restarted: true as const }) } }), chats: incognito.list(), holds: incognito.counts(), mark: `${session?.id ?? ""}:${incognito.version}` };
}

/**
 * From the first line on, nothing new is written, because every write asks for the session itself. What was at work ends as if the user
 * had ended it: what a recording or an import has brought until then stays.
 */
export async function enterIncognito({ ctx, body }: { ctx: SolumContext; body: Input }): Promise<{ incognito: IncognitoState; ended: IncognitoEnded }> {  const { db } = ctx, before = incognitoSession(db), reads = optBoolean(body, "reads") ?? before?.reads ?? true, ended: IncognitoEnded = { recording: false, import: false, jobs: 0, calls: 0 };
  if (!before) {
    const recordings = new Recordings(db), running = recordings.state();
    try {
      if (running) { recordings.end(running.recordId); ended.recording = true; }
    } catch (error) {
      // It gets no more sound either way, and can be ended later.
      console.error(`The recording could not be ended: ${(error as Error).message}`);
    }
  }
  beginIncognito(db, reads);
  ctx.nativeCaptureRuntime?.follow();
  // A Task approval is of the moment it was given: nothing approved before this session starts in it, and nothing
  // approved inside it starts after, so moving the revision on is what makes "wait until you leave" also mean
  // "ask again when you come back".
  invalidateTaskApprovals(db);
  if (!before) {
    // Every turn of the shared conversation that was on its way is stopped here. Nothing of the session goes into that conversation,
    // and its rows are not written until the session is over.
    for (const { controller } of existingHomeConversation(ctx)?.attempts.values() ?? []) controller.abort();
    for (const id of [...ctx.toolRuns.keys()]) { expireCall(ctx, id); ended.calls++; }
    ctx.chatQueue.rest();
    ctx.channels.forget();
    ended.jobs = ctx.scheduler.rest();
    await ctx.calendars.rest();
    await ctx.repriseImport.stopLooking();
    const running = ctx.repriseImport.current();
    if (running?.running) { await ctx.repriseImport.stop(running.id); ended.import = true; }
    // What is saved already gets into the index for the search now, so that a search in the session has nothing to write.
    else void new RecordSearch(db).catchUp(ctx.incognito.signal).catch((error: Error) => console.error(`The search index: ${error.message}`));
  }
  return { incognito: incognitoState(ctx), ended };
}

/** A session goes on when its database was damaged and another one has taken its place, as far as the damaged one can still be read. */
export function carryIncognito(db: OneDb, damaged: string): void {
  if (!isIncognito(db) && readSettingFromDatabase(damaged, INCOGNITO_KEY)) db.setSetting(INCOGNITO_KEY, readSettingFromDatabase(damaged, INCOGNITO_KEY));
}

/** `mark` comes with what the user has seen and agreed to discard. */
export function leaveIncognito({ ctx, body }: { ctx: SolumContext; body: Input }): { incognito: IncognitoState; discarded: Discarded } {
  const { session, mark } = incognitoState(ctx);
  if (!session) throw refuse(409, "Solum is not incognito any more.");
  if (reqString(body, "mark") !== mark) throw refuse(409, "Something has changed in incognito since you looked, so nothing was discarded. Look again.");
  // In this order, so that no answer on its way finds a workspace that takes it. After a stop in between, the session is still on.
  const discarded = ctx.incognito.discardAll();
  endIncognito(ctx.db);
  ctx.nativeCaptureRuntime?.follow();
  invalidateTaskApprovals(ctx.db);
  settleHome(ctx);
  existingHomeConversation(ctx)?.free?.();
  ctx.taskLifecycle?.settleAnswers();
  return { incognito: incognitoState(ctx), discarded };
}

/** The turns of the shared conversation that the session stopped are settled now that their rows may be written again. */
function settleHome(ctx: SolumContext): void {
  const home = existingHomeConversation(ctx);
  // They were sent before the session, and time has passed since.
  home?.store.next.holdAll(NEXT_HELD.incognito);
  for (const attempt of [...home?.attempts.values() ?? []]) {
    if (attempt.waiting) expireCall(ctx, attempt.waiting.id);
    if (home!.attempts.has(attempt.id)) home!.end(attempt, false);
  }
}

/**
 * Moves the Task policy revision on, which holds every Task admitted under the old one (`policy_changed`) and ends the
 * approval of a running one at its next per-worker dispatch check. Only when the workspace has Task tables at all.
 */
function invalidateTaskApprovals(db: OneDb): void {
  if (!db.sqlite.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'task_api_policy'").get()) return;
  db.sqlite.prepare("UPDATE task_api_policy SET revision = revision + 1 WHERE singleton = 1").run();
}

/** A file for an incognito chat. It is never on the disk. */
export function attachHere({ incognito }: SolumContext, file: { name: string; mimeType?: string; kind?: AttachmentMeta["kind"]; bytes: Buffer }): AttachmentMeta {
  const meta = incognito.attach(file);
  if (!meta) throw refuse(413, "The files of incognito chats are only in memory, and there is no room for more than {megabytes} MB. End a chat, or leave files out.", { megabytes: INCOGNITO_FILE_BYTES / 1024 / 1024 });
  return meta;
}
