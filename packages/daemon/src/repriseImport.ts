import { randomUUID } from "node:crypto";
import { dirname } from "node:path";
import {
  assertNotIncognito, bringRepriseFrames, hasFramesLeft, measureRepriseFrames, noteImport, readRecoveryKey, repriseFilesOf, RecordSearch, repriseLibraryAt, textOf, told, withRepriseLibrary,
  type ExclusionRules, type OneDb, type ReadFrames, type RepriseFiles, type RepriseFramesSize, type RepriseImportState, type RepriseMigrationOptions, type RepriseMigrationReport,
} from "@solum/core";

/** A large import can have thousands, such as when the folder of the pictures is gone. */
const PROBLEMS_SHOWN = 50;

export type Migrate = (sourcePath: string, more: Pick<RepriseMigrationOptions, "files" | "signal" | "onProgress">) => Promise<RepriseMigrationReport>;

interface FramesRequest { sourcePath: string; recoveryKey?: string; rules: () => ExclusionRules }

/**
 * The import of a library. It goes on when the window that began it is closed. It lives only in memory, with the recovery key: after a
 * stop of solumd the user begins it again, and it goes on from what is there.
 */
export class RepriseImport {
  private state: RepriseImportState | undefined;
  private stopping = new AbortController();
  private done: Promise<void> = Promise.resolve();
  private closed = false;
  private looking = new AbortController();
  private looked: Promise<unknown> = Promise.resolve();
  private readFrames: ReadFrames | undefined;

  constructor(private readonly db: OneDb) {}

  /** Only with the program of the Mac app that reads movies. */
  readFramesWith(read: ReadFrames): void { this.readFrames = read; }

  /** Whether old screens may have only a small picture, and whether the large ones can be read here. */
  frames(): { left: boolean; here: boolean } { return { left: hasFramesLeft(this.db), here: !!this.readFrames }; }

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
    const state = this.fresh("library", sourcePath, withFiles), { signal } = this.stopping;
    // The path that the user gave, not the one of the copy.
    const onProgress = (report: RepriseMigrationReport) => { state.report = { ...report, sourcePath }; };
    const read = async (path: string, files: RepriseFiles) => {
      state.step = "reading";
      onProgress(await migrate(path, { signal, onProgress, ...(withFiles && { files }) }));
    };
    return this.work(state, async () => {
      if (recoveryKey) await withRepriseLibrary({ source: sourcePath, recoveryKey, db: this.db, signal }, read);
      else await read(sourcePath, { root: dirname(await repriseLibraryAt(sourcePath)) });
      // Otherwise the first search after a large import would have to wait for it. After a stop it does.
      state.step = "finishing";
      await new RecordSearch(this.db).catchUp(signal);
    });
  }

  /** What the full-size pictures of old screens would take. A few are read for it, and none is kept. A newer look ends an older one. */
  lookAtFrames({ sourcePath, recoveryKey, rules, signal }: FramesRequest & { signal: AbortSignal }): Promise<RepriseFramesSize> {
    const read = this.reader(), before = this.looked, stop = new AbortController();
    this.looking.abort();
    this.looking = stop;
    const ended = () => told(Error, "Stale request: this import has ended, and another one may be running.");
    const looked = before.then(async () => {
      const files = await repriseFilesOf(sourcePath, recoveryKey);
      if (this.closed || stop.signal.aborted) throw ended();
      assertNotIncognito(this.db);
      return measureRepriseFrames({ db: this.db, files, read, rules, signal: AbortSignal.any([signal, stop.signal]) });
    }).catch((error: unknown) => { throw stop.signal.aborted ? ended() : error; });
    this.looked = looked.catch(() => undefined);
    return looked;
  }

  /** Resolves when no movie of a look is on the disk any more. */
  async stopLooking(): Promise<void> {
    this.looking.abort();
    await this.looked;
  }

  /** Brings them, up to what the user has seen. A wrong key is said at once, before anything begins. */
  async startFrames({ sourcePath, recoveryKey, rules, atMost }: FramesRequest & { atMost: number }): Promise<RepriseImportState> {
    const read = this.reader(), files = await repriseFilesOf(sourcePath, recoveryKey);
    if (this.closed || this.state?.running) throw told(Error, "Stale request: an import from Reprise is running already.");
    // A session may have begun while the key was looked at.
    assertNotIncognito(this.db);
    const state = this.fresh("frames", sourcePath, true), { signal } = this.stopping;
    const onProgress = (report: RepriseMigrationReport) => { state.report = { ...report, sourcePath }; };
    state.step = "reading";
    return this.work(state, async () => onProgress(await bringRepriseFrames({ db: this.db, files, read, rules, atMost, signal, onProgress })));
  }

  private reader(): ReadFrames {
    if (!this.readFrames) throw told(TypeError, "Only the Solum app on a Mac can read the movies of Reprise.");
    return this.readFrames;
  }

  private fresh(what: RepriseImportState["what"], sourcePath: string, withFiles: boolean): RepriseImportState {
    this.stopping = new AbortController();
    return this.state = {
      id: randomUUID(), running: true, what, step: "opening", withFiles, problems: 0,
      report: { sourcePath, scanned: 0, imported: 0, filteredByExcludeApps: 0, indexedInMemory: 0, errors: [] },
    };
  }

  private work(state: RepriseImportState, job: () => Promise<void>): RepriseImportState {
    const { signal } = this.stopping, ended = noteImport(this.db.workspaceDir, "reprise");
    this.done = (async () => {
      try {
        await job();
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
    await Promise.all([this.done, this.stopLooking()]);
  }
}
