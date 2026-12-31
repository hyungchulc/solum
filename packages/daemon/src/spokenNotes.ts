import { spawn } from "node:child_process";
import { mkdirSync, rmSync, statSync } from "node:fs";
import { open } from "node:fs/promises";
import { join } from "node:path";
import { AUDIO, isIncognito, MISSING_PARTS, noteLanguage, wavHeader, type AttachmentMeta, type DeviceFiles, type OneDb } from "@solum/core";
import type { SolumContext } from "./app.js";
import { spokenLanguage, speechPieceEnd, type NativeSpeechService, type Spoken } from "./nativeSpeechOwner.js";

/** Makes a WAV of 16 bits, 16 kHz and one channel out of a sound. False when the system does not know this kind of sound. */
export type ToWav = (from: string, to: string, most: number, signal: AbortSignal) => Promise<boolean>;

export const SPOKEN_NOTE = {
  /** The longest sound that gets a text. A longer one stays without. */
  bytes: 30 * 60 * AUDIO.bytesPerSecond,
  /** How long one waits for a recording or another message that is written down at the moment, and how often it looks. */
  waitMs: 60 * 60_000, lookMs: 2_000,
  convertMs: 2 * 60_000,
} as const;
/** Of one piece only. Everything else holds for the whole sound, such as that macOS does not let Solum recognize speech. */
const OF_A_PIECE = new Set(["recognitionFailed", "emptyTranscript", "timedOut"]);

/**
 * Writes the text of a note that somebody has spoken into a paired phone. The sound never leaves this computer: it goes to the helper of the
 * Mac app that also hears recordings and spoken messages, in the same pieces and by the same checks. Without it, or when something of it does
 * not work, the note keeps the line that says so, and its sound. One after the other, and what was cut off by an end of solumd is not begun again.
 */
export class SpokenNotes {
  private last: Promise<unknown> = Promise.resolve();
  /** Tests have a program and times of their own. */
  toWav: ToWav | undefined = process.platform === "darwin" ? afconvert : undefined;
  times: { waitMs: number; lookMs: number } = SPOKEN_NOTE;

  constructor(private readonly ctx: Pick<SolumContext, "db" | "nativeSpeech" | "closing">, private readonly files: DeviceFiles) {
    files.onSpoken = ({ note, file, line }) => void this.offer(note, file, line);
  }

  offer(note: string, file: AttachmentMeta, line: string): Promise<void> {
    const work = this.last.then(() => this.write(note, file, line)).catch((error: Error) => console.error(`A spoken note got no text: ${error.message}`));
    this.last = work;
    return work;
  }

  /** What was asked last, for tests. */
  get done(): Promise<unknown> { return this.last; }

  private async write(note: string, file: AttachmentMeta, line: string): Promise<void> {
    const { db } = this.ctx, signal = this.ctx.closing?.signal ?? new AbortController().signal, may = () => !signal.aborted && !isIncognito(db) && !!db.getRecord(note)?.body.includes(line);
    const speech = this.ctx.nativeSpeech, toWav = this.toWav;
    if (signal.aborted || !speech?.hears || !toWav || !may()) return;
    const language = spokenLanguage(db);
    if (await this.free(signal, () => speech.language(language).then((reason) => ({ reason: reason ?? "" })))) return;
    const sound = may() && await this.read(file, toWav, signal), words = sound && await this.hear(db, speech, sound, language, signal, may);
    if (!words) return;
    // From here on nothing waits. What the person has written into the note in the meantime stays, and without the line nothing is put there.
    db.transaction(() => {
      const now = db.getRecord(note);
      if (!now?.body.includes(line) || !may()) return;
      const [first] = words.split(/(?<=[.!?。？！])\s+/), title = first!.length > 80 ? `${first!.slice(0, 79).trimEnd()}…` : first!;
      db.updateRecord(note, { body: now.body.replace(line, () => words), ...(now.title === file.name && { title }) });
    });
  }

  /** Waits while the helper is at something else. The reason of the last try, and nothing when there is none. */
  private async free(signal: AbortSignal, ask: () => Promise<{ reason: string }>): Promise<string | undefined> {
    const until = Date.now() + this.times.waitMs;
    for (;;) {
      const { reason } = await ask();
      if (reason !== "busy" || signal.aborted || Date.now() > until) return reason || undefined;
      await new Promise<void>((resolve) => { const timer = setTimeout(resolve, this.times.lookMs); timer.unref(); signal.addEventListener("abort", () => { clearTimeout(timer); resolve(); }, { once: true }); });
    }
  }

