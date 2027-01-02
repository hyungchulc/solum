import { open } from "node:fs/promises";
import { AUDIO, UnreadFile } from "@solum/core";

/** First how long a sound is, then what is heard as 16 kHz, one channel, 16 bits. */
export type SoundPart = { facts: { seconds?: number; film?: boolean; /** When it was recorded, as the file says. */ made?: string } } | { bytes: Buffer };

const BLOCK = 1024 * 1024;
/** How one sample is read, by the format that the file names and its bits. */
const SAMPLE: Partial<Record<string, (bytes: Buffer, at: number) => number>> = {
  "1/8": (bytes, at) => bytes[at]! / 128 - 1, "1/16": (bytes, at) => bytes.readInt16LE(at) / 32_768, "1/24": (bytes, at) => bytes.readIntLE(at, 3) / 8_388_608,
  "1/32": (bytes, at) => bytes.readInt32LE(at) / 2_147_483_648, "3/32": (bytes, at) => bytes.readFloatLE(at),
};

/** Gives the samples of a sound at another rate: the mean of those that fall into one, or what lies between two. */
function at16kHz(rate: number, give: (value: number) => void): (value: number) => void {
  const step = rate / AUDIO.rate;
  let taken = 0, given = 0, sum = 0, count = 0, before = 0;
  return (value) => {
    if (step < 1) for (; given * step <= taken; given++) give(before + (value - before) * (given * step - taken + 1));
    else {
      sum += value; count++;
      if (taken + 1 >= (given + 1) * step) { give(sum / count); given++; sum = count = 0; }
    }
    before = value; taken++;
  };
}

/** Reads a WAV, at most so many seconds of it. For a computer without the program of the Mac app, and the only kind of sound that is read there. */
export async function* soundOfWav(path: string, most: number): AsyncGenerator<SoundPart> {
  const file = await open(path);
  const take = async (at: number, length: number) => { const room = Buffer.alloc(length); return room.subarray(0, (await file.read(room, 0, length, at)).bytesRead); };
  try {
    if (!/^RIFF[^]{4}WAVE$/.test((await take(0, 12)).toString("latin1"))) throw new UnreadFile("unknown");
    let at = 12, length = 0, format: Buffer | undefined;
    for (;;) {
      const head = await take(at, 8);
      if (head.length < 8) throw new UnreadFile("damaged");
      length = head.readUInt32LE(4);
      if (head.toString("latin1", 0, 4) === "data") break;
      if (head.toString("latin1", 0, 4) === "fmt ") format = await take(at + 8, Math.min(length, 40));
      at += 8 + length + (length % 2);
    }
    if (!format || format.length < 16) throw new UnreadFile("damaged");
    const channels = format.readUInt16LE(2), rate = format.readUInt32LE(4), bits = format.readUInt16LE(14), named = format.readUInt16LE(0), frame = channels * bits / 8;
    const sample = SAMPLE[`${named === 0xfffe && format.length >= 26 ? format.readUInt16LE(24) : named}/${bits}`];
    if (!sample || !channels || rate < 4000 || rate > 400_000) throw new UnreadFile("unknown");
    at += 8;
    // One that was written while it was still going on does not know how long it is.
    const end = Math.min(at + (length || Infinity), (await file.stat()).size), seconds = (end - at) / frame / rate;
    yield { facts: { seconds } };
    let out = Buffer.alloc(0), size = 0;
    const add = at16kHz(rate, (value) => { out.writeInt16LE(Math.max(-32_768, Math.min(32_767, Math.round(value * 32_768))), size); size += 2; });
    for (const stop = Math.min(end, at + Math.round(most * rate) * frame); at + frame <= stop;) {
      const block = await take(at, Math.min(Math.floor(BLOCK / frame) * frame, Math.floor((stop - at) / frame) * frame));
      if (block.length < frame) break;
      out = Buffer.alloc((Math.ceil(block.length / frame * AUDIO.rate / rate) + 2) * 2); size = 0;
      for (let from = 0; from + frame <= block.length; from += frame) {
        let value = 0;
        for (let channel = 0; channel < channels; channel++) value += sample(block, from + channel * bits / 8);
        add(value / channels);
      }
      at += block.length - block.length % frame;
      if (size) yield { bytes: out.subarray(0, size) };
    }
  } finally {
    await file.close();
  }
}
