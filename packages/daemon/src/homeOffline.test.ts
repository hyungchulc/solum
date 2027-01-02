import http from "node:http";
import { updateSettings } from "@solum/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { homeConversation } from "./homeConversation.js";
import { HomeDesk, until } from "./homeTurns.testProgram.js";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 30_000 });
let desk: HomeDesk;
beforeEach(() => { desk = new HomeDesk(); vi.stubEnv("PATH", desk.env.PATH); vi.stubEnv("OLLAMA_HOST", desk.env.OLLAMA_HOST); });
afterEach(async () => { await desk.close(); vi.unstubAllEnvs(); });

const OFFLINE = { when: "", refused: true as const };
type Choice = "wait" | "tell" | "local";
const choose = (whenOffline: Choice) => updateSettings(desk.ctx!.db, { models: { whenOffline } });
const open = async (whenOffline: Choice = "wait") => { await desk.open(); choose(whenOffline); };
/** The connection may be back. */
const online = () => desk.send("POST", "/api/online", {});
const turns = async () => (await desk.state()).turns.map(({ message, reply }) => [message, reply]);
const waiting = async () => (await desk.state()).next?.map(({ message, state, reason }) => [message, state, ...(reason ? [typeof reason === "object" ? reason.key : reason] : [])]);
/** Both at one moment: a message can go out between two looks. */
const quiet = () => until(async () => { const { going, store } = homeConversation(desk.ctx!); return !going && !store.busy; });
const idle = () => until(async () => { const { active, next } = await desk.state(); return !active && !next; });
async function sends(message: string, more: Parameters<HomeDesk["ask"]>[1] = {}, status = 202) {
  const answer = await (await desk.ask(message, more)).reply;
  expect(answer.status, JSON.stringify(answer.data)).toBe(status);
  return answer.data;
}
const EARLIER = "The message before it got no answer, so Solum did not send this one by itself.";
const CHANGED = "The setting for messages without a connection has changed since, or a backup was restored. Solum does not send this by itself.";

