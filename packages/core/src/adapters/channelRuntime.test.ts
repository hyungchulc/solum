import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OneDb } from "../db/oneDb.js";
import { PermissionStore } from "../security/permissions.js";
import { beginIncognito, endIncognito } from "../incognito/session.js";
import { Notices } from "../notices.js";
import { MemoryHub } from "../memory/memoryHub.js";
import { ChannelRuntime, type AskedInChat } from "./channelRuntime.js";
import { updateSettings } from "../settings/settings.js";
import { ChannelError, type ChannelConnector, type ChannelMessage } from "./channels.js";

const DAY = 86_400_000, PERSON = "owner@example.com";
let workspaceDir: string, db: OneDb, now: number;

beforeEach(() => {
  workspaceDir = mkdtempSync(join(tmpdir(), "solum-runtime-"));
  db = new OneDb({ workspaceDir });
  now = Date.UTC(2026, 0, 1);
});

afterEach(() => {
  db.close();
  rmSync(workspaceDir, { recursive: true, force: true });
});

function service(echoes: boolean) {
  const rows: ChannelMessage[] = [], sent: string[] = [];
  const connector: ChannelConnector = {
    url: "", echoes,
    chats: async () => [{ id: "chat", name: "Me", people: [PERSON] }],
    people: async () => [PERSON],
    start: async () => String(rows.length),
    receive: async (_chat, cursor) => ({ messages: rows.slice(Number(cursor)), cursor: String(rows.length) }),
    send: async (_chat, text) => { sent.push(text); },
  };
  return { connector, sent, ask: () => rows.push({ id: `m${rows.length}`, sender: PERSON, text: `Question ${rows.length}?`, sentAt: ++now }) };
}

it("stays paused for as long as nobody writes, whatever another chat does, and keeps nothing of a chat that is gone", async () => {
  const mine = service(true), other = service(false);
  const start = () => new ChannelRuntime(db, async ({ text }) => ({ reply: `Answer to ${text}` }), { imessage: () => mine.connector, telegram: () => other.connector }, () => now);
  let runtime = start();
  const check = () => runtime.run(new AbortController().signal);
  const count = (table: string, channel: string, where = "1") => db.sqlite.prepare(`SELECT count(*) AS n FROM ${table} WHERE channel = ? AND ${where}`).get(channel)!.n;
  for (const id of ["imessage", "telegram"] as const) await runtime.connect(id, { url: "", password: "x" }, "chat", [PERSON]);

  for (let i = 0; i < 14; i++) { mine.ask(); await check(); }
  expect(mine.sent).toHaveLength(13);
  expect(mine.sent.at(-1)).toMatch(/^I have paused here/);
  expect(runtime.status("imessage").problem).toContain("so it has paused");
  // What came back is only kept for the chat where it can.
  other.ask();
  await check();
  expect([other.sent.length, count("channel_sent", "imessage"), count("channel_sent", "telegram")]).toEqual([1, 13, 0]);

  for (const days of [31, 400]) {
    now += days * DAY;
    runtime = start();
    await check();
    other.ask();
    await check();
    // The sentence is not said again.
    expect(mine.sent).toHaveLength(13);
    expect(runtime.status("imessage").problem).toContain("so it has paused");
  }
  expect(other.sent).toHaveLength(3);
  expect([count("channel_messages", "imessage", "state = 'halted'"), count("channel_messages", "imessage", "state = 'held'"), count("channel_messages", "imessage")]).toEqual([1, 2, 3]);

  await runtime.setEnabled("imessage", false);
  await check();
  await runtime.setEnabled("imessage", true);
  mine.ask();
  await check();
  // Nobody has the texts from before any more, so their number is said.
  expect(mine.sent.slice(13)).toEqual(["2 messages from before are left out here.\n\nAnswer to Question 14?"]);
  expect(runtime.status("imessage").problem).toBeUndefined();

  // Switched off, nobody looks there any more, and it still goes in time.
  await runtime.setEnabled("imessage", false);
  expect(count("channel_sent", "imessage")).toBe(1);
  now += DAY + 1;
  await check();
  expect(count("channel_sent", "imessage")).toBe(0);
  await runtime.setEnabled("imessage", true);
  mine.ask();
  await check();
  expect(count("channel_sent", "imessage")).toBe(1);
  await runtime.disconnect("imessage");
  expect([count("channel_sent", "imessage"), count("channel_messages", "imessage")]).toEqual([0, 0]);
});

