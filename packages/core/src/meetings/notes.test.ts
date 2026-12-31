import { describe, expect, it } from "vitest";
import { LANGUAGES } from "../languages.js";
import { lineAt, NOTE_PARTS, NOTE_WORDS, readItem, summaryItems, summaryPlaces, writtenNotes, type MeetingItem } from "./notes.js";
import { leftOpen, tickItems, todosOf } from "./todos.js";
import { transcriptPlaces, withSummary, withTranscript } from "./transcript.js";

const todo: MeetingItem = { text: "Send the plan · all of it", places: [{ ms: 65_000 }, { ms: 3_725_000 }], inferred: true, who: { name: "Kim (Ops)", inferred: true }, due: { day: "2027-01-08", inferred: true } };

it.each(LANGUAGES)("reads back what it wrote in %s", (language) => {
  const notes = { decisions: [{ text: "Blue", places: [{ line: 12 }] }], todos: [todo, "Of an older kind"], questions: [{ text: "Who pays?", places: [], unfound: true as const }], points: ["Late"] };
  const items = summaryItems(withSummary("Notes\n\n- not this", writtenNotes(notes, language), "Summary"));
  expect(items.map(({ line: _, language: __, ...item }) => item)).toEqual([
    { ...notes.decisions[0], part: "decisions" }, { ...todo, part: "todos", done: false }, { text: "Of an older kind", places: [], part: "todos" }, { ...notes.questions[0], part: "questions", done: false }, { text: "Late", places: [], part: "points" },
  ]);
  // What a task calls the person is in the language of the to-dos. Some other headings are the same in two languages.
  expect(items[1]!.language).toBe(language);
  expect(new Set(NOTE_PARTS.map((part) => NOTE_WORDS[language][part].toLowerCase())).size).toBe(NOTE_PARTS.length);
});

it("writes lines that anybody can read, and leaves what somebody else has written as it is", () => {
  expect(writtenNotes({ todos: [todo] }, "en")).toBe("**To do**\n\n- [ ] Send the plan · all of it (inferred) · Who: Kim (Ops) (inferred) · Due: 2027-01-08 (inferred) · [01:05] [1:02:05]");
  expect(writtenNotes({ questions: [{ text: "누가 내나요?", places: [], unfound: true }] }, "ko")).toBe("**아직 정해지지 않은 것**\n\n- [ ] 누가 내나요? · 녹음에서 찾지 못함");
  expect([writtenNotes({}, "en"), writtenNotes({ todos: ["Call Ana"] }, "en")]).toEqual(["", "**To do**\n\n- Call Ana"]);
  for (const text of ["Call at [12:30]", "Tea · coffee", "Plan · Due: soon", "Plan · Due: 2027-02-30", "Plan · [12:3]", "Plan · [#0]"]) expect(readItem(text)).toEqual({ text, places: [] });
});

describe("a place in the summary", () => {
  const lines = [{ ms: 1000, speaker: "A", text: "One" }, { ms: 65_400, speaker: "B", text: "Two" }, { speaker: "", text: "Three" }];
  const body = withSummary(withTranscript("My notes", lines, "Transcript"), "**To do**\n\n- [ ] x · [01:05]\n- [ ] y · [09:59]\n- [ ] z · [#3]", "Summary");

  it("is a line of the transcript, or nothing when it is not there", () => {
    expect([{ ms: 65_000 }, { ms: 66_000 }, { line: 3 }, { line: 4 }, {}].map((place) => lineAt(lines, place))).toEqual([1, undefined, 2, undefined, undefined]);
  });

  it("is also known by the line of the record that names it, for what cites the summary", () => {
    const rows = body.split("\n");
    expect([...summaryPlaces(body)].map(([line, ms]) => [rows[line - 1], ms])).toEqual([["- [ ] x · [01:05]", 65_000]]);
    expect([...transcriptPlaces(body)].map(([line]) => rows[line - 1])).toEqual(["- [00:01] A: One", "- [01:05] B: Two"]);
    expect(summaryPlaces("none").size).toBe(0);
  });
});

it("knows what is still open, and ticks exactly that", () => {
  const body = withSummary("- [ ] mine\n", "**To do**\n\n- [ ] Call Ana · [00:01]\n- Send it\n- [x] Done\n\n**Open questions**\n\n1. Who pays?\n\n**Main points**\n\n- Late", "Summary");
  const open = leftOpen(body, new Set([todosOf(body)[0]!.key]));
  expect([leftOpen(body, new Set()).length, open.map(({ text }) => text), leftOpen(body, new Set(), true).length]).toEqual([3, ["Send it", "Who pays?"], 4]);
  const ticked = tickItems(body, open.map(({ line }) => line), true);
  expect(ticked).toBe(body.replace("- Send it", "- [x] Send it").replace("1. Who", "1. [x] Who"));
  expect(tickItems(ticked, open.map(({ line }) => line), false)).toBe(body.replace("- Send it", "- [ ] Send it").replace("1. Who", "1. [ ] Who"));
  expect(tickItems("no summary", [0], true)).toBe("no summary");
});
