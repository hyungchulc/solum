import { writeFileSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { updateSettings } from "@solum/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { homeConversation } from "./homeConversation.js";
import { HomeDesk, until } from "./homeTurns.testProgram.js";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 30_000 });
let desk: HomeDesk;
beforeEach(() => { desk = new HomeDesk(); vi.stubEnv("PATH", desk.env.PATH); vi.stubEnv("OLLAMA_HOST", desk.env.OLLAMA_HOST); });
afterEach(async () => { await desk.close(); vi.unstubAllEnvs(); });

const TRIP = { when: "Plan a trip", say: ["Day one ", "on the coast."], holdAt: 1 }, TENTS = { when: "Compare ten tents", say: ["I look ", "at tents."], holdAt: 1 };
const owner = () => homeConversation(desk.ctx!);
const running = async () => { const { active, beside = [] } = await desk.state(); return [...beside, ...(active ? [active] : [])]; };
const turns = async () => (await desk.state()).turns.map(({ message, reply, unfinished }) => [message, reply, ...(unfinished ? [unfinished] : [])]);
const times = (words: string) => desk.asked().filter((asked) => asked.includes(words)).length;
/** With room for four, however much memory the computer of the test has. */
async function open() { await desk.open(); owner().store.most = 4; }
/** Asks one that is slow, and waits until its first words are there. */
async function slow({ when, say }: typeof TRIP, more?: Parameters<HomeDesk["ask"]>[1]) {
  const { reply } = await desk.ask(when, more);
  const { id } = await until(async () => (await running()).find(({ message, partial }) => message === when && partial === say[0]));
  return { reply, id };
}
const ask = async (message: string) => (await desk.ask(message)).reply;
/** A service of the user with one tool that is asked about each time. Gives what a message needs to use it. */
async function garden() {
  const file = path.join(desk.dir, "garden.mjs");
  writeFileSync(file, `import readline from "node:readline";
for await (const line of readline.createInterface({ input: process.stdin })) {
  const { id, method } = JSON.parse(line), say = (result) => console.log(JSON.stringify({ jsonrpc: "2.0", id, result }));
  if (method === "initialize") say({ protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "t", version: "1" } });
  else if (method === "tools/list") say({ tools: [{ name: "water", description: "Waters a plant.", inputSchema: { type: "object" } }] });
  else if (method === "tools/call") say({ content: [{ type: "text", text: "Done" }] });
  else if (id !== undefined) console.log(JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32601, message: "Method not found" } }));
}`);
  const { server } = (await desk.send("POST", "/api/mcp/servers", { name: "Garden", command: `"${process.execPath}" "${file}"` })).data;
  await desk.send("PATCH", `/api/mcp/servers/${server.id}`, { tool: "water", digest: server.tools[0].digest, mode: "ask" });
  return { tools: "claude", toolsGrant: desk.ctx!.mcpServers.grants().chat };
}
const NO_TOOL = { when: "The tools, as JSON", say: ['{"done":true}'] };