describe("“Wait until there is a connection” on Home", () => {
  it("keeps the message in the conversation, sends it once when the service is there, and says so", async () => {
    await open();
    desk.play([OFFLINE]);
    const { next: { id } } = await sends("What is a heron?");
    const { next, draft, active, queue, turns: none } = await desk.state();
    expect(next).toMatchObject([{ id, message: "What is a heron?", state: "offline", modelId: "claude", revision: 1 }]);
    expect({ draft: draft.value, active, queue, none }).toEqual({ draft: "", active: undefined, queue: [], none: [] });
    // It is not time for another try, so no look at the conversation asks anybody.
    await desk.state();
    expect(desk.asked()).toHaveLength(1);
    await online(); await quiet();
    expect(desk.asked()).toHaveLength(2);
    expect(await waiting()).toEqual([["What is a heron?", "offline"]]);
    desk.play([]);
    await Promise.all([online(), online(), online()]); await idle();
    await online(); await quiet();
    expect(desk.asked()).toHaveLength(3);
    expect(await turns()).toEqual([["What is a heron?", "Fine."]]);
    expect((await desk.state()).turns[0]!.routing!.why![0]!.key).toBe("Chosen by you. It waited until the service could be reached, as you chose in Settings.");
  });

  it("looks by itself, and starts nothing before it is time or without a network", async () => {
    await open();
    const { chatQueue } = desk.ctx!, now = Date.now();
    desk.play([OFFLINE]);
    await sends("What is a heron?");
    Object.assign(chatQueue, { now: () => now + 16_000, network: () => "" });
    homeConversation(desk.ctx!).free!();
    expect(homeConversation(desk.ctx!).going).toBe(false);
    desk.play([]);
    Object.assign(chatQueue, { now: () => now + 5_000 });
    // Another network than before is worth a try at once.
    Object.assign(chatQueue, { network: () => "10.0.0.3" });
    await until(async () => (await desk.state()).turns.length, 12_000);
    expect(desk.asked()).toHaveLength(2);
  });

  it("keeps the order of what is written after it, and asks nobody whether it belongs to it", async () => {
    await open();
    desk.play([OFFLINE]);
    await sends("First");
    await sends("Second"); await quiet();
    await sends("Third", { effort: "high" }); await quiet();
    expect(await waiting()).toEqual([["First", "offline"], ["Second", "offline"], ["Third", "offline"]]);
    expect(desk.asked().every((asked) => asked === "First")).toBe(true);
    desk.play([]);
    await online(); await idle();
    expect((await turns()).map(([message]) => message)).toEqual(["First", "Second", "Third"]);
    expect(desk.judged()).toEqual([]);
  });

  it("puts one that did not reach the service in front of what was sent while it was tried", async () => {
    await open();
    const { draft } = await desk.state(), { store } = homeConversation(desk.ctx!), before = store.next;
    store.most = 1;
    const saved = store.saveDraft("First", false, [], draft.revision, { modelId: "claude" }), claimed = store.claim("First", false, [], saved.revision, "claude", "claude");
    const owner = homeConversation(desk.ctx!), waits = { consent: desk.ctx!.chatQueue.consent(), reach: { to: [], fallback: false, budget: 0, limits: [] } };
    const attempt = Object.assign(owner.begin(claimed.id, "first"), { sent: { id: claimed.id, number: claimed.number, message: "First", onDevice: false, modelId: "claude", files: [], help: {}, chosen: "claude", authorized: false, waits, policy: "", revision: 0, createdAt: "" } });
    await sends("Second");
    await sends("Stays here", { onDevice: true, modelId: "solum-local" });
    await sends("With tools", { tools: "claude", toolsGrant: "x" });
    expect(before.list().map(({ message, state }) => [message, state])).toEqual([["Second", "waiting"], ["Stays here", "waiting"], ["With tools", "waiting"]]);
    expect(owner.wait(attempt, waits)).toBe(true);
    expect(before.list().map(({ message, state }) => [message, state])).toEqual([["First", "offline"], ["Second", "offline"], ["Stays here", "waiting"], ["With tools", "held"]]);
    await until(async () => (await desk.state()).turns.length);
    expect((await desk.state()).turns).toMatchObject([{ message: "Stays here", onDevice: true }]);
  });

  it("is taken back or changed like any other that waits, and its old words are never sent", async () => {
    await open();
    desk.play([OFFLINE]);
    const { next: { id: first } } = await sends("Old words"), { next: { id: second } } = await sends("Not this"); await quiet();
    expect((await desk.send("PUT", `/api/home/next/${first}`, { message: "New words", expectedRevision: (await desk.state()).next![0]!.revision })).data.next).toMatchObject({ message: "New words", state: "offline" });
    expect((await desk.send("DELETE", `/api/home/next/${second}`)).data).toMatchObject({ message: "Not this", state: "offline" });
    desk.play([]);
    const tried = desk.asked().length;
    await online(); await idle();
    expect(desk.asked().slice(tried)).toEqual(["New words"]);
    expect((await desk.send("DELETE", `/api/home/next/${first}`)).status).toBe(409);
  });

  it("is held after a change of the setting, there and back too, and goes when the user says so", async () => {
    await open();
    desk.play([OFFLINE]);
    const { next: { id } } = await sends("First"); await sends("Second"); await quiet();
    choose("tell"); choose("wait");
    desk.play([]);
    const tried = desk.asked().length;
    await online(); await quiet();
    expect(await waiting()).toEqual([["First", "held", CHANGED], ["Second", "held", CHANGED]]);
    expect(desk.asked()).toHaveLength(tried);
    expect((await desk.send("POST", `/api/home/next/${id}/send`, {})).status).toBe(200);
    await until(async () => (await desk.state()).turns.length);
    expect(await waiting()).toEqual([["Second", "held", CHANGED]]);
  });

  it("goes to nobody else and with nothing more than when it was written", async () => {
    for (const [change, reason] of [
      [() => updateSettings(desk.ctx!.db, { privacy: { privateMode: true } }), "Your privacy settings have changed since you sent this, so Solum does not send it by itself."],
      [() => updateSettings(desk.ctx!.db, { privacy: { homeLocalOnly: true } }), "Home chat privacy or offline settings changed, or a backup was restored. Solum does not send this by itself."],
      [() => updateSettings(desk.ctx!.db, { models: { monthlyBudgetUsd: 100 } }), "Your models or their limits have changed since you wrote this, and it could go to others or cost more now. Solum does not send it by itself."],
      [() => updateSettings(desk.ctx!.db, { privacy: { excludeNotificationKeywords: ["heron"] } }), "This goes out with words that you exclude, so Solum does not send it by itself."],
    ] as const) {
      await open();
      updateSettings(desk.ctx!.db, { models: { monthlyBudgetUsd: 50 } });
      desk.play([OFFLINE]);
      await sends("What is a heron?"); await sends("Behind it"); await quiet();
      const tried = desk.asked().length;
      change();
      desk.play([]);
      await online(); await quiet();
      const held = (await waiting())!;
      expect(held.map(([, state]) => state), reason).toEqual(["held", "held"]);
      expect(held[0]![2]).toBe(reason);
      expect(desk.asked()).toHaveLength(tried);
      await desk.close(); desk = new HomeDesk(); vi.stubEnv("PATH", desk.env.PATH);
    }
  });

  it("does not wait when it may have arrived, when it has words that the user excludes, and without the choice", async () => {
    await open();
    const back = async (message: string, problem: RegExp, more = {}) => {
      const { error } = await sends(message, more, 502);
      expect(error).toMatch(problem);
      expect(await desk.state()).toMatchObject({ draft: { value: message }, active: { phase: "interrupted" } });
      expect(await waiting()).toBeUndefined();
    };
    // Nothing says that no connection was there.
    desk.play([{ when: "", refused: "API Error: Connection error." }]);
    await back("One", /It may have arrived, so Solum does not send it again by itself/);
    updateSettings(desk.ctx!.db, { privacy: { excludeNotificationKeywords: ["secret"] } });
    desk.play([OFFLINE]);
    await back("A secret", /because it has words that you exclude/);
    choose("tell");
    await back("Two", /Unable to connect/);
    await online(); await new Promise((resolve) => setTimeout(resolve, 100));
    expect(desk.asked()).toHaveLength(3);
  });

  it("refuses to put one behind it that may not wait, and keeps its words", async () => {
    await open();
    desk.play([OFFLINE]);
    await sends("First");
    const { error } = await sends("With tools", { tools: "claude", toolsGrant: "x" }, 409);
    expect(error).toMatch(/^An earlier message of this chat still waits for a connection/);
    expect((await desk.state()).draft.value).toBe("With tools");
    expect(await waiting()).toEqual([["First", "offline"]]);
  });

  it("holds it, and what comes after it, when a later try fails in another way", async () => {
    await open();
    desk.play([OFFLINE]);
    await sends("First"); await sends("Second"); await quiet();
    desk.play([{ when: "First", error: "Overloaded" }]);
    await online(); await until(async () => (await waiting())?.every(([, state]) => state === "held"));
    const [, second] = (await waiting())!, [first] = (await desk.state()).next!;
    expect(first!.message).toBe("First"); expect(JSON.stringify(first!.reason)).toMatch(/Overloaded/);
    expect(second).toEqual(["Second", "held", EARLIER]);
    const tried = desk.asked().length;
    await online(); await quiet();
    expect(desk.asked()).toHaveLength(tried);
  });

  it("answers one for a model on this computer at once, past those that wait", async () => {
    desk.program("ollama");
    await open();
    const heard: string[] = [], ollama = http.createServer(async (req, res) => {
      let body = ""; for await (const chunk of req) body += chunk;
      if (req.url === "/api/tags") return void res.end(JSON.stringify({ models: [{ name: "small" }] }));
      if (req.url !== "/api/chat") return void res.writeHead(404).end("{}");
      heard.push(body); res.end(JSON.stringify({ message: { content: "From here" } }));
    });
    await new Promise<void>((resolve) => ollama.listen(0, "127.0.0.1", resolve));
    vi.stubEnv("OLLAMA_HOST", `127.0.0.1:${(ollama.address() as { port: number }).port}`);
    try {
      desk.play([OFFLINE]);
      await sends("For the service");
      const tried = desk.asked().length;
      await sends("Only here", { onDevice: true, modelId: "ollama/small" }, 200);
      await sends("Also here", { modelId: "ollama/small" }, 200);
      expect((await desk.state()).turns.map(({ message, modelUsed }) => [message, modelUsed])).toEqual([["Only here", "ollama/small"], ["Also here", "ollama/small"]]);
      expect(await waiting()).toEqual([["For the service", "offline"]]);
      // An answer from here is no sign of a connection.
      expect(desk.asked()).toHaveLength(tried);
      expect(heard.join()).not.toContain("For the service");
    } finally { ollama.closeAllConnections(); ollama.close(); }
  });

  it("waits with Quota too, and goes to those that Quota might ask when it was written", async () => {
    await open();
    updateSettings(desk.ctx!.db, { models: { providerPriority: ["claude"] } });
    desk.play([OFFLINE]);
    await sends("Which project comes first, and why?", { modelId: "quota" });
    desk.play([]);
    await online(); await idle();
    expect((await desk.state()).turns).toMatchObject([{ message: "Which project comes first, and why?", modelUsed: "claude" }]);
  });

  it("rests while Solum is incognito, and goes on after it", async () => {
    await open();
    desk.play([OFFLINE]);
    await sends("What is a heron?");
    await desk.send("PUT", "/api/incognito", { reads: true });
    desk.play([]);
    await online(); await new Promise((resolve) => setTimeout(resolve, 100));
    expect(desk.asked()).toHaveLength(1);
    const { data } = await desk.send("GET", "/api/incognito");
    await desk.send("DELETE", "/api/incognito", { mark: data.incognito.mark });
    await idle();
    expect(await turns()).toEqual([["What is a heron?", "Fine."]]);
  });

  it("does not wait again when its request was already asked once more for an addition", async () => {
    await open();
    desk.play([OFFLINE]);
    const reply = desk.ask("What is a heron?");
    const attempt = await until(() => [...homeConversation(desk.ctx!).attempts.values()][0]);
    attempt.again = true;
    expect((await (await reply).reply).data.error).toMatch(/It may have arrived/);
    expect(await waiting()).toBeUndefined();
  });
});

