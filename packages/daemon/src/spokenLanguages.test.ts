import { expect, it, vi } from "vitest";
import { hearIn, type Verdict } from "./spokenLanguages.js";

const words = (confidence: number, spokenMs = 4000): Verdict => ({ status: "transcribed", confidence, spokenMs });
const no = (code: string): Verdict => ({ status: "failed", code });
/** What the helper says to the same sound in each language, and in which it was asked. */
const ears = (said: Record<string, Verdict>) => { const hear = vi.fn(async (language: string) => said[language]!); return { hear, asked: () => hear.mock.calls.map(([language]) => language) }; };
const TWO = ["en-US", "ko-KR"];

it("takes the language that understands the most of a sound the most surely", async () => {
  const { hear, asked } = ears({ "en-US": words(0.35), "ko-KR": words(0.9) });
  expect((await hearIn(TWO, undefined, hear)).heard).toEqual({ language: "ko-KR", confidence: 0.9 });
  expect(asked()).toEqual(TWO);
  // One that is sure of a single word and heard nothing else is not it.
  expect((await hearIn(TWO, undefined, ears({ "en-US": words(0.95, 400), "ko-KR": words(0.8) }).hear)).heard!.language).toBe("ko-KR");
  // Without any certainty it is the one that made words of more of it, and then the first.
  expect((await hearIn(TWO, undefined, ears({ "en-US": words(0, 900), "ko-KR": words(0) }).hear)).heard!.language).toBe("ko-KR");
  expect((await hearIn(TWO, undefined, ears({ "en-US": words(0), "ko-KR": words(0) }).hear)).heard!.language).toBe("en-US");
});

it("keeps the language while it stays good, and looks again at all of them when it does not", async () => {
  const good = ears({ "ko-KR": words(0.8), "en-US": words(0.9) });
  expect((await hearIn(TWO, { language: "ko-KR", confidence: 0.9 }, good.hear)).heard).toEqual({ language: "ko-KR", confidence: 0.8 });
  expect(good.asked()).toEqual(["ko-KR"]);
  for (const [before, now] of [[0.9, 0.7], [0.5, 0.5]] as const) {
    const other = ears({ "ko-KR": words(now), "en-US": words(0.9) });
    expect((await hearIn(TWO, { language: "ko-KR", confidence: before }, other.hear)).heard!.language).toBe("en-US");
    expect(other.asked()).toEqual(["ko-KR", "en-US"]);
  }
  // One that is not among them any more counts for nothing.
  expect((await hearIn(["en-US"], { language: "ko-KR", confidence: 0.9 }, good.hear)).heard!.language).toBe("en-US");
});

it("passes over a language that gets nowhere, and stops at what holds for all of them", async () => {
  expect((await hearIn(TWO, undefined, ears({ "en-US": no("recognitionFailed"), "ko-KR": words(0.4) }).hear)).heard!.language).toBe("ko-KR");
  expect(await hearIn(TWO, undefined, ears({ "en-US": no("emptyTranscript"), "ko-KR": no("recognitionFailed") }).hear)).toEqual({ verdict: no("emptyTranscript") });
  for (const verdict of [no("authorizationDenied"), { status: "cancelled" }]) {
    const { hear, asked } = ears({ "en-US": verdict, "ko-KR": words(0.9) });
    expect(await hearIn(TWO, undefined, hear)).toEqual({ verdict });
    expect(asked()).toEqual(["en-US"]);
  }
});
