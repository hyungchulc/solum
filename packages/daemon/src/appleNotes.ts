import { AppleNotes, assertExecutionAllowed, type ConflictChoice, type ImportTarget } from "@solum/core";
import type { SolumContext } from "./app.js";
import { InputError, optString, optStrings, reqEnum, reqString, type Input } from "./validate.js";

/**
 * Notes of the Notes app on this Mac (#491), for the user in the app. No agent and no job gets here, and Home only over `homeConnected.ts`. Each of these but the
 * first needs the header of `startsPrograms`, because it starts osascript. What the user allows or takes back is in the audit log,
 * without the name of a folder or of a note.
 */
export interface Call { ctx: SolumContext; body: Input; signal: AbortSignal }

const UI_ACTOR = "desktop_ui";
export const allow = ({ db }: SolumContext, target: string) => assertExecutionAllowed({ action: "settings_change", target, provenance: "user_direct", actor: UI_ACTOR }, (decision) => db.recordAudit({ ...decision, actor: UI_ACTOR }));

/** One for all requests, because it knows what is being read. It asks Notes nothing by itself. */
export const appleNotesOf = (ctx: SolumContext) => (ctx.appleNotes ??= new AppleNotes(ctx.db));
/** It ends with the window that asked, and with solumd. */
export const until = ({ ctx, signal }: Call) => (ctx.closing ? AbortSignal.any([signal, ctx.closing.signal]) : signal);
export const ids = (body: Input, field: string) => {
  const list = optStrings(body, field);
  if (!list) throw new InputError(`${field} must be a list of ids.`);
  return list;
};
const chosen = ({ ctx, body }: Call): [ImportTarget, string[], ConflictChoice] =>
  [{ db: ctx.db, memory: ctx.memoryHub.active, instance: ctx.memoryHub.instance() }, ids(body, "notes"), reqEnum(body, "conflicts", ["skip", "copy"] as const)];

export const appleNotesStatus = ({ ctx }: Call) => ({ status: appleNotesOf(ctx).status() });

/** The first time, macOS asks the user whether Solum may use Notes. */
export async function appleNotesFolders(call: Call) {
  allow(call.ctx, "ask Apple Notes on this Mac for the names of its folders");
  const folders = await appleNotesOf(call.ctx).folders(until(call));
  return { folders, status: appleNotesOf(call.ctx).status() };
}

export async function chooseAppleNotesFolders({ ctx, body }: Call) {
  const folders = ids(body, "folders");
  allow(ctx, `read notes in ${new Set(folders).size} folders of Apple Notes, and in no other`);
  return { status: await appleNotesOf(ctx).choose(folders) };
}

export const searchAppleNotes = async (call: Call) => ({ hits: await appleNotesOf(call.ctx).search(optString(call.body, "query") ?? "", until(call)) });
export const previewAppleNotes = (call: Call) => appleNotesOf(call.ctx).preview(...chosen(call), until(call));
export const copyAppleNotes = async (call: Call) => ({ result: await appleNotesOf(call.ctx).copy(...chosen(call), reqString(call.body, "receipt"), until(call)) });

export async function stopAppleNotes({ ctx }: Call) {
  await appleNotesOf(ctx).stop();
  return { status: appleNotesOf(ctx).status() };
}

export async function disconnectAppleNotes({ ctx }: Call) {
  allow(ctx, "read nothing of Apple Notes any more and forget the chosen folders");
  return { status: await appleNotesOf(ctx).disconnect() };
}
