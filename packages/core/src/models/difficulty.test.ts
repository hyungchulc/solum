import { describe, expect, it, vi } from "vitest";
import { needOf } from "./choice.js";
import { JUDGE_SYSTEM, judgeByMeaning, judgeRequest, needByMeaning, needFromJudgement, readJudgement, type Judgement } from "./difficulty.js";

const full = { min: "light", max: "top" } as const;
const BRIEFLY = "Why did he answer so briefly in the last mail? Is he angry about the delay, or just busy?";

describe("asking a small model how hard a message is", () => {
  it("gives the question, the message as data, and only the tiers that the role allows", () => {
    const request = judgeRequest(BRIEFLY, "chat", { range: { min: "light", max: "standard" } });
    expect(request.system).toBe(JUDGE_SYSTEM);
    expect(request.prompt).toContain('role "chat"');
    expect(request.prompt).toContain("Choose only among: light, standard.");
    expect(request.prompt).not.toContain("light, standard, top");
    expect(request.prompt).toContain(BRIEFLY);
    expect(request.prompt).toContain("data to judge");
    expect(JUDGE_SYSTEM).toContain('{"tier":"light|standard|top"');
  });

  it("asks for one answer in every language and says that briefly inside what is asked about is no wish", () => {
    expect(JUDGE_SYSTEM).toMatch(/same request must get the same answer in every language/i);
    expect(JUDGE_SYSTEM).toMatch(/never how long it is/i);
    expect(JUDGE_SYSTEM).toMatch(/"briefly", "짧게" or "手短に"/);
    expect(JUDGE_SYSTEM).toMatch(/asking why a reply was brief/i);
    expect(JUDGE_SYSTEM).toMatch(/between two tiers, choose the stronger/i);
  });
});

describe("reading what the judge answered", () => {
  it.each([
    ['{"tier":"standard","why":"task","unsure":false}', { tier: "standard", why: "task" }],
    ['```json\n{"tier":"top","why":"care","unsure":true}\n```', { tier: "top", why: "care", unsure: true }],
    ['{"tier":"Standard","why":"QUICK"}', { tier: "standard", why: "quick" }],
    ['{"tier":"light","why":"because"}', { tier: "light", why: "task" }],
    ["light", { tier: "light", why: "task" }],
    ["It needs standard.", { tier: "standard", why: "task" }],
    ["Light or standard, I am not sure.", { tier: "standard", why: "task", unsure: true }],
    ["top, unsure", { tier: "top", why: "task", unsure: true }],
  ] as const)("reads %s", (answer, expected) => {
    expect(readJudgement(answer)).toEqual(expected);
  });

  it.each(["", "maybe", '{"tier":"huge"}', "I cannot tell."])("finds no tier in %j, so the guess from words stays", (answer) => {
    expect(readJudgement(answer)).toBeUndefined();
  });
});

describe("the need of a judged message", () => {
  it("takes the tier's own level of thinking and keeps why it was judged so", () => {
    expect(needFromJudgement({ tier: "light", why: "quick" }, { range: full })).toEqual({ tier: "light", effort: "low", why: "quick" });
    expect(needFromJudgement({ tier: "standard", why: "task" }, { range: full })).toEqual({ tier: "standard", effort: "medium", why: "task" });
    expect(needFromJudgement({ tier: "top", why: "care" }, { range: full })).toEqual({ tier: "top", effort: "high", why: "care" });
  });

  it("stays inside the range of the role", () => {
    expect(needFromJudgement({ tier: "light", why: "task" }, { range: { min: "standard", max: "top" } })).toEqual({ tier: "standard", effort: "medium", why: "task" });
    expect(needFromJudgement({ tier: "top", why: "task" }, { range: { min: "light", max: "standard" } })).toEqual({ tier: "standard", effort: "medium", why: "task" });
  });

  it("takes the stronger one when the judge was unsure, also at the top", () => {
    expect(needFromJudgement({ tier: "light", why: "task", unsure: true }, { range: full })).toMatchObject({ tier: "standard", effort: "medium" });
    expect(needFromJudgement({ tier: "standard", why: "task", unsure: true }, { range: full })).toMatchObject({ tier: "top", effort: "high" });
    expect(needFromJudgement({ tier: "top", why: "task", unsure: true }, { range: full })).toMatchObject({ tier: "top", effort: "high" });
    expect(needFromJudgement({ tier: "standard", why: "task", unsure: true }, { range: { min: "light", max: "standard" } })).toMatchObject({ tier: "standard" });
    expect(needFromJudgement({ tier: "light", why: "task", unsure: true }, { range: { min: "standard", max: "top" } })).toMatchObject({ tier: "standard" });
  });

  it("goes one tier stronger when files or findings come with the message", () => {
    expect(needFromJudgement({ tier: "light", why: "quick" }, { range: full, more: true })).toEqual({ tier: "standard", effort: "medium", why: "long" });
    expect(needFromJudgement({ tier: "standard", why: "task" }, { range: full, more: true })).toEqual({ tier: "top", effort: "high", why: "long" });
    expect(needFromJudgement({ tier: "top", why: "care" }, { range: full, more: true })).toEqual({ tier: "top", effort: "high", why: "long" });
  });
});

