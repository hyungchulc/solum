import { readFileSync } from "node:fs";
import path from "node:path";
import { Conversations, LimitLog, SentLog, updateSettings, type SolumText } from "@solum/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TurnLive } from "./homeLive.js";
import { homeAnswerSoFar } from "./homeReadTools.js";
import { HomeDesk, until } from "./homeTurns.testProgram.js";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 30_000 });
let desk: HomeDesk;
beforeEach(() => { desk = new HomeDesk(); vi.stubEnv("PATH", desk.env.PATH); vi.stubEnv("OLLAMA_HOST", desk.env.OLLAMA_HOST); });
afterEach(async () => { await desk.close(); vi.unstubAllEnvs(); });

const running = () => until(async () => { const { active } = await desk.state(); return active?.phase === "running" && active; });
const partial = (text: string) => until(async () => { const { active } = await desk.state(); return active?.partial === text && active; });
const row = () => desk.ctx!.db.sqlite.prepare("SELECT active_partial AS partial, active_phase AS phase FROM home_conversation").get()!;

describe("an answer while it is written", () => {
  it("is there from the first words, the same in every window, and what is stored is the same as without", async () => {
    await desk.open();
    desk.play([{ when: "herons", say: ["Herons are ", "\"grey\"\nbirds. ", "새 🐦"], holdAt: 1 }]);
    const { reply } = await desk.ask("Tell me about herons"), { id } = await running();
    const first = await until(async () => { const live = await desk.live(id); return live.partial && live; });
    expect(first).toMatchObject({ turn: id, partial: "Herons are ", ended: false });
    expect((await desk.state()).active?.partial).toBe("Herons are ");
    // Two windows wait for more. Neither gets an answer before there is more.
    const windows = [desk.live(id, first.at), desk.live(id, first.at)], early = await Promise.race([windows[0], new Promise((resolve) => setTimeout(resolve, 200, "waits"))]);
    expect(early).toBe("waits");
    desk.go();
    const [one, other] = await Promise.all(windows);
    expect(one!.partial.length).toBeGreaterThan("Herons are ".length);
    expect(one!.at).toBeGreaterThan(first.at);
    expect(other).toEqual(one);
    expect((await reply).data.reply).toBe('Herons are "grey"\nbirds. 새 🐦');
    const { active, turns } = await desk.state();
    expect(active).toBeUndefined();
    expect(turns).toMatchObject([{ message: "Tell me about herons", reply: 'Herons are "grey"\nbirds. 새 🐦' }]);
    expect(turns[0]).not.toHaveProperty("unfinished");
    expect(await desk.live(id, one!.at)).toEqual({ turn: id, at: one!.at, partial: "", ended: true });
    expect(desk.runs()).toMatchObject([{ shown: true }]);
  });

  it("goes away with an answer that Solum does not take, and leaves nothing behind", async () => {
    await desk.open();
    desk.play([{ when: "herons", say: ["A secret heron ", "more"], holdAt: 1, error: "Overloaded" }]);
    const { reply } = await desk.ask("Tell me about herons"), { id } = await partial("A secret heron ");
    desk.ctx!.db.sqlite.prepare("UPDATE home_conversation SET active_partial = 'A secret heron '").run();
    const last = desk.live(id, (await desk.live(id)).at);
    desk.go();
    expect((await reply).status).toBe(502);
    await last;
    const { active, turns } = await desk.state();
    expect(active).toMatchObject({ phase: "interrupted" });
    expect(active).not.toHaveProperty("partial");
    expect(turns).toEqual([]);
    expect(row()).toEqual({ partial: null, phase: "interrupted" });
    expect(JSON.stringify([new SentLog(desk.ctx!.db).list(), new Conversations(desk.ctx!.db).list("secret")])).not.toContain("secret heron");
    // It is written over too, and not only unlinked.
    await desk.ctx!.db.finishScrub();
    expect(readFileSync(desk.ctx!.db.dbPath).includes("A secret heron")).toBe(false);
  });

  it("keeps what is there when it is stopped, marked, and puts it into its place when something else is asked", async () => {
    await desk.open();
    desk.play([{ when: "herons", say: ["Herons are ", "grey."], holdAt: 1 }]);
    const { reply } = await desk.ask("Tell me about herons"), { id } = await partial("Herons are ");
    expect((await desk.send("POST", "/api/home/cancel", { id })).status).toBe(200);
    expect((await reply).status).not.toBe(200);
    const stopped = await desk.state();
    expect(stopped.active).toMatchObject({ id, phase: "interrupted", partial: "Herons are " });
    // It stands there with what there is of its answer, so its words are not in the way of the next ones.
    expect(stopped.draft.value).toBe("");
    desk.go();
    await (await desk.ask("And storks?")).reply;
    const after = await desk.state();
    expect(after.active).toBeUndefined();
    expect(after.turns).toMatchObject([{ message: "Tell me about herons", reply: "Herons are ", unfinished: "stopped" }, { message: "And storks?", reply: "Fine." }]);
    expect(desk.runs().at(-1)!.input).toContain("stopped by the user before it was complete");
  });

  it("is replaced when the same is asked again", async () => {
    await desk.open();
    desk.play([{ when: "herons", say: ["Herons are ", "grey."], holdAt: 1 }]);
    const { reply } = await desk.ask("Tell me about herons"), { id } = await partial("Herons are ");
    await desk.send("POST", "/api/home/cancel", { id });
    await reply;
    desk.go();
    await (await desk.ask("Tell me about herons")).reply;
    expect((await desk.state()).turns).toMatchObject([{ reply: "Herons are grey." }]);
  });

  it("says that sources are read when some were found, and shows no request that is not the answer", async () => {
    await desk.open();
    desk.ctx!.db.createRecord({ type: "note", title: "Heron count", body: "Seven herons at the pond.", provenance: "user_direct" });
    // The first request only wants to look something up.
    desk.play([{ when: "pond", raw: '{"tool":"search_records","query":"herons"}' }]);
    const { reply } = await desk.ask("How many at the pond?");
    const seen: unknown[] = [];
    let at = 0;
    const { id } = await running();
    for (let live = await desk.live(id); !live.ended; live = await desk.live(id, at)) { at = live.at; seen.push(live.doing ?? live.partial); }
    await reply;
    expect(seen).toContainEqual({ kind: "reading", count: 1 });
    expect(JSON.stringify(seen)).not.toContain("search_records");
  });

  it("shows no half of what private mode has covered", async () => {
    await desk.open();
    updateSettings(desk.ctx!.db, { privacy: { privateMode: true, privateNames: ["Mina Park"] } });
    desk.play([{ when: "PERSON_1", say: ["Ask [PER", "SON_1] today."], holdAt: 1 }]);
    const { reply } = await desk.ask("Who is Mina Park?");
    await partial("Ask ");
    desk.go();
    expect((await reply).data.reply).toBe("Ask Mina Park today.");
  });

  it("writes nothing of it while Solum is incognito", async () => {
    await desk.open();
    desk.play([{ when: "herons", say: ["Herons are ", "grey."], holdAt: 1 }]);
    const { reply } = await desk.ask("Tell me about herons"), { id } = await partial("Herons are ");
    expect((await desk.send("PUT", "/api/incognito", { reads: true })).status).toBe(200);
    await reply;
    expect(row().partial).toBeNull();
    const { data } = await desk.send("GET", "/api/incognito");
    expect((await desk.send("DELETE", "/api/incognito", { mark: data.incognito.mark })).status).toBe(200);
    expect((await desk.state()).active).toMatchObject({ id, phase: "interrupted", partial: "Herons are " });
  });

  it("is there once and marked after solumd was killed in the middle, and is not sent again", async () => {
    desk.play([{ when: "herons", say: ["Herons are ", "grey."], holdAt: 1 }]);
    await desk.start();
    await desk.ask("Tell me about herons");
    const { id } = await partial("Herons are ");
    // It is on the disk after a few seconds, and not with each piece.
    await new Promise((resolve) => setTimeout(resolve, 3500));
    await desk.kill();
    desk.go();
    await desk.start();
    const { active, turns } = await desk.state();
    expect(active).toMatchObject({ id, phase: "interrupted", partial: "Herons are " });
    expect(turns).toEqual([]);
    expect(desk.asked()).toEqual(["Tell me about herons"]);
    await (await desk.ask("And storks?")).reply;
    expect((await desk.state()).turns).toMatchObject([{ reply: "Herons are ", unfinished: "interrupted" }, { reply: "Fine." }]);
    expect(desk.asked()).toEqual(["Tell me about herons", "And storks?"]);
  });
});

