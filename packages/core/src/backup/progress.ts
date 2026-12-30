import { statSync } from "node:fs";

/** What a start of solumd is doing. The app shows it and gives up only when nothing new comes for a while (#726). The names are those of `StartStep` in native/managed-launch. */
export type StartStep = "lock" | "restore" | "exchange" | "database" | "recover" | "open" | "memory" | "start";
export interface StartProgress {
  step: StartStep;
  /** Files. */
  done?: number;
  total?: number;
  percent?: number;
  /** What was found and read so far, or how large the database is. The app takes a number that moves for a sign of life. */
  bytes?: number;
  /** For so many seconds at most this step cannot say how far it is, because SQLite tells nothing until it is done. */
  quiet?: number;
}
export type OnStart = (progress: StartProgress) => void;

/** A slow disk reads 5 MB a second. */
const quietFor = (bytes: number) => Math.min(1800, 60 + Math.ceil(bytes / 5_000_000));

/** A copy with hundreds of thousands of files takes minutes to remove, and nothing counts them. */
export const REMOVING = 900;

/** For a step that works on whole databases. One that is not there counts nothing. */
export function onDatabase(step: StartStep, ...paths: string[]): StartProgress {
  const bytes = paths.reduce((sum, path) => sum + (statSync(path, { throwIfNoEntry: false })?.size ?? 0), 0);
  return { step, bytes, quiet: quietFor(bytes) };
}

/** Counts files and their bytes. A file costs time by itself, so many small ones move the percentage too. */
export class FileCount {
  private done = 0;
  private read = 0;
  private seen = 0;
  private readonly all: number;
  constructor(private readonly files: readonly { bytes: number }[], private readonly tell: (progress: Omit<StartProgress, "step">) => void) {
    this.all = files.reduce((sum, { bytes }) => sum + bytes + FileCount.EACH, 0);
  }
  private static readonly EACH = 64 * 1024;
  /** A file was found, before any is read. That moves no percentage, and shows that something goes on. */
  found(): void {
    this.seen++;
    this.say();
  }
  bytes(more: number): void {
    this.read += more;
    this.say();
  }
  file(): void {
    this.done++;
    this.say();
  }
  /** Before something that says nothing until it is done. */
  quiet(bytes: number): void {
    this.say(quietFor(bytes));
  }
  private say(quiet?: number): void {
    const percent = Math.min(100, Math.floor((this.read + this.done * FileCount.EACH) / this.all * 100));
    this.tell({ done: this.done, total: this.files.length, percent, bytes: this.seen + this.read, ...(quiet && { quiet }) });
  }
}
