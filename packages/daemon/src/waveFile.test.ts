import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { wavHeader } from "@solum/core";
import { afterEach, beforeEach, expect, it } from "vitest";
import { soundOfWav } from "./waveFile.js";

let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "solum-wave-")); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

interface Made { rate: number; channels?: number; bits?: number; format?: number; seconds?: number; extensible?: boolean; length?: number }
/** A tone of 200 Hz at half of the loudest. With two channels, the second one is silent. */
function wav({ rate, channels = 1, bits = 16, format = 1, seconds = 1, extensible = false, length }: Made): Buffer {
  const frames = Math.round(rate * seconds), body = Buffer.alloc(frames * channels * bits / 8);
  for (let index = 0; index < frames; index++) {
    const value = Math.sin(index / rate * 200 * 2 * Math.PI) / 2, at = index * channels * bits / 8;
    if (format === 3) body.writeFloatLE(value, at); else if (bits === 8) body[at] = Math.round(value * 127) + 128; else body.writeIntLE(Math.round(value * (2 ** (bits - 1) - 1)), at, bits / 8);
    if (bits === 8 && channels === 2) body[at + 1] = 128;
  }
  const about = Buffer.alloc(extensible ? 40 : 16); about.writeUInt16LE(extensible ? 0xfffe : format, 0); about.writeUInt16LE(channels, 2); about.writeUInt32LE(rate, 4); about.writeUInt32LE(rate * channels * bits / 8, 8); about.writeUInt16LE(channels * bits / 8, 12); about.writeUInt16LE(bits, 14);
  if (extensible) about.writeUInt16LE(format, 24);
  const part = (name: string, bytes: Buffer, size = bytes.length) => { const head = Buffer.alloc(8); head.write(name, "latin1"); head.writeUInt32LE(size, 4); return Buffer.concat([head, bytes, Buffer.alloc(bytes.length % 2)]); };
  // A program can put something of its own before the sound.
  return Buffer.concat([Buffer.from("RIFF\0\0\0\0WAVE", "latin1"), part("fmt ", about), part("LIST", Buffer.from("abc")), part("data", body, length)]);
}
async function read(bytes: Buffer, most = 100) {
  const path = join(dir, "a.wav"); writeFileSync(path, bytes);
  const parts: Buffer[] = []; let seconds = 0;
  for await (const part of soundOfWav(path, most)) if ("bytes" in part) parts.push(part.bytes); else seconds = part.facts.seconds!;
  const all = Buffer.concat(parts), samples = Array.from({ length: all.length / 2 }, (_, index) => all.readInt16LE(index * 2));
  return { seconds, samples, loudest: Math.max(...samples.map(Math.abs)), crossings: samples.filter((value, index) => index && value >= 0 !== samples[index - 1]! >= 0).length };
}

it.each<[string, Made, number]>([
  ["a CD", { rate: 44_100, channels: 2 }, 8192], ["a studio", { rate: 48_000, bits: 24 }, 16_384], ["a phone call", { rate: 8000, bits: 8 }, 16_384], ["an editor", { rate: 96_000, bits: 32, format: 3, extensible: true }, 16_384], ["Solum", { rate: 16_000 }, 16_384],
])("gives the sound of %s as the recognition of speech wants it", async (_, made, loudest) => {
  const heard = await read(wav({ ...made, seconds: 3 }));
  expect(heard.seconds).toBeCloseTo(3); expect(Math.abs(heard.samples.length - 48_000)).toBeLessThan(4);
  // The same tone, as loud as it was. Of two channels it is the mean.
  expect(Math.abs(heard.crossings - 1200)).toBeLessThan(4); expect(heard.loudest / loudest).toBeGreaterThan(0.97); expect(heard.loudest / loudest).toBeLessThan(1.03);
});

it("reads no more than it is asked for, and one that does not know its own length", async () => {
  const long = await read(wav({ rate: 48_000, seconds: 3 }), 1);
  expect(long.seconds).toBeCloseTo(3); expect(long.samples).toHaveLength(16_000);
  expect((await read(wav({ rate: 16_000, length: 0 }))).samples).toHaveLength(16_000);
  expect((await read(wav({ rate: 16_000, length: 0xffffffff }))).samples).toHaveLength(16_000);
});

it("says of a file that is none why it cannot be read", async () => {
  await expect(read(wav({ rate: 16_000 }).subarray(0, 30))).rejects.toMatchObject({ why: "damaged" });
  // Such as one in which the sound is packed.
  const packed = wav({ rate: 16_000 }); packed.writeUInt16LE(85, 20); await expect(read(packed)).rejects.toMatchObject({ why: "unknown" });
  expect((await read(wavHeader(0))).samples).toEqual([]);
});
