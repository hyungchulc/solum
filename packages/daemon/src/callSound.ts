import { AUDIO } from "@solum/core";

const PER_MS = AUDIO.rate / 1000;
/** What waits here for the microphone at most, and how far both may drift apart before they are put together again. */
const KEPT = 60 * AUDIO.rate, DRIFT = 0.4 * AUDIO.rate;
/** The sound of a program comes a little later than the microphone. A piece waits for it, but never for longer than this. */
const PATIENCE_MS = 700, LOOK_MS = 40;
/** Below this it is silence, also what macOS gives of a program that it does not let anybody hear. */
const HEARD = 60;
/** A copy, because a Buffer often is a part of a larger piece of memory, and at an odd place in it. */
const samplesOf = (bytes: Uint8Array) => new Int16Array(new Uint8Array(bytes).buffer);

/**
 * Puts the sound of the call app under what the microphone has recorded. The microphone says how long the recording is: pauses, gaps and
 * the end are its own. Places are counted in samples of the helper, whose first moment on the clock of solumd is learned from what comes.
 */
export class CallSound {
  heard = false;
  /** Nothing more comes. */
  over = false;
  /** When sample 0 was, in the time of solumd. The earliest guess is the best one, because what comes can only be late. */
  private began = Infinity;
  private pieces: { at: number; samples: Int16Array }[] = [];
  private newest = 0;
  /** The next sample for the recording, and where it is after the piece that is being kept. */
  private next?: number;
  private after?: number;

  constructor(private readonly clock: () => number = () => performance.now()) {}

  /** `at` is the place of its first sample. */
  add(at: number, pcm: Uint8Array): void {
    if (!Number.isSafeInteger(at) || at < 0 || !pcm.byteLength || pcm.byteLength % 2) return;
    const samples = samplesOf(pcm);
    this.began = Math.min(this.began, this.clock() - (at + samples.length) / PER_MS);
    this.heard ||= samples.some((value) => Math.abs(value) > HEARD);
    this.pieces.push({ at, samples });
    this.newest = Math.max(this.newest, at + samples.length);
    const oldest = this.newest - KEPT;
    this.pieces = this.pieces.filter((piece) => piece.at + piece.samples.length > oldest);
  }
  private placeOf(time: number): number { return Math.round((time - this.began) * PER_MS); }

  /** Until the sound of the program is here up to this moment, or will not come. */
  async until(time: number): Promise<void> {
    for (const end = this.clock() + PATIENCE_MS; !this.over && this.began !== Infinity && this.newest < this.placeOf(time) && this.clock() < end;) await new Promise((resolve) => setTimeout(resolve, LOOK_MS));
  }

  /** The new part of the recording, which ends at this moment, with the sound of the program under it. After a pause (`resumed`) nothing goes on from before it, however short it was. It counts only after `kept`. */
  mix(fresh: Uint8Array, ends: number, resumed = false): Uint8Array {
    const out = samplesOf(fresh);
    if (this.began === Infinity) return fresh;
    const due = this.placeOf(ends) - out.length;
    const from = resumed || this.next === undefined || Math.abs(this.next - due) > DRIFT ? due : this.next;
    for (const { at, samples } of this.pieces) {
      for (let i = Math.max(0, from - at), to = Math.min(samples.length, from + out.length - at); i < to; i++) {
        const place = at + i - from;
        out[place] = Math.max(-0x8000, Math.min(0x7fff, out[place]! + samples[i]!));
      }
    }
    this.after = from + out.length;
    return new Uint8Array(out.buffer);
  }
  /** The recording has it. */
  kept(): void {
    if (this.after === undefined) return;
    this.next = this.after; this.after = undefined;
    this.pieces = this.pieces.filter(({ at, samples }) => at + samples.length > this.next!);
  }
}
