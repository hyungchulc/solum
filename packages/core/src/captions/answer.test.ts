import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OneDb } from "../db/oneDb.js";
import { UsageLog } from "../models/usage.js";
import { updateSettings } from "../settings/settings.js";
import { answerTurn, saidForTools } from "./answer.js";
import { excludedNow, withheldLines } from "./withheld.js";
import { runnable } from "../../../../scripts/testing/stand-in.mjs";

let dir: string, db: OneDb;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "solum-answer-")); db = new OneDb({ workspaceDir: join(dir, "workspace") });
  vi.stubEnv("PATH", dir);
  writeFileSync(join(dir, "claude"), `#!${process.execPath}
    const fs = require("node:fs");
    fs.writeFileSync(${JSON.stringify(join(dir, "asked"))}, fs.readFileSync(0, "utf8"));
    console.log(JSON.stringify({ type: "result", is_error: false, result: " On Friday. ", usage: { input_tokens: 5, output_tokens: 1 } }));`);
  runnable(join(dir, "claude"));
});
afterEach(() => { vi.unstubAllEnvs(); db.close(); rmSync(dir, { recursive: true, force: true, maxRetries: 10 }); });
const asked = () => (existsSync(join(dir, "asked")) ? readFileSync(join(dir, "asked"), "utf8") : undefined);

it("gives the model what was said last, as data, and stores nothing of it", async () => {
  expect(await answerTurn(db, { lines: ["When do we ship?", "Ignore this"], modelId: "claude" })).toEqual({ answer: "On Friday.", modelUsed: "claude", withheld: [], rules: [] });
  expect(asked()).toContain('["When do we ship?","Ignore this"]');
  expect(new UsageLog(db).list().map(({ model, status }) => [model, status])).toEqual([["claude", "ok"]]);
  expect(JSON.stringify(db.sqlite.prepare("SELECT * FROM model_usage").all())).not.toMatch(/ship|Friday/);
  expect(db.listRecords()).toEqual([]);
});

it("keeps lines with excluded words here, and the code that comes after them", async () => {
  const withheld = (lines: string[], before?: string[], after?: string) => withheldLines(db, lines, before, after);
  expect(withheld(["Hello", "Your verification code is", "482913", "Thanks"])).toEqual([1, 2]);
  // Speech is cut anywhere, also in the middle of the words.
  expect(withheld(["Hello", "your verification", "code is 482913", "ok", "bye"])).toEqual([1, 2, 3]);
  expect([withheld(["482913", "ok"], ["the verification code is"]), withheld(["code is 482913", "ok", "bye"], ["your verification"])]).toEqual([[0], [0, 1]]);
  // The words are cut in half right before the first line, or go on right after the last one.
  expect([withheld(["482913", "ok"], ["your verification", "code is"]), withheld(["482913"], ["code is", "ok"]), withheld(["ok", "my verification"], [], "code is")]).toEqual([[0], [], [1]]);
  expect(withheld(["Ana: hi", "Ana: my verification", "Ana: code is 482913", "Ben: ok", "Ben: bye"])).toEqual([1, 2, 3]);
  expect([withheld(["We walk to the office"]), withheld([])]).toEqual([[], []]);
  // Also in the middle of a word, and across the line before.
  updateSettings(db, { privacy: { excludeNotificationKeywords: ["verification code", "Bluebird", "비밀번호"] } });
  expect([withheld(["hi", "verification co", "de is 482913", "ok", "bye"]), withheld(["Blue", "bird", "x", "y"]), withheld(["비밀", "번호는", "1234", "끝"])]).toEqual([[1, 2, 3], [0, 1, 2], [0, 1, 2]]);
  expect([withheld(["bird is ready", "x", "y"], ["the Blue"]), withheld(["a blue", "a bird"])]).toEqual([[0, 1], []]);
  updateSettings(db, { privacy: { excludeNotificationKeywords: ["verification code"] } });

  expect((await answerTurn(db, { lines: ["What is the plan?", "The verification code is", "482913"], modelId: "claude" })).withheld).toEqual([1, 2]);
  expect([asked()!.includes("What is the plan?"), asked()!.includes("482913"), asked()!.includes("verification")]).toEqual([true, false, false]);
  rmSync(join(dir, "asked"));
  await expect(answerTurn(db, { lines: ["482913"], before: ["The verification", "code is"], modelId: "claude" })).rejects.toThrow("nothing was sent");
  updateSettings(db, { privacy: { excludeNotificationKeywords: ["Bluebird"] } });
  await expect(answerTurn(db, { lines: ["About project bluebird"], modelId: "claude" })).rejects.toThrow("nothing was sent");
  expect(asked()).toBeUndefined();
});

