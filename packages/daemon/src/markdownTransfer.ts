import {
  exportMarkdown,
  previewImport,
  runImport,
  writeFolder,
  zipFiles,
  type ConflictChoice,
  type ImportDestination,
  type ImportSource,
  type MemoryLayer,
} from "@solum/core";
import type { SolumContext } from "./app.js";
import { InputError, optBoolean, optEnum, optString, type Input } from "./validate.js";

const DESTINATIONS = ["records", "memory"] as const;
const CONFLICTS = ["skip", "copy"] as const;
const LAYERS = ["xltm", "ltm", "mtm", "stm", "daily", "wiki"] as const;

function sourceOf(body: Input): ImportSource {
  const sourcePath = optString(body, "path");
  const files = body.files;
  if (sourcePath !== undefined && files !== undefined) throw new InputError("Give either path or files.");
  if (sourcePath !== undefined) return { path: sourcePath };
  if (!Array.isArray(files) || !files.length) throw new InputError("Choose a folder or a zip file.");
  if (files.length > 20_000) throw new InputError("Too many files.");
  return {
    files: files.map((file, index) => {
      if (typeof file !== "object" || file === null) throw new InputError("files[" + index + "] must be an object.");
      const { path, contentBase64 } = file as Record<string, unknown>;
      if (typeof path !== "string" || typeof contentBase64 !== "string") throw new InputError("files[" + index + "] needs path and contentBase64.");
      return { path, contentBase64 };
    }),
  };
}

function optionsOf(body: Input) {
  return {
    destination: (optEnum(body, "destination", DESTINATIONS) ?? "records") as ImportDestination,
    conflicts: (optEnum(body, "conflicts", CONFLICTS) ?? "skip") as ConflictChoice,
    layer: optEnum(body, "layer", LAYERS) as MemoryLayer | undefined,
  };
}

const contextOf = (ctx: SolumContext) => ({ db: ctx.db, memory: ctx.memoryHub.active, workspaceDir: ctx.workspaceDir });

export async function previewMarkdownImport(ctx: SolumContext, body: Input) {
  await ctx.followSettings();
  return { preview: await previewImport(contextOf(ctx), sourceOf(body), optionsOf(body)) };
}

export async function importMarkdown(ctx: SolumContext, body: Input) {
  await ctx.followSettings();
  return { result: await runImport(contextOf(ctx), sourceOf(body), optionsOf(body)) };
}

/** A zip to download, or files written into a new folder on this computer. */
export async function exportMarkdownNotes(ctx: SolumContext, body: Input) {
  await ctx.followSettings();
  const ids = body.ids;
  if (ids !== undefined && (!Array.isArray(ids) || ids.some((id) => typeof id !== "string"))) throw new InputError("ids must be a list of record ids.");
  const records = optBoolean(body, "records") ?? true;
  const memory = optBoolean(body, "memory") ?? false;
  if (!records && !memory) throw new InputError("Choose records, memory pages, or both.");
  const exported = await exportMarkdown(contextOf(ctx), { ...(ids && { ids: ids as string[] }), records, memory });
  const target = optString(body, "targetPath");
  if (target !== undefined) {
    const written = await writeFolder(target, exported.files);
    return { records: exported.records, pages: exported.pages, files: written, targetPath: target };
  }
  return { records: exported.records, pages: exported.pages, files: exported.files.length, zipBase64: zipFiles(exported.files).toString("base64") };
}