describe("a message that waits for a connection, over a crash", () => {
  const settle = (whenOffline: Choice) => desk.send("PATCH", "/api/settings", { models: { whenOffline } });

  it("is still there, and goes out once without a window", async () => {
    desk.play([OFFLINE]);
    await desk.start(); await settle("wait"); await desk.state();
    await sends("What is a heron?");
    await until(async () => (await waiting())?.length === 1);
    await desk.kill();
    desk.play([]);
    const tried = desk.asked().length;
    await desk.start();
    // Nobody has opened the conversation.
    await until(() => desk.asked().length > tried);
    await until(async () => (await turns()).length === 1);
    await online(); await online();
    expect(desk.asked().slice(tried)).toEqual(["What is a heron?"]);
    expect(await turns()).toEqual([["What is a heron?", "Fine."]]);
  });

  it("is not sent again when solumd is killed during a try, and what is behind it is held", async () => {
    desk.play([OFFLINE]);
    await desk.start(); await settle("wait"); await desk.state();
    await sends("First"); await sends("Second");
    await until(async () => { const state = await desk.state(); return !state.active && state.next?.length === 2; });
    desk.play([{ when: "First", say: ["Half ", "of it."], holdAt: 1 }]);
    await online();
    await until(async () => (await desk.state()).active?.partial);
    await desk.kill();
    desk.go();
    const tried = desk.asked().length;
    await desk.start();
    const { active, next } = await desk.state();
    expect(active).toMatchObject({ message: "First", phase: "interrupted" });
    expect(next).toMatchObject([{ message: "Second", state: "held" }]);
    await online(); await new Promise((resolve) => setTimeout(resolve, 300));
    expect(desk.asked()).toHaveLength(tried);
  });
});
