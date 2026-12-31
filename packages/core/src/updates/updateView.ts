import type { SolumText } from "../texts.js";
import type { UpdateChannel, UpdateRelease } from "./updateCheck.js";

// What solumd tells the window about updates. Only types, because the window takes them from here too.

/** What is new, for the user to read. */
export interface UpdateNews { version: string; notes: string; notesIn?: UpdateRelease["notesIn"]; publishedAt: string }
export interface UpdateView {
  /** The version that runs. */
  version: string;
  /** Whether this build has a place for updates. Without one nothing below ever happens. */
  offered: boolean;
  channel: UpdateChannel;
  checkedAt?: string;
  /** Newer than what runs. `bytes` is missing where the release has no file for this computer. `wentBack` when the user has had it before. */
  found?: UpdateNews & { bytes?: number; /** On Linux: where to get it. */ page?: string; wentBack?: true };
  phase: "idle" | "checking" | "downloading" | "ready";
  doneBytes?: number;
  problem?: { error: string; errorText?: SolumText };
  /** After an update, until the user has seen it. */
  news?: UpdateNews & { from: string };
}
/** What the app needs to put it in place. `dataFormat` is the newest form of a database that the version of now can read. */
export interface ReadyUpdate { version: string; sha256: string; size: number; dataFormat: number; backup?: string }
