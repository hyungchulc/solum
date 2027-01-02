import { EventEmitter } from "node:events";
import { readFileSync, writeFileSync } from "node:fs";
import http from "node:http";
import net from "node:net";
import path from "node:path";
import { AppleLocation, Conversations, updateSettings, UsageLog, type ConversationTurn, type TaskWorkerPlan } from "@solum/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { turnFor } from "./deviceChat.js";
import { DeviceServer } from "./deviceServer.js";
import { homeConversation, HomeConversationStore } from "./homeConversation.js";
import { HomeDesk, until, type Part } from "./homeTurns.testProgram.js";
import { DevicesAwake } from "./devicesAwake.js";
import { TaskLifecycle } from "./taskLifecycle.js";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 30_000 });
const NAME = "my-mac.tail1234.ts.net";
let desk: HomeDesk, port: number;
const freePort = () => new Promise<number>((resolve) => { const probe = net.createServer().listen(0, "127.0.0.1", () => { const { port } = probe.address() as net.AddressInfo; probe.close(() => resolve(port)); }); });
const app = async (method: string, route: string, body?: unknown) => { const { status, data } = await desk.send(method, `/api/${route}`, body); expect(status, JSON.stringify(data)).toBe(200); return data; };

beforeEach(async () => {
  desk = new HomeDesk(); vi.stubEnv("PATH", desk.env.PATH); vi.stubEnv("OLLAMA_HOST", desk.env.OLLAMA_HOST);
  port = await freePort();
  await desk.open();
  updateSettings(desk.ctx!.db, { models: { defaultProvider: "claude", routingMode: "manual" } });
  await app("PATCH", "devices", { enabled: true, port, address: `https://${NAME}:9443` });
});
afterEach(async () => { await desk.ctx?.deviceServer.close(); await desk.close(); vi.unstubAllEnvs(); });

interface Said { status: number; headers: http.IncomingHttpHeaders; data: any }
function send(token: string | undefined, method: string, route: string, body?: unknown, cut?: AbortSignal): Promise<Said> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, method, path: route, agent: false, signal: cut, headers: { Host: `${NAME}:9443`, ...(token && { Authorization: `Bearer ${token}` }) } }, (res) => {
      let raw = ""; res.setEncoding("utf8").on("data", (chunk) => { raw += chunk; }).on("end", () => resolve({ status: res.statusCode!, headers: res.headers, data: raw ? JSON.parse(raw) : undefined }));
    });
    req.on("error", reject);
    req.end(body === undefined ? undefined : JSON.stringify(body));
  });
}
async function pair(name = "Phone", may = ["chat"]) {
  const secret = new URL((await app("POST", "devices/code")).code).searchParams.get("secret");
  const { data: { id, token } } = await send(undefined, "POST", "/v1/pair", { secret, name, may });
  await app("POST", `devices/waiting/${id}`);
  const chat = async (query = "") => { const { status, data } = await send(token, "GET", `/v1/chat${query}`); expect(status, JSON.stringify(data)).toBe(200); return data; };
  return {
    id: id as string, token: token as string, chat,
    /** What the app on the phone does: it has shown who answers, and says so. */
    ask: async (text: string, key: string = crypto.randomUUID(), more: { timeZone?: string } = {}) => send(token, "POST", "/v1/chat", { text, key, to: (await chat()).who.id, ...more }),
    one: async (id: string) => (await send(token, "GET", `/v1/chat/${id}`)).data,
    send: (method: string, route: string, body?: unknown, cut?: AbortSignal) => send(token, method, route, body, cut),
  };
}
type Phone = Awaited<ReturnType<typeof pair>>;
const SLOW: Part = { when: "heron", say: ["Herons ", "are grey."], holdAt: 1 };
const is = (phone: Phone, id: string, state: string, more: (one: any) => unknown = () => true) => until(async () => { const one = await phone.one(id); return one.state === state && more(one) && one; });

