import path from "node:path";
import { assertNotIncognito, exportNotes, importChats, importNotes, isIncognito, LANGUAGES, noteImport, previewChats, previewImport, writeFolder, writeZip, type ImportKind, type ImportOptions, type ImportSource, type ImportTarget } from "@solum/core";
import type { SolumContext } from "./app.js";
import { refuse } from "./refuse.js";
import { InputError, optBoolean, optCount, optEnum, optString, reqEnum, reqString, type Input } from "./validate.js";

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
  const options: ImportOptions = { destination: reqEnum(body, "destination", ["records", "memory"]), conflicts: reqEnum(body, "conflicts", ["skip", "copy"]) }, language = optEnum(body, "language", LANGUAGES);
  if (language) options.language = language;
  if (options.destination === "memory") ctx.memoryHub.requireReachable();
  const notion = optString(body, "notion");
  if (notion !== undefined && (body.path !== undefined || body.files !== undefined)) throw new InputError("Give only one of path, files and notion.");
  return [{ db: ctx.db, memory: ctx.memoryHub.active, instance: ctx.memoryHub.instance() }, notion === undefined ? sourceOf(body) : { notion: ctx.notionImport.source(notion) }, options];
}

export async function previewNotes(ctx: SolumContext, body: Input) {
  return { preview: await previewImport(...placeOf(ctx, body)) };
}

/** An import that a crash cuts off is known at the next start then. In an incognito session it is refused, and nothing is written. */
async function noted<T>({ db }: SolumContext, what: ImportKind, work: () => Promise<T>): Promise<T> {
  const ended = isIncognito(db) ? () => {} : noteImport(db.workspaceDir, what);
  try { return await work(); } finally { ended(); }
}

export async function bringNotes(ctx: SolumContext, body: Input) {
  const place = placeOf(ctx, body), receipt = reqString(body, "receipt"), notion = optString(body, "notion"), { views } = body;
  if (views !== undefined && !(Array.isArray(views) && views.every((view) => typeof view === "string"))) throw new InputError("views must be a list of texts.");
  const result = await noted(ctx, "notes", () => importNotes(...place, receipt, views as string[] | undefined));
  if (notion !== undefined && !result.failed.length) ctx.notionImport.release(notion);
  return { result };
}

/** Begins to read a workspace of Notion. What comes is looked at and imported like notes from anywhere else, with `notion` as the source. */
export function readFromNotion(ctx: SolumContext, body: Input) {
  requireWorkspace(ctx, body);
  assertNotIncognito(ctx.db);
  return { reading: ctx.notionImport.start(reqString(body, "token"), optBoolean(body, "everyComment") ?? false) };
}

/** Chats from the export of another app. */
export async function previewChatImport(ctx: SolumContext, body: Input) {
  requireWorkspace(ctx, body);
  return { preview: await previewChats(ctx.db, sourceOf(body)) };
}

export async function bringChats(ctx: SolumContext, body: Input) {
  requireWorkspace(ctx, body);
  const source = sourceOf(body), receipt = reqString(body, "receipt");
  return { result: await noted(ctx, "chats", () => importChats(ctx.db, source, receipt)) };
}

/** A zip for the app to save, or a new folder on this computer. `most` is what the app can save, when that is less. */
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
  const tooMuch = () => refuse(413, "This is too much for a zip file here. Give a new folder on this computer instead."), most = optCount(body, "most") ?? MAX_DOWNLOAD_BYTES;
  if (files.reduce((sum, { bytes }) => sum + bytes.byteLength, 0) > MAX_DOWNLOAD_BYTES) throw tooMuch();
  const zip = writeZip(files);
  if (zip.byteLength > most) throw tooMuch();
  return { ...counts, zipBase64: zip.toString("base64") };
}