it("says that a program is at its limit and until when, keeps the message in the field, and shows none of its words", async () => {
  await desk.open();
  const problem = async () => (await desk.state()).active?.problem, claude = (reason: SolumText) => ({ key: "{name}: {reason}", params: { name: "Claude Code", reason } });
  desk.play([{ when: "herons", error: "You've hit your weekly limit. Upgrade at https://example.com/plans" }]);
  expect((await (await desk.ask("Tell me about herons")).reply).status).toBe(502);
  expect(await problem()).toEqual(claude({ key: "Its {window} limit is used up.", params: { window: { key: "weekly" } } }));
  expect((await desk.state()).draft).toMatchObject({ value: "Tell me about herons", modelId: "claude" });
  const asked = new Date(), resetsAt = new Date(asked.getTime() + 50 * 3_600_000).toISOString();
  new LimitLog(desk.ctx!.db).save("claude", [{ window: "seven_day", usedPct: 100, resetsAt }], { answered: false, now: asked, asked });
  await (await desk.ask("Tell me about herons")).reply;
  expect(await problem()).toEqual(claude({ key: "Its {window} limit is used up. It resets on {resetsAt}.", params: { window: { key: "weekly" }, resetsAt } }));
});

it("writes to the disk every few seconds at most, also a very long answer", () => {
  vi.useFakeTimers();
  try {
    const kept: string[] = [], live = new TurnLive("turn", new AbortController().signal, (text) => kept.push(text));
    let text = "";
    for (let piece = 0; piece < 1000; piece++) { text += "word "; live.text(() => text); vi.advanceTimersByTime(10); }
    expect(kept.length).toBeGreaterThan(1);
    expect(kept.length).toBeLessThanOrEqual(4);
    live.end();
    vi.advanceTimersByTime(60_000);
    expect(kept.length).toBeLessThanOrEqual(4);
  } finally { vi.useRealTimers(); }
});

it("reads the answer of the planner while it is written, and nothing else", () => {
  const text = 'A "word"\n\\ é 🐦 \u0001 end', whole = ` { "answer" : ${JSON.stringify(text)} }`;
  for (let end = 0; end <= whole.length; end++) expect(text.startsWith(homeAnswerSoFar(whole.slice(0, end)) ?? ""), whole.slice(0, end)).toBe(true);
  expect(homeAnswerSoFar(whole)).toBe(text);
  expect(homeAnswerSoFar('{"answer":"\\ud83d\\udc26!')).toBe("🐦!");
  expect(homeAnswerSoFar('{"answer":"\\ud83d')).toBe("");
  expect(homeAnswerSoFar('{"tool":"search_web"}')).toBeUndefined();
});