it("writes down each answer as a use of this one connection, without its text", async () => {
  const mine = service(false), runtime = new ChannelRuntime(db, async () => ({ reply: "A private answer" }), { telegram: () => mine.connector }, () => now);
  await runtime.connect("telegram", { url: "", password: "x" }, "chat", [PERSON]);
  mine.ask(); await runtime.run(new AbortController().signal);
  const { id } = db.sqlite.prepare("SELECT id FROM channel_connections").get()!, { entries } = new PermissionStore(db).history();
  expect(entries).toMatchObject([{ event: "used", subject: `channel:telegram:${id}`, name: "Telegram", by: "solum" }]);
  expect(JSON.stringify(entries)).not.toMatch(/private|Question|owner/);
});

it("lets a messenger that cannot be reached rest, longer each time, until it answers or something says that the connection is back", async () => {
  const mine = service(false), { receive } = mine.connector;
  let away = true, asked = 0;
  mine.connector.receive = async (...args) => {
    asked++;
    if (away) throw Object.assign(new ChannelError("away"), { unreached: true });
    return receive(...args);
  };
  const runtime = new ChannelRuntime(db, async () => ({ reply: "Hi" }), { telegram: () => mine.connector }, () => now), signal = new AbortController().signal;
  await runtime.connect("telegram", { url: "", password: "x" }, "chat", [PERSON]);
  // Every five seconds, as solumd does.
  const minutes = async (count: number) => { const before = asked; for (let i = 0; i < count * 12; i++) { now += 5000; await runtime.run(signal, { byItself: true }); } return asked - before; };
  expect(await minutes(10)).toBeLessThan(15);
  expect(runtime.status("telegram").problem).toBe("away");
  away = false; mine.ask(); runtime.hint();
  // Once more after the answer was made, for what was written meanwhile.
  expect(await minutes(1)).toBe(13);
  expect([mine.sent, runtime.status("telegram").problem]).toEqual([["Hi"], undefined]);
  // Any other failure is worth the next try, as before.
  mine.connector.receive = async () => { asked++; throw new ChannelError("refused"); };
  expect(await minutes(1)).toBe(12);
});

it("answers everything that was written over hours while Solum was closed at once, and says when each line was written", async () => {
  const asked: AskedInChat[] = [], mine = service(true), runtime = new ChannelRuntime(db, async (message) => { asked.push(message); return { reply: `Answer ${asked.length}` }; }, { imessage: () => mine.connector }, () => now), check = () => runtime.run(new AbortController().signal);
  await runtime.connect("imessage", { url: "", password: "x" }, "chat", [PERSON]);
  const began = now;
  for (let i = 0; i < 20; i++) { now += 20 * 60_000; mine.ask(); }
  now += 11 * 3_600_000;
  await check();
  expect(mine.sent).toEqual(["Answer 1"]);
  expect(asked[0]!.lines).toHaveLength(20);
  expect([asked[0]!.lines[0]!.sentAt, asked[0]!.now]).toEqual([began + 20 * 60_000 + 1, now]);
  expect(runtime.status("imessage").problem).toBeUndefined();
  expect(db.sqlite.prepare("SELECT state, count(*) AS n FROM channel_messages GROUP BY state ORDER BY state").all()).toEqual([{ state: "answered", n: 1 }, { state: "joined", n: 19 }]);
});