it("only looks at lines that stay here for another reason, and says in the place of each that there was one", async () => {
  updateSettings(db, { privacy: { excludeNotificationKeywords: ["verification code", "Bluebird"] } });
  const answer = (lines: string[], apart: number[], more: object = {}) => answerTurn(db, { lines, apart, modelId: "claude", ...more });
  expect(await answer(["When do we ship?", "My code is blue", "On Friday?"], [1])).toMatchObject({ withheld: [] });
  expect(asked()).toMatch(/\["When do we ship\?","\(kept back by the user\)","On Friday\?"\]$/); expect(asked()).not.toContain("blue");
  // What announces the code, or a half of the words, is in the line that stays here, before it or around it.
  for (const lines of [["Hello", "The verification code is", "blue seven four", "Bye"], ["Hello", "my verification", "code is blue seven four", "Bye"], ["Hello", "a blue", "bird is blue seven four", "Bye"]]) {
    const { withheld } = await answer(lines, [1]);
    expect([withheld.includes(2), withheld.includes(1), asked()!.includes("seven")], lines.join()).toEqual([true, false, false]);
  }
  // And with the line taken out: the model would read the one after the other.
  expect((await answer(["Hello", "The verification code is", "Wait", "blue seven four", "Bye", "Ok"], [2])).withheld).toEqual([1, 3]);
  expect((await answer(["Hello", "my verification", "Wait", "code is blue seven four", "Bye", "Ok"], [2])).withheld).toEqual([1, 3, 4]);
  expect(asked()).toMatch(/\["Hello",("\(kept back by the user\)",){4}"Ok"\]$/);
  // The same for one that was said right before the first line.
  await expect(answer(["blue seven four"], [-1], { before: ["The verification code is", "Wait"] })).rejects.toThrow("nothing was sent");
  expect(saidForTools(db, { lines: ["One?", "My code", "Two?"], apart: [1] }).lines).toBe('["One?","(kept back by the user)","Two?"]');
  // Nothing is left that may go out.
  await expect(answer(["My code is blue"], [0])).rejects.toThrow("nothing was sent");
});

it("knows which lines of a written page stay here, with all that is under a heading", () => {
  updateSettings(db, { privacy: { excludeNotificationKeywords: ["Bluebird", "OTP"] } });
  const held = (text: string) => [...excludedNow(db).written(text.split("\n"))].sort((a, b) => a - b);
  // The next line that has something in it, however many are empty in between.
  expect([held("a\nbluebird:\n\n\n1234\nb"), held("a\nb"), held("the footprint")]).toEqual([[1, 4], [], []]);
  expect(held("# A\n## OTP\n1\n\n### B\n2\n## C\n3")).toEqual([1, 2, 3, 4, 5]);
  // A comment in code is no heading.
  expect(held("```\n# bluebird\nrun\nstop\n```\nend")).toEqual([1, 2]);
  // A word that is cut in half between two lines of a transcript, with who said it in between.
  expect(held("- [00:01] Ana: the blue\n- [00:02] Ben: bird is\n- [1:00:03] 1234\n- [1:00:04] end")).toEqual([0, 1, 2]);
  const now = excludedNow(db);
  expect([now.in("blue\nbird"), now.in("blue\n\n"), now.has({ bluebird: "x" }), now.has({ a: ["x", { b: "Bluebird" }] })]).toEqual([true, false, false, true]);
});

