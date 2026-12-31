// The desktop app imports this file too, so nothing here may need Node at run time.

import type { SolumText } from "../texts.js";

/**
 * The models for whisper.cpp that Solum offers. Names, sizes and checksums are those of the makers' own list, read on 31 December 2026 at
 * https://huggingface.co/api/models/ggerganov/whisper.cpp/tree/main and on the page of each file. Without a checksum a model is never used.
 */
export interface SpeechModel {
  id: string;
  /** Its name at the makers, and on the disk. */
  file: string;
  name: string;
  bytes: number;
  sha256: string;
}
/** The first one that is there is used, so the more exact one comes first. */
export const SPEECH_MODELS = [
  { id: "large-v3-turbo-q5_0", file: "ggml-large-v3-turbo-q5_0.bin", name: "Whisper large-v3-turbo", bytes: 574_041_195, sha256: "394221709cd5ad1f40c46e6031ca61bce88931e6e088c188294c6d5a55ffa7e2" },
  { id: "small-q5_1", file: "ggml-small-q5_1.bin", name: "Whisper small", bytes: 190_085_487, sha256: "ae85e4a935d7a567bd102fe55afc16bb595bdb618e11b2fc7591bc08120411bb" },
] as const satisfies readonly SpeechModel[];
/** The one place where they come from. */
export const SPEECH_MODELS_AT = "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/";
export const WHISPER_PAGE = "https://github.com/ggml-org/whisper.cpp/releases";

export interface SpeechModelDownload {
  model: string;
  /** What has come stays when it is stopped or fails, and the next try goes on from there. A finished one is in the list of models. */
  state: "running" | "stopped" | "failed";
  step: "downloading" | "checking";
  doneBytes: number;
  totalBytes: number;
  error?: string;
  errorText?: SolumText;
}
/** What is there of the two parts that a computer without speech recognition of its own needs, and what is missing. */
export interface SpeechSetup {
  ready: boolean;
  /**
   * "used": the user has said yes to it. "found": there is one, and it was only looked at, not started. "refused": there is only one that
   * somebody else could change. "unusable": the user has said yes, and then it was not whisper.cpp, or too old.
   */
  program: "used" | "found" | "refused" | "unusable" | "missing";
  /** Where it is, whole. */
  path?: string;
  /** Of one that was found: the SHA-256 of the file. The yes is for both. */
  digest?: string;
  /** The yes was for another file. */
  changed?: true;
  /** Of a refused one: the file or folder that others can change. With `unsure`, nobody can say who can, as in some places on Windows. */
  open?: string;
  unsure?: true;
  /** Where Solum looks besides the usual places, for a program that somebody puts there by hand. */
  folder: string;
  /** `there`: it is here, and it is the very file that its makers list. */
  models: { id: string; name: string; bytes: number; there: boolean; /** Of a download that has not ended. */ partBytes: number }[];
  freeBytes: number | null;
  download?: SpeechModelDownload;
}