it("does not say that a messenger is away once it is back, also when the last answer had failed before", async () => {
  const mine = service(false), { receive } = mine.connector, problem = { key: "The saved password is gone. Connect this chat again." } as const;
  let away = false, fails = true;
  mine.connector.receive = async (...args) => { if (away) throw Object.assign(new ChannelError("away"), { unreached: true }); return receive(...args); };
  const runtime = new ChannelRuntime(db, async () => ({ reply: "Hi", ...(fails && { problem }) }), { telegram: () => mine.connector }, () => now), check = () => runtime.run(new AbortController().signal);
  const shown = () => runtime.status("telegram").problem;
  await runtime.connect("telegram", { url: "", password: "x" }, "chat", [PERSON]);
  mine.ask(); await check();
  expect(shown()).toBe(problem.key);
  away = true; await check(); await check();
  expect(shown()).toBe("away");
  away = false; await check(); await check();
  expect(shown()).toBe(problem.key);
  fails = false; mine.ask(); await check();
  expect(shown()).toBeUndefined();
});

/**
 * A chat in time that is made up: waiting moves the clock, and what was planned happens on the way. `model` is how long an answer takes.
 * `reacts` is a program at the other end, which gets everything that Solum says there.
 */
function talk({ model = 0, id = "telegram", echoes = false, answer, reacts }: {
  model?: number; id?: "telegram" | "slack" | "imessage"; echoes?: boolean; answer?: (message: AskedInChat, turn: number) => string; reacts?: (text: string, turn: number) => { text: string; after: number }[];
} = {}) {
  const mine = service(echoes), plan: { at: number; run: () => void }[] = [], asked: AskedInChat[] = [], signal = new AbortController().signal;
  let rows = 0;
  const { send } = mine.connector, all: ChannelMessage[] = [];
  mine.connector.receive = async (_chat, cursor) => ({ messages: all.slice(Number(cursor)), cursor: String(all.length) });
  mine.connector.start = async () => String(all.length);
  const write = (text: string, after = 0) => { const at = now + after; plan.push({ at, run: () => { all.push({ id: `w${rows++}`, sender: PERSON, text, sentAt: at }); } }); };
  const pass = async (ms: number) => {
    const end = now + ms;
    for (;;) {
      const next = plan.sort((a, b) => a.at - b.at)[0];
      if (!next || next.at > end) break;
      plan.shift(); now = Math.max(now, next.at); next.run();
    }
    now = end;
  };
  let turn = 0;
  mine.connector.send = async (chat, text) => { await send(chat, text); for (const one of reacts?.(text, turn++) ?? []) write(one.text, one.after); };
  const start = () => new ChannelRuntime(db, async (message) => { asked.push(message); await pass(model); return { reply: answer?.(message, asked.length) ?? `Answer ${asked.length}` }; }, { [id]: () => mine.connector }, () => now, pass);
  let runtime = start();
  return {
    asked, write, pass, connector: mine.connector, sent: mine.sent, get runtime() { return runtime; }, texts: () => asked.map(({ text }) => text),
    async connect() { await runtime.connect(id, { url: "", password: "x" }, "chat", [PERSON], [], true); now++; },
    restart: () => { runtime = start(); },
    /** As solumd does, every five seconds. */
    async live(ms: number) { for (const end = now + ms; now < end;) { await pass(5000); await runtime.run(signal, { byItself: true }); } },
  };
}
const PAUSED = /^I have paused here/;

it.each(["telegram", "slack", "imessage"] as const)("gives the last turns of the same chat along in %s, and only for a day", async (id) => {
  const chat = talk({ id, answer: ({ text }) => /workshop/.test(text) ? "**Mina Seo** runs it." : "By mail." });
  await chat.connect();
  chat.write("Who runs the workshop?");
  await chat.live(20_000);
  chat.write("How do I reach them?");
  await chat.live(20_000);
  expect(chat.asked[0]!.earlier).toEqual([]);
  // As it was sent, without the marks of Markdown.
  expect(chat.asked[1]!.earlier).toMatchObject([{ asked: "Who runs the workshop?", answered: "Mina Seo runs it.", here: false }]);
  for (let i = 0; i < 20; i++) { await chat.pass(5 * 60_000); chat.write(`More ${i}`); await chat.live(20_000); }
  expect(chat.asked.at(-1)!.earlier).toHaveLength(12);
  // No text of it is stored.
  for (const { name } of db.sqlite.prepare("SELECT name FROM sqlite_schema WHERE type = 'table'").all()) expect(JSON.stringify(db.sqlite.prepare(`SELECT * FROM "${name}"`).all())).not.toMatch(/workshop|Mina/);
  await chat.pass(DAY);
  chat.write("And now?");
  await chat.live(20_000);
  expect(chat.asked.at(-1)!.earlier).toEqual([]);
});

