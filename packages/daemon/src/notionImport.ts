import { randomUUID } from "node:crypto";
import { checkNotionToken, readNotion, textOf, told, type NotionCopy, type NotionPlace, type NotionReadingState } from "@solum/core";

/** What was read is only for the import after it. A window that was closed in between can still come back to it for a while. */
const KEEP_MS = 60 * 60_000;

/**
 * Reads a workspace of Notion for an import, and goes on when the window that began it is closed. The token and what came with it are only
 * in memory: the token until the reading ends, and the rest until it is imported, thrown away or an hour old.
 */
export class NotionImport {
  private state: NotionReadingState | undefined;
  private copy: NotionCopy | undefined;
  private stopping = new AbortController();
  private done: Promise<void> = Promise.resolve();
  private forgetting: NodeJS.Timeout | undefined;
  private closed = false;

  /** `begins` is called when a reading begins, and what it returns when that has ended in any way. `place` is for tests. */
  constructor(private readonly place?: NotionPlace, private readonly begins: () => () => void = () => () => {}) {}

  /** The last one, as long as there is something to say about it. */
  current(): NotionReadingState | null {
    return this.state ? { ...this.state } : null;
  }

  start(typed: string, everyComment: boolean): NotionReadingState {
    if (this.closed || this.state?.running) throw told(Error, "Stale request: Notion is being read already.");
    const token = checkNotionToken(typed), { signal } = (this.stopping = new AbortController());
    this.forget();
    const ended = this.begins();
    const state: NotionReadingState = this.state = { id: randomUUID(), running: true, read: 0, known: 0, files: 0 };
    this.done = (async () => {
      try {
        const copy = await readNotion({ token, signal, everyComment, onProgress: (progress) => void Object.assign(state, progress), ...(this.place && { place: this.place }) });
        signal.throwIfAborted();
        this.copy = copy;
        state.ready = true;
        this.forgetting = setTimeout(() => this.forget(), KEEP_MS).unref();
      } catch (error) {
        const text = textOf(error);
        if (signal.aborted) state.stopped = true;
        else {
          state.error = (error as Error).message;
          if (text) state.errorText = text;
        }
      } finally {
        state.running = false;
        ended();
      }
    })();
    return this.current()!;
  }

  /** For the preview and the import, which both take the very same thing. */
  source(id: string): NotionCopy {
    if (!this.copy || this.state?.id !== id) throw told(Error, "Stale request: what was read from Notion is not here any more. Read it again.");
    return this.copy;
  }

  /** Stops it, or throws away what it has read. */
  async stop(id: string): Promise<NotionReadingState | null> {
    if (this.state?.id !== id) throw told(Error, "Stale request: what was read from Notion is not here any more. Read it again.");
    this.stopping.abort();
    await this.done;
    if (this.state?.id === id && !this.state.running) this.release(id);
    return this.current();
  }

  /** After the import. Another window may have begun a new one by then. */
  release(id: string): void {
    if (this.state?.id !== id || this.state.running) return;
    this.forget();
  }

  private forget() {
    clearTimeout(this.forgetting);
    this.copy = undefined;
    if (this.state && !this.state.stopped) this.state = undefined;
  }

  /** For the end of solumd. */
  async close(): Promise<void> {
    this.closed = true;
    this.stopping.abort();
    await this.done;
    this.forget();
  }
}
