import { diskFolderOf } from "../capture/captureConsent.js";
import type { OneDb } from "../db/oneDb.js";
import { workspaceKey } from "../db/workspaceKey.js";

/** The user's yes to the whisper.cpp that turns recordings into text (#828): this workspace, on this disk, and this very file. No export, sync or restore takes it along. */
export const SPEECH_PROGRAM_KEY = "speech.program";

export interface SpeechProgramChoice {
  /** The whole path that the window has shown. */
  path: string;
  /** The SHA-256 of the file at that moment. */
  digest: string;
  since: string;
  /** What it said that it can do when it was started for the first time, so that no later start of Solum has to ask it again. */
  quiet: boolean;
  noGpu: boolean;
}

export function speechProgramChoice(db: OneDb): SpeechProgramChoice | undefined {
  const { workspace, folder, path, digest, since, quiet, noGpu } = db.getSetting<Partial<SpeechProgramChoice & { workspace: string; folder: string }>>(SPEECH_PROGRAM_KEY) ?? {};
  if (typeof path !== "string" || typeof digest !== "string" || typeof since !== "string" || workspace !== workspaceKey(db) || folder !== diskFolderOf(db)) return undefined;
  return { path, digest, since, quiet: quiet === true, noGpu: noGpu === true };
}

/** Only where the user has seen the path. Nothing takes it back. */
export function chooseSpeechProgram(db: OneDb, choice?: Omit<SpeechProgramChoice, "since">, now = new Date()): void {
  if (choice) db.setSetting(SPEECH_PROGRAM_KEY, { ...choice, since: now.toISOString(), workspace: workspaceKey(db), folder: diskFolderOf(db) });
  else db.sqlite.prepare("DELETE FROM settings WHERE key = ?").run(SPEECH_PROGRAM_KEY);
}
