import { AUDIO, wavHeader } from "@solum/core";
import { speechPieceEnd, type NativeSpeechService, type Spoken } from "./nativeSpeechOwner.js";
import type { Heard } from "./spokenLanguages.js";

/** How long a sound waits for a recording or a message that is written down at the moment, and how often it looks. */
export const WAITS = { waitMs: 60 * 60_000, lookMs: 2_000 };
/** Of one piece only. Everything else holds for the whole sound, such as that macOS does not let Solum recognize speech. */
const OF_A_PIECE: ReadonlySet<string> = new Set(["recognitionFailed", "emptyTranscript", "timedOut"]);

/** What was said from there on. Without a text, it could not be recognized. */
export interface SaidPart { ms: number; text?: string }
export type WrittenSound = { parts: SaidPart[]; /** Where Solum had to find it out. */ language?: string } | { why: Extract<Spoken, { reason: unknown }>["reason"] };

/** Asks again and again while whoever recognizes speech is at something else. */
export async function whenFree<T>(ask: () => Promise<T>, busy: (answer: T) => boolean, signal: AbortSignal, { waitMs, lookMs }: typeof WAITS = WAITS): Promise<T> {
  const until = Date.now() + waitMs;
  for (;;) {
    const answer = await ask();
    if (!busy(answer) || signal.aborted || Date.now() > until) return answer;
    await new Promise<void>((resolve) => { const timer = setTimeout(resolve, lookMs); timer.unref(); signal.addEventListener("abort", () => { clearTimeout(timer); resolve(); }, { once: true }); });
  }
}

/** Cut where nobody speaks, as long as the helper takes them. */
async function* piecesOf(sound: AsyncIterable<Buffer> | Iterable<Buffer>): AsyncGenerator<Buffer> {
  const most = 60 * AUDIO.bytesPerSecond;
  let parts: Buffer[] = [], size = 0;
  const cut = (last: boolean): Buffer => {
    const all = Buffer.concat(parts), piece = all.subarray(0, speechPieceEnd(all.subarray(0, most), last && all.length <= most));
    parts = [all.subarray(piece.length)]; size -= piece.length;
    return piece;
  };
  for await (const part of sound) {
    parts.push(part); size += part.length;
    while (size > most) yield cut(false);
  }
  while (size) yield cut(true);
}

/**
 * Writes down what is said in a sound, however long it is: piece by piece, and behind whoever speaks at the moment. `sound` is 16 kHz, one
 * channel, 16 bits. `may` is asked before every piece, and `told` hears how far it is.
 */
export async function writeDown(speech: Pick<NativeSpeechService, "hear">, sound: AsyncIterable<Buffer> | Iterable<Buffer>, language: string, signal: AbortSignal,
  { may = () => true, waits, told }: { may?(): boolean; waits?: typeof WAITS; told?(ms: number): void } = {}): Promise<WrittenSound> {
  const parts: SaidPart[] = [], letters = new Map<string, number>();
  let before: Heard | undefined, failed = 0, ms = 0;
  for await (const piece of piecesOf(sound)) {
    if (!may() || signal.aborted) return { why: "cancelled" };
    const wav = Buffer.concat([wavHeader(piece.length), piece]);
    const answer = await whenFree(() => speech.hear(wav, language, signal, { file: true, before }), (one) => "reason" in one && one.reason === "busy", signal, waits);
    if (!("reason" in answer)) {
      const text = answer.lines.join(" ").trim();
      failed = 0;
      if (text) parts.push({ ms, text });
      if (answer.gaps) parts.push({ ms });
      if (answer.heard) { before = answer.heard; letters.set(before.language, (letters.get(before.language) ?? 0) + text.length); }
    // Silence is no gap.
    } else if (answer.reason === "emptyTranscript") failed = 0;
    else if (!OF_A_PIECE.has(answer.reason) || ++failed >= 3) return { why: answer.reason };
    else parts.push({ ms });
    ms += piece.length / AUDIO.bytesPerSecond * 1000;
    told?.(ms);
  }
  const main = [...letters].sort((a, b) => b[1] - a[1])[0];
  return { parts, ...(main && { language: main[0] }) };
}