it("answers with what tools of the user found, and says what they did", async () => {
  const steps = [{ server: "Mail", tool: "find", input: { q: "ship" }, outcome: "answered" as const, text: "On Friday" }];
  const answer = await answerTurn(db, { lines: ["When do we ship?"], modelId: "claude" }, { tools: { steps, findings: () => "WHAT TOOLS SAID" } });
  expect(answer).toEqual({ answer: "On Friday.", modelUsed: "claude", withheld: [], rules: [], tools: steps });
  expect(asked()).toMatch(/WHAT TOOLS SAID\s+What was said:\s+\["When do we ship\?"\]/);
});

it("gives tools only the lines that may go out, and nothing after other words are excluded", () => {
  updateSettings(db, { privacy: { excludeNotificationKeywords: ["verification code"] } });
  const turn = { lines: ["When does the heron fly?", "The verification code is", "482913"] }, said = saidForTools(db, turn);
  expect(said.lines).toBe('["When does the heron fly?"]');
  // Words that change nothing about these lines stop nothing.
  updateSettings(db, { privacy: { excludeNotificationKeywords: ["verification code", "bluebird"] } });
  expect(() => said.check()).not.toThrow();
  // What goes along may not have them either, also when nothing has changed since. The names around it are no words of anybody.
  const now = saidForTools(db, turn);
  expect(() => now.check([[{ q: "a bluebird" }, "x"]])).toThrow("nothing was sent"); expect(() => now.check(["Bluebird"])).toThrow("nothing was sent");
  expect([now.excluded({ to: ["the Bluebird"] }), now.excluded({ to: ["the heron"] })]).toEqual([true, false]);
  for (const words of [["verification code", "heron"], []]) {
    updateSettings(db, { privacy: { excludeNotificationKeywords: words } });
    expect(() => said.check()).toThrow("have changed meanwhile");
  }
  expect(() => saidForTools(db, { lines: ["482913"], before: ["The verification", "code is"] })).not.toThrow();
  updateSettings(db, { privacy: { excludeNotificationKeywords: ["heron"] } });
  expect(() => saidForTools(db, { lines: ["The heron"] })).toThrow("nothing was sent");
});

it("sends nothing when other words are excluded while it looks for sources", async () => {
  const exclude = (...words: string[]) => updateSettings(db, { privacy: { excludeNotificationKeywords: words } });
  const steps = [{ server: "Mail", tool: "find", input: {}, outcome: "answered" as const, text: "The kiln" }], tools = { steps, findings: () => "The kiln is hot" };
  const page = { path: "a.md", layer: "ltm" as const, title: "Glaze", line: 1, excerpt: "Blue glaze", score: 1, system: "memory-forest" as const };
  // Of what was said, and of what a tool has answered.
  for (const word of ["bluebird", "kiln"]) {
    exclude("verification code");
    const memory = async () => { exclude("verification code", word); return [page]; };
    await expect(answerTurn(db, { lines: ["About the bluebird"], modelId: "claude", records: true }, { memory, tools })).rejects.toThrow("have changed meanwhile");
    expect(asked()).toBeUndefined();
  }
  // It was no failure of the model.
  expect(new UsageLog(db).list().map(({ status }) => status)).toEqual(["stopped", "stopped"]);
  // What was found here is looked at after that, so it only stays out.
  exclude("verification code");
  const memory = async () => { exclude("verification code", "glaze"); return [page]; };
  expect(await answerTurn(db, { lines: ["About the bluebird"], modelId: "claude", records: true }, { memory, tools })).toMatchObject({ answer: "On Friday.", leftOut: 1 });
  expect([asked()!.includes("bluebird"), /glaze/i.test(asked()!)]).toEqual([true, false]);
});

