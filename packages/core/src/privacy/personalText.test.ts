import { describe, expect, it } from "vitest";
import { redactOutbound } from "./outboundRedaction.js";
import { fresh, tuned, type PersonalSet } from "./personalText.fixtures.js";
import { namesInRecord, personalSpans, type PersonalKind } from "./personalText.js";

const KIND: Record<string, PersonalKind> = { n: "person", a: "place", b: "birth" };
/** The plain text of a fixture, and where in it something personal stands. */
function read(raw: string) {
  const wanted: { start: number; end: number; kind: PersonalKind }[] = [];
  let text = "", at = 0;
  for (const match of raw.matchAll(/\[\[(.):(.*?)\]\]/g)) {
    text += raw.slice(at, match.index);
    wanted.push({ start: text.length, end: text.length + match[2]!.length, kind: KIND[match[1]!]! });
    text += match[2];
    at = match.index + match[0].length;
  }
  return { text: text + raw.slice(at), wanted };
}
function count({ hits, clean }: PersonalSet) {
  let found = 0, all = 0, wrong = 0;
  for (const { text, wanted } of [...hits, ...clean].map(read)) {
    const spans = personalSpans(text);
    all += wanted.length;
    found += wanted.filter((one) => spans.some(({ start, end, kind }) => kind === one.kind && start <= one.start && end >= one.end)).length;
    wrong += spans.filter(({ start, end }) => !wanted.some((one) => start >= one.start && end <= one.end)).length;
  }
  return { found, all, wrong, texts: hits.length + clean.length };
}

describe("names, addresses and dates of birth", () => {
  // docs/security.md names these numbers. A rule that finds more may raise them, and one that takes out more by mistake has to say so here.
  it("finds this much, and takes this much by mistake, in sentences that the rules were not made for", () => {
    expect(count(fresh.en)).toEqual({ found: 18, all: 23, wrong: 1, texts: 54 });
    expect(count(fresh.ko)).toEqual({ found: 17, all: 21, wrong: 0, texts: 55 });
    expect(count(fresh.ja)).toEqual({ found: 17, all: 20, wrong: 0, texts: 47 });
  });

  it("does what it did for the sentences that it was made with", () => {
    expect(count(tuned.en)).toEqual({ found: 40, all: 42, wrong: 0, texts: 100 });
    expect(count(tuned.ko)).toEqual({ found: 40, all: 40, wrong: 0, texts: 100 });
    expect(count(tuned.ja)).toEqual({ found: 36, all: 36, wrong: 0, texts: 84 });
  });

  it("knows a person again where nothing else says that it is one, and no other word that is written alike", () => {
    expect(redactOutbound("My name is Sarah Connor. Is Sarah late? Ask Mr. Black, not the black cat.").text)
      .toBe("My name is [PERSON_1]. Is [PERSON_2] late? Ask Mr. [PERSON_3], not the black cat.");
    expect(redactOutbound("김도윤 과장님께 메일 써줘. 김도윤이 답을 안 해.").text).toBe("[PERSON_1] 과장님께 메일 써줘. [PERSON_1]이 답을 안 해.");
  });

  it("finds them in the JSON that most of a request is", () => {
    const { text } = redactOutbound(JSON.stringify([{ from: "user", text: "Dear Marlene,\nI live at 5 Quarry Lane.\nDOB: 1984-11-02" }]));
    expect(JSON.parse(text)).toEqual([{ from: "user", text: "Dear [PERSON_1],\nI live at [PLACE_1].\nDOB: [BIRTH_1]" }]);
  });

  it("learns whole names from the titles of events and tasks, and nothing that is one word", () => {
    expect(namesInRecord("Lunch with Ana Silva", "")).toEqual(["Ana Silva"]); expect(namesInRecord("김민수 미팅", "")).toEqual(["김민수"]);
    expect(namesInRecord("Lunch with Finance Team", "Dear Marlene,\nhello")).toEqual([]); expect(namesInRecord("강아지 미팅", "")).toEqual([]);
  });

  it("stays fast on text that repeats what the rules look for", () => {
    const start = performance.now();
    for (const part of ["Thanks\n\n\n\n", "12 Aa Aa Aa ", "서울시 가로 ", "市田1-1-1-1", "名前は　　", "Name:    ", "김시민", "\n"]) personalSpans(part.repeat(20_000));
    expect(performance.now() - start).toBeLessThan(5000);
  });
});
