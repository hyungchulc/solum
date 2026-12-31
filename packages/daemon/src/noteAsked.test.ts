import { describe, expect, it } from "vitest";
import { noteAsked } from "./noteAsked.js";

describe("a note that a message asks for by its form", () => {
  it.each([
    ["메모해줘: 우유 사기", "우유 사기"],
    ["메모해 주세요： 우유 사기 #장보기\n두 개", "우유 사기 #장보기\n두 개"],
    ["메모해줘 우유 사기", "우유 사기"],
    ["메모 좀 남겨줘, 금요일 3시 치과", "금요일 3시 치과"],
    ["이거 메모로 저장해줘:\n와이파이는 1234", "와이파이는 1234"],
    ["노트에 적어줘. 우유 사기", "우유 사기"],
    ["우유 사기라고 메모해줘", "우유 사기"],
    ["우유 사야 한다고 메모해 주세요.", "우유 사야 한다"],
    ["“우유 사기”라고 메모해줘", "우유 사기"],
    ["Make a note: buy milk", "buy milk"],
    ["please make a note:\n- milk\n- eggs", "- milk\n- eggs"],
    ["Could you make a note to buy milk", "buy milk"],
    ["Make a note that the rent is due on Friday", "the rent is due on Friday"],
    ["Note this down: buy milk", "buy milk"],
    ["note to self: call the bank", "call the bank"],
    ["Save “buy milk” as a note", "buy milk"],
    ["メモして：牛乳を買う", "牛乳を買う"],
    ["メモしてください。牛乳を買う", "牛乳を買う"],
    ["牛乳を買うってメモして", "牛乳を買う"],
    ["「牛乳を買う」とメモしておいて", "牛乳を買う"],
    // A question that is itself the note.
    ["Make a note: ask Sam whether Friday works?", "ask Sam whether Friday works?"],
  ])("%j keeps %j", (message, words) => expect(noteAsked(message)).toBe(words));

  it.each([
    // Questions about notes.
    "메모 뭐 있어?", "우유 메모해줬어?", "메모해줘서 고마워", "메모해 준 거 보여줘", "우유에 대해 뭐라고 메모했지?", "메모한 거: 우유 있어?",
    "what did I note about milk?", "Did you make a note: buy milk?", "Show my notes", "Is there a note to buy milk?",
    "牛乳についてメモした？", "メモはどこ？", "牛乳を買うってメモした？",
    // They only mention one.
    "메모: 우유 사기", "Note: the meeting is at three. Write a mail about it", "메모해줘라는 말은 무슨 뜻이야?", "I always make a note: it helps", "メモ：牛乳",
    // They need something that is not in the message.
    "우유 찾아서 메모해줘", "이거 메모해줘", "메모해줘: 이거", "메모해줘: 위에 말한 내용", "메모해줘 그리고 날씨 알려줘", "메모해줘 오늘 회의 요약해줘", "회의 내용 요약해서 메모해줘",
    "Look for milk and note it down", "Make a note: what we decided yesterday", "Make a note: this", "Make a note of what we said", "Make a note about the meeting", "調べてメモして", "メモして：これ",
    // Somebody else's letter, or something to be written.
    "Write a note to the team", "Add a note to the budget project", "Make a note to my landlord", "Make a note that explains the budget",
    // Quoted, pasted, denied.
    "“메모해줘: 우유 사기”", "> Make a note: buy milk", "Translate: make a note: buy milk", "Sam wrote:\nmake a note: buy milk", "엄마: 메모해줘: 우유", "메모하지 마: 우유", "Don't make a note: buy milk", "メモしないで：牛乳",
    "もっとメモして", "ちゃんとメモして",
    "메모해줘", "메모해줘:", "Make a note:", "메모해줘: ...", "",
  ])("%j saves nothing", (message) => expect(noteAsked(message)).toBeUndefined());

  it("is quick on a long message", () => {
    const started = performance.now();
    for (const text of ["메모해줘".repeat(5000), "우유 다고 ".repeat(3000), "と".repeat(20_000), `"${"a ".repeat(9000)}`, " ".repeat(19_000) + "x"]) noteAsked(text);
    expect(performance.now() - started).toBeLessThan(1500);
  });
});
