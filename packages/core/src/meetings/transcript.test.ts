import { expect, it } from "vitest";
import { LANGUAGES } from "../languages.js";
import { MISSING_PARTS, SUMMARY_HEADINGS, summaryOf, TRANSCRIPT_HEADINGS, transcriptOf, withSummary, withTranscript } from "./transcript.js";

it.each(LANGUAGES)("reads back what it wrote under the headings of %s, and replaces it in another language", (language) => {
  const line = { ms: 1000, speaker: "Speech", text: MISSING_PARTS[language] };
  const body = withSummary(withTranscript("My notes", [line], TRANSCRIPT_HEADINGS[language]), "- One", SUMMARY_HEADINGS[language]);
  expect(transcriptOf(body)).toEqual([line]);
  expect(summaryOf(body)).toBe("- One");
  const english = withSummary(withTranscript(body, [], TRANSCRIPT_HEADINGS.en), "- Two", SUMMARY_HEADINGS.en);
  expect(english.match(/^## .+$/gm)).toEqual(["## Summary", "## Transcript"]);
  expect(english).toContain("My notes");
});
