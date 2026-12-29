import path from "node:path";
import { exportNotes, importChats, importNotes, previewChats, previewImport, writeFolder, writeZip, type ImportOptions, type ImportSource, type ImportTarget } from "@solum/core";
import type { SolumContext } from "./app.js";
import { refuse } from "./refuse.js";
import { InputError, optBoolean, optString, reqEnum, reqString, type Input } from "./validate.js";

/** For a zip that goes through the app. It is one text in one answer, and those have a limit of their own. */
const MAX_DOWNLOAD_BYTES = 200 * 1024 * 1024;

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

function sourceOf(body: Input): ImportSource {
  const folder = optString(body, "path"), { files } = body;
  if ((folder === undefined) === (files === undefined)) throw new InputError("Give either path or files.");
  if (folder !== undefined) return { path: folder };
  if (!Array.isArray(files) || !files.length) throw new InputError("files must be a non-empty list.");
  return {
    files: files.map((file: unknown) => {
      if (!isObject(file) || typeof file.path !== "string" || typeof file.contentBase64 !== "string") throw new InputError("Each file needs path and contentBase64.");
      return { path: file.path, contentBase64: file.contentBase64 };
    }),
  };
}

/** What the app shows is of one workspace. Nothing goes into or out of another one that it does not know of yet. */
export function requireWorkspace(ctx: SolumContext, body: Input) {
  if (reqString(body, "workspace") !== ctx.workspaceDir) throw refuse(409, "Solum has another workspace open now, so nothing was imported or exported.");
}

/** The memory in use and its connection, taken together, so that everything after goes to this one. */
function placeOf(ctx: SolumContext, body: Input): [ImportTarget, ImportSource, ImportOptions] {
  requireWorkspace(ctx, body);
  const options: ImportOptions = { destination: reqEnum(body, "destination", ["records", "memory"]), conflicts: reqEnum(body, "conflicts", ["skip", "copy"]) };
  if (options.destination === "memory") ctx.memoryHub.requireReachable();
  return [{ db: ctx.db, memory: ctx.memoryHub.active, instance: ctx.memoryHub.instance() }, sourceOf(body), options];
}

export async function previewNotes(ctx: SolumContext, body: Input) {
  return { preview: await previewImport(...placeOf(ctx, body)) };
}

export async function bringNotes(ctx: SolumContext, body: Input) {
  return { result: await importNotes(...placeOf(ctx, body), reqString(body, "receipt")) };
}

/** Chats from the export of another app. */
export async function previewChatImport(ctx: SolumContext, body: Input) {
  requireWorkspace(ctx, body);
  return { preview: await previewChats(ctx.db, sourceOf(body)) };
}

export async function bringChats(ctx: SolumContext, body: Input) {
  requireWorkspace(ctx, body);
  return { result: await importChats(ctx.db, sourceOf(body), reqString(body, "receipt")) };
}

/** A zip for the app to save, or a new folder on this computer. */
export async function takeNotes(ctx: SolumContext, body: Input) {
  requireWorkspace(ctx, body);
  const { ids } = body, records = optBoolean(body, "records") ?? false, folder = optString(body, "folder");
  if (ids !== undefined && !(Array.isArray(ids) && ids.every((id) => typeof id === "string"))) throw new InputError("ids must be a list of record ids.");
  if (optBoolean(body, "memory")) ctx.memoryHub.requireReachable();
  const { files, ...counts } = await exportNotes(ctx.db, { records, ...(ids && { ids: ids as string[] }), ...(body.memory === true && { memory: ctx.memoryHub.active }) });
  if (folder !== undefined) {
    await writeFolder(folder, files);
    return { ...counts, folder: path.resolve(folder) };
  }
  if (files.reduce((sum, { bytes }) => sum + bytes.byteLength, 0) > MAX_DOWNLOAD_BYTES) throw refuse(413, "This is too much for a zip file here. Give a new folder on this computer instead.");
  return { ...counts, zipBase64: writeZip(files).toString("base64") };
}
