import {
  cleanUpDictation, getSettings, incognitoSession, QUICK_WRITE_LIMITS, quickWrite, QuickWriteHistory, snapshotChatMemory,
  type QuickWriteApp, type QuickWriteEntry, type QuickWriteKind, type QuickWriteState, type QuickWritten,
} from "@solum/core";
import type { SolumContext } from "./app.js";
import { asObject, InputError, optBoolean, optString, reqEnum, reqString, type Input } from "./validate.js";

/**
 * Quick write (#185): what its small window asks solumd for. The window hears, reads the other app and inserts by itself, through the
 * Mac app. Here is only the model, which gets no tools, and the list of what was inserted.
 *
 * - `GET /api/quick-write` is what that window needs of the settings, and nothing else of the workspace. It is read at every press.
 * - `POST /api/quick-write` writes a text. `POST /api/quick-write/clean-up` sets the punctuation of dictated words.
 * - `/api/quick-write/history` keeps, shows and empties the list.
 */
interface Call { ctx: SolumContext; body: Input; signal: AbortSignal }

export function quickWriteState({ ctx }: Call): QuickWriteState {
  const { general, appearance, privacy } = getSettings(ctx.db);
  return {
    workspaceKey: ctx.workspaceKey, general, appearance, excludeApps: privacy.excludeApps, privateMode: privacy.privateMode,
    speaksHere: ctx.nativeSpeech?.hears === true, incognito: !!incognitoSession(ctx.db),
  };
}

/** Refused when it is longer and not cut, because a part of it can miss the word that the user excludes. */
function text(body: Input, key: string, most: number): string {
  const value = optString(body, key) ?? "";
  if (value.length > most) throw new InputError(`${key} must have at most ${most} characters.`);
  return value;
}
function appOf(body: Input): QuickWriteApp {
  const app = asObject(body.app, "app"), named = { id: text(app, "id", 300), name: text(app, "name", 200) };
  // One that nobody can name may be one that the user keeps Solum out of.
  if (!named.id && !named.name) throw new InputError("app must have an id or a name.");
  return named;
}

export async function writeQuickly({ ctx, body, signal }: Call): Promise<QuickWritten> {
  const reads = incognitoSession(ctx.db)?.reads ?? true;
  return quickWrite(ctx.db, {
    // The selection has a limit that the user is told about.
    request: text(body, "request", QUICK_WRITE_LIMITS.request), selection: optString(body, "selection") ?? "", editable: optBoolean(body, "editable") ?? false,
    draft: text(body, "draft", QUICK_WRITE_LIMITS.draft), window: text(body, "window", QUICK_WRITE_LIMITS.window), app: appOf(body),
  }, {
    signal,
    // By words, on this computer. A memory plugin is code of somebody else, and gets nothing that was read in another app.
    ...(reads && { memory: async (words: string, limit: number) => (await snapshotChatMemory(ctx.memoryHub, words, () => false).catch((error: Error) => {
      // The text can be written without it.
      console.error(`Quick write went on without the memory: ${error.message}`);
    }))?.hits.slice(0, limit) ?? [] }),
  });
}

export const cleanUpQuickly = ({ ctx, body, signal }: Call): Promise<QuickWritten> => cleanUpDictation(ctx.db, { words: reqString(body, "words"), app: appOf(body) }, { signal });

export const quickWrites = ({ ctx }: Call): { entries: QuickWriteEntry[] } => ({ entries: new QuickWriteHistory(ctx.db).list() });
export const forgetQuickWrites = ({ ctx }: Call): { removed: number } => ({ removed: new QuickWriteHistory(ctx.db).clear() });
/** After it was inserted or copied. */
export function keepQuickWrite({ ctx, body }: Call): { kept: boolean } {
  const { general } = getSettings(ctx.db), kind = reqEnum<QuickWriteKind>(body, "kind", ["dictate", "write"]);
  return { kept: general.quickWrite && new QuickWriteHistory(ctx.db).add({ kind, app: appOf(body).name, request: text(body, "request", QUICK_WRITE_LIMITS.request), result: text(body, "result", QUICK_WRITE_LIMITS.result) }) };
}
