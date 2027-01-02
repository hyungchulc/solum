import { spawn } from "node:child_process";
import { mkdirSync, rmSync, statSync } from "node:fs";
import { open } from "node:fs/promises";
import { join } from "node:path";
import { AUDIO, isIncognito, MISSING_PARTS, noteLanguage, wavHeader, type AttachmentMeta, type DeviceFiles } from "@solum/core";
import type { SolumContext } from "./app.js";
import { spokenLanguage } from "./nativeSpeechOwner.js";
import { WAITS, whenFree, writeDown } from "./writtenSound.js";

/** Makes a WAV of 16 bits, 16 kHz and one channel out of a sound. False when the system does not know this kind of sound. */
export type ToWav = (from: string, to: string, most: number, signal: AbortSignal) => Promise<boolean>;

export const SPOKEN_NOTE = {
  /** The longest sound that gets a text. A longer one stays without. */
  bytes: 30 * 60 * AUDIO.bytesPerSecond,
  convertMs: 2 * 60_000,
} as const;

/**
 * Writes the text of a note that somebody has spoken into a paired phone. The sound never leaves this computer: it goes to the helper of the
 * Mac app that also hears recordings and spoken messages, in the same pieces and by the same checks. Without it, or when something of it does
 * not work, the note keeps the line that says so, and its sound. One after the other, and what was cut off by an end of solumd is not begun again.
 */
export class SpokenNotes {
  private last: Promise<unknown> = Promise.resolve();
  /** Tests have a program and times of their own. */
  toWav: ToWav | undefined = process.platform === "darwin" ? afconvert : undefined;
  times = WAITS;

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
    if (signal.aborted || !speech?.writes || !toWav || !may()) return;
    const language = spokenLanguage(db);
    if (typeof await whenFree(() => speech.languages(language), (found) => found === "busy", signal, this.times) === "string") return;
    const sound = may() && await this.read(file, toWav, signal), written = sound && await writeDown(speech, [sound], language, signal, { may, waits: this.times });
    if (!written || "why" in written || !written.parts.some(({ text }) => text)) return;
    const words = written.parts.map(({ text }) => text ?? MISSING_PARTS[noteLanguage(db)]).join(" ");
    // From here on nothing waits. What the person has written into the note in the meantime stays, and without the line nothing is put there.
    db.transaction(() => {
      const now = db.getRecord(note);
      if (!now?.body.includes(line) || !may()) return;
      const [first] = words.split(/(?<=[.!?。？！])\s+/), title = first!.length > 80 ? `${first!.slice(0, 79).trimEnd()}…` : first!;
      db.updateRecord(note, { body: now.body.replace(line, () => words), ...(now.title === file.name && { title }) });
    });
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
