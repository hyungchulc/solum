import { DriveError, DriveReader, type DriveFileMetadata } from "./drive.js";
import { GoogleRefusal, type GoogleConnection } from "./google.js";
import { PICKED_DRIVE_FILE_LIMITS, PickedDriveFilesError, type PickedDriveFiles } from "./pickedDriveFiles.js";

/**
 * Picking files in Google Drive (#521): the browser opens Google's own picker (`GoogleConnection.pickAtGoogle`), and
 * each file that comes back is looked up with the account that is connected here before its id, name and type are kept.
 * The browser only brings ids. A file that this account cannot read, such as one picked while another Google account
 * was open there, is not kept, and the user hears how many those were.
 *
 * Where a pick stands is only in memory, in fixed words and counts: no id, name or address of a file is in it.
 */

/** `closed`: ended at Google without a choice. `late`: nobody came back in time. `none`: no file came with the answer. */
export type DrivePickEnd = "closed" | "late" | "stopped" | "none" | "failed";
export interface DrivePickState {
  state: "waiting" | "done" | "failed";
  /** While it waits: until when. */
  until?: string;
  why?: DrivePickEnd;
  /** Files that are kept now because of this pick, also ones that were there before. */
  added?: number;
  /** Files that this account could not read, or that are in the trash. */
  unread?: number;
  /** Files beyond the most that a workspace keeps. */
  over?: number;
}

const PICK_MS = 10 * 60_000;
/** Lookups at one time. The page in the browser waits for the last one. */
const TOGETHER = 5;

export class DrivePick {
  private now?: DrivePickState;
  private ended?: AbortController;

  constructor(private readonly google: GoogleConnection, private readonly files: PickedDriveFiles, private readonly within = PICK_MS) {
    if (!google.ownsSelections(files)) throw new TypeError("Picked files belong to another Google connection.");
  }

  /** Where the last pick stands. Missing when there was none since the start. */
  state(): DrivePickState | undefined { return this.now; }

  /** Opens nothing itself: the user opens `address`. A pick that still waits ends first. */
  async begin(current: () => boolean = () => true): Promise<{ address: string; until: string }> {
    this.stop();
    const ended = this.ended = new AbortController(), until = new Date(Date.now() + this.within).toISOString();
    let late = false;
    const timer = setTimeout(() => { late = true; ended.abort(new Error("Nobody came back from Google in time.")); }, this.within);
    timer.unref();
    const mine = () => this.ended === ended;
    try {
      const { address, picked } = await this.google.pickAtGoogle(ended.signal);
      if (!mine()) throw new Error("This choice of files was ended.");
      this.now = { state: "waiting", until };
      void picked.then(async ({ ids, show }) => {
        let state: DrivePickState;
        try { state = await this.keep(ids, ended.signal, () => mine() && current()); }
        catch (error) { show(false); throw error; }
        show(state.state === "done");
        if (mine()) this.now = state;
      }).catch((error: unknown) => {
        if (mine()) this.now = { state: "failed", why: late ? "late" : error instanceof GoogleRefusal && error.code === "access_denied" ? "closed" : ended.signal.aborted ? "stopped" : "failed" };
      }).finally(() => { clearTimeout(timer); if (mine()) this.ended = undefined; });
      return { address, until };
    } catch (error) {
      clearTimeout(timer);
      if (mine()) this.ended = undefined;
      throw error;
    }
  }

  /** Ends a pick that waits. What was kept before stays. */
  stop(): void {
    const waiting = this.ended;
    this.ended = undefined;
    if (!waiting) return;
    this.now = { state: "failed", why: "stopped" };
    waiting.abort(new Error("This choice of files was ended."));
  }

  private async keep(ids: string[], signal: AbortSignal, current: () => boolean): Promise<DrivePickState> {
    if (!ids.length) return { state: "failed", why: "none" };
    const drive = new DriveReader(this.google), lease = this.google.lease().signal, asked = ids.slice(0, PICKED_DRIVE_FILE_LIMITS.maxFiles);
    const found: (DriveFileMetadata | undefined)[] = [];
    for (let at = 0; at < asked.length; at += TOGETHER) {
      found.push(...await Promise.all(asked.slice(at, at + TOGETHER).map(async (id) => {
        try { return await drive.getFileMetadata(id, { signal }); }
        catch (error) {
          // This one file, not the sign-in, the setup or the network.
          if (error instanceof DriveError && error.status === 404) return undefined;
          throw error;
        }
      })));
      signal.throwIfAborted();
    }
    // Nothing is kept before all of them are looked up, so a failure on the way leaves the list as it was.
    lease.throwIfAborted();
    if (!current()) throw new Error("This choice of files was ended.");
    let added = 0, unread = 0, over = ids.length - asked.length;
    for (const [n, file] of found.entries()) {
      if (!file || file.trashed) { unread++; continue; }
      // The id that was asked for, which is the one that a later read asks with.
      try { this.files.pick({ fileId: asked[n]!, ...(file.name !== undefined && { name: file.name }), ...(file.mimeType !== undefined && { mimeType: file.mimeType }) }); added++; }
      catch (error) { if (!(error instanceof PickedDriveFilesError)) throw error; over++; }
    }
    return { state: added ? "done" : "failed", ...(!added && { why: "none" as const }), added, unread, over };
  }
}