it("forgets the turns with a restart, a session, a new consent and when it is switched off", async () => {
  const chat = talk();
  await chat.connect();
  const ask = async () => { chat.write("Who runs the workshop, by the way?", 1); await chat.live(300_000); return chat.asked.at(-1)!.earlier.length; };
  expect([await ask(), await ask()]).toEqual([0, 1]);
  chat.restart();
  expect([await ask(), await ask()]).toEqual([0, 1]);
  beginIncognito(db, true);
  await chat.live(5000);
  endIncognito(db);
  expect([await ask(), await ask()]).toEqual([0, 1]);
  chat.runtime.setRecords("telegram", false);
  expect([await ask(), await ask(), chat.asked.at(-1)!.records]).toEqual([0, 1, false]);
  await chat.runtime.setEnabled("telegram", false);
  await chat.runtime.setEnabled("telegram", true);
  expect(await ask()).toBe(0);
});

it("takes lines that come one after the other as one turn, which counts once", async () => {
  const chat = talk({ model: 5000 });
  await chat.connect();
  chat.write("Book a table");
  chat.write("for Friday", 2500);
  chat.write("no, Saturday", 5500);
  await chat.live(60_000);
  expect(chat.texts()).toEqual(["Book a table\nfor Friday\nno, Saturday"]);
  expect(chat.sent).toEqual(["Answer 1"]);
  // Somebody who never stops gets an answer all the same.
  for (let i = 0; i < 40; i++) chat.write(`word ${i}`, i * 3000);
  await chat.live(180_000);
  expect(chat.sent.length).toBeGreaterThan(2);
  expect(chat.sent.length).toBeLessThan(8);
  expect(new Set(chat.texts().join("\n").split("\n")).size).toBe(43);
});

it("makes the answer again when more is written meanwhile, a few times at most, and never sends the half one", async () => {
  const chat = talk({ model: 30_000 });
  await chat.connect();
  chat.write("Book a table for Friday");
  chat.write("no, Saturday", 20_000);
  await chat.live(120_000);
  expect(chat.texts()).toEqual(["Book a table for Friday", "Book a table for Friday\nno, Saturday"]);
  expect(chat.sent).toEqual(["Answer 2"]);
  // Another line during each attempt. What is not in the answer that goes out gets the next one, with that answer before it.
  for (let i = 0; i < 6; i++) chat.write(`Line ${i}`, 10_000 + i * 32_000);
  await chat.live(400_000);
  expect(chat.sent.length).toBeLessThan(5);
  expect(chat.asked.at(-1)!.text).toContain("Line 5");
  expect(chat.asked.at(-1)!.earlier.at(-1)!.answered).toBe(chat.sent.at(-2));
});

it("lets no messenger wait for another", async () => {
  const slow = service(false), quick = service(false), signal = new AbortController().signal;
  let go = () => {}, asked = 0;
  const runtime = new ChannelRuntime(db, () => asked++ ? Promise.resolve({ reply: "Quick" }) : new Promise((resolve) => { go = () => resolve({ reply: "Slow" }); }),
    { telegram: () => slow.connector, slack: () => quick.connector }, () => now, async (ms) => { now += ms; });
  for (const id of ["telegram", "slack"] as const) await runtime.connect(id, { url: "", password: "x" }, "chat", [PERSON]);
  slow.ask();
  const first = runtime.run(signal, { byItself: true });
  await vi.waitFor(() => expect(asked).toBe(1));
  now += 10_000;
  quick.ask();
  await runtime.run(signal, { byItself: true });
  expect([slow.sent, quick.sent]).toEqual([[], ["Quick"]]);
  go();
  await first;
  expect(slow.sent).toEqual(["Slow"]);
});

