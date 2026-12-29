import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { constants, lstatSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { mkdtemp, open, rm, writeFile, type FileHandle } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import type { OneDb } from "../db/oneDb.js";
import { MeetingCompletion, type MeetingTranscriptClaim, type SpeechProblem } from "./meetingCompletion.js";
import { AUDIO, wavHeader } from "./recordings.js";

const HEADER = 44, SAMPLE = 2, FRAME_MS = 100, FRAME = AUDIO.bytesPerSecond * FRAME_MS / 1000;
const FOLDER = "solum-speech-";
/** The helper gives up after its own limit. Ours only ends one that hangs. */
const HELPER_MS = 120_000, HANGS_MS = 125_000, MOST_BYTES = 2 * 1024 * 1024;
/** Nothing louder than this in a piece: a muted microphone. It is about a five-hundredth of what fits. */
const SILENT = 64;

/**
 * How a recording is cut. The recognizer takes two minutes at most for one file, and can drop what was said before a long pause,
 * so it gets short pieces that end in a pause. Each piece also gives its line in the transcript a time.
 */
export interface PieceLengths { leastMs: number; mostMs: number; pauseMs: number }
const PIECES: PieceLengths = { leastMs: 20_000, mostMs: 60_000, pauseMs: 500 };

/** Where the first piece of this sound ends: at the first pause after `leastMs`, or else at the most quiet moment near the end. */
export function pieceEnd(sound: Buffer, last: boolean, { leastMs, mostMs, pauseMs }: PieceLengths = PIECES): number {
  if (last && sound.length <= AUDIO.bytesPerSecond * leastMs / 1000 * 1.5) return sound.length;
  const loudness: number[] = [];
  for (let at = 0; at + FRAME <= sound.length; at += FRAME) {
    let sum = 0;
    for (let i = at; i < at + FRAME; i += SAMPLE * 4) sum += Math.abs(sound.readInt16LE(i));
    loudness.push(sum / (FRAME / (SAMPLE * 4)));
  }
  const least = Math.floor(leastMs / FRAME_MS), most = Math.min(loudness.length, Math.floor(mostMs / FRAME_MS)), long = Math.max(1, Math.round(pauseMs / FRAME_MS));
  // A room is never silent, so a pause is what is quiet beside the speech of the same piece.
  const sorted = loudness.slice(0, most).sort((a, b) => a - b), quiet = Math.max(SILENT / 2, (sorted[Math.floor(sorted.length * 0.9)] ?? 0) * 0.12);
  for (let from = least, run = 0; from < most; from++) {
    run = loudness[from]! <= quiet ? run + 1 : 0;
    if (run >= long) return (from + 1 - Math.floor(long / 2)) * FRAME;
  }
  if (last && most === loudness.length) return sound.length;
  let best = most - 1;
  for (let from = Math.max(least, most - 100); from < most; from++) if (loudness[from]! < loudness[best]!) best = from;
  return (best + 1) * FRAME;
}

const isSilent = (sound: Buffer) => {
  for (let i = 0; i + 1 < sound.length; i += SAMPLE) if (Math.abs(sound.readInt16LE(i)) > SILENT) return false;
  return true;
};

const PROBLEMS: Record<string, SpeechProblem> = {
  authorizationNotDetermined: "permission", authorizationUnknown: "permission", authorizationDenied: "denied", authorizationRestricted: "restricted",
  invalidLocale: "language", onDeviceUnsupported: "language", unavailable: "language",
};

type Heard = { text: string } | { problem: SpeechProblem } | { again: true };

/** One start of the helper for one piece. It is told where the piece is, never what to keep, and it cannot ask for a permission. */
export function recognize(helper: string, file: string, language: string, signal: AbortSignal, hangsMs = HANGS_MS): Promise<Heard> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve({ again: true });
    const child = spawn(helper, [], { cwd: "/", stdio: ["pipe", "pipe", "ignore"], env: { HOME: homedir(), PATH: "/usr/bin:/bin", TMPDIR: tmpdir() } });
    const parts: Buffer[] = [];
    let bytes = 0, failed = false;
    const end = () => { failed = true; child.kill("SIGKILL"); };
    const timer = setTimeout(end, hangsMs);
    signal.addEventListener("abort", end, { once: true });
    child.stdout.on("data", (part: Buffer) => { bytes += part.length; if (bytes > MOST_BYTES) end(); else parts.push(part); });
    child.stdin.on("error", () => undefined);
    child.on("error", () => { failed = true; });
    // Not before it is gone, so two never run at once and the piece can be deleted.
    child.on("close", () => {
      clearTimeout(timer); signal.removeEventListener("abort", end);
      if (failed) return resolve({ again: true });
      try {
        const answer = JSON.parse(Buffer.concat(parts).toString("utf8")) as Record<string, unknown> | null;
        if (answer?.version === 1 && answer.status === "transcribed" && typeof answer.text === "string") return resolve({ text: answer.text });
        if (answer?.version === 1 && answer.status === "failed" && typeof answer.code === "string") {
          if (answer.code === "emptyTranscript") return resolve({ text: "" });
          const problem = Object.hasOwn(PROBLEMS, answer.code) ? PROBLEMS[answer.code] : undefined;
          if (problem) return resolve({ problem });
        }
      } catch { /* Whatever it wrote is no answer. */ }
      resolve({ again: true });
    });
    child.stdin.end(JSON.stringify([1, "transcribeOnDevice", file, language, HELPER_MS]) + "\n");
  });
}