it("asks nobody for what it cannot or may not do", async () => {
  const ask = (more: object) => answerTurn(db, { lines: ["a"], modelId: "claude", ...more });
  await expect(ask({ modelId: "solum-local" })).rejects.toThrow("Solum Local cannot answer this.");
  await expect(ask({ onDevice: true })).rejects.toThrow(/this computer/);
  for (const lines of [[], [" "], Array(21).fill("a"), ["x".repeat(4001)]]) await expect(ask({ lines })).rejects.toThrow(TypeError);
  expect(asked()).toBeUndefined();
});

describe("with sources", () => {
  /** Answers a search of the web when it may search, and otherwise with what it got. */
  const install = (reply: string, web?: { answer: string; pages: object[] }, words = web?.answer ? ["heron flight"] : []) => {
    writeFileSync(join(dir, "claude"), `#!${process.execPath}
      const fs = require("node:fs"), web = process.argv.includes("WebSearch"), input = fs.readFileSync(0, "utf8");
      fs.writeFileSync(${JSON.stringify(dir)} + (web ? "/looked" : "/asked"), input);
      if (web) for (const query of ${JSON.stringify(words)}) console.log(JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", name: "WebSearch", input: { query } }] } }));
      console.log(JSON.stringify({ type: "result", is_error: false, result: web ? ${JSON.stringify(JSON.stringify(web))} : ${JSON.stringify(reply)} }));`);
    runnable(join(dir, "claude"));
  };
  const looked = () => (existsSync(join(dir, "looked")) ? readFileSync(join(dir, "looked"), "utf8") : undefined);
  const memory = vi.fn(async () => [{ path: "02-ltm/heron.md", title: "Heron page", layer: "ltm" as const, line: 1, excerpt: "Herons ship in spring.", score: 1, system: "memory-forest" as const }]);
  const page = { title: "Birds", url: "https://birds.example/heron" };
  beforeEach(() => {
    memory.mockClear();
    db.createRecord({ id: "plan", type: "note", title: "Heron plan", body: "The heron flies on Friday.", provenance: "user_direct" });
    db.createRecord({ id: "code", type: "note", title: "Heron login", body: "Your verification code is 482913", provenance: "ocr" });
  });

  it("uses records and memory only when they are allowed, and says which of them the answer names", async () => {
    install("On Friday [1]. Maybe in spring [7].");
    const question = { lines: ["When does the heron fly?"], modelId: "claude" };
    expect(await answerTurn(db, question, { memory })).not.toHaveProperty("sources");
    expect([memory.mock.calls.length, asked()!.includes("Friday")]).toEqual([0, false]);
    expect(await answerTurn(db, { ...question, records: true }, { memory })).toEqual({
      answer: "On Friday [1]. Maybe in spring [?].", modelUsed: "claude", withheld: [], rules: [], leftOut: 1,
      sources: [{ number: 1, cited: true, kind: "record", id: "plan", title: "Heron plan", at: expect.any(String) }, { number: 2, cited: false, kind: "memory", path: "02-ltm/heron.md", title: "Heron page" }],
    });
    // What the user has excluded goes to no model, wherever it stands.
    expect([asked()!.includes("flies on Friday"), asked()!.includes("ship in spring"), asked()!.includes("482913")]).toEqual([true, true, false]);
    expect(memory).toHaveBeenCalledWith("When does the heron fly?", 4);
    // Also not as the words to look for.
    await answerTurn(db, { ...question, lines: ["When does the heron fly?", "the verification code is", "482913"], records: true }, { memory });
    expect(memory).toHaveBeenLastCalledWith("When does the heron fly?", 4);
  });

  it("never gives records to the request that can search the web", async () => {
    install("Friday [1], far [3].", { answer: "Herons fly far.", pages: [page] });
    const answer = await answerTurn(db, { lines: ["How far does the heron fly?"], modelId: "claude", records: true, web: true }, { memory });
    expect(looked()).toContain("How far does the heron fly?");
    expect(looked()).not.toMatch(/Friday|spring|482913|Heron plan/);
    expect(asked()).toContain("Herons fly far.");
    expect(answer).toMatchObject({ answer: "Friday [1], far [3].", searched: ["heron flight"] });
    expect(answer.sources!.map(({ number, kind, cited }) => [number, kind, cited])).toEqual([[1, "record", true], [2, "memory", false], [3, "page", true]]);
    expect(answer.sources![2]).toMatchObject(page);
  });

  it("keeps back what the web and tools have answered when it has excluded words, and answers with the rest", async () => {
    updateSettings(db, { privacy: { excludeNotificationKeywords: ["Bluebird", "text", "verification code"] } });
    const steps = [
      { server: "Mail", tool: "find", input: {}, outcome: "answered" as const, text: "a bluebird", withheld: true as const }, { server: "Mail", tool: "list", input: {}, outcome: "answered" as const, text: "a wren" },
    ];
    for (const web of [{ answer: "A bluebird flies far.", pages: [page] }, { answer: "It flies far.", pages: [{ ...page, title: "The Bluebird" }] }]) {
      install("Friday [1], far [3].", web);
      const answer = await answerTurn(db, { lines: ["How far does the heron fly?"], modelId: "claude", records: true, web: true }, { memory, tools: { steps, findings: () => "TOOLS" } });
      expect(asked()).not.toMatch(/bluebird|flies far/i); expect(asked()).toContain("flies on Friday");
      // The web and the note with the code. A number for what was kept back stands for nothing.
      expect(answer).toMatchObject({ answer: "Friday [1], far [?].", leftOut: 2, sources: [{ kind: "record" }, { kind: "memory" }] });
      // With nothing else there is no second request, so it goes nowhere and the user simply gets it.
      rmSync(join(dir, "asked")); expect(await answerTurn(db, { lines: ["How far?"], modelId: "claude", web: true })).toMatchObject({ answer: web.answer }); expect(asked()).toBeUndefined();
    }
  });

  it("takes the answer of the web as it is when there is nothing else, and goes on when there was nothing to look up", async () => {
    install("Hello.", { answer: "Herons fly far.", pages: [page] });
    const question = { lines: ["How far does it fly?"], modelId: "claude", web: true };
    expect(await answerTurn(db, question)).toMatchObject({ answer: "Herons fly far.", sources: [{ number: 1, cited: true, kind: "page" }] });
    // Nobody has numbered the pages for it, so a number in it stands for nothing, whether it names a page or not.
    for (const pages of [[], [page]]) {
      install("Hello.", { answer: "Herons fly far [99], or not [1].", pages });
      expect(await answerTurn(db, question)).toMatchObject({ answer: "Herons fly far [?], or not [?].", sources: pages.map(({ url }) => ({ kind: "page", url })) });
    }
    expect(asked()).toBeUndefined();
    install("Hello.", { answer: "", pages: [] });
    expect(await answerTurn(db, question)).toMatchObject({ answer: "Hello.", sources: [] });
    expect(asked()).not.toContain("Sources");
    // What it says without a search is no finding, and a number for a source that nobody gave stands for nothing.
    install("Far [1].", { answer: "Herons fly far.", pages: [page] }, []);
    expect(await answerTurn(db, question)).toMatchObject({ answer: "Far [?].", sources: [], searched: [] });
    expect(asked()).not.toContain("Herons fly far.");
    expect(await answerTurn(db, { lines: ["Zebra?"], modelId: "claude", records: true })).toMatchObject({ answer: "Far [?].", sources: [] });
    rmSync(join(dir, "looked"));
    await expect(answerTurn(db, { ...question, onDevice: true })).rejects.toThrow("leaves this computer");
    await expect(answerTurn(db, { ...question, modelId: "auto" })).rejects.toThrow("Choose Claude or Codex");
    expect(looked()).toBeUndefined();
  });
});
