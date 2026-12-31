import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OneDb } from "../db/oneDb.js";
import { PermissionStore } from "../security/permissions.js";
import { beginIncognito, endIncognito } from "../incognito/session.js";
import { Notices } from "../notices.js";
import { MemoryHub } from "../memory/memoryHub.js";
import type { ChannelAttachment } from "./channelAttachments.js";
import { ChannelRuntime, type AskedInChat } from "./channelRuntime.js";
import { channelWords } from "./channelWords.js";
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
  const write = (text: string, after = 0, attachments?: ChannelAttachment[]) => { const at = now + after; plan.push({ at, run: () => { all.push({ id: `w${rows++}`, sender: PERSON, text, sentAt: at, ...(attachments && { attachments }) }); } }); };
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
  const start = () => new ChannelRuntime(db, async (message) => { asked.push(message); await pass(model); return { reply: answer?.(message, asked.length) ?? (message.text ? `Answer ${asked.length}` : ONLY_TEXT) }; }, { [id]: () => mine.connector }, () => now, pass);
  let runtime = start();
  return {
    asked, write, pass, connector: mine.connector, sent: mine.sent, get runtime() { return runtime; }, texts: () => asked.map(({ text }) => text),
    async connect() { await runtime.connect(id, { url: "", password: "x" }, "chat", [PERSON], [], true); now++; },
    restart: () => { runtime = start(); },
    /** As solumd does, every five seconds. */
    async live(ms: number) { for (const end = now + ms; now < end;) { await pass(5000); await runtime.run(signal, { byItself: true }); } },
  };
}
const PAUSED = /^I have paused here/, ONLY_TEXT = "I can only read text here", PHOTO: ChannelAttachment[] = [{ kind: "photo" }];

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

/** A group in which whoever writes begins the line with their name. */
async function group(chat: ReturnType<typeof talk>, names: string[]) {
  const people = [PERSON, ...names.map((name) => `${name}@example.com`)], { receive } = chat.connector;
  chat.connector.chats = async () => [{ id: "chat", name: "Family", people }];
  chat.connector.people = async () => people;
  chat.connector.receive = async (...args) => { const page = await receive(...args); return { ...page, messages: page.messages.map((message) => ({ ...message, sender: people.find((one) => one.startsWith(`${message.text.split(":")[0]}@`)) ?? PERSON })) }; };
  await chat.runtime.connect("imessage", { url: "", password: "x" }, "chat", people);
  now++;
}

it("does not pause in a group whose people go on writing in turn, and does for a program in it that answers whatever it hears", async () => {
  for (const [count, gap] of [[2, 20], [4, 15], [3, 5]] as const) {
    const chat = talk({ id: "imessage", model: 3000 }), names = ["me", "sis", "dad", "ann"].slice(0, count);
    await group(chat, names.slice(1));
    const lines = Array.from({ length: 600 / gap }, (_, i) => `${names[i % count]}: line ${i}`);
    lines.forEach((line, i) => chat.write(line, i * gap * 1000));
    await chat.live(11 * 60_000);
    expect(chat.sent.length).toBeGreaterThan(12);
    expect(chat.sent.filter((text) => PAUSED.test(text))).toEqual([]);
    expect(lines.filter((line) => !chat.texts().join("\n").split("\n").includes(line))).toEqual([]);
    await chat.runtime.disconnect("imessage");
  }
  // One of a program that answers, and two that go on together, each at once.
  for (const others of [["bot"], ["bot", "bat"]]) {
    const loop = talk({ id: "imessage", model: 3000, reacts: (_text, turn) => others.map((name) => ({ text: `${name}: ok ${turn}`, after: 1000 })) });
    await group(loop, others);
    loop.write("Hello");
    await loop.live(10 * 60_000);
    expect(loop.sent.filter((text) => PAUSED.test(text))).toHaveLength(1);
    expect(loop.sent.length).toBeLessThanOrEqual(13);
    await loop.runtime.disconnect("imessage");
  }
});