describe("the pause", () => {
  const reply = (length: number, i: number) => `${i} ${"that is a very interesting thought and I would like to add something to it ".repeat(20)}`.slice(0, length);
  it.each([
    ["at once", 1000, 60], ["with a model that needs a moment", 8000, 120], ["slower, with long answers", 25_000, 400], ["very slowly, with what Solum has said", 90_000, 0],
    ["with short answers", 6000, 20],
  ])("ends two programs that answer each other %s after 12 answers at most, with one sentence and one notice", async (_, after, length) => {
    const chat = talk({ model: 2000, answer: (_message, turn) => `Solum says for the ${turn}. time that everything is fine there`, reacts: (text, i) => [{ after, text: length ? reply(length, i) : `You wrote: ${text}` }] });
    await chat.connect();
    chat.write("Hello");
    await chat.live(3 * 3_600_000);
    const at = chat.sent.findIndex((text) => PAUSED.test(text));
    expect(at).toBeGreaterThan(3);
    expect(at).toBeLessThanOrEqual(12);
    expect(chat.sent).toHaveLength(at + 1);
    const hub = new MemoryHub(workspaceDir);
    await hub.init();
    const paused = async () => (await new Notices(db, hub).list()).notices.filter(({ kind }) => kind === "channel_paused");
    expect(await paused()).toMatchObject([{ name: "Telegram", seen: false }]);
    chat.restart();
    await chat.live(600_000);
    expect(chat.sent).toHaveLength(at + 1);
    expect(await paused()).toHaveLength(1);
    await chat.runtime.setEnabled("telegram", false);
    expect(await paused()).toEqual([]);
  });

  it("does not come for a person who writes many short lines, and leaves none out", async () => {
    // Not evenly, as people write.
    for (const gaps of [[1, 2, 5, 3, 9, 4, 14, 2, 3, 30, 5, 2, 40, 6, 3], Array.from({ length: 15 }, () => 19)]) {
      const chat = talk({ model: 6000 });
      await chat.connect();
      let at = 0;
      gaps.forEach((gap, i) => { at += gap * 1000; chat.write(`line ${i}`, at); });
      await chat.live(6 * 60_000);
      const lines = new Set(chat.texts().join("\n").split("\n"));
      expect(gaps.every((_, i) => lines.has(`line ${i}`))).toBe(true);
      expect(chat.sent.some((text) => PAUSED.test(text))).toBe(false);
      await chat.runtime.disconnect("telegram");
    }
  });

  /** Quick questions, each after the answer before it. */
  async function fast(chat: ReturnType<typeof talk>, count: number) {
    for (let i = 0; i < count; i++) { chat.write(`quick ${i}`); await chat.live(15_000); }
  }

  it("does not come when the person goes on writing while Solum says nothing", async () => {
    const chat = talk();
    await chat.connect();
    await fast(chat, 13);
    expect(chat.sent).toHaveLength(12);
    chat.write("are you there");
    await chat.live(15_000);
    expect(chat.sent).toHaveLength(13);
    expect(chat.asked.at(-1)!.text).toBe("quick 12\nare you there");
  });

  it("is said once, and ends when somebody writes a minute later. What was written during it is answered along", async () => {
    const chat = talk();
    await chat.connect();
    await fast(chat, 13);
    await chat.live(60_000);
    expect([chat.sent.length, chat.sent.at(-1)]).toEqual([13, expect.stringMatching(PAUSED)]);
    // An answer to the sentence at once could be one of a program.
    chat.write("yes, go on");
    await chat.live(65_000);
    expect(chat.sent).toHaveLength(13);
    chat.write("hello?");
    await chat.live(15_000);
    expect(chat.sent).toHaveLength(14);
    expect(chat.asked.at(-1)!.text).toBe("quick 12\nyes, go on\nhello?");
    expect(chat.runtime.status("telegram").problem).toBeUndefined();
    // It counts anew.
    await fast(chat, 5);
    expect(chat.sent).toHaveLength(19);
  });

  it("says how many it has left out when solumd was started again meanwhile, in the language of the app", async () => {
    updateSettings(db, { general: { language: "ko" } });
    const chat = talk();
    await chat.connect();
    await fast(chat, 13);
    await chat.live(60_000);
    expect(chat.sent.at(-1)).toContain("잠시 멈췄어요");
    chat.write("yes, go on");
    await chat.live(10_000);
    chat.restart();
    await chat.live(120_000);
    chat.write("hello?");
    await chat.live(15_000);
    expect(chat.sent.slice(13)).toEqual(["그 전에 온 메시지 2개에는 답하지 못했어요.\n\nAnswer 13"]);
  });
});