/** The helper that comes with the app. Looked at before every recording, because the app can have been updated or moved. */
export function speechHelper(path: string | undefined): string | undefined {
  if (!path || !isAbsolute(path)) return undefined;
  try {
    const stat = lstatSync(path);
    return stat.isFile() && (stat.mode & 0o111) !== 0 && (stat.mode & 0o022) === 0 && realpathSync(path) === path ? path : undefined;
  } catch { return undefined; }
}

const fill = async (file: FileHandle, into: Buffer, position: number) => {
  let done = 0;
  while (done < into.length) {
    const { bytesRead } = await file.read(into, done, into.length - done, position + done);
    if (!bytesRead) break;
    done += bytesRead;
  }
  return into.subarray(0, done);
};

export interface SpeechProgress { doneMs: number; totalMs: number }

/**
 * Transcribes what Solum has recorded, one recording after the other, with the helper of the app and nothing else. The transcript, the
 * summary and the end of the work are saved in one step by `MeetingCompletion`. The recording itself is only ever read.
 */
export class RecordingSpeech {
  private readonly completion: MeetingCompletion;
  private readonly queue: string[] = [];
  private working: { id: string; stop: AbortController; progress?: SpeechProgress } | undefined;
  private done: Promise<void> = Promise.resolve();
  private closed = false;
  constructor(private readonly db: OneDb, private readonly helperPath: string | undefined, private readonly standardLanguage: () => string, private readonly pieces: PieceLengths = PIECES) {
    this.completion = new MeetingCompletion(db);
  }

  /** Whether this Solum came with what it takes. */
  get available(): boolean { return !this.closed && speechHelper(this.helperPath) !== undefined; }
  progress(id: string): SpeechProgress | undefined { return this.working?.id === id ? this.working.progress : undefined; }

  /** After a start of solumd: what was at work or waited goes on. Sound that a crash has left in the folder for temporary files goes. */
  resume(): void {
    if (!this.available) return;
    const place = realpathSync(tmpdir());
    for (const name of readdirSync(place)) if (name.startsWith(FOLDER + process.getuid?.() + "-")) rmSync(join(place, name), { recursive: true, force: true });
    for (const id of this.completion.waiting("start")) this.offer(id);
  }

  /** Does nothing when there is nothing to do for it. `MeetingCompletion` knows whether it may. */
  offer(id: string): void {
    if (!this.available || this.queue.includes(id) || this.working?.id === id) return;
    this.queue.push(id);
    if (!this.working) this.done = this.work();
  }

  /** The user has allowed it, or wants it once more. Whatever waits for the same permission goes on too. */
  again(id: string): void {
    this.offer(id);
    for (const other of this.completion.waiting("permission")) this.offer(other);
  }