describe("asking from a phone", () => {
  it("gets a number at once, can be read while it is written, and is one conversation with the computer", async () => {
    const phone = await pair();
    desk.play([SLOW]);
    expect(await phone.chat()).toMatchObject({ conversation: null, who: { id: "claude", name: "Claude Code", available: true }, questions: { left: 50, most: 50 }, turns: [], next: [], asks: [] });
    const { status, data } = await phone.ask("What is a heron?");
    expect([status, data]).toEqual([200, expect.objectContaining({ id: expect.any(String), text: "What is a heron?" })]);
    // The phone is off from here on. Nobody holds a connection.
    expect(await is(phone, data.id, "running", ({ answer }) => answer)).toMatchObject({ answer: "Herons ", who: { id: "claude", name: "Claude Code" } });
    const { active, draft } = await desk.state();
    expect([active, draft.value]).toEqual([expect.objectContaining({ message: "What is a heron?", device: "Phone", partial: "Herons " }), ""]);
    desk.go();
    const done = await is(phone, data.id, "done");
    expect(done).toEqual({ id: data.id, number: expect.any(Number), text: "What is a heron?", answer: "Herons are grey.", who: { id: "claude", name: "Claude Code" }, at: expect.any(String), state: "done", from: "Phone" });
    expect((await desk.state()).turns).toMatchObject([{ message: "What is a heron?", reply: "Herons are grey.", device: "Phone" }]);
    // And the other way round.
    await (await desk.ask("And a stork?")).reply;
    expect((await phone.chat()).turns.map(({ text, answer, from }: any) => [text, answer, from])).toEqual([["What is a heron?", "Herons are grey.", "Phone"], ["And a stork?", "Fine.", undefined]]);
    // It takes the way of Home: what was said before goes along.
    expect(desk.runs().at(-1)!.input).toContain("Herons are grey.");
  });

  it("is asked once when it is sent again, also at the same moment and after a cut line, with one entry in Usage", async () => {
    const phone = await pair(), key = "k1", cut = new AbortController();
    desk.play([SLOW]);
    const { who } = await phone.chat(), body = { text: "What is a heron?", key, to: who.id };
    const broken = phone.send("POST", "/v1/chat", body, cut.signal).catch(() => undefined);
    await until(() => desk.runs().length);
    cut.abort(); await broken;
    const again = await Promise.all([1, 2, 3].map(() => phone.send("POST", "/v1/chat", body)));
    expect(new Set(again.map(({ data }) => data.id)).size).toBe(1);
    desk.go();
    await is(phone, again[0]!.data.id, "done");
    expect((await phone.send("POST", "/v1/chat", body)).data).toMatchObject({ id: again[0]!.data.id, state: "done", answer: "Herons are grey." });
    expect(desk.asked()).toEqual(["What is a heron?"]);
    expect(new UsageLog(desk.ctx!.db).list(10)).toHaveLength(1);
    expect((await phone.chat()).questions.left).toBe(49);
    // The same words with another key are another question.
    expect((await phone.ask("What is a heron?")).data.id).not.toBe(again[0]!.data.id);
  });

  it("is answered while the computer is still at something long, and sees that go on beside it", async () => {
    const phone = await pair();
    desk.play([SLOW]);
    const { reply } = await desk.ask("What is a heron?");
    await until(async () => (await phone.chat()).now?.answer === "Herons ");
    const { data } = await phone.ask("And a stork?");
    expect(await is(phone, data.id, "done")).toMatchObject({ answer: "Fine.", from: "Phone" });
    const seen = await phone.chat();
    expect(seen).toMatchObject({ turns: [{ text: "And a stork?" }], beside: [{ text: "What is a heron?", answer: "Herons ", state: "running" }] });
    expect(seen.now).toBeUndefined();
    desk.go();
    expect((await reply).status).toBe(200);
    expect((await phone.chat()).turns.map(({ text }: { text: string }) => text)).toEqual(["And a stork?", "What is a heron?"]);
    expect(desk.asked()).toEqual(["What is a heron?", "And a stork?"]);
  });

  it("waits while there is no room for another answer, and can be taken back until it goes out", async () => {
    const phone = await pair();
    homeConversation(desk.ctx!).store.most = 1;
    desk.play([SLOW]);
    const { reply } = await desk.ask("What is a heron?");
    await until(async () => (await phone.chat()).now?.answer === "Herons ");
    const next = (await phone.ask("And a stork?")).data, other = (await phone.ask("Never mind")).data;
    expect(next).toEqual({ id: next.id, state: "waiting", text: "And a stork?", at: expect.any(String), from: "Phone" });
    expect((await desk.state()).next).toMatchObject([{ id: next.id, device: "Phone" }, { id: other.id, device: "Phone" }]);
    expect((await phone.send("DELETE", `/v1/chat/${other.id}`)).data).toEqual({ id: other.id, state: "gone" });
    desk.go();
    await reply;
    await is(phone, next.id, "done");
    expect(desk.asked()).toEqual(["What is a heron?", "And a stork?"]);
  });

  it("goes out in private mode when the conversation is in it, as one from the computer does", async () => {
    const phone = await pair();
    await app("PUT", "home/private-mode", { on: true });
    const { data } = await phone.ask("Write to me@example.com about herons");
    await is(phone, data.id, "done");
    expect(desk.runs().at(-1)!.input).not.toContain("me@example.com");
    expect((await desk.state()).turns).toMatchObject([{ message: "Write to me@example.com about herons", privateMode: true, device: "Phone" }]);
  });

  it("takes the phone's time zone only when it is one, and keeps a question without it on the computer's clock", async () => {
    const phone = await pair(), { db } = desk.ctx!;
    for (const timeZone of ["Mars/Olympus", "+09:00", "", 7]) {
      const said = await phone.send("POST", "/v1/chat", { text: "What is due today?", key: crypto.randomUUID(), to: "claude", timeZone });
      expect(said.status, JSON.stringify(said.data)).toBe(400);
    }
    expect([db.sqlite.prepare("SELECT count(*) AS n FROM home_next").get()!.n, db.sqlite.prepare("SELECT count(*) AS n FROM device_questions").get()!.n]).toEqual([0, 0]);
    vi.stubEnv("TZ", "Europe/Berlin");
    try {
      const { id } = (await phone.ask("What is due today?")).data;
      await is(phone, id, "done");
      const run = desk.runs().at(-1)!;
      expect(run.system).toContain("On the user's computer:");
      expect(run.system).not.toContain("On the user's phone");
      // The zone the computer is in already is no different zone, so the facts stay as they were.
      const same = (await phone.ask("What is due today?", undefined, { timeZone: "Europe/Berlin" })).data;
      await is(phone, same.id, "done");
      expect(desk.runs().at(-1)!.system).toContain("On the user's computer:");
      expect(desk.runs().at(-1)!.system).not.toContain("On the user's phone");
    } finally { vi.useRealTimers(); vi.unstubAllEnvs(); }
  });

  it("reads today and now on the phone's clock, and tells the model both clocks when the phone is in another zone", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2027-01-05T02:00:00Z") });
    vi.stubEnv("TZ", "Europe/Berlin");
    try {
      const phone = await pair();
      // 21:00 Monday in New York; 03:00 Tuesday on the computer in Berlin.
      const { status, data } = await phone.ask("What is due today and tomorrow?", undefined, { timeZone: "America/New_York" });
      expect(status).toBe(200);
      for (let i = 0; i < 400; i++) { if ((await phone.one(data.id)).state === "done") break; await new Promise((resolve) => setTimeout(resolve, 15)); }
      expect((await phone.one(data.id)).state).toBe("done");
      const run = desk.runs().at(-1)!;
      expect(run.system).toContain("Monday, 2027-01-04, 21:00 (America/New_York, UTC-05:00)");
      expect(run.system).toContain("Tuesday, 2027-01-05, 03:00 (Europe/Berlin, UTC+01:00)");
      expect(run.system).toContain('"today" is 2027-01-04');
      expect(run.system).toContain('"tomorrow" is 2027-01-05');
      expect(run.system).toContain('"21:00 in New York (03:00 at home)"');
      expect(run.input).toContain('"localDay":"2027-01-04"');
      expect(run.input).toContain('"utcDay":"2027-01-05"');
    } finally { vi.useRealTimers(); vi.unstubAllEnvs(); }
  });

  it("keeps the zone and the moment a message was written while it waits for its turn", async () => {
    vi.stubEnv("TZ", "Europe/Berlin");
    try {
      const phone = await pair(), { ctx } = desk;
      homeConversation(ctx!).store.most = 1;
      desk.play([SLOW]);
      const first = (await phone.ask("What is a heron?", undefined, { timeZone: "America/New_York" })).data;
      await is(phone, first.id, "running", ({ answer }) => answer);
      const second = (await phone.ask("What is due tomorrow?", undefined, { timeZone: "America/New_York" })).data;
      // Written at 21:00 on Monday 4 January in New York: 03:00 on Tuesday in Berlin. It goes out later.
      ctx!.db.sqlite.prepare("UPDATE home_next SET created_at = ? WHERE id = ?").run("2027-01-05T02:00:00.000Z", second.id);
      expect(homeConversation(ctx!).store.next.get(second.id)).toMatchObject({ help: { timeZone: "America/New_York" }, createdAt: "2027-01-05T02:00:00.000Z" });
      desk.go();
      await is(phone, first.id, "done"); await is(phone, second.id, "done");
      const run = desk.runs().filter(({ asked }) => asked === "What is due tomorrow?").at(-1)!;
      expect(run.system).toContain("Monday, 2027-01-04, 21:00 (America/New_York, UTC-05:00)");
      expect(run.system).toContain("Tuesday, 2027-01-05, 03:00 (Europe/Berlin, UTC+01:00)");
      expect(run.system).toContain('"tomorrow" is 2027-01-05');
      expect(run.input).toContain('"localDay":"2027-01-04"');
    } finally { vi.unstubAllEnvs(); }
  });

  it("goes only to whom the phone has shown, and says when nobody is there", async () => {
    const phone = await pair(), ask = (to: string) => phone.send("POST", "/v1/chat", { text: "Hello", key: "k", to });
    expect(await ask("codex")).toMatchObject({ status: 409, data: { why: "who", who: { id: "claude", name: "Claude Code" } } });
    expect((await phone.send("POST", "/v1/chat", { text: "Hello", key: "k" })).status).toBe(400);
    updateSettings(desk.ctx!.db, { models: { routingMode: "quota" } });
    expect((await phone.chat()).who).toMatchObject({ id: "quota", name: "Quota", may: expect.stringContaining("Claude Code") });
    expect((await ask("claude")).data).toMatchObject({ why: "who", who: { id: "quota" } });
    // What is picked in Home counts for the phone too.
    const { draft } = await desk.state();
    await desk.send("PATCH", "/api/home/draft", { value: "", onDevice: false, modelId: "solum-local", attachmentIds: [], expectedRevision: draft.revision });
    expect(await ask("solum-local")).toMatchObject({ status: 409, data: { why: "nobody" } });
    expect(desk.runs()).toEqual([]);
  });

  it("has a limit for a day that the user can see and change, and one for those that wait", async () => {
    const phone = await pair(), tablet = await pair("Tablet");
    homeConversation(desk.ctx!).store.most = 1;
    desk.play([SLOW]);
    expect((await app("PATCH", "devices", { questions: 7 })).door).toMatchObject({ questions: 7, asked: 0, open: true });
    for (const questions of [0, 1001]) expect((await desk.send("PATCH", "/api/devices", { questions })).status).toBe(400);
    const { data } = await phone.ask("What is a heron?");
    await is(phone, data.id, "running");
    for (const text of ["1", "2", "3", "4", "5"]) expect((await phone.ask(text)).status).toBe(200);
    expect(await phone.ask("6")).toMatchObject({ status: 429, data: { why: "too_many" }, headers: { "retry-after": "30" } });
    expect((await tablet.ask("7")).status).toBe(200);
    const full = await tablet.ask("8");
    expect(full).toMatchObject({ status: 429, data: { why: "day_full" } });
    expect(Number(full.headers["retry-after"])).toBeGreaterThan(86_000);
    expect((await app("GET", "devices")).door.asked).toBe(7);
    expect((await tablet.chat()).questions).toEqual({ left: 0, most: 7 });
    await app("PATCH", "devices", { questions: 8 });
    expect((await tablet.ask("8")).status).toBe(200);
  });

  it("does not let a program do more than Manual, and offers what Home offers", async () => {
    const phone = await pair();
    await is(phone, (await phone.ask("Hello")).data.id, "done");
    expect(desk.runs().at(-1)!.locked).toBe(true);
    const kept = homeConversation(desk.ctx!).store;
    // Without room beside it, so it is written down how it waits.
    kept.most = 1;
    desk.play([SLOW]);
    const { reply } = await desk.ask("What is a heron?", { web: "claude" });
    await until(async () => (await desk.state()).active?.partial);
    const { data } = await phone.ask("Only the grey ones");
    // So it is never put into an answer that was asked for on the computer, which may do more.
    expect(kept.next.get(data.id)).toMatchObject({ authorized: false, help: { web: "claude", device: true } });
    expect(desk.judged()).toEqual([]);
    desk.go(); await reply;
    await is(phone, data.id, "done");
  });
});

