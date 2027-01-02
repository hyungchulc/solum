import type { SpeechFailure } from "../meetings/meetingCompletion.js";
import type { FileKind, Unread } from "./read.js";

/** Why there is nothing of a file: as its reader has found, or because of where Solum runs and how. */
export type Unseen = Unread | /** Only the app on a Mac reads this kind. */ "elsewhere" | /** Nothing may be on the disk now, and this kind is read only from a file. */ "incognito" | /** Nobody here can write down what is said. */ "unheard" | /** A large folder has others before it. */ "many" | "failed";
/** In a file of this kind there is something to hear. */
export const isHeard = (kind: FileState["kind"] | undefined): kind is "sound" | "film" => kind === "sound" || kind === "film";

/** How far Solum is with a file that is attached. */
export interface FileState {
  kind: FileKind | "folder"; reading?: true;
  /** Of a long sound, how much is written down. */
  doneMs?: number; totalMs?: number;
  /** Nothing of it can be read, and why. With `unheard`, also why nobody could write down what is said. */
  why?: Unseen; speech?: SpeechFailure;
}
/** What was read in it, for whoever wants to look at that. */
export interface FileWords { kind: FileState["kind"]; text: string; why?: Unseen; cut?: true; seconds?: number; language?: string }
