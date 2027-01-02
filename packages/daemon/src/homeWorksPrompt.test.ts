import { updateSettings } from "@solum/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { homeConversation } from "./homeConversation.js";
import { RUNNING_RULES, worksInDb } from "./homeWorks.js";
import { HomeDesk, until } from "./homeTurns.testProgram.js";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 30_000 });
let desk: HomeDesk;
beforeEach(() => { desk = new HomeDesk(); vi.stubEnv("PATH", desk.env.PATH); vi.stubEnv("OLLAMA_HOST", desk.env.OLLAMA_HOST); });
afterEach(async () => { await desk.close(); vi.unstubAllEnvs(); });

const idle = () => until(async () => { const state = await desk.state(); return !state.active && !state.next && state; });

describe("the work list in the Home prompt", () => {
  it("tells a turn what runs beside it and what just ended, and nothing of itself", async () => {
    desk.play([{ when: "List my open tasks", say: ["You have ", "three."], holdAt: 1 }]);
    await desk.open();
    const first = await desk.ask("List my open tasks");
    const id = (await until(async () => { const { active } = await desk.state(); return active?.partial === "You have " && active; })).id;
    expect((await (await desk.ask("What is a heron?")).reply).status).toBe(200);
    expect(worksInDb(desk.ctx!.db, { modelId: "claude" }).map(({ title, state }) => [title, state])).toEqual([
      ["List my open tasks", "running"],
      ["What is a heron?", "done"],
    ]);
    expect(worksInDb(desk.ctx!.db, { modelId: "claude", except: id }).map(({ title }) => title)).toEqual(["What is a heron?"]);

    desk.go();
    expect((await first.reply).status).toBe(200);
    await idle();
    await (await desk.ask("And a stork?")).reply;
    const [alone, beside, after] = desk.runs();
    expect(alone!.system).toContain("Nothing is running, waiting or just ended on Home.");
    expect(alone!.system).not.toContain(RUNNING_RULES);

    expect(beside!.system).toMatch(/Home work at \S+: 1 running, 0 waiting, 0 just ended\./);
    expect(beside!.system).toMatch(/- \[1\] running for [^:]+, writing its answer: "List my open tasks"/);
    expect(beside!.system).not.toContain('"What is a heron?"');
    expect(beside!.system).toContain(RUNNING_RULES);

    expect(after!.system).toMatch(/Home work at \S+: 0 running, 0 waiting, 2 just ended\./);
    expect(after!.system).toMatch(/- done [^:]+ ago: "List my open tasks"\n- done [^:]+ ago: "What is a heron\?"/);
    expect(after!.system).not.toContain(RUNNING_RULES);
    expect(after!.system).toContain("On the user's computer: ");
  });

  it("leaves a turn that stays on this computer out of the list of another model", async () => {
    await desk.open();
    const here = await desk.ask("PRIVATE-PLAN sushi", { modelId: "solum-local", onDevice: true });
    expect((await here.reply).status).toBe(200);
    expect(worksInDb(desk.ctx!.db, { modelId: "claude" })).toEqual([]);

    const away = await desk.ask("Which sushi place?");
    expect((await away.reply).status).toBe(200);
    const [run] = desk.runs();
    expect(run!.system).toContain("Nothing is running, waiting or just ended on Home.");
    expect(run!.system).not.toContain("PRIVATE-PLAN");
  });

  it("says nothing of Home's work while Solum is incognito", async () => {
    await desk.open();
    expect((await (await desk.ask("Remember FACT-ALPHA")).reply).status).toBe(200);
    expect(worksInDb(desk.ctx!.db, { modelId: "claude" }).map(({ title }) => title)).toEqual(["Remember FACT-ALPHA"]);
    expect((await desk.send("PUT", "/api/incognito", { reads: true })).status).toBe(200);
    expect(worksInDb(desk.ctx!.db, { modelId: "claude" })).toEqual([]);
  });

  it("takes each value out of the whole title before it is cut, in private mode", async () => {
    await desk.open();
    updateSettings(desk.ctx!.db, { privacy: { privateMode: true } });
    // Each value begins at the 71st character, so a title cut at 80 would leave a piece of it behind.
    const pad = "Note ".repeat(14);
    for (const value of ["minsu.kim@example.com", "010-1234-5678", "4111 1111 1111 1111"]) {
      expect((await (await desk.ask(pad + value + " please")).reply).status).toBe(200);
    }
    expect((await (await desk.ask("What are they?")).reply).status).toBe(200);
    const last = desk.runs().at(-1)!;
    expect(last.system).not.toMatch(/minsu\.kim|010-1234|4111 1111/);
    // The whole message was covered first, so the placeholder is what the title was cut from.
    expect(last.system).toContain('"Note Note Note Note Note Note Note Note Note Note Note Note Note Note [EMAIL_1]…"');
    expect(last.system).toContain("[PHONE_1]");
    expect(last.system).toContain("[CARD_1]");
  });

  it("leaves a held message out of the work list, so its words do not go out with the next question", async () => {
    await desk.open();
    updateSettings(desk.ctx!.db, { models: { whenOffline: "wait" } });
    desk.play([{ when: "", refused: true }]);
    const sent = await (await desk.ask("The code word is bluebird")).reply;
    expect(sent.status, JSON.stringify(sent.data)).toBe(202);
    expect(worksInDb(desk.ctx!.db, { modelId: "claude" }).map(({ title }) => title)).toEqual(["The code word is bluebird"]);
    // The word is excluded now, so the message that waited is held when it is its turn to go.
    updateSettings(desk.ctx!.db, { privacy: { excludeNotificationKeywords: ["bluebird"] } });
    desk.play([]);
    await desk.send("POST", "/api/online", {});
    await until(async () => (await desk.state()).next?.[0]?.state === "held" && !homeConversation(desk.ctx!).going);
    expect(worksInDb(desk.ctx!.db, { modelId: "claude" })).toEqual([]);
    expect((await (await desk.ask("What next?")).reply).status).toBe(200);
    const last = desk.runs().at(-1)!;
    expect(last.system).not.toContain("bluebird");
    expect(last.input).not.toContain("bluebird");
  });

  it("puts every title through the same check as the message, so a waiting title with an excluded word holds the resend", async () => {
    await desk.open();
    updateSettings(desk.ctx!.db, { models: { whenOffline: "wait" } });
    desk.play([{ when: "", refused: true }]);
    // Both wait for a connection while no word is excluded yet.
    expect((await (await desk.ask("First question")).reply).status).toBe(202);
    expect((await (await desk.ask("The code word is bluebird")).reply).status).toBe(202);
    await until(async () => (await desk.state()).next?.length === 2 && !homeConversation(desk.ctx!).going);
    const tried = desk.runs().length;
    updateSettings(desk.ctx!.db, { privacy: { excludeNotificationKeywords: ["bluebird"] } });
    // Only the first message is tried; the second one still waits, and its title in the first one's work list has the excluded word.
    desk.play([]);
    await desk.send("POST", "/api/online", {});
    await until(async () => {
      const next = (await desk.state()).next;
      return next?.length && next.every(({ state }) => state === "held") && !homeConversation(desk.ctx!).going && next;
    });
    const next = (await desk.state()).next ?? [];
    expect(next.map(({ message, state }) => [message, state])).toEqual([["First question", "held"], ["The code word is bluebird", "held"]]);
    const reason = next[0]!.reason as { key?: string } | string | undefined;
    expect(typeof reason === "object" ? reason?.key : reason).toContain("words that you exclude");
    // The first message was held before a model was asked: its title in the work list had the excluded word.
    expect(desk.runs()).toHaveLength(tried);
  });
});