  cancel(id: string) {
    const status = this.completion.cancel(id), at = this.queue.indexOf(id);
    if (at >= 0) this.queue.splice(at, 1);
    if (this.working?.id === id) this.working.stop.abort();
    return status;
  }

  /** Resolves when nothing is at work. For tests, and before the database is closed. */
  idle(): Promise<void> { return this.done; }
  async close(): Promise<void> {
    this.closed = true; this.queue.length = 0;
    this.working?.stop.abort();
    await this.done;
  }

  private async work(): Promise<void> {
    for (let id = this.queue.shift(); id !== undefined; id = this.queue.shift()) {
      this.working = { id, stop: new AbortController() };
      // The path and the text of an error may name the meeting, so only that it failed is told.
      try { await this.transcribe(id, this.working.stop.signal); } catch { console.error("A recording could not be transcribed."); }
    }
    this.working = undefined;
  }

  private async transcribe(id: string, signal: AbortSignal): Promise<void> {
    const source = this.completion.pendingSource(id), helper = speechHelper(this.helperPath);
    if (!source || !helper) return;
    const file = await open(join(realpathSync(this.db.workspaceDir), source.relativePath), constants.O_RDONLY | constants.O_NOFOLLOW);
    let folder: string | undefined, claim: MeetingTranscriptClaim | null = null, finished = false;
    try {
      const hash = createHash("sha256"), block = Buffer.alloc(1024 * 1024);
      for (let at = 0; ;) {
        if (signal.aborted) return;
        const part = await fill(file, block, at);
        if (!part.length) break;
        hash.update(part); at += part.length;
      }
      claim = await this.completion.claim(id, hash.digest("hex"), true, new Date(), signal);
      if (!claim) return;
      folder = await mkdtemp(join(realpathSync(tmpdir()), `${FOLDER}${process.getuid?.()}-`));
      const total = source.sizeBytes - HEADER, msOf = (bytes: number) => Math.round(bytes / AUDIO.bytesPerSecond * 1000);
      const window = Buffer.alloc(Math.ceil(this.pieces.mostMs * 1.5 / FRAME_MS) * FRAME), language = source.language ?? this.standardLanguage();
      const lines: { ms: number; text: string }[] = [], missing: number[] = [];
      let inRow = 0;
      for (let at = 0; at < total;) {
        this.working!.progress = { doneMs: msOf(at), totalMs: msOf(total) };
        const sound = await fill(file, window.subarray(0, Math.min(window.length, total - at)), HEADER + at);
        if (sound.length < SAMPLE) break;
        const piece = sound.subarray(0, pieceEnd(sound, at + sound.length >= total, this.pieces));
        if (!isSilent(piece)) {
          const path = join(folder, `${at}.wav`);
          await writeFile(path, Buffer.concat([wavHeader(piece.length), piece]), { mode: 0o600, flag: "wx" });
          let heard: Heard = { again: true };
          for (let attempt = 0; attempt < 2 && "again" in heard; attempt++) {
            if (signal.aborted || !this.completion.renew(claim)) return;
            heard = await recognize(helper, path, language, signal);
          }
          await rm(path, { force: true });
          if (signal.aborted) return;
          if ("problem" in heard) { finished = true; return this.completion.stopped(claim, heard.problem); }
          if ("text" in heard) { inRow = 0; if (heard.text.trim()) lines.push({ ms: msOf(at), text: heard.text }); }
          // One bad minute does not cost the whole meeting. When it goes on like that, it is not the minute.
          else { missing.push(msOf(at)); if (++inRow === 3) { finished = true; return this.completion.stopped(claim, "failed"); } }
        }
        at += piece.length;
      }
      if (!this.completion.renew(claim)) return;
      finished = true;
      this.completion.completeLines(claim, lines, missing);
    } finally {
      // Not for a stop: a cancelled one is noted already, and one that ends with solumd goes on after the next start.
      if (claim && !finished && !signal.aborted) this.completion.stopped(claim, "failed");
      await file.close().catch(() => undefined);
      if (folder) await rm(folder, { recursive: true, force: true }).catch(() => undefined);
    }
  }
}