it("sends the answer of a job to the one chat that was picked, and to no other, no changed and no paused one", async () => {
  const asked: AskedInChat[] = [], mine = service(true), runtime = new ChannelRuntime(db, async (message) => { asked.push(message); return { reply: "It is the second one." }; }, { imessage: () => mine.connector }, () => now);
  const about = { asked: "Plan my day.", here: false, may: () => {} }, check = () => runtime.run(new AbortController().signal);
  await runtime.connect("imessage", { url: "", password: "x" }, "chat", [PERSON]);
  const { id } = runtime.jobChats()[0]!;
  expect(runtime.jobChats()).toEqual([{ id, messenger: "iMessage", name: "Me", people: [PERSON], on: true }]);
  await runtime.post(id, "**First** the dentist, then the bank.", about);
  expect(mine.sent).toEqual(["First the dentist, then the bank."]);
  // In a chat with oneself it comes back, and is no message.
  mine.connector.receive = async (_chat, cursor) => ({ messages: [{ id: "echo", sender: PERSON, text: mine.sent[0]!, sentAt: now + 5 }], cursor });
  await check();
  expect(asked).toEqual([]);
  // Whoever answers there can be about it.
  now += 60_000;
  mine.connector.receive = async (_chat, cursor) => ({ messages: [{ id: "q", sender: PERSON, text: "Which one is first?", sentAt: now }], cursor });
  await check();
  expect(asked[0]!.earlier).toMatchObject([{ asked: "Plan my day.", answered: "First the dentist, then the bank.", here: false }]);
  mine.sent.length = 0;

  // Refused right before it goes, also when it was fine a moment ago.
  let looks = 0;
  await expect(runtime.post(id, "No", { ...about, may: () => { if (++looks > 1) throw new Error("paused"); } })).rejects.toThrow("paused");
  const { people } = mine.connector;
  mine.connector.people = async () => [PERSON, "somebody@example.com"];
  await expect(runtime.post(id, "No", about)).rejects.toThrow("people in this chat have changed");
  mine.connector.people = people;
  // Nobody knows about this one, and the caller is told so.
  const { send } = mine.connector;
  mine.connector.send = async () => { throw new ChannelError("timeout"); };
  await expect(runtime.post(id, "Maybe", about)).rejects.toMatchObject({ unclear: true });
  mine.connector.send = async () => { throw new ChannelError("too long", true); };
  await expect(runtime.post(id, "No", about)).rejects.not.toHaveProperty("unclear");
  mine.connector.send = send;
  await runtime.setEnabled("imessage", false);
  await expect(runtime.post(id, "No", about)).rejects.toThrow("switched off");
  runtime.disconnect("imessage");
  await runtime.connect("imessage", { url: "", password: "x" }, "chat", [PERSON]);
  await expect(runtime.post(id, "No", about)).rejects.toThrow("not connected any more");
  expect(mine.sent).toEqual([]);
});
