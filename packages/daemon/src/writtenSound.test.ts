import { AUDIO } from "@solum/core";
import { expect, it, vi } from "vitest";
import type { Spoken } from "./nativeSpeechOwner.js";
import { writeDown } from "./writtenSound.js";

const never = new AbortController().signal, SECOND = AUDIO.bytesPerSecond, waits = { waitMs: 1000, lookMs: 1 };
/** Somebody speaks all the time, with a moment of quiet at these seconds. */
const sound = (seconds: number, quiet: number[] = []) => {
  const bytes = Buffer.alloc(seconds * SECOND);
  for (let at = 0; at < bytes.length; at += 2) if (!quiet.some((second) => at >= second * SECOND && at < (second + 1) * SECOND)) bytes.writeInt16LE(at % 64 < 32 ? 4000 : -4000, at);
  return bytes;
};
async function* inParts(bytes: Buffer, size = 700_001) { for (let at = 0; at < bytes.length; at += size) yield bytes.subarray(at, at + size); }
const ears = (...answers: Spoken[]) => ({ hear: vi.fn(async (..._: unknown[]): Promise<Spoken> => answers.shift() ?? { lines: [], gaps: 0 }) });
const words = (text: string, language?: string): Spoken => ({ lines: [text], gaps: 0, ...(language && { heard: { language, confidence: 0.8 } }) });
const secondsOf = ({ hear }: ReturnType<typeof ears>) => hear.mock.calls.map(([wav]) => ((wav as Buffer).length - 44) / SECOND);

it("writes down a long sound piece by piece, cut where it is quiet, and says when each was said", async () => {
  const speech = ears(words("One.", "ko-KR"), { reason: "emptyTranscript" }, words("Three.", "en-US"), words("Four.", "ko-KR")), told = vi.fn();
  expect(await writeDown(speech, inParts(sound(130, [40, 80])), "auto", never, { waits, told })).toEqual({ parts: [{ ms: 0, text: "One." }, { ms: 80_300, text: "Three." }], language: "en-US" });
  const seconds = secondsOf(speech);
  expect(seconds).toHaveLength(3); expect(seconds.reduce((sum, one) => sum + one)).toBe(130); expect(seconds[0]).toBeGreaterThan(40); expect(seconds[0]).toBeLessThan(41);
  expect(told.mock.calls.at(-1)).toEqual([130_000]);
  // Each piece begins with what was heard right before it.
  expect(speech.hear.mock.calls.map(([, language, , more]) => [language, more])).toEqual([["auto", { file: true }], ["auto", { file: true, before: { language: "ko-KR", confidence: 0.8 } }], ["auto", { file: true, before: { language: "ko-KR", confidence: 0.8 } }]]);
});

it("gives a piece again that had to make way for somebody who spoke, and stops when nobody wants it any more", async () => {
  const speech = ears({ reason: "busy" }, { reason: "busy" }, words("One."));
  expect(await writeDown(speech, [sound(5)], "ko-KR", never, { waits })).toEqual({ parts: [{ ms: 0, text: "One." }] });
  expect(speech.hear).toHaveBeenCalledTimes(3);
  const none = ears(); expect(await writeDown(none, [sound(5)], "ko-KR", never, { waits, may: () => false })).toEqual({ why: "cancelled" }); expect(none.hear).not.toHaveBeenCalled();
  expect(await writeDown(none, [sound(5)], "ko-KR", AbortSignal.abort(), { waits })).toEqual({ why: "cancelled" });
  // Somebody who waits for a recording waits no longer than that.
  expect(await writeDown({ hear: async () => ({ reason: "busy" }) }, [sound(5)], "ko-KR", never, { waits: { waitMs: 5, lookMs: 1 } })).toEqual({ why: "busy" });
});

it("says where a part is missing, and gives up when too much of it is or nothing can be heard at all", async () => {
  expect(await writeDown(ears({ reason: "timedOut" }, { lines: ["Two."], gaps: 1 }, words("Three.")), [sound(130, [40, 80])], "ko-KR", never, { waits })).toMatchObject({ parts: [{ ms: 0 }, { text: "Two." }, {}, { text: "Three." }] });
  const lost: Spoken = { reason: "recognitionFailed" };
  expect(await writeDown(ears(lost, lost, lost, words("Four.")), [sound(200, [40, 80, 120])], "ko-KR", never, { waits })).toEqual({ why: "recognitionFailed" });
  const denied = ears({ reason: "authorizationDenied" });
  expect(await writeDown(denied, [sound(130)], "ko-KR", never, { waits })).toEqual({ why: "authorizationDenied" }); expect(denied.hear).toHaveBeenCalledTimes(1);
});
