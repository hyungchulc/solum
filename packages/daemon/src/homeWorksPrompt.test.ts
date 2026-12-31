import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { worksInDb } from "./homeWorks.js";
import { HomeDesk, until } from "./homeTurns.testProgram.js";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 30_000 });
let desk: HomeDesk;
beforeEach(() => { desk = new HomeDesk(); vi.stubEnv("PATH", desk.env.PATH); vi.stubEnv("OLLAMA_HOST", desk.env.OLLAMA_HOST); });
afterEach(async () => { await desk.close(); vi.unstubAllEnvs(); });

const idle = () => until(async () => { const state = await desk.state(); return !state.active && !state.next && state; });

describe("the work list in the Home prompt", () => {
  it("tells the running turn what Home is doing, and the next turn what just ended", async () => {
    desk.play([{ when: "List my open tasks", say: ["You have ", "three."], holdAt: 1 }]);
    await desk.open();
    const first = await desk.ask("List my open tasks");
    await until(async () => (await desk.state()).active?.partial === "You have ");
    // Another message waits while the answer is still being written.
    expect((await (await desk.ask("What is a heron?")).reply).status).toBe(202);
    expect(worksInDb(desk.ctx!.db, { modelId: "claude" }).map(({ title, state }) => [title, state])).toEqual([
      ["List my open tasks", "running"],
      ["What is a heron?", "waiting"],
    ]);

    desk.go();
    expect((await first.reply).status).toBe(200);
    await idle();
    const [running, after] = desk.runs();
    expect(running!.system).toMatch(/Home work at \S+: 1 running, 0 waiting, 0 just ended\./);
    expect(running!.system).toContain('- running for ');
    expect(running!.system).toContain('"List my open tasks"');

    // The message that waited answers next: the turn before it has just ended, and it is the one running now.
    expect(after!.system).toMatch(/Home work at \S+: 1 running, 0 waiting, 1 just ended\./);
    expect(after!.system).toMatch(/- running for [^:]+: "What is a heron\?"/);
    expect(after!.system).toMatch(/- done [^:]+ ago: "List my open tasks"/);
    expect(after!.system).toContain("Today is ");
  });

  it("leaves a turn that stays on this computer out of the list of another model", async () => {
    await desk.open();
    const here = await desk.ask("PRIVATE-PLAN sushi", { modelId: "solum-local", onDevice: true });
    expect((await here.reply).status).toBe(200);
    expect(worksInDb(desk.ctx!.db, { modelId: "claude" })).toEqual([]);

    const away = await desk.ask("Which sushi place?");
    expect((await away.reply).status).toBe(200);
    const [run] = desk.runs();
    expect(run!.system).toContain('- running for ');
    expect(run!.system).toContain('"Which sushi place?"');
    expect(run!.system).not.toContain("PRIVATE-PLAN");
  });

  it("says nothing of Home's work while Solum is incognito", async () => {
    await desk.open();
    expect((await (await desk.ask("Remember FACT-ALPHA")).reply).status).toBe(200);
    expect(worksInDb(desk.ctx!.db, { modelId: "claude" }).map(({ title }) => title)).toEqual(["Remember FACT-ALPHA"]);
    expect((await desk.send("PUT", "/api/incognito", { reads: true })).status).toBe(200);
    expect(worksInDb(desk.ctx!.db, { modelId: "claude" })).toEqual([]);
  });
});