  private async hear(db: OneDb, speech: NativeSpeechService, sound: Buffer, language: string, signal: AbortSignal, may: () => boolean): Promise<string | undefined> {
    const words: string[] = [], missing = MISSING_PARTS[noteLanguage(db)];
    let failed = 0, heardSome = false;
    for (let at = 0; at < sound.length;) {
      if (!may()) return undefined;
      const next = sound.subarray(at, at + 60 * AUDIO.bytesPerSecond), piece = next.subarray(0, speechPieceEnd(next, at + next.length === sound.length));
      let heard: Spoken = { reason: "busy" };
      await this.free(signal, async () => { heard = await speech.hear(Buffer.concat([wavHeader(piece.length), piece]), language, signal); return { reason: "reason" in heard ? heard.reason : "" }; });
      const answer = heard as Spoken;
      if (!("reason" in answer)) { failed = 0; const text = answer.lines.join(" ").trim(); if (text) { words.push(text); heardSome = true; } if (answer.gaps) words.push(missing); }
      // Silence is no gap.
      else if (answer.reason === "emptyTranscript") failed = 0;
      else if (!OF_A_PIECE.has(answer.reason) || ++failed >= 3) return undefined;
      else words.push(missing);
      at += piece.length;
    }
    return heardSome ? words.join(" ") : undefined;
  }

  /** The samples alone. The copy is in the folder of what devices send, which is in no backup, and goes at once. */
  private async read(file: AttachmentMeta, toWav: ToWav, signal: AbortSignal): Promise<Buffer | undefined> {
    const name = `${file.id.replaceAll("-", "")}.wav`, copy = join(this.files.folder, name);
    this.files.inUse.add(name);
    try {
      mkdirSync(this.files.folder, { recursive: true, mode: 0o700 });
      if (!await toWav(join(this.ctx.db.workspaceDir, file.relativePath), copy, SPOKEN_NOTE.bytes + 65_536, signal)) return undefined;
      const handle = await open(copy);
      try {
        const { size } = await handle.stat();
        return size > SPOKEN_NOTE.bytes + 65_536 ? undefined : samplesOf(await handle.readFile());
      } finally { await handle.close(); }
    } finally {
      rmSync(copy, { force: true });
      this.files.inUse.delete(name);
    }
  }
}

/** What is in a WAV when it is exactly in the format of a recording. A program can put other parts before the samples. */
export function samplesOf(wav: Buffer): Buffer | undefined {
  if (!/^RIFF.{4}WAVE$/s.test(wav.toString("latin1", 0, 12))) return undefined;
  const format = wavHeader(0).subarray(20, 36);
  let fits = false;
  for (let at = 12; at + 8 <= wav.length;) {
    const type = wav.toString("latin1", at, at + 4), length = wav.readUInt32LE(at + 4), body = wav.subarray(at + 8, at + 8 + length);
    if (type === "fmt ") fits = body.subarray(0, 16).equals(format);
    if (type === "data") return fits && body.length > 1 && body.length <= SPOKEN_NOTE.bytes ? body.subarray(0, body.length - (body.length % 2)) : undefined;
    at += 8 + length + (length % 2);
  }
  return undefined;
}

/** The program that macOS has for it. It reads one file and writes one, and is ended when it takes too long or writes too much. */
function afconvert(from: string, to: string, most: number, signal: AbortSignal): Promise<boolean> {
  return new Promise((resolve) => {
    const child = spawn("/usr/bin/afconvert", ["-f", "WAVE", "-d", "LEI16@16000", "-c", "1", from, to], { stdio: "ignore", env: { PATH: "/usr/bin:/bin" }, signal, timeout: SPOKEN_NOTE.convertMs, killSignal: "SIGKILL" });
    const look = setInterval(() => { if ((statSync(to, { throwIfNoEntry: false })?.size ?? 0) > most) child.kill("SIGKILL"); }, 250);
    const over = (fine: boolean) => { clearInterval(look); resolve(fine); };
    child.on("error", () => over(false)).on("close", (code) => over(code === 0));
  });
}
