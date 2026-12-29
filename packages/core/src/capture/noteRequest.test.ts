import { describe, expect, it } from "vitest";
import { noteRequest } from "./noteRequest.js";

describe("a request to write something down", () => {
  it.each([
    ["메모해줘: 우유 사기", "우유 사기"],
    ["메모해줘 우유 사기", "우유 사기"],
    ["메모해 줘, 우유 사기", "우유 사기"],
    ["우유 사기 메모해줘", "우유 사기"],
    ["우유 사기, 메모 좀 해줘!", "우유 사기"],
    ["내일 3시 치과 메모에 적어줘", "내일 3시 치과"],
    ["금요일까지 보고서 메모해둬", "금요일까지 보고서"],
    ["차는 지하 2층에 있다고 메모해줘", "차는 지하 2층에 있다"],
    ["'문은 두 번 잠그기'라고 메모해줘", "문은 두 번 잠그기"],
    ["메모: 와이파이는 거실 공유기", "와이파이는 거실 공유기"],
    ["노트로 저장해줘: 회의는 화요일?", "회의는 화요일?"],
    ["솔룸, 이거 메모해주세요: 어제 결정한 것", "어제 결정한 것"],
    ["메모해줘\n- 우유\n- 계란", "- 우유\n- 계란"],
    ["Make a note: buy milk", "buy milk"],
    ["Please save this as a note: call Anna", "call Anna"],
    ["make a note to buy milk", "buy milk"],
    ["Note that the door code changes on Monday", "the door code changes on Monday"],
    ["note to self: water the plants", "water the plants"],
    ["Dentist at 3 pm, save this as a note", "Dentist at 3 pm"],
    ["Could you take a note that the train leaves at 7:15", "the train leaves at 7:15"],
    ["メモして：牛乳を買う", "牛乳を買う"],
    ["牛乳を買うとメモしてください", "牛乳を買う"],
    ["3時に歯医者、メモしておいて", "3時に歯医者"],
    ["「鍵は二回」とメモして", "鍵は二回"],
  ])("%j saves %j", (message, note) => expect(noteRequest(message)).toBe(note));

  it.each([
    // Questions about notes, and other work with them.
    "메모 찾아줘", "우유에 대해 메모한 거 있어?", "메모해 둔 거 보여줘", "메모해줘서 고마워", "내 메모 요약해줘", "메모 어떻게 해?",
    "What did I note about milk?", "Find my notes about milk", "Show the note that I made", "Write a note to Anna", "Add a note to the project", "Summarize my notes: the last five",
    "牛乳のメモを探して", "メモしておいたものを見せて", "メモの使い方は？",
    // Nothing to save, or something that only the assistant can put together.
    "메모해줘", "이거 메모해줘", "방금 말한 거 메모해줘", "어제 회의에서 결정한 내용 메모해줘", "이 글 요약해서 메모해줘", "내일 뭐 사야 해? 메모해줘",
    "Make a note", "make a note of what we decided", "What we decided, save it as a note", "Summarize it and make a note", "make a note: ", "Find the date and check it, save it as a note",
    "メモして", "これをメモして", "さっきの話をメモして", "調べてメモして",
    "", "안녕", "우유 사기",
  ])("%j saves nothing", (message) => expect(noteRequest(message)).toBeUndefined());

  it("is quick with a long text", () => {
    const text = "가 나 다 라고 ".repeat(4000), start = performance.now();
    expect(noteRequest(text)).toBeUndefined();
    expect(noteRequest("메모해줘: " + text)).toBe(text.trim());
    expect(performance.now() - start).toBeLessThan(500);
  });
});