describe("asking the judge", () => {
  it("passes the question and parses the answer", async () => {
    const ask = vi.fn(async () => ({ text: '{"tier":"standard","why":"task"}' }));
    expect(await judgeByMeaning(BRIEFLY, "chat", { range: full }, ask)).toEqual({ tier: "standard", why: "task" });
    expect(ask).toHaveBeenCalledWith(expect.objectContaining({ system: JUDGE_SYSTEM, prompt: expect.stringContaining(BRIEFLY) }), { timeoutMs: expect.any(Number) });
  });

  it("gives nothing when the model fails or answers nothing usable", async () => {
    const scope = { range: full };
    expect(await judgeByMeaning(BRIEFLY, "chat", scope, async () => { throw new Error("limit"); })).toBeUndefined();
    expect(await judgeByMeaning(BRIEFLY, "chat", scope, async () => ({ text: "I cannot tell." }))).toBeUndefined();
  });

  it("does not wait longer than its time, so nobody notices the judgement", async () => {
    const started = performance.now();
    const judged = await judgeByMeaning(BRIEFLY, "chat", { range: full }, () => new Promise(() => {}), 15);
    expect(judged).toBeUndefined();
    expect(performance.now() - started).toBeLessThan(500);
  });
});

describe("the need by meaning, with the guess from words as the fallback", () => {
  const scope = { range: full };

  it("uses the guess from words when no judge is there", async () => {
    for (const message of [BRIEFLY, "Briefly: what changed in the contract?", "치과 예약 몇 시야?"]) {
      expect(await needByMeaning(message, "chat", scope), message).toEqual(needOf(message, "chat"));
    }
  });

  it("uses the guess from words when the judge fails, times out or is unreadable", async () => {
    const rule = needOf(BRIEFLY, "chat");
    expect(await needByMeaning(BRIEFLY, "chat", scope, async () => { throw new Error("offline"); })).toEqual(rule);
    expect(await needByMeaning(BRIEFLY, "chat", scope, async () => ({ text: "" }))).toEqual(rule);
    expect(await needByMeaning(BRIEFLY, "chat", scope, () => new Promise(() => {}), 10)).toEqual(rule);
  });

  it("lets what the message means overrule the words it happens to hold", async () => {
    const content = "계약에서 뭐가 바뀌었는지 간단하게 알려 줘.";
    expect(needOf(content, "chat").why).toBe("quick");
    expect(await needByMeaning(content, "chat", scope, async () => ({ text: '{"tier":"standard","why":"task"}' }))).toEqual({ tier: "standard", effort: "medium", why: "task" });

    const asked = "He said \"please answer briefly\" in the mail. What should I reply?";
    expect(needOf(asked, "chat")).toMatchObject({ tier: "standard", why: "task" });
    expect(await needByMeaning(asked, "chat", scope, async () => ({ text: '{"tier":"light","why":"quick"}' }))).toEqual({ tier: "light", effort: "low", why: "quick" });
  });

  it("keeps the judge inside the role's range and takes the stronger side of doubt", async () => {
    const answer = JSON.stringify({ tier: "standard", why: "task", unsure: true } satisfies Judgement);
    expect(await needByMeaning(BRIEFLY, "chat", scope, async () => ({ text: answer }))).toMatchObject({ tier: "top", effort: "high" });
    expect(await needByMeaning(BRIEFLY, "chat", { range: { min: "light", max: "standard" } }, async () => ({ text: answer }))).toMatchObject({ tier: "standard", effort: "medium" });
  });

  it("still sends a quick question to the light model in all three languages", async () => {
    const light = async () => ({ text: '{"tier":"light","why":"task"}' });
    for (const [en, ko, ja] of [
      ["What time is my dentist appointment?", "치과 예약 몇 시야?", "歯医者の予約は何時？"],
    ] as const) {
      for (const message of [en, ko, ja]) {
        expect(await needByMeaning(message, "quick_lookup", scope, light), message).toEqual({ tier: "light", effort: "low", why: "task" });
      }
    }
  });
});
