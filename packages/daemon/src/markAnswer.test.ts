import { getSettings, LimitLog, MARK_ANSWER_INSTRUCTION, updateSettings } from "@solum/core";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { HomeDesk, until } from "./homeTurns.testProgram.js";
import { SEES, SOONEST } from "./markAnswer.js";

let desk: HomeDesk;
const jpeg = (words: string) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(40), Buffer.from(words)]).toString("base64");
const PART = jpeg("THE-MARKED-PART"), WHOLE = jpeg("THE-WHOLE-SCREEN");

beforeEach(async () => {
  desk = new HomeDesk();
  vi.stubEnv("PATH", desk.env.PATH); vi.stubEnv("HOME", desk.dir); vi.stubEnv("USERPROFILE", desk.dir); vi.stubEnv("OLLAMA_HOST", "127.0.0.1:9");
  await desk.open();
  // After Setup, the models of Claude have names.
  updateSettings(desk.ctx!.db, { general: { onboardingCompleted: true }, privacy: { pictureOutside: "always" } });
});
afterEach(async () => { await desk.close(); vi.unstubAllEnvs(); });

/** The files of a part that was marked on a screen with these words. */
async function marked(words = "Halo P40 home projector") {
  const { id } = desk.ctx!.db.createRecord({ type: "capture", title: "Invented page", body: words, properties: { appName: "Browser" }, provenance: "user_direct", startAt: "2026-12-30T05:00:00.000Z" });
  const { data } = await desk.send("POST", "/api/home/moment", { id, region: { x: 0.7, y: 0.05, width: 0.25, height: 0.4 }, picture: PART, whole: WHOLE });
  return [data.attachment.id, data.picture.id, data.whole.id] as string[];
}
const ask = async (message: string, more: Parameters<HomeDesk["ask"]>[1] = {}) => (await (await desk.ask(message, { attachmentIds: await marked(), ...more })).reply);
const after = (args: readonly string[], name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const reasons = () => (desk.ctx!.db.sqlite.prepare("SELECT reason FROM model_usage ORDER BY rowid").all() as { reason: string }[]).map(({ reason }) => reason);

it("answers with one request to the model that answers soonest, which sees both pictures and may draw", async () => {
  desk.play([{ when: "How does this work", say: ["It is the lens. ", "It makes the small picture large."] }]);
  // The app lets a program that somebody chose search the web too.
  const { status, data } = await ask("How does this work?", { modelId: "claude", effort: "high", web: "claude" });
  expect(status, JSON.stringify(data)).toBe(200);
  expect(data.reply).toBe("It is the lens. It makes the small picture large.");
  const [run, ...others] = desk.runs();
  expect(others).toEqual([]);
  expect([run!.plans, after(run!.args, "--model"), after(run!.args, "--effort")]).toEqual([false, "sonnet", "low"]);
  expect(run!.pictures).toEqual([PART, WHOLE]);
  expect(run!.input).toContain(MARK_ANSWER_INSTRUCTION);
  expect(run!.input).toContain("Halo P40 home projector");
  expect(reasons()).toEqual([expect.stringContaining(SOONEST)]);
});

it("goes on like every other question when something has to be looked up, and shows nothing of that request", async () => {
  desk.play([
    { when: "my notes", sees: '{"tool":"look_up"}', say: ['{"tool":', '"look_up"}'], holdAt: 1 },
    { when: "my notes", say: ["Your note says Friday."], raw: '{"done":true}' },
  ]);
  const asked = await desk.ask("When does it come, by my notes?", { attachmentIds: await marked() });
  const { active } = await until(async () => { const state = await desk.state(); return state.active?.phase === "running" && desk.runs().length === 1 && state; });
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(JSON.stringify(await desk.live(active!.id))).not.toContain("tool");
  desk.go();
  const { status, data } = await asked.reply;
  expect(status, JSON.stringify(data)).toBe(200);
  expect(data.reply).toBe("Your note says Friday.");
  const runs = desk.runs();
  expect(runs.map(({ plans }) => plans)).toEqual([false, true, false]);
  // The one that answers in the end has the picture and the rules for a drawing too, and is the one of the chat.
  expect(runs[2]!.pictures).toEqual([PART, WHOLE]);
  expect(runs[2]!.input).toContain(MARK_ANSWER_INSTRUCTION);
  expect(runs[2]!.input).not.toContain("look_up");
});

it("asks the model of the chat when somebody wants that, also with one request", async () => {
  updateSettings(desk.ctx!.db, { models: { screenAnswers: "chat" } });
  desk.play([{ when: "What is this", say: ["A lens."] }]);
  expect((await ask("What is this?", { modelId: "claude/opus" })).data.reply).toBe("A lens.");
  expect(desk.runs().map(({ plans, args }) => [plans, after(args, "--model"), after(args, "--effort")])).toEqual([[false, "opus", undefined]]);
  expect(reasons()).toEqual([expect.not.stringContaining(SOONEST)]);
});

it("lets the model of the chat answer when only the quick one is at its limit", async () => {
  desk.play([
    { when: "What is this", sees: '{"tool":"look_up"}', refused: "You've hit your Sonnet limit · resets 3pm" },
    { when: "What is this", say: ["A lens."], raw: '{"done":true}' },
  ]);
  const { status, data } = await ask("What is this?", { modelId: "claude/opus" });
  expect(status, JSON.stringify(data)).toBe(200);
  expect(data.reply).toBe("A lens.");
  expect(desk.runs().map(({ args }) => after(args, "--model"))).toEqual(["sonnet", "opus", "opus"]);
});

it("gives a question for Quota to a program that sees the picture, and asks about that one", async () => {
  desk.program("agy");
  const db = desk.ctx!.db, resetsAt = new Date(Date.now() + 86_400_000).toISOString(), now = new Date();
  new LimitLog(db).save("claude", [{ window: "seven_day", usedPct: 60, resetsAt }], { now, answered: false });
  updateSettings(db, { privacy: { pictureOutside: "" }, models: { routingMode: "quota", providerPriority: ["agy", "claude"] } });
  desk.play([{ when: "What is this", say: ["A lens."] }]);
  const { data } = await ask("What is this?", { modelId: "quota" });
  expect(data.waiting, JSON.stringify(data)).toMatchObject({ tool: "picture_consent", picture: { model: "claude" } });
  expect(desk.runs()).toEqual([]);
  const done = await desk.send("POST", `/api/home/calls/${data.waiting.id}`, { approved: true, pictureChoice: "this_time" });
  expect(done.data.reply, JSON.stringify(done.data)).toBe("A lens.");
  expect(desk.runs().map(({ program, pictures }) => [program, pictures.length])).toEqual([["claude", 2]]);
  expect(getSettings(db).privacy.pictureOutside).toBe("");
  expect(SEES).toBeTruthy();
});

it("takes only the last messages along, for somebody who waits in front of the screen", async () => {
  desk.play([{ when: "story", say: ["x".repeat(5_000)] }, { when: "And this", say: ["The other lens."] }]);
  await (await desk.ask("Tell me a story")).reply;
  await (await desk.ask("Good morning")).reply;
  const before = desk.runs().length;
  expect((await ask("And this one?")).data.reply).toBe("The other lens.");
  const [run] = desk.runs().slice(before);
  expect(run!.input + run!.system).toContain("Good morning");
  expect(run!.input + run!.system).not.toContain("x".repeat(5_000));
});
