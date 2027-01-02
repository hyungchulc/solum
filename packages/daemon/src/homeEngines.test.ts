import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { OPENCODE_TERMS_VERSION, updateSettings } from "@solum/core";
import { homeConversation } from "./homeConversation.js";
import { ENGINES, HomeDesk, until } from "./homeTurns.testProgram.js";

let desk: HomeDesk;
beforeEach(() => { desk = new HomeDesk(); vi.stubEnv("PATH", desk.env.PATH); vi.stubEnv("OLLAMA_HOST", desk.env.OLLAMA_HOST); });
afterEach(async () => { await desk.close(); vi.unstubAllEnvs(); });

const alive = (pid: number) => { try { return process.kill(pid, 0); } catch { return false; } };
/** The program that has this message and waits in the middle of its answer. */
const holds = (words: string) => until(() => {
  const held = path.join(desk.dir, "held"), runs = desk.runs().filter(({ asked }) => asked.includes(words));
  return existsSync(held) && readFileSync(held, "utf8").includes(words) && runs.at(-1);
});

// What Home does beside a running answer, into it and against it is its own work. So it is the same with every program (issue 906).
it.each(ENGINES)("answers beside a running answer of %s, takes what is added into it, and stops it at once", async (modelId) => {
  const program = modelId.split("/")[0]!, ask = async (message: string) => (await desk.ask(message, { modelId })).reply;
  desk.program(program);
  desk.play([
    { when: "Plan a trip\n\nAlso a hotel", say: ["With a hotel."] },
    { when: "Also a hotel", sees: "consider_running", raw: '{"tool":"consider_running"}', addsTo: 1 },
    { when: "Plan a trip", say: ["Day one ", "on the coast."], holdAt: 1 },
    { when: "Compare ten tents", say: ["I look ", "at tents."], holdAt: 1 },
  ]);
  await desk.open();
  updateSettings(desk.ctx!.db, { models: { learnsConsent: { [modelId]: OPENCODE_TERMS_VERSION } } });
  homeConversation(desk.ctx!).store.most = 4;
  // Solum looks at what a Grok can switch off before it is chosen.
  expect((await desk.send("GET", `/api/models/${program}/sign-in`)).data).not.toMatchObject({ signedIn: false });

  const trip = ask("Plan a trip"), { pid } = await holds("Plan a trip");
  expect(await ask("What is 2 + 2?")).toMatchObject({ status: 200, data: { reply: "Fine." } });
  expect((await ask("Also a hotel")).status).toBe(202);
  expect(await trip).toMatchObject({ status: 200, data: { reply: "With a hotel." } });
  expect(alive(pid)).toBe(false);

  const tents = ask("Compare ten tents"), slow = await holds("Compare ten tents"), { active } = await desk.state(), began = Date.now();
  expect((await desk.send("POST", "/api/home/cancel", { id: active!.id })).status).toBe(200);
  expect((await tents).status).not.toBe(200);
  expect(Date.now() - began).toBeLessThan(3_000);
  await until(() => !alive(slow.pid));
  expect(await ask("And 3 + 3?")).toMatchObject({ status: 200, data: { reply: "Fine." } });
  const { turns, active: left, beside, next } = await desk.state();
  expect([left, beside, next]).toEqual([undefined, undefined, undefined]);
  expect(turns.map(({ message, unfinished }) => [message, unfinished])).toEqual([["What is 2 + 2?", undefined], ["Plan a trip\n\nAlso a hotel", undefined], ...turns.slice(2, -1).map(() => ["Compare ten tents", "stopped"]), ["And 3 + 3?", undefined]]);
  expect([...new Set(desk.runs().map(({ program }) => program))]).toEqual([program]);
}, 60_000);