describe("answers that are made side by side", () => {
  it("answers a short question at once, and the long one before it is neither stopped nor asked again", async () => {
    await open();
    desk.play([TRIP]);
    const trip = await slow(TRIP);
    expect(await ask("What is 2 + 2?")).toMatchObject({ status: 200, data: { reply: "Fine." } });
    const { active, beside, next } = await desk.state();
    expect([active, next]).toEqual([undefined, undefined]);
    expect(beside).toMatchObject([{ id: trip.id, message: "Plan a trip", phase: "running", partial: "Day one " }]);
    expect(await turns()).toEqual([["What is 2 + 2?", "Fine."]]);
    desk.go();
    expect(await trip.reply).toMatchObject({ status: 200, data: { reply: "Day one on the coast." } });
    // Its answer comes as one of its own, with the words that it is an answer to.
    expect(await turns()).toEqual([["What is 2 + 2?", "Fine."], ["Plan a trip", "Day one on the coast."]]);
    expect(await running()).toEqual([]);
    expect(times("Plan a trip")).toBe(1);
  });

  it("answers several at the same time, each when it is done, also while another one is written", async () => {
    await open();
    desk.play([TRIP, TENTS, { when: "Write a story", say: ["Once ", "upon a time."], holdAt: 1 }]);
    const trip = await slow(TRIP), tents = await slow(TENTS), story = await slow({ when: "Write a story", say: ["Once "], holdAt: 1 });
    expect((await running()).map(({ id }) => id)).toEqual([trip.id, tents.id, story.id]);
    expect((await desk.state()).active?.id).toBe(story.id);
    desk.go(TENTS.when);
    expect((await tents.reply).data.reply).toBe("I look at tents.");
    expect(await turns()).toEqual([["Compare ten tents", "I look at tents."]]);
    expect((await running()).map(({ id, partial }) => [id, partial])).toEqual([[trip.id, "Day one "], [story.id, "Once "]]);
    desk.go();
    expect([(await trip.reply).data.reply, (await story.reply).data.reply]).toEqual(["Day one on the coast.", "Once upon a time."]);
    expect(desk.asked()).toHaveLength(3);
  });

  it("lets one wait when there is no room, and sends it as soon as one of them is done", async () => {
    await open();
    owner().store.most = 2;
    desk.play([TRIP, TENTS]);
    const trip = await slow(TRIP);
    await slow(TENTS);
    expect((await ask("What is a heron?")).status).toBe(202);
    expect((await desk.state()).next).toMatchObject([{ message: "What is a heron?", state: "waiting", waitsFor: "room" }]);
    desk.go(TRIP.when);
    await trip.reply;
    await until(async () => (await turns()).length === 2);
    expect(await turns()).toEqual([["Plan a trip", "Day one on the coast."], ["What is a heron?", "Fine."]]);
    expect((await running()).map(({ message }) => message)).toEqual(["Compare ten tents"]);
  });

  it("puts what is added into the one that it is about, and leaves the other alone", async () => {
    await open();
    desk.play([{ when: "Plan a trip\n\nAlso a hotel", say: ["With a hotel."] }, { when: "Also a hotel", sees: '- [1] running', raw: '{"running":1,"do":"add"}' }, TRIP, TENTS]);
    const trip = await slow(TRIP), tents = await slow(TENTS), added = await ask("Also a hotel");
    expect(added.status).toBe(202);
    expect((await trip.reply).data.reply).toBe("With a hotel.");
    expect(await turns()).toEqual([["Plan a trip\n\nAlso a hotel", "With a hotel."]]);
    expect((await running()).map(({ id }) => id)).toEqual([tents.id]);
    expect(times("Compare ten tents")).toBe(1);
    // It costs no question of its own.
    expect(desk.judged()).toEqual([]);
  });

  it("sends what is added right after the one that it is about when that can take nothing more", async () => {
    await open();
    desk.play([{ when: "Also a hotel", sees: "- [1] running", raw: '{"running":1,"do":"add"}' }, TRIP]);
    const trip = await slow(TRIP);
    owner().attempts.get(trip.id)!.live.acts();
    const { status, data } = await ask("Also a hotel");
    expect(status).toBe(202);
    expect((await desk.state()).next).toMatchObject([{ id: data.next.id, message: "Also a hotel", state: "waiting", waitsFor: "answer" }]);
    expect(await ask("What is 2 + 2?")).toMatchObject({ status: 200 });
    desk.go();
    await trip.reply;
    await until(async () => (await turns()).length === 3);
    expect(await turns()).toEqual([["What is 2 + 2?", "Fine."], ["Plan a trip", "Day one on the coast."], ["Also a hotel", "Fine."]]);
    expect(desk.runs().at(-1)!.input).toContain("Day one on the coast.");
    expect(times("Plan a trip")).toBe(1);
  });

  it("answers what was to be added by itself when the one that it is about is done by then", async () => {
    await open();
    desk.play([{ when: "Also a hotel", sees: "- [1] running", raw: '{"running":1,"do":"add"}', holdAt: 0 }, TRIP]);
    const trip = await slow(TRIP), { reply } = await desk.ask("Also a hotel");
    await until(() => times("Also a hotel"));
    desk.go(TRIP.when);
    await trip.reply;
    desk.go("Also a hotel");
    expect(await reply).toMatchObject({ status: 200, data: { reply: "Fine." } });
    expect(await turns()).toEqual([["Plan a trip", "Day one on the coast."], ["Also a hotel", "Fine."]]);
    expect(desk.runs().at(-1)!.input).toContain("Day one on the coast.");
  });

  it("stops the one that the user wants to be stopped, in any words, and says so", async () => {
    await open();
    desk.play([{ when: "Forget the trip", sees: "- [1] running", raw: '{"running":1,"do":"stop"}' }, { when: "Forget the trip", say: ["I stopped it."] }, TRIP, TENTS]);
    const trip = await slow(TRIP), tents = await slow(TENTS);
    const { status, data } = await ask("Forget the trip");
    expect([status, data.reply]).toEqual([200, "I stopped it."]);
    expect(data.tools).toMatchObject([{ server: "Solum", tool: "stop_work", input: { title: "Plan a trip" }, outcome: "answered" }]);
    expect((await trip.reply).status).not.toBe(200);
    expect(await turns()).toEqual([["Plan a trip", "Day one ", "stopped"], ["Forget the trip", "I stopped it."]]);
    expect((await running()).map(({ id }) => id)).toEqual([tents.id]);
  });

  it("stops only the one whose button was pressed, and that is in the conversation at once", async () => {
    await open();
    desk.play([TRIP, TENTS]);
    const trip = await slow(TRIP), tents = await slow(TENTS);
    expect((await desk.send("POST", "/api/home/cancel", { id: trip.id })).status).toBe(200);
    await trip.reply;
    expect(await turns()).toEqual([["Plan a trip", "Day one ", "stopped"]]);
    expect((await running()).map(({ id, phase }) => [id, phase])).toEqual([[tents.id, "running"]]);
    expect((await desk.state()).draft.value).toBe("");
    desk.go();
    expect((await tents.reply).status).toBe(200);
  });

  it("keeps one that failed with its reason until something else is asked, and never writes it into the field again", async () => {
    await open();
    desk.play([{ ...TRIP, error: "Overloaded" }, TENTS]);
    const trip = await slow(TRIP), tents = await slow(TENTS);
    desk.go(TRIP.when);
    expect((await trip.reply).status).toBe(502);
    const [left, other] = await running();
    expect(left).toMatchObject({ id: trip.id, phase: "interrupted", message: "Plan a trip" });
    expect(left!.problem).toMatchObject({ key: "{name}: {reason}", params: { name: "Claude Code" } });
    expect(other).toMatchObject({ id: tents.id, phase: "running" });
    expect((await desk.state()).draft.value).toBe("");
    await ask("What is 2 + 2?");
    expect(await turns()).toEqual([["Plan a trip", "", "interrupted"], ["What is 2 + 2?", "Fine."]]);
    // Its reason goes with it, and to no other.
    expect((await desk.state()).turns.map(({ problem }) => problem)).toEqual([left!.problem, undefined]);
    expect((await running()).map(({ id }) => id)).toEqual([tents.id]);
  });

  it("puts one that failed into the conversation when the user puts it away, and keeps its files for asking again until then", async () => {
    await open();
    const { id: file } = desk.ctx!.db.addAttachment({ name: "list.txt", mimeType: "text/plain", bytes: Buffer.from("Ten names") });
    desk.play([{ ...TRIP, error: "Overloaded" }, TENTS]);
    const { reply } = await desk.ask("Plan a trip", { attachmentIds: [file] });
    await until(() => times("Plan a trip"));
    const tents = await slow(TENTS), [trip] = await running();
    expect(trip).toMatchObject({ message: "Plan a trip", phase: "running", files: [{ id: file, name: "list.txt" }] });
    desk.go(TRIP.when);
    await reply;
    expect((await running())[0]).toMatchObject({ id: trip!.id, message: "Plan a trip", phase: "interrupted", files: [{ id: file, name: "list.txt" }] });
    expect((await desk.send("POST", "/api/home/cancel", { id: trip!.id })).status).toBe(200);
    expect((await desk.state()).turns).toMatchObject([{ message: "Plan a trip", reply: "", unfinished: "interrupted", files: [{ id: file, name: "list.txt" }] }]);
    expect((await running()).map(({ id, phase }) => [id, phase])).toEqual([[tents.id, "running"]]);
    // It is there once, also when two windows put it away.
    expect((await desk.send("POST", "/api/home/cancel", { id: trip!.id })).status).toBe(409);
    expect(await turns()).toHaveLength(1);
  });

  it("keeps the question for a tool open while something else is answered, and the yes counts for the one that asked", async () => {
    await open();
    const more = await garden();
    desk.play([{ ...NO_TOOL, when: "The calls until now" }, { when: "The tools, as JSON", say: ['{"call":{"tool":"s1.water","input":{"plant":"fern"}}}'] }, { when: "the fern", say: ["Watered."] }]);
    const { data: { waiting } } = await (await desk.ask("Water the fern", more)).reply;
    expect(waiting).toMatchObject({ tool: "water", input: { plant: "fern" } });
    const [fern] = await running();
    expect(fern).toMatchObject({ message: "Water the fern", phase: "waiting", waiting: { id: waiting.id } });
    expect(await ask("What is 2 + 2?")).toMatchObject({ status: 200, data: { reply: "Fine." } });
    expect(await running()).toMatchObject([{ id: fern!.id, phase: "waiting", waiting: { id: waiting.id } }]);
    expect(await desk.send("POST", `/api/home/calls/${waiting.id}`, { approved: true })).toMatchObject({ status: 200, data: { reply: "Watered." } });
    expect(await turns()).toEqual([["What is 2 + 2?", "Fine."], ["Water the fern", "Watered."]]);
    expect(await running()).toEqual([]);
  });

  it("puts what is added into the one that it is about with tools of the user too, before any of them is offered", async () => {
    await open();
    const more = await garden();
    desk.play([NO_TOOL, { when: "Plan a trip\n\nAlso a hotel", say: ["With a hotel."] }, { when: "Also a hotel", addsTo: 1 }, TRIP]);
    const trip = await slow(TRIP, more), { reply } = await desk.ask("Also a hotel", more);
    expect((await reply).status).toBe(202);
    expect((await trip.reply).data.reply).toBe("With a hotel.");
    expect(await turns()).toEqual([["Plan a trip\n\nAlso a hotel", "With a hotel."]]);
    expect(desk.judged()).toMatchObject([{ earlier: [{ number: 1, message: "Plan a trip" }], last: "Also a hotel" }]);
    // By itself it was asked nothing else.
    expect(desk.runs().filter(({ input }) => input.includes("Also a hotel") && !input.includes("Plan a trip"))).toEqual([]);
  });

  it("keeps the order of two that lose the connection together, whichever of them hears of it first", async () => {
    await open();
    updateSettings(desk.ctx!.db, { models: { whenOffline: "wait" } });
    desk.play([TRIP, TENTS].map(({ when }) => ({ when, refused: true as const, holdAt: 0 })));
    const first = (await desk.ask(TRIP.when)).reply, second = (await until(async () => times(TRIP.when) && desk.ask(TENTS.when))).reply;
    await until(() => times(TENTS.when));
    desk.go(TENTS.when);
    expect((await second).status).toBe(202);
    desk.go(TRIP.when);
    expect((await first).status).toBe(202);
    expect((await desk.state()).next).toMatchObject([{ message: TRIP.when, state: "offline" }, { message: TENTS.when, state: "offline" }]);
    expect([await running(), await turns()]).toEqual([[], []]);
  });

  it("answers one at a time on this computer, and says so", async () => {
    await open();
    desk.play([TRIP]);
    await slow(TRIP);
    const store = owner().store, here = { onDevice: false, chosen: "ollama/small" };
    expect([store.full(here), store.full({ onDevice: true, chosen: "auto" })]).toEqual([undefined, undefined]);
    desk.ctx!.db.sqlite.prepare("UPDATE home_conversation SET active_model = ?").run(here.chosen);
    expect([store.full(here), store.full({ onDevice: true, chosen: "auto" }), store.full({ onDevice: false, chosen: "claude" })]).toEqual(["here", "here", undefined]);
    // The search of Solum itself needs no model.
    expect(store.full({ onDevice: true, chosen: "solum-local" })).toBeUndefined();
  });

  it("takes the place of one that failed when the same is asked again", async () => {
    await open();
    desk.play([{ ...TRIP, error: "Overloaded" }, TENTS]);
    const trip = await slow(TRIP);
    await slow(TENTS);
    desk.go(TRIP.when);
    await trip.reply;
    desk.play([TENTS]);
    expect((await ask("Plan a trip")).status).toBe(200);
    expect(await turns()).toEqual([["Plan a trip", "Fine."]]);
    expect((await running()).map(({ message }) => message)).toEqual(["Compare ten tents"]);
  });

  it("names what really runs when the user asks how far it is", async () => {
    await open();
    desk.play([TRIP, TENTS]);
    await slow(TRIP);
    await slow(TENTS);
    await ask("How far are you?");
    const { system } = desk.runs().at(-1)!;
    expect(system).toMatch(/- \[1\] running for [^:]+, writing its answer: "Plan a trip"\n- \[2\] running for [^:]+, writing its answer: "Compare ten tents"/);
  });

  it("stops all of them when Solum goes incognito, and settles each when it is left", async () => {
    await open();
    desk.play([TRIP, TENTS]);
    const trip = await slow(TRIP), tents = await slow(TENTS), rows = () => desk.ctx!.db.sqlite.prepare("SELECT active_id, active_phase, active_partial FROM home_aside").all(), before = rows();
    await desk.send("PUT", "/api/incognito", { reads: true });
    await Promise.all([trip.reply, tents.reply]);
    expect(rows()).toEqual(before);
    const { data } = await desk.send("GET", "/api/incognito");
    await desk.send("DELETE", "/api/incognito", { mark: data.incognito.mark });
    expect(owner().attempts.size).toBe(0);
    expect([...await turns(), ...(await running()).map(({ message, phase, end }) => [message, phase, end])]).toEqual([["Plan a trip", expect.any(String), "stopped"], ["Compare ten tents", "interrupted", "stopped"]]);
    expect(desk.asked()).toHaveLength(2);
  });
});

it("settles each of them by itself after a crash, and does none of them again", async () => {
  desk.play([TRIP, TENTS]);
  await desk.start();
  await slow(TRIP);
  await slow(TENTS);
  await until(() => {
    const db = new DatabaseSync(path.join(desk.workspace, "solum.db"), { readOnly: true });
    try { return ["home_conversation", "home_aside"].every((table) => db.prepare(`SELECT active_partial AS text FROM ${table}`).get()?.text); } finally { db.close(); }
  });
  await desk.kill();
  desk.go();
  await desk.start();
  expect((await running()).map(({ message, phase, partial }) => [message, phase, partial])).toEqual([["Plan a trip", "interrupted", "Day one "], ["Compare ten tents", "interrupted", "I look "]]);
  expect(desk.asked()).toHaveLength(2);
  expect((await ask("What is 2 + 2?")).status).toBe(200);
  expect(await turns()).toEqual([["Plan a trip", "Day one ", "interrupted"], ["Compare ten tents", "I look ", "interrupted"], ["What is 2 + 2?", "Fine."]]);
  expect(await running()).toEqual([]);
  expect(desk.asked()).toHaveLength(3);
});
