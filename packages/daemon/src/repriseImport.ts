import { randomUUID } from "node:crypto";
import { dirname } from "node:path";
import {
  noteImport, readRecoveryKey, RecordSearch, repriseLibraryAt, textOf, told, withRepriseLibrary,
  type OneDb, type RepriseFiles, type RepriseImportState, type RepriseMigrationOptions, type RepriseMigrationReport,
} from "@solum/core";

/** A large import can have thousands, such as when the folder of the pictures is gone. */
const PROBLEMS_SHOWN = 50;

export type Migrate = (sourcePath: string, more: Pick<RepriseMigrationOptions, "files" | "signal" | "onProgress">) => Promise<RepriseMigrationReport>;

/**
 * The import of a library. It goes on when the window that began it is closed. It lives only in memory, with the recovery key: after a
 * stop of solumd the user begins it again, and it goes on from what is there.
 */
export class RepriseImport {
  private state: RepriseImportState | undefined;
  private stopping = new AbortController();
  private done: Promise<void> = Promise.resolve();
  private closed = false;

  constructor(private readonly db: OneDb) {}

  /** The last one, also after it has ended. */
  current(): RepriseImportState | null {
    if (!this.state) return null;
    const { report } = this.state;
    return { ...this.state, problems: report.errors.length, report: { ...report, errors: report.errors.slice(0, PROBLEMS_SHOWN) } };
  }

  start({ sourcePath, recoveryKey, withFiles }: { sourcePath: string; recoveryKey?: string; withFiles: boolean }, migrate: Migrate): RepriseImportState {
    if (this.closed || this.state?.running) throw told(Error, "Stale request: an import from Reprise is running already.");
    // A typing mistake is said at once.
    if (recoveryKey) readRecoveryKey(recoveryKey);
    const { signal } = (this.stopping = new AbortController());
    const state: RepriseImportState = this.state = {
      id: randomUUID(), running: true, step: "opening", withFiles, problems: 0,
      report: { sourcePath, scanned: 0, imported: 0, filteredByExcludeApps: 0, indexedInMemory: 0, errors: [] },
    };
    // The path that the user gave, not the one of the copy.
    const onProgress = (report: RepriseMigrationReport) => { state.report = { ...report, sourcePath }; };
    const read = async (path: string, files: RepriseFiles) => {
      state.step = "reading";
      onProgress(await migrate(path, { signal, onProgress, ...(withFiles && { files }) }));
    };
    const ended = noteImport(this.db.workspaceDir, "reprise");
    this.done = (async () => {
      try {
        if (recoveryKey) await withRepriseLibrary({ source: sourcePath, recoveryKey, db: this.db, signal }, read);
        else await read(sourcePath, { root: dirname(await repriseLibraryAt(sourcePath)) });
        // Otherwise the first search after a large import would have to wait for it. After a stop it does.
        state.step = "finishing";
        await new RecordSearch(this.db).catchUp(signal);
      } catch (error) {
        if (signal.aborted) state.report = { ...state.report, stopped: true };
        else {
          const missing = (error as NodeJS.ErrnoException).code === "ENOENT", text = textOf(error);
          state.error = missing ? "Not found." : (error as Error).message;
          if (text && !missing) state.errorText = text;
        }
      } finally {
        state.running = false;
        ended();
      }
    })();
    return this.current()!;
  }

  /** Resolves when nothing is written any more. What has come stays. A window that has not seen the end of its import stops no newer one. */
  async stop(id: string): Promise<RepriseImportState | null> {
    if (this.state?.id !== id) throw told(Error, "Stale request: this import has ended, and another one may be running.");
    this.stopping.abort();
    await this.done;
    return this.current();
  }

  /** For the end of solumd, before the database closes. */
  async close(): Promise<void> {
    this.closed = true;
    this.stopping.abort();
    await this.done;
  }
}