describe("hearing from Home", () => {
  it("waits for something new, and hears of it soon", async () => {
    const phone = await pair();
    desk.play([SLOW]);
    const chat = desk.ctx!.deviceServer.chat!;
    chat.times = { waitMs: 1_500, pauseMs: 100, lookMs: 30 };
    const first = await phone.chat(), began = Date.now();
    expect((await phone.chat(`?after=${first.at}`)).at).toBe(first.at);
    expect(Date.now() - began).toBeGreaterThan(1_400);
    chat.times = { waitMs: 15_000, pauseMs: 100, lookMs: 30 };
    const wait = phone.chat(`?after=${first.at}`), { reply } = await desk.ask("What is a heron?"), asked = await wait;
    expect(asked.now).toMatchObject({ text: "What is a heron?" });
    let now = asked;
    while (now.now?.answer !== "Herons ") now = await phone.chat(`?after=${now.at}`);
    const last = phone.chat(`?after=${now.at}&since=0`);
    desk.go(); await reply;
    let over = await last;
    while (over.now) over = await phone.chat(`?after=${over.at}&since=0`);
    expect(over.turns).toMatchObject([{ text: "What is a heron?", answer: "Herons are grey.", state: "done" }]);
    // Only what it does not have.
    expect((await phone.chat(`?since=${over.turns[0].number}`)).turns).toEqual([]);
  });

  it("holds one look for a device, and gives older turns in pages", async () => {
    const phone = await pair(), chats = new Conversations(desk.ctx!.db);
    const { conversation: { id } } = (await (await desk.ask("First")).reply).data;
    for (let n = 0; n < 44; n++) chats.add(id, { message: `Q${n}`, reply: `A${n}`, modelUsed: "claude", onDevice: n % 11 === 0, context: [], files: [] });
    const new_ = await phone.chat();
    expect([new_.turns.length, new_.more, new_.turns.at(-1).text]).toEqual([20, true, "Q43"]);
    const older = await phone.chat(`?before=${new_.turns[0].number}`), oldest = await phone.chat(`?before=${older.turns[0].number}`);
    expect([older.turns.length, older.more, oldest.turns.length, oldest.more, oldest.turns[0].text]).toEqual([20, true, 1, false, "First"]);
    const began = Date.now(), one = phone.chat(`?after=${new_.at}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
    const two = phone.chat(`?after=${new_.at}`).catch(() => undefined);
    await one;
    expect(Date.now() - began).toBeLessThan(3_000);
    await phone.chat("?after=x"); await two;
  });

  it("gives of a turn only what is on the list", () => {
    const turn: ConversationTurn & { device: string } = {
      id: 7, message: "Q", reply: "A [R1] [M1] [1]", modelUsed: "claude", onDevice: false, device: "Phone", createdAt: "2030-01-01T00:00:00.000Z", unfinished: "stopped", files: [{ id: "SECRET-id", name: "plan.pdf" }], context: ["SECRET context"],
      routing: { mode: "quota", reason: "SECRET reason" } as never, rules: [123456], pages: ["SECRET/path.md"], web: { searched: ["SECRET words"], pages: [{ number: 1, cited: true, title: "Herons", url: "https://secret.example" }] },
      tools: [{ server: "SECRET server", tool: "SECRET tool", input: { a: "SECRET input" }, outcome: "answered", text: "SECRET text", jobProposal: { id: "SECRET", job: "SECRET" as never } }],
      recordContext: { sources: [{ recordId: "SECRET", type: "note", title: "My note", at: "SECRET at", updatedAt: "SECRET", cited: true }] }, memoryContext: { revision: "SECRET", sources: [{ system: "SECRET", instance: "SECRET", path: "SECRET.md", line: 1, title: "My page" }] } as never,
    };
    const goes = turnFor(turn, (id) => id.toUpperCase());
    expect(goes).toEqual({
      number: 7, text: "Q", answer: "A [R1] [M1] [1]", who: { id: "claude", name: "CLAUDE" }, at: "2030-01-01T00:00:00.000Z", state: "stopped", from: "Phone", files: ["plan.pdf"],
      sources: [{ label: "R1", kind: "record", title: "My note" }, { label: "M1", kind: "memory", title: "My page" }, { label: "1", kind: "web", title: "Herons" }], onComputer: true,
    });
    expect(JSON.stringify(goes)).not.toMatch(/secret|123456/i);
  });

  it("never hears of what stays on this computer, and hears “not now” while Solum is incognito", async () => {
    const phone = await pair(), { ctx } = desk;
    await (await desk.ask("PRIVATE question", { onDevice: true, modelId: "solum-local" })).reply;
    const owner = homeConversation(ctx!), draft = owner.store.saveDraft("PRIVATE running", true, [], owner.store.draft().revision, { modelId: "solum-local" });
    const claimed = owner.store.claim("PRIVATE running", true, [], draft.revision, "solum-local", "solum-local"), attempt = owner.begin(claimed.id, "x");
    await desk.ask("PRIVATE next", { onDevice: true, modelId: "solum-local" }).then(({ reply }) => reply);
    const seen = await phone.chat();
    expect(seen).toMatchObject({ busy: true, turns: [], next: [] });
    expect([JSON.stringify(seen), seen.now]).toEqual([expect.not.stringContaining("PRIVATE"), undefined]);
    expect((await phone.send("DELETE", `/v1/chat/${claimed.id}`)).status).toBe(404);
    owner.end(attempt, true);

    const wait = phone.send("GET", `/v1/chat?after=${(await phone.chat()).at}`);
    const lines = () => ctx!.db.sqlite.prepare("SELECT (SELECT count(*) FROM device_questions) + (SELECT count(*) FROM permission_audit) AS n").get()!.n, before = lines();
    await app("PUT", "incognito", { reads: true });
    // Also the one that waited.
    for (const said of [await wait, await phone.send("GET", "/v1/chat"), await phone.send("POST", "/v1/chat", { text: "x", key: "x", to: "claude" })]) expect(said).toMatchObject({ status: 409, data: { why: "not_now", error: "Not now." } });
    expect(lines()).toBe(before);
    const { incognito: { mark } } = await app("GET", "incognito");
    await app("DELETE", "incognito", { mark });
    expect((await phone.send("GET", "/v1/chat")).status).toBe(200);
    updateSettings(ctx!.db, { privacy: { homeLocalOnly: true } });
    expect(await phone.send("GET", "/v1/chat")).toMatchObject({ status: 409, data: { why: "stays_here" } });
  });
});

/** A tool of the user that writes down how often it was used. */
async function tool() {
  const used = path.join(desk.dir, "used.txt");
  writeFileSync(used, "");
  writeFileSync(path.join(desk.dir, "server.mjs"), `import readline from "node:readline"; import fs from "node:fs";
for await (const line of readline.createInterface({ input: process.stdin })) { const { id, method } = JSON.parse(line), say = (result) => console.log(JSON.stringify({ jsonrpc: "2.0", id, result }));
if (method === "initialize") say({ protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "t", version: "1" } });
if (method === "server/discover") console.log(JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32601, message: "Method not found" } }));
if (method === "tools/list") say({ tools: [{ name: "water", description: "Waters a plant.", inputSchema: { type: "object" } }] });
if (method === "tools/call") { fs.appendFileSync(${JSON.stringify(used)}, "x"); say({ content: [{ type: "text", text: "SECRET answer of the tool" }] }); } }`);
  const { server } = await app("POST", "mcp/servers", { name: "Garden", command: `"${process.execPath}" "${path.join(desk.dir, "server.mjs")}"` });
  await app("PATCH", `mcp/servers/${server.id}`, { tool: "water", digest: server.tools[0].digest, mode: "ask" });
  desk.play([{ when: "The calls until now", say: ['{"done":true}'] }, { when: "The tools, as JSON", say: ['{"call":{"tool":"s1.water","input":{"plant":"fern"}}}'] }, { when: "fern", say: ["Watered."] }]);
  return () => readUsed(used);
}
const readUsed = (file: string) => readFileSync(file, "utf8").length;
const asked = (phone: Phone, kind: string) => until(async () => (await phone.chat()).asks.find((ask: any) => ask.kind === kind));

describe("what Solum asks", () => {
  it("shows the question of a tool as the computer does, and allows it once", async () => {
    const phone = await pair(), used = await tool(), { id } = (await phone.ask("Water the fern")).data;
    const ask = await asked(phone, "tool");
    expect(ask).toEqual({ id: expect.any(String), kind: "tool", title: "Garden: water", question: id });
    expect((await phone.one(id)).state).toBe("asks");
    const { waiting } = (await desk.state()).active!, whole = (await phone.send("GET", `/v1/chat/asks/${ask.id}`)).data;
    expect(whole).toEqual({ ...ask, who: { id: "claude", name: "Claude Code" }, server: "Garden", tool: "water", description: "Waters a plant.", readOnly: false, input: { plant: "fern" }, shown: expect.any(String) });
    expect(waiting).toMatchObject({ id: ask.id, tool: whole.tool, input: whole.input, description: whole.description });
    const answer = (body: object) => phone.send("POST", `/v1/chat/asks/${ask.id}`, body);
    // Nothing that stays allowed, whatever it is called.
    for (const more of [{ always: true }, { always: false }, { warned: true }, { may: ["note"] }]) expect(await answer({ allow: true, shown: whole.shown, ...more })).toMatchObject({ status: 403, data: { why: "computer" } });
    for (const body of [{ allow: true }, { allow: true, shown: "x" }]) expect(await answer(body)).toMatchObject({ status: 409, data: { why: "changed" } });
    expect([(await answer({})).status, used(), (await desk.state()).active!.waiting?.id]).toEqual([400, 0, ask.id]);
    expect(await answer({ allow: true, shown: whole.shown })).toMatchObject({ status: 200, data: { id: ask.id, state: "allowed" } });
    // It is gone on the computer at once, and nobody can answer a second time.
    expect((await desk.state()).active?.waiting).toBeUndefined();
    expect((await desk.send("POST", `/api/home/calls/${ask.id}`, { approved: false })).status).toBe(409);
    expect(await answer({ allow: true, shown: whole.shown })).toMatchObject({ status: 409, data: { why: "answered" } });
    expect(await is(phone, id, "done")).toMatchObject({ answer: "Watered." });
    expect(used()).toBe(1);
    expect((await app("GET", "mcp/servers")).servers[0].tools[0].mode).toBe("ask");
    expect(JSON.stringify(await phone.chat())).not.toContain("SECRET");
  });

  it("does it once when both press at the same moment, and hears within two seconds when the computer was first", async () => {
    const phone = await pair(), used = await tool();
    for (const first of ["both", "computer"] as const) {
      const before = used(), { id } = (await phone.ask("Water the fern")).data, ask = await asked(phone, "tool"), { shown } = (await phone.send("GET", `/v1/chat/asks/${ask.id}`)).data, { at } = await phone.chat();
      const computer = () => desk.send("POST", `/api/home/calls/${ask.id}`, { approved: true });
      if (first === "both") {
        const both = await Promise.all([phone.send("POST", `/v1/chat/asks/${ask.id}`, { allow: true, shown }), computer()]);
        expect(both.map(({ status }) => status).sort()).toEqual([200, 409]);
      } else {
        const wait = phone.chat(`?after=${at}`), began = Date.now();
        void computer();
        expect((await wait).asks).toEqual([]);
        expect(Date.now() - began).toBeLessThan(2_000);
      }
      await is(phone, id, "done");
      expect(used() - before).toBe(1);
    }
  });

  it("takes a no, and the answer comes without the tool", async () => {
    const phone = await pair(), used = await tool(), { id } = (await phone.ask("Water the fern")).data, ask = await asked(phone, "tool");
    expect((await phone.send("POST", `/v1/chat/asks/${ask.id}`, { allow: false })).data).toEqual({ id: ask.id, state: "refused" });
    await is(phone, id, "done");
    expect([used(), (await desk.state()).turns[0]!.tools]).toEqual([0, [expect.objectContaining({ tool: "water", outcome: "declined" })]]);
  });

  it("can only say no to where the computer is", async () => {
    const phone = await pair(), { ctx } = desk;
    ctx!.appleLocation = new AppleLocation(ctx!.db, "darwin");
    await app("PUT", "apple-location", { on: true, exact: false });
    desk.play([{ when: "near me", raw: '{"tool":"current_location"}' }]);
    await phone.ask("What is near me?");
    const ask = await asked(phone, "place"), whole = (await phone.send("GET", `/v1/chat/asks/${ask.id}`)).data;
    expect(whole).toMatchObject({ kind: "place", who: { id: "claude" }, exact: false, onlyNo: true });
    expect(await phone.send("POST", `/v1/chat/asks/${ask.id}`, { allow: true, shown: whole.shown })).toMatchObject({ status: 403, data: { why: "computer" } });
    expect((await phone.send("POST", `/v1/chat/asks/${ask.id}`, { allow: false })).status).toBe(200);
  });

  it("orders a Task that starts at once, and starts one that could not, once, or calls it off", async () => {
    const phone = await pair(), { ctx } = desk;
    const { db } = ctx!, got: TaskWorkerPlan[] = [];
    updateSettings(db, { models: { providerPriority: ["claude"], monthlyBudgetUsd: 5 } });
    let go!: () => void;
    const held = new Promise<void>((resolve) => { go = resolve; });
    // In the place of the programs.
    ctx!.taskLifecycle = new TaskLifecycle(db, () => ({ run: async (worker, { check }) => { check(worker.destination); got.push(worker); await held; return { text: "Read.", status: "succeeded" }; } }));
    const plan = (title: string) => ({ tool: "plan_task", title, workers: [{ id: "a", recipient: "claude", role: "reader", instruction: `Read about ${title}`, dependsOn: [] }] });
    desk.play(["Herons", "Storks", "Cranes"].map((title) => ({ when: title, raw: '{"tool":"consider_task"}', task: plan(title) })));
    const order = async (title: string) => is(phone, (await phone.ask(`Look into ${title}`)).data.id, "done");
    await order("Herons");
    expect(got.map(({ instruction }) => instruction)).toEqual(["Read about Herons"]);
    expect((await phone.chat()).asks).toEqual([]);
    // Nobody may work on the next two before the budget of the month is a higher one. Then they wait for a press, and not by themselves.
    new UsageLog(db).record({ at: new Date().toISOString(), model: "claude", task: "chat", reason: "", status: "ok", inputTokens: 1, cachedInputTokens: 0, outputTokens: 1, costUsd: 5, usageSource: "measured", durationMs: 1 });
    for (const title of ["Storks", "Cranes"]) await order(title);
    expect((await phone.chat()).asks).toEqual([]);
    updateSettings(db, { models: { monthlyBudgetUsd: 50 } });
    const asks = (await phone.chat()).asks;
    expect(asks).toEqual([{ id: expect.any(String), kind: "task", title: "Storks", turn: expect.any(Number) }, { id: expect.any(String), kind: "task", title: "Cranes", turn: expect.any(Number) }]);
    const [storks, cranes] = asks, whole = (await phone.send("GET", `/v1/chat/asks/${storks.id}`)).data;
    expect(whole).toMatchObject({ title: "Storks", workers: [{ role: "reader", who: { id: "claude/haiku", name: "Claude Code · haiku" } }] });
    expect((await phone.send("POST", `/v1/chat/asks/${storks.id}`, { allow: true })).data.why).toBe("changed");
    const yes = () => phone.send("POST", `/v1/chat/asks/${storks.id}`, { allow: true, shown: whole.shown });
    const both = await Promise.all([yes(), yes()]);
    expect(both.map(({ status }) => status).sort()).toEqual([200, 409]);
    expect(ctx!.taskLifecycle.inspect(storks.id).start).toBe("running");
    expect((await phone.send("POST", `/v1/chat/asks/${cranes.id}`, { allow: false })).data.state).toBe("refused");
    expect(ctx!.taskLifecycle.inspect(cranes.id).run.state).toBe("cancelled");
    expect((await phone.chat()).asks).toEqual([]);
    go();
    expect(got.map(({ instruction }) => instruction)).toEqual(["Read about Herons", "Read about Storks"]);
    // No other Task of this computer has a way in.
    expect((await phone.send("POST", `/v1/chat/asks/${crypto.randomUUID()}`, { allow: false })).status).toBe(409);
    await ctx!.taskLifecycle.close();
  });
});

describe("stopping, and the end of a device", () => {
  it("stops the answer that is written, whoever asked, and keeps what there is of it", async () => {
    const phone = await pair();
    desk.play([SLOW]);
    const { id } = (await phone.ask("What is a heron?")).data;
    await is(phone, id, "running", ({ answer }) => answer);
    const began = Date.now();
    expect((await phone.send("DELETE", `/v1/chat/${id}`)).data).toEqual({ id, state: "stopping" });
    expect(await is(phone, id, "stopped")).toMatchObject({ answer: "Herons ", from: "Phone" });
    expect(Date.now() - began).toBeLessThan(5_000);
    // What came from the phone is not put into the field on the computer.
    expect(await desk.state()).toMatchObject({ draft: { value: "" }, active: { phase: "interrupted", end: "stopped" } });
    const { reply } = await desk.ask("A white heron?"), now = await until(async () => { const { now } = await phone.chat(); return now.state === "running" && now.answer && now; });
    expect((await phone.one(id))).toMatchObject({ state: "stopped", answer: "Herons ", number: expect.any(Number) });
    expect((await phone.send("DELETE", `/v1/chat/${now.id}`)).data.state).toBe("stopping");
    expect((await reply).status).not.toBe(200);
    // Again, and after its end, it changes nothing.
    expect((await phone.send("DELETE", `/v1/chat/${id}`)).data.state).toBe("stopped");
  });

  it("says nothing more after End or without the right, finishes what is written, and sends nothing that waited", async () => {
    homeConversation(desk.ctx!).store.most = 1;
    for (const how of ["end", "right"] as const) {
      desk.hold(); desk.play([SLOW]);
      const phone = await pair(how), before = desk.asked().length, { id } = (await phone.ask("What is a heron?")).data;
      await is(phone, id, "running", ({ answer }) => answer);
      await phone.ask(`Later ${how}`);
      const { at } = await phone.chat(), wait = phone.send("GET", `/v1/chat?after=${at}`).then(({ status, data }) => [status, data.turns], () => "cut");
      await new Promise((resolve) => setTimeout(resolve, 100));
      if (how === "end") await app("DELETE", `devices/${phone.id}`); else await app("PATCH", `devices/${phone.id}`, { right: "chat", allowed: false });
      expect(await wait).toEqual(how === "end" ? "cut" : [403, undefined]);
      expect((await phone.send("GET", `/v1/chat/${id}`)).status).toBe(how === "end" ? 401 : 403);
      desk.go();
      const { turns, next } = await until(async () => { const state = await desk.state(); return !state.active && state; });
      expect(turns.at(-1)).toMatchObject({ reply: "Herons are grey.", device: how });
      expect(next).toMatchObject([{ message: `Later ${how}`, state: "held", reason: { key: "The device that sent this may not ask any more, so Solum does not send it by itself." } }]);
      expect(desk.asked().slice(before)).toEqual(["What is a heron?"]);
      await app("DELETE", `home/next/${next![0]!.id}`);
    }
  });

  it("has no way in without the right, and says what a device can ask for", async () => {
    const phone = await pair("Phone", ["note"]), requests = [["GET", "/v1/chat"], ["POST", "/v1/chat", { text: "x", key: "x", to: "claude" }], ["GET", `/v1/chat/${crypto.randomUUID()}`], ["DELETE", `/v1/chat/${crypto.randomUUID()}`], ["POST", `/v1/chat/asks/${crypto.randomUUID()}`, { allow: false }]] as const;
    for (const [method, route, body] of requests) expect((await phone.send(method, route, body)).status).toBe(403);
    expect(desk.ctx!.db.sqlite.prepare("SELECT count(*) AS n FROM home_next").get()!.n).toBe(0);
    expect((await phone.send("GET", "/v1/device")).data).toMatchObject({ may: ["note"], knows: expect.arrayContaining(["chat"]) });
    await phone.send("POST", "/v1/rights", { may: ["chat"] });
    const { wishes } = await app("GET", "devices");
    expect(wishes).toMatchObject([{ more: ["chat"] }]);
    await app("POST", `devices/wishes/${wishes[0].id}`);
    expect((await phone.send("GET", "/v1/chat")).status).toBe(200);
    // Another device does not get at a question of this one, and nothing else is there.
    const { id } = (await phone.ask("Hello")).data, tablet = await pair("Tablet");
    expect(await tablet.send("GET", `/v1/chat/${id}`)).toMatchObject({ status: 404, data: { why: "gone" } });
    for (const route of ["/v1/chat/", "/v1/chat/x", "/v1/chat/asks", "/v1/chats"]) expect((await phone.send("GET", route)).status, route).toBe(404);
    expect((await phone.send("PUT", "/v1/chat")).status).toBe(405);
  });
});

it("says from which device a turn came also when Solum ended right after it was written, and keeps that with a crash in the middle", async () => {
  const phone = await pair(), { db, workspaceKey } = desk.ctx!;
  desk.play([SLOW]);
  const { id } = (await phone.ask("What is a heron?")).data;
  await is(phone, id, "running", ({ answer }) => answer);
  homeConversation(desk.ctx!).store.keepPartial(id, "Herons ");
  db.sqlite.exec("UPDATE home_conversation SET active_owner = 999999999");
  // As the next solumd finds it.
  const cut = new HomeConversationStore(db, workspaceKey).state(() => []);
  expect([cut.active, cut.draft.value]).toEqual([expect.objectContaining({ id, phase: "interrupted", partial: "Herons ", device: "Phone" }), ""]);
  db.sqlite.exec("UPDATE home_conversation SET active_owner = 999999999, active_phase = 'running'");
  const chats = new Conversations(db), { store } = homeConversation(desk.ctx!);
  db.transaction(() => {
    chats.addInTransaction(cut.conversation!.id, { message: "What is a heron?", reply: "Herons are grey.", modelUsed: "claude", onDevice: false, context: [], files: [] });
    store.kept(id, chats.lastTurn(cut.conversation!.id));
  });
  expect(new HomeConversationStore(db, workspaceKey).state(() => [])).toMatchObject({ active: undefined, turns: [{ device: "Phone" }] });
});

it("keeps this computer awake only on a Mac, only while devices are let in and the user wants it", async () => {
  const started: EventEmitter[] = [], killed: EventEmitter[] = [];
  const awake = new DevicesAwake("darwin", () => { const child = Object.assign(new EventEmitter(), { kill: () => killed.push(child) }); started.push(child); return child as never; });
  const devices = desk.ctx!.devices, server = new DeviceServer(devices, () => 0, awake), other = await freePort();
  // The one of this test has the port, and there it cannot be done.
  expect(desk.ctx!.deviceServer.status().keepsAwake).toBeUndefined();
  await desk.ctx!.deviceServer.close();
  await server.start();
  expect(server.status()).toMatchObject({ open: true, awake: false, keepsAwake: false });
  await server.change({ awake: true });
  await server.change({ port: other });
  expect(server.status()).toMatchObject({ open: true, awake: true, keepsAwake: true, port: other });
  await server.change({ enabled: false });
  expect([server.status().keepsAwake, server.status().awake]).toEqual([false, true]);
  await server.change({ enabled: true });
  started.at(-1)!.emit("exit");
  // It says only what is so.
  expect(server.status().keepsAwake).toBe(false);
  await server.change({ awake: true });
  expect(server.status().keepsAwake).toBe(true);
  await server.close();
  expect([awake.on, killed.length]).toEqual([false, started.length - 1]);
});