it("answers two people of a group each by themselves, also when they write at the same moment", async () => {
  const chat = talk({ id: "imessage", model: 5000 }), other = "sister@example.com", { receive } = chat.connector;
  chat.connector.chats = async () => [{ id: "chat", name: "Family", people: [PERSON, other] }];
  chat.connector.people = async () => [PERSON, other];
  // Whoever writes in a line of their own begins it with their name here.
  chat.connector.receive = async (...args) => { const page = await receive(...args); return { ...page, messages: page.messages.map((message) => ({ ...message, sender: message.text.startsWith("Sis") ? other : PERSON })) }; };
  await chat.runtime.connect("imessage", { url: "", password: "x" }, "chat", [PERSON, other]);
  now++;
  chat.write("When is the dentist?");
  chat.write("Sis: what is for dinner?", 1000);
  chat.write("The one of Mina", 2000);
  // While the model answers.
  chat.write("Sis: not fish", 8000);
  await chat.live(120_000);
  expect(chat.texts()).toEqual(["When is the dentist?\nThe one of Mina", "Sis: what is for dinner?\nSis: not fish"]);
  expect(chat.sent).toEqual(["Answer 1", "Answer 2"]);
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

describe("what comes with a turn that is no text", () => {
  it("is one turn with the lines around it, and stays known for the next question", async () => {
    const chat = talk({ model: 5000 });
    await chat.connect();
    chat.write("What is this?");
    chat.write("", 2000, PHOTO);
    chat.write("and how old is it?", 3000);
    // While the model answers.
    chat.write("", 8000, [{ kind: "file", name: "receipt.pdf" }]);
    await chat.live(60_000);
    expect(chat.asked.map(({ text, lines, attachments }) => [text, lines.length, attachments])).toEqual([
      ["What is this?\nand how old is it?", 2, PHOTO], ["What is this?\nand how old is it?", 2, [...PHOTO, { kind: "file", name: "receipt.pdf" }]],
    ]);
    // A text is answered, so nobody is told that Solum reads only text.
    expect(chat.sent).toEqual(["Answer 2"]);
    chat.write("Are you sure?");
    await chat.live(20_000);
    expect(chat.asked.at(-1)!.attachments).toBeUndefined();
    expect(chat.asked.at(-1)!.earlier[0]!.asked).toMatch(/^What is this\?\nand how old is it\?\n\n\[Note of Solum: .*1 photo, 1 file.*receipt\.pdf/s);
    // The name is in no table.
    for (const { name } of db.sqlite.prepare("SELECT name FROM sqlite_schema WHERE type = 'table'").all()) expect(JSON.stringify(db.sqlite.prepare(`SELECT * FROM "${name}"`).all())).not.toContain("receipt");
  });

  it("gets one sentence when it comes alone, five times in a row or later, also after a restart, and the question after it knows of it", async () => {
    const chat = talk();
    await chat.connect();
    for (let i = 0; i < 5; i++) chat.write("", i * 1000, PHOTO);
    await chat.live(20_000);
    expect([chat.sent, chat.asked.map(({ attachments }) => attachments?.length)]).toEqual([[ONLY_TEXT], [5]]);
    chat.write("What is on them?");
    await chat.live(20_000);
    expect(chat.asked.at(-1)!.earlier).toMatchObject([{ asked: expect.stringContaining("5 photos"), answered: ONLY_TEXT }]);
    chat.restart();
    // Each by itself, and none of them brings the pause nearer.
    for (let i = 0; i < 20; i++) { chat.write("", 0, PHOTO); await chat.live(10_000); }
    expect(chat.sent).toEqual([ONLY_TEXT, "Answer 2"]);
    await chat.pass(11 * 60_000);
    chat.write("", 0, PHOTO);
    await chat.live(20_000);
    expect(chat.sent).toEqual([ONLY_TEXT, "Answer 2", ONLY_TEXT]);
  });

  it("waits for the rest of an album before it is counted", async () => {
    const chat = talk(), album: ChannelMessage[] = [];
    await chat.connect();
    chat.connector.receive = async () => ({ messages: structuredClone(album), cursor: "1" });
    album.push({ id: "album", sender: PERSON, text: "", sentAt: now + 4000, attachments: [...PHOTO] });
    const { receive } = chat.connector;
    let looks = 0;
    chat.connector.receive = async (...args) => { if (++looks === 2) { album[0]!.text = "Which one?"; album[0]!.attachments!.push(...PHOTO, ...PHOTO); } return receive(...args); };
    await chat.live(20_000);
    expect(chat.asked.map(({ text, attachments }) => [text, attachments!.length])).toEqual([["Which one?", 3]]);
  });

  it("does not hide a program that answers, and is said in the pause to nobody", async () => {
    // Every other answer of the program is a sticker.
    const chat = talk({ answer: (_message, turn) => `Solum says for the ${turn}. time that everything is fine there`, reacts: (text, i) => [{ after: 90_000, text: i % 2 ? "" : `You wrote: ${text}` }] });
    const { receive } = chat.connector;
    chat.connector.receive = async (...args) => { const page = await receive(...args); return { ...page, messages: page.messages.map((message) => message.text ? message : { ...message, attachments: [{ kind: "sticker" as const }] }) }; };
    await chat.connect();
    chat.write("Hello");
    await chat.live(3 * 3_600_000);
    expect(chat.sent.length).toBeLessThanOrEqual(13);
  });

  it("goes on after a pause when a picture comes a minute later, and answers the text from before with it", async () => {
    const chat = talk();
    await chat.connect();
    for (let i = 0; i < 13; i++) { chat.write(`quick ${i}`); await chat.live(15_000); }
    await chat.live(130_000);
    expect(chat.sent.at(-1)).toMatch(PAUSED);
    chat.write("", 0, PHOTO);
    await chat.live(20_000);
    expect(chat.asked.at(-1)).toMatchObject({ text: "quick 12", attachments: PHOTO });
    expect(chat.sent).toHaveLength(14);
  });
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

  it.each([["de", "Ich habe hier angehalten", "2 Nachrichten"], ["fr", "Je me suis arrêté", "2 messages"], ["es", "He hecho una pausa", "2 mensajes"], ["pt-BR", "Fiz uma pausa", "2 mensagens"], ["zh-Hans", "先暂停", "2 条"], ["zh-Hant", "先暫停", "2 則"]] as const)("pauses in the language of the app: %s", async (language, paused, left) => {
    updateSettings(db, { general: { language } });
    const chat = talk();
    await chat.connect();
    await fast(chat, 13);
    await chat.live(60_000);
    expect(chat.sent.at(-1)).toContain(paused);
    expect(channelWords(db, "").left(2)).toContain(left);
    // As the computer has it, when the app follows that. What is written in Korean or Japanese decides for itself.
    updateSettings(db, { general: { language: "system" } });
    const { resolvedOptions } = Intl.DateTimeFormat.prototype;
    vi.spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions").mockImplementation(function (this: Intl.DateTimeFormat) { return { ...resolvedOptions.call(this), locale: language }; });
    try { expect([channelWords(db, "ok").paused, channelWords(db, "네").paused]).toEqual([expect.stringContaining(paused), expect.stringContaining("멈췄어요")]); } finally { vi.restoreAllMocks(); }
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

it("waits for a messenger that cannot be reached for a moment before it sends the answer of a job, such as right after the computer woke up", async () => {
  const mine = service(false), waited: number[] = [], runtime = new ChannelRuntime(db, async () => ({ reply: "" }), { telegram: () => mine.connector }, () => now, async (ms) => { waited.push(ms); });
  await runtime.connect("telegram", { url: "", password: "x" }, "chat", [PERSON]);
  const { id } = runtime.jobChats()[0]!, { people } = mine.connector, may = vi.fn();
  let away = 3;
  mine.connector.people = async (...args) => { if (away-- > 0) throw Object.assign(new ChannelError("away"), { unreached: true }); return people(...args); };
  await runtime.post(id, "Your morning", { asked: "The brief", here: true, may });
  expect([mine.sent, waited.length]).toEqual([["Your morning"], 3]);
  // Not for ever, and not when it was refused or the user has decided otherwise meanwhile.
  away = 1000;
  await expect(runtime.post(id, "Later", { asked: "", here: true, may })).rejects.toThrow("away");
  expect(waited.reduce((sum, ms) => sum + ms, 0)).toBeLessThan(5 * 60_000);
  waited.length = 0;
  mine.connector.people = async () => { throw new ChannelError("refused", true); };
  await expect(runtime.post(id, "Later", { asked: "", here: true, may })).rejects.toThrow("refused");
  mine.connector.people = async () => { await runtime.setEnabled("telegram", false); throw Object.assign(new ChannelError("away"), { unreached: true }); };
  await expect(runtime.post(id, "Later", { asked: "", here: true, may })).rejects.toThrow("switched off");
  expect([mine.sent.length, waited.length]).toEqual([1, 1]);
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

describe("more than one chat of a messenger", () => {
  const ALEX = "alex@example.com", login = { url: "", password: "x" }, signal = new AbortController().signal;
  type Chat = { people: string[]; rows: ChannelMessage[] };
  /** Two chats behind one login. Each message gets the number of all that were written, like in Messages. */
  function twoChats(extra: Partial<ChannelConnector> = {}) {
    const chats: Record<string, Chat> = { number: { people: [PERSON], rows: [] }, mail: { people: [ALEX], rows: [] } }, sent: [string, string][] = [], started: unknown[] = [];
    let count = 0;
    const connector: ChannelConnector = {
      url: "http://127.0.0.1:1",
      chats: async () => Object.entries(chats).map(([id, { people }]) => ({ id, name: people.join(), people })),
      people: async (chat) => chats[chat]!.people,
      start: async (_chat, shared) => { started.push(shared); return String(count); },
      receive: async (chat, cursor) => ({ messages: chats[chat]!.rows.filter(({ id }) => Number(id.slice(1)) > Number(cursor)), cursor: String(count) }),
      others: async (since, known) => Object.entries(chats).filter(([id, { rows }]) => !known(id) && rows.some(({ sentAt }) => sentAt > since)).map(([id, { people }]) => ({ chat: { id, name: people.join(), people } })),
      send: async (chat, text) => { sent.push([chat, text]); },
      ...extra,
    };
    const ask = (chat: string, text = "?", attachments?: ChannelAttachment[]) => { chats[chat]!.rows.push({ id: `m${++count}`, sender: chats[chat]!.people[0]!, text, sentAt: ++now, ...(attachments && { attachments }) }); };
    const asked: AskedInChat[] = [], start = () => new ChannelRuntime(db, async (message) => { asked.push(message); return { reply: message.text ? `To ${message.text}` : ONLY_TEXT }; }, { imessage: () => connector }, () => now, async (ms) => { now += ms; });
    return {
      runtime: start(), start, connector, chats, sent, started, asked, ask, to: (chat: string) => sent.filter(([to]) => to === chat).map(([, text]) => text),
      /** Right away, or a minute later. */
      look() { return this.runtime.run(signal); },
      check() { now += 61_000; return this.runtime.run(signal); },
      /** As solumd does, every five seconds. */
      async live(ms: number) { for (const end = now + ms; now < end;) { now += 5000; await this.runtime.run(signal, { byItself: true }); } },
    };
  }
  const both = async (all: ReturnType<typeof twoChats>) => {
    await all.runtime.connect("imessage", login, "number", [PERSON]);
    await all.runtime.connect("imessage", { url: "", password: "", like: all.runtime.status("imessage").chats![0]!.id }, "mail", [ALEX]);
    return all.runtime.status("imessage").chats!.map(({ id }) => id) as [string, string];
  };

  it("answers each question where it came from, with a yes and a password of its own", async () => {
    const all = twoChats(), check = () => all.check(), { runtime, ask, sent } = all, [first, second] = await both(all);
    ask("number", "one"); ask("mail", "two");
    await check();
    ask("number", "three");
    await check();
    expect(sent.sort()).toEqual([["mail", "To two"], ["number", "To one"], ["number", "To three"]]);
    expect(all.started).toEqual([false, true]);
    expect(readdirSync(join(workspaceDir, "credentials")).sort()).toEqual([first, second].sort());
    // Its own yes: one can be off while the other is on.
    await runtime.setEnabled("imessage", false, second);
    ask("number", "four"); ask("mail", "five");
    await check();
    await runtime.setEnabled("imessage", true, second);
    await check();
    ask("mail", "six");
    await check();
    expect(sent.slice(3)).toEqual([["number", "To four"], ["mail", "To six"]]);
    // Without a chat, it is about all of them.
    await runtime.setEnabled("imessage", false);
    expect(runtime.status("imessage")).toMatchObject({ enabled: false, chats: [{ enabled: false }, { enabled: false }] });
    await runtime.disconnect("imessage", first);
    expect(runtime.status("imessage")).toMatchObject({ configured: true, chat: { name: ALEX }, chats: [{ id: second }] });
    expect(readdirSync(join(workspaceDir, "credentials"))).toEqual([second]);
    expect(db.sqlite.prepare("SELECT DISTINCT connection FROM channel_messages").all().map((row) => row.connection)).toEqual([second]);
    await runtime.disconnect("imessage");
    expect([runtime.isConnected("imessage"), readdirSync(join(workspaceDir, "credentials"))]).toEqual([false, []]);
  });

  it("sends the answer of a job to the one that was picked, also while the other is off", async () => {
    const all = twoChats(), { runtime } = all, [first, second] = await both(all), about = { asked: "Plan my day.", here: false, may: () => {} };
    expect(runtime.jobChats().map(({ id, name, on }) => [id, name, on])).toEqual([[first, PERSON, true], [second, ALEX, true]]);
    await runtime.setEnabled("imessage", false, first);
    await runtime.post(second, "The dentist.", about);
    await expect(runtime.post(first, "No", about)).rejects.toThrow("switched off");
    expect(all.sent).toEqual([["mail", "The dentist."]]);
    all.ask("mail", "When?");
    await all.look();
    expect(all.asked.at(-1)!.earlier.map(({ answered }) => answered)).toEqual(["The dentist."]);
  });

  it("pauses, looks who is there and fails for each chat by itself", async () => {
    const all = twoChats(), { runtime, ask, chats } = all;
    await both(all);
    for (let i = 0; i < 13; i++) { ask("number", String(i)); await all.look(); }
    ask("mail", "calm");
    await all.look();
    // The last one there is the sentence that Solum pauses.
    const of = (chat: string) => all.to(chat).length, problems = () => runtime.status("imessage").chats!.map(({ problem }) => problem);
    expect([of("number"), of("mail"), all.to("number").at(-1)]).toEqual([13, 1, expect.stringMatching(PAUSED)]);
    expect(problems()).toEqual([expect.stringContaining("so it has paused"), undefined]);
    // The messenger as a whole needs a look too.
    expect(runtime.status("imessage").problem).toContain("so it has paused");
    ask("number"); ask("mail");
    await all.look();
    expect([of("number"), of("mail")]).toEqual([13, 2]);
    chats.mail!.people = [ALEX, "stranger@example.com"];
    ask("mail");
    await all.look();
    expect([of("mail"), problems()[1]]).toEqual([2, expect.stringContaining("people in this chat have changed")]);
    await runtime.setEnabled("imessage", false, runtime.status("imessage").chats![0]!.id);
    await runtime.setEnabled("imessage", true, runtime.status("imessage").chats![0]!.id);
    ask("number");
    await all.look();
    expect([of("number"), problems()[0]]).toEqual([14, undefined]);
  });

  it("goes on after a pause only where somebody writes again, with one notice for each chat that waits, also after a restart", async () => {
    const all = twoChats();
    await both(all);
    for (const chat of ["number", "mail"]) for (let i = 0; i < 13; i++) { all.ask(chat, `${chat} ${i}`); await all.look(); }
    const hub = new MemoryHub(workspaceDir);
    await hub.init();
    const paused = async () => (await new Notices(db, hub).list()).notices.flatMap((notice) => notice.kind === "channel_paused" ? [notice.name] : []);
    expect((await paused()).sort()).toEqual([`iMessage: ${ALEX}`, `iMessage: ${PERSON}`]);
    now += 61_000;
    all.ask("number", "hello?");
    await all.look();
    // It answers what was held back there, and not what is held back in the other.
    expect(all.to("number").at(-1)).toBe("To number 12\nhello?");
    all.ask("number", "more");
    await all.look();
    expect([all.to("number").at(-1), all.to("mail").length, await paused()]).toEqual(["To more", 13, [`iMessage: ${ALEX}`]]);
    all.runtime = all.start();
    await all.check();
    expect(all.to("mail")).toHaveLength(13);
    all.ask("mail", "hello?");
    await all.look();
    expect([all.to("mail").at(-1), await paused()]).toEqual(["One message from before is left out here.\n\nTo hello?", []]);
    expect(all.asked.at(-1)!.earlier).toEqual([]);
  });

  it("reads records in the one chat and not in the other, remembers each by itself, and names what came along in both", async () => {
    const all = twoChats(), { runtime } = all;
    await runtime.connect("imessage", login, "number", [PERSON], [], true);
    await runtime.connect("imessage", { url: "", password: "", like: runtime.status("imessage").chats![0]!.id }, "mail", [ALEX]);
    const [first, second] = runtime.status("imessage").chats!.map(({ id }) => id), records = () => runtime.status("imessage").chats!.map((chat) => chat.records);
    expect([records(), runtime.status("imessage").chat!.records]).toEqual([[true, false], true]);
    all.ask("number", "What does this want?", PHOTO); all.ask("mail", "And this?", PHOTO);
    await all.live(20_000);
    expect(all.asked.map(({ text, records, attachments }) => [text, records, attachments])).toEqual([["What does this want?", true, PHOTO], ["And this?", false, PHOTO]]);
    // Each knows only what was said in it, and another yes in one forgets nothing of the other.
    runtime.setRecords("imessage", true, second);
    expect(records()).toEqual([true, true]);
    all.ask("number", "Why?"); all.ask("mail", "Why there?");
    await all.live(20_000);
    expect(all.asked.slice(2).map(({ text, records, earlier }) => [text, records, earlier.map(({ answered }) => answered)])).toEqual([["Why?", true, ["To What does this want?"]], ["Why there?", true, []]]);
    runtime.setRecords("imessage", false, first);
    expect(records()).toEqual([false, true]);
    all.runtime = all.start();
    all.ask("number", "Again"); all.ask("mail", "Again");
    await all.live(20_000);
    expect(all.asked.slice(4).map(({ records, earlier }) => [records, earlier])).toEqual([[false, []], [true, []]]);
    runtime.setRecords("imessage", false);
    expect(records()).toEqual([false, false]);
  });

  it("goes on with the one chat of a database from before: its yes, its place, its pause and what is off", async () => {
    const all = twoChats(), other = service(false), connectors = { imessage: () => all.connector, telegram: () => other.connector };
    all.start = () => new ChannelRuntime(db, async (message) => { all.asked.push(message); return { reply: `To ${message.text}` }; }, connectors, () => now, async (ms) => { now += ms; });
    all.runtime = all.start();
    await all.runtime.connect("imessage", login, "number", [PERSON], [], true);
    await all.runtime.connect("telegram", login, "chat", [PERSON]);
    for (let i = 0; i < 13; i++) { all.ask("number", String(i)); other.ask(); await all.look(); }
    await all.runtime.setEnabled("telegram", false);
    const told = other.sent.length, was = db.sqlite.prepare("SELECT * FROM channel_connections ORDER BY channel").all();
    // As main has it until now: the messenger is the key, and nothing says which chat a message was in.
    db.sqlite.exec(`ALTER TABLE channel_messages DROP COLUMN connection; ALTER TABLE channel_sent DROP COLUMN connection; DROP TABLE channel_others; ALTER TABLE channel_connections RENAME TO x;
      CREATE TABLE channel_connections (channel TEXT PRIMARY KEY, id TEXT NOT NULL, consent TEXT NOT NULL, enabled INTEGER NOT NULL, since INTEGER NOT NULL, cursor TEXT NOT NULL, url TEXT NOT NULL, chat TEXT NOT NULL, names TEXT NOT NULL);
      INSERT INTO channel_connections SELECT * FROM x; DROP TABLE x;`);
    db.close();
    db = new OneDb({ workspaceDir });
    expect(db.sqlite.prepare("SELECT * FROM channel_connections ORDER BY channel").all()).toEqual(was);
    all.runtime = all.start();
    // It is together with no other chat, because nobody has said so.
    expect(all.runtime.status("imessage").chats).toEqual([expect.not.objectContaining({ joined: true })]);
    // Nothing from before is answered again, and the pause goes on without another word.
    other.ask();
    await all.check(); await all.check();
    expect([all.to("number").length, other.sent.length]).toEqual([13, told]);
    expect([all.runtime.status("imessage"), all.runtime.status("telegram")]).toMatchObject([{ enabled: true, chats: [{ name: PERSON, records: true, problem: expect.stringContaining("paused") }] }, { enabled: false, chats: [{ enabled: false, records: false }] }]);
    all.ask("number", "hello?");
    await all.look();
    expect([all.to("number").at(-1), all.asked.at(-1)!.records]).toEqual(["One message from before is left out here.\n\nTo hello?", true]);
    // And another one can be added to it.
    await all.runtime.connect("imessage", { url: "", password: "", like: all.runtime.status("imessage").chats![0]!.id }, "mail", [ALEX]);
    all.ask("mail", "new");
    await all.look();
    expect(all.to("mail")).toEqual(["To new"]);
  });

  it("says for each chat by itself, once, that only text can be read there", async () => {
    const all = twoChats();
    await both(all);
    all.ask("number", "", PHOTO); all.ask("number", "", PHOTO); all.ask("mail", "", PHOTO);
    await all.live(20_000);
    all.runtime = all.start();
    all.ask("mail", "", PHOTO); all.ask("number", "", PHOTO);
    await all.live(20_000);
    expect([all.to("number"), all.to("mail")]).toEqual([[ONLY_TEXT], [ONLY_TEXT]]);
  });

  it("looks who else has written also while its only chat is paused or its answer has failed", async () => {
    const all = twoChats();
    await all.runtime.connect("imessage", login, "number", [PERSON]);
    for (let i = 0; i < 13; i++) { all.ask("number", String(i)); await all.look(); }
    all.ask("mail");
    await all.live(65_000);
    expect(all.runtime.status("imessage").others).toHaveLength(1);
  });

  it("answers in no chat while Solum is incognito, also when that begins between two of them", async () => {
    const all = twoChats(), check = () => all.check(), { ask, sent, connector } = all, { send } = connector;
    await both(all);
    ask("number", "one"); ask("mail", "two");
    connector.send = async (...args) => { await send(...args); beginIncognito(db, true); };
    await check();
    expect(sent).toEqual([["number", "To one"]]);
    connector.send = send;
    endIncognito(db);
    await check();
    expect(sent).toEqual([["number", "To one"], ["mail", "To two"]]);
  });

  it("asks once about somebody else who writes, keeps nothing of what they wrote, and sends nothing before the yes", async () => {
    const all = twoChats(), check = () => all.check(), { runtime, ask, sent } = all, others = () => runtime.status("imessage").others;
    await runtime.connect("imessage", login, "number", [PERSON]);
    expect(others()).toBeUndefined();
    ask("mail", "zanzibar"); ask("mail", "heron");
    await check(); await check();
    expect(others()).toEqual([{ id: expect.any(String), chat: { id: "mail", name: ALEX, people: [ALEX] } }]);
    expect(sent).toEqual([]);
    for (const table of ["channel_others", "channel_messages", "channel_connections", "sent_requests"]) expect(JSON.stringify(db.sqlite.prepare(`SELECT * FROM ${table}`).all())).not.toMatch(/zanzibar|heron/);
    // Yes: what comes from then on is answered.
    await runtime.connect("imessage", { url: "", password: "", like: runtime.status("imessage").chats![0]!.id }, "mail", [ALEX]);
    ask("mail", "now");
    await check();
    expect([others(), sent]).toEqual([undefined, [["mail", "To now"]]]);
    // Whoever leaves that chat again is not asked about it with the next message.
    await runtime.disconnect("imessage", runtime.status("imessage").chats![1]!.id);
    ask("mail");
    await check();
    expect([others(), sent.length]).toEqual([undefined, 1]);
  });

  it("asks about a few at once, takes a no for good without the address, and forgets all of it with the last chat", async () => {
    const all = twoChats(), check = () => all.check(), { runtime, ask, chats } = all, others = () => runtime.status("imessage").others ?? [];
    await runtime.connect("imessage", login, "number", [PERSON]);
    for (let i = 0; i < 9; i++) { chats[`c${i}`] = { people: [`p${i}@example.com`], rows: [] }; ask(`c${i}`); }
    await check();
    expect(others()).toHaveLength(5);
    expect(runtime.leaveOther("imessage", others()[0]!.id)).toBe(true);
    expect(runtime.leaveOther("imessage", "nothing")).toBe(false);
    expect(db.sqlite.prepare("SELECT chat FROM channel_others WHERE chat IS NULL").all()).toHaveLength(1);
    expect(JSON.stringify(db.sqlite.prepare("SELECT * FROM channel_others").all())).not.toContain("p0@");
    ask("c0"); ask("c8");
    await check();
    expect(others().map(({ chat }) => chat.id)).toEqual(["c1", "c2", "c3", "c4", "c8"]);
    // A question that nobody looks at goes in time. Another message asks again.
    now += 31 * DAY;
    await check();
    expect(others()).toEqual([]);
    ask("c1"); ask("c0");
    await check();
    expect(others().map(({ chat }) => chat.id)).toEqual(["c1"]);
    await runtime.disconnect("imessage");
    expect(db.sqlite.prepare("SELECT * FROM channel_others").all()).toEqual([]);
  });

  it("does not list a connected chat again, takes the same one in its place, and says when a login is gone", async () => {
    const all = twoChats(), check = () => all.check(), { runtime, ask, sent } = all, [first] = await both(all), like = { url: "", password: "", like: first };
    expect(await runtime.chats("imessage", like)).toEqual([]);
    expect(await runtime.chats("imessage", login)).toHaveLength(2);
    ask("number", "one");
    await check();
    await runtime.connect("imessage", login, "number", [PERSON], ["Solum"]);
    expect(runtime.status("imessage").chats!.map(({ name, names }) => [name, names])).toEqual([[ALEX, []], [PERSON, ["Solum"]]]);
    await check();
    expect(sent).toHaveLength(1);
    await expect(runtime.chats("imessage", like)).rejects.toThrow("saved password is gone");
    await expect(runtime.connect("imessage", { ...like, like: runtime.status("imessage").chats![0]!.id }, "mail", ["someone@else"])).rejects.toThrow("have changed");
  });
});

describe("chats that the user has put together as their own", () => {
  const signal = new AbortController().signal, NEED = "Look at them again before";
  /** iMessage with one address and Telegram with another, as one runtime. `during` runs while an answer is being made. */
  async function two(people: Record<"imessage" | "telegram", string[]> = { imessage: [PERSON], telegram: ["7"] }) {
    const asked: AskedInChat[] = [], all = Object.fromEntries((["imessage", "telegram"] as const).map((id) => {
      const rows: ChannelMessage[] = [], sent: string[] = [];
      const connector: ChannelConnector = {
        url: "", chats: async () => [{ id: "chat", name: id, people: people[id] }], people: async () => people[id], start: async () => String(rows.length),
        receive: async (_chat, cursor) => ({ messages: rows.slice(Number(cursor)), cursor: String(rows.length) }), send: async (_chat, text) => { sent.push(text); },
      };
      return [id, { connector, sent, ask: (text: string) => rows.push({ id: `${id}${rows.length}`, sender: people[id][0]!, text, sentAt: ++now }) }];
    })) as Record<"imessage" | "telegram", { connector: ChannelConnector; sent: string[]; ask(text: string): number }>;
    const state: { during?: () => unknown } = {};
    const start = () => new ChannelRuntime(db, async (message) => { asked.push(message); await state.during?.(); return { reply: `To ${message.text}` }; }, { imessage: () => all.imessage.connector, telegram: () => all.telegram.connector }, () => now);
    const runtime = start(), ids: string[] = [];
    for (const id of ["imessage", "telegram"] as const) { await runtime.connect(id, { url: "", password: "x" }, "chat", people[id]); ids.push(runtime.status(id).chats![0]!.id); }
    const say = async (id: "imessage" | "telegram", text: string, by = runtime) => { all[id].ask(text); await by.run(signal); return asked.at(-1)!.earlier.map((turn) => turn.asked); };
    return { ...all, asked, state, start, runtime, ids: ids as [string, string], say, chats: () => [...runtime.status("imessage").chats ?? [], ...runtime.status("telegram").chats ?? []].map(({ records, joined }) => [records, !!joined]) };
  }

  it("share what was said last from then on, and each answer goes only to where the question came from", async () => {
    const { runtime, ids, say, imessage, telegram, start, chats } = await two();
    await say("imessage", "before");
    expect(await say("telegram", "apart")).toEqual([]);
    runtime.join(ids, false);
    expect(chats()).toEqual([[false, true], [false, true]]);
    // Nobody had said yes to this when it was written.
    expect(await say("imessage", "The heron is at noon.")).toEqual([]);
    expect(await say("telegram", "When was it?")).toEqual(["The heron is at noon."]);
    expect(await say("imessage", "And where?")).toEqual(["The heron is at noon.", "When was it?"]);
    expect([imessage.sent, telegram.sent]).toEqual([["To before", "To The heron is at noon.", "To And where?"], ["To apart", "To When was it?"]]);
    // Of all of them together, 12 turns and a day at most, and in no table.
    for (let i = 0; i < 7; i++) { now += 40_000; await say("imessage", `i${i}`); now += 40_000; await say("telegram", `t${i}`); }
    now += 40_000;
    expect(await say("telegram", "all?")).toEqual(["i1", "t1", "i2", "t2", "i3", "t3", "i4", "t4", "i5", "t5", "i6", "t6"]);
    for (const { name } of db.sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all()) expect(JSON.stringify(db.sqlite.prepare(`SELECT * FROM "${name}"`).all()), String(name)).not.toContain("heron");
    now += DAY + 1;
    expect(await say("imessage", "a day later")).toEqual([]);
    // They are still together after a restart, with nothing from before it.
    const again = start();
    expect(await say("telegram", "new", again)).toEqual([]);
    expect(await say("imessage", "newer", again)).toEqual(["new"]);
  });

  it("know nothing of each other the moment that one is taken out, disconnected, connected again or switched off", async () => {
    const { runtime, ids, say, chats, imessage } = await two();
    const share = async () => { runtime.join(ids, false); await say("imessage", "secret"); expect(await say("telegram", "?")).toEqual(["secret"]); };
    await share();
    expect([runtime.part(ids[1]), runtime.part(ids[1]), chats()]).toEqual([true, false, [[false, false], [false, false]]]);
    expect([await say("telegram", "a"), await say("imessage", "b")]).toEqual([[], []]);
    await share();
    // Off is no end of it, but what was said is gone for both.
    await runtime.setEnabled("telegram", false);
    expect(await say("imessage", "c")).toEqual([]);
    await runtime.setEnabled("telegram", true);
    expect(await say("telegram", "d")).toEqual([]);
    expect(await say("imessage", "e")).toEqual(["d"]);
    await runtime.connect("imessage", { url: "", password: "x", like: ids[0] }, "chat", [PERSON]);
    expect([chats(), await say("telegram", "f"), await say("imessage", "g")]).toEqual([[[false, false], [false, false]], [], []]);
    runtime.join([ids[1], runtime.status("imessage").chats![0]!.id], false);
    await say("imessage", "secret");
    await runtime.disconnect("imessage");
    expect([chats(), await say("telegram", "h"), imessage.sent.includes("To h")]).toEqual([[[false, false]], [], false]);
  });

  it.each(["taken out", "disconnected"])("drop an answer that was made with what is not shared any more, and make it again without, when one is %s", async (how) => {
    const { runtime, ids, say, asked, telegram, state } = await two();
    runtime.join(ids, false);
    await say("imessage", "secret");
    state.during = () => (how === "taken out" ? runtime.part(ids[0]) : runtime.disconnect("imessage"));
    telegram.ask("What was it?");
    await runtime.run(signal);
    expect([asked.at(-1)!.earlier.map((turn) => turn.asked), telegram.sent]).toEqual([["secret"], []]);
    state.during = undefined;
    await runtime.run(signal);
    expect([asked.at(-1)!.earlier, telegram.sent]).toEqual([[], ["To What was it?"]]);
  });

  it("have one switch for the records, which goes on only with a yes that names all of them", async () => {
    const { runtime, ids, say, asked, chats } = await two();
    runtime.setRecords("imessage", true);
    // Without that yes, the one that had them loses them.
    runtime.join(ids, false);
    expect(chats()).toEqual([[false, true], [false, true]]);
    for (const [only, named] of [[undefined, undefined], [ids[0], undefined], [ids[0], [ids[0]!]], [ids[0], [ids[0]!, "other"]]] as const) expect(() => runtime.setRecords("imessage", true, only, named)).toThrow(NEED);
    expect(chats()).toEqual([[false, true], [false, true]]);
    await say("telegram", "secret");
    runtime.setRecords("imessage", true, ids[0], ids);
    expect(chats()).toEqual([[true, true], [true, true]]);
    // Another yes, so what was said under the old one is gone.
    expect([await say("telegram", "x"), asked.at(-1)!.records]).toEqual([[], true]);
    runtime.setRecords("telegram", false, ids[1]);
    expect([chats(), await say("imessage", "y"), asked.at(-1)!.records]).toEqual([[[false, true], [false, true]], [], false]);
    runtime.setRecords("telegram", true, ids[1], ids);
    await say("imessage", "secret");
    // As a version from before this would switch it, which knows nothing of the others. What the one read is not for the other then.
    db.sqlite.prepare("UPDATE channel_connections SET consent = 'old', chat = json_set(chat, '$.records', json('false')) WHERE id = ?").run(ids[1]);
    expect(await say("telegram", "z")).toEqual([]);
    runtime.setRecords("telegram", true, ids[1], ids);
    runtime.part(ids[0]);
    expect(chats()).toEqual([[true, false], [true, false]]);
    runtime.setRecords("telegram", false);
    expect(chats()).toEqual([[true, false], [false, false]]);
  });

  it("are only connected ones with one address, and all that are together have to be named", async () => {
    const group = await two({ imessage: [PERSON, "friend@example.com"], telegram: ["7"] });
    expect(() => group.runtime.join(group.ids, false)).toThrow("Only chats with one address");
    for (const ids of [[], [group.ids[1]], [group.ids[1], group.ids[1]], [group.ids[1], "gone"]]) expect(() => group.runtime.join(ids, false)).toThrow(NEED);
    expect(group.chats()).toEqual([[false, false], [false, false]]);
  });

  it("stay together while two are left of three", async () => {
    const { runtime, ids, telegram } = await two(), chat = (id: string) => ({ id, name: id, people: [id] });
    telegram.connector.chats = async () => [chat("chat"), chat("8")];
    telegram.connector.people = async (id) => (id === "chat" ? ["7"] : [id]);
    await runtime.connect("telegram", { url: "", password: "", like: ids[1] }, "8", ["8"]);
    const third = runtime.status("telegram").chats![1]!.id, joined = () => [...runtime.status("imessage").chats!, ...runtime.status("telegram").chats!].map((one) => !!one.joined);
    runtime.join(ids, false);
    expect(joined()).toEqual([true, true, false]);
    // The user has to have seen the two that are together already.
    expect(() => runtime.join([ids[0], third], false)).toThrow(NEED);
    runtime.join([...ids, third], false);
    expect(joined()).toEqual([true, true, true]);
    runtime.part(ids[1]);
    expect(joined()).toEqual([true, false, true]);
    await runtime.disconnect("imessage");
    // One alone is with nobody.
    expect(runtime.status("telegram").chats!.map((one) => !!one.joined)).toEqual([false, false]);
  });

  it("pause, fail and look who is there each for itself, and forget all of it once Solum is incognito", async () => {
    const { runtime, ids, say, imessage, telegram } = await two();
    runtime.join(ids, false);
    for (let i = 0; i < 13; i++) await say("imessage", String(i));
    expect(await say("telegram", "calm")).toContain("11");
    const problems = () => (["imessage", "telegram"] as const).map((id) => runtime.status(id).problem);
    expect([imessage.sent.at(-1), telegram.sent, problems()]).toEqual([expect.stringMatching(/^I have paused here/), ["To calm"], [expect.stringContaining("so it has paused"), undefined]]);
    telegram.connector.people = async () => ["7", "stranger"];
    telegram.ask("?");
    await runtime.run(signal);
    expect([telegram.sent.length, problems()[1]]).toEqual([1, expect.stringContaining("people in this chat have changed")]);
    telegram.connector.people = async () => ["7"];
    beginIncognito(db, true);
    await runtime.run(signal);
    endIncognito(db);
    expect(await say("telegram", "after")).toEqual([]);
  });
});
