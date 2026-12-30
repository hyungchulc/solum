import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { OneDb } from "../db/oneDb.js";
import { beginIncognito, endIncognito } from "../incognito/session.js";
import { PermissionStore } from "../security/permissions.js";
import { ChannelRuntime } from "./channelRuntime.js";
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

it("stays paused for as long as the user leaves it, whatever another chat does, and keeps nothing of a chat that is gone", async () => {
  const mine = service(true), other = service(false);
  const start = () => new ChannelRuntime(db, async ({ text }) => ({ reply: `Answer to ${text}` }), { imessage: () => mine.connector, telegram: () => other.connector }, () => now);
  let runtime = start();
  const check = () => runtime.run(new AbortController().signal);
  const count = (table: string, channel: string) => db.sqlite.prepare(`SELECT count(*) AS n FROM ${table} WHERE channel = ?`).get(channel)!.n;
  for (const id of ["imessage", "telegram"] as const) await runtime.connect(id, { url: "", password: "x" }, "chat", [PERSON]);

  for (let i = 0; i < 13; i++) mine.ask();
  await check();
  expect(mine.sent).toHaveLength(12);
  expect(runtime.status("imessage").problem).toContain("so it has paused");
  // What came back is only kept for the chat where it can.
  other.ask();
  await check();
  expect([other.sent.length, count("channel_sent", "imessage"), count("channel_sent", "telegram")]).toEqual([1, 12, 0]);

  for (const days of [31, 400]) {
    now += days * DAY;
    runtime = start();
    await check();
    mine.ask();
    other.ask();
    await check();
    expect(mine.sent).toHaveLength(12);
    expect(runtime.status("imessage").problem).toContain("so it has paused");
  }
  expect(other.sent).toHaveLength(3);
  expect(count("channel_messages", "imessage")).toBe(1);

  await runtime.setEnabled("imessage", false);
  await check();
  await runtime.setEnabled("imessage", true);
  mine.ask();
  await check();
  expect(mine.sent).toHaveLength(13);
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
  runtime.disconnect("imessage");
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
  expect(await minutes(1)).toBe(12);
  expect([mine.sent, runtime.status("telegram").problem]).toEqual([["Hi"], undefined]);
  // Any other failure is worth the next try, as before.
  mine.connector.receive = async () => { asked++; throw new ChannelError("refused"); };
  expect(await minutes(1)).toBe(12);
});

it("answers everything that was written over hours while Solum was closed, and still pauses for as many within minutes", async () => {
  const mine = service(true), runtime = new ChannelRuntime(db, async ({ text }) => ({ reply: `Answer to ${text}` }), { imessage: () => mine.connector }, () => now), check = () => runtime.run(new AbortController().signal);
  await runtime.connect("imessage", { url: "", password: "x" }, "chat", [PERSON]);
  for (let i = 0; i < 20; i++) { now += 20 * 60_000; mine.ask(); }
  now += 60_000;
  await check();
  expect(mine.sent).toHaveLength(20);
  expect(runtime.status("imessage").problem).toBeUndefined();
  // They do not count for what is written now either.
  mine.ask();
  await check();
  expect(mine.sent).toHaveLength(21);
  for (let i = 0; i < 12; i++) mine.ask();
  await check();
  expect(runtime.status("imessage").problem).toContain("so it has paused");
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
    const ask = (chat: string, text = "?") => { chats[chat]!.rows.push({ id: `m${++count}`, sender: chats[chat]!.people[0]!, text, sentAt: ++now }); };
    const runtime = new ChannelRuntime(db, async ({ text }) => ({ reply: `To ${text}` }), { imessage: () => connector }, () => now), check = () => { now += 61_000; return runtime.run(signal); };
    return { runtime, connector, chats, sent, started, ask, check };
  }
  const both = async (all: ReturnType<typeof twoChats>) => {
    await all.runtime.connect("imessage", login, "number", [PERSON]);
    await all.runtime.connect("imessage", { url: "", password: "", like: all.runtime.status("imessage").chats![0]!.id }, "mail", [ALEX]);
    return all.runtime.status("imessage").chats!.map(({ id }) => id) as [string, string];
  };

  it("answers each question where it came from, with a yes and a password of its own", async () => {
    const all = twoChats(), { runtime, ask, check, sent } = all, [first, second] = await both(all);
    ask("number", "one"); ask("mail", "two"); ask("number", "three");
    await check(); await check();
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
    runtime.disconnect("imessage", first);
    expect(runtime.status("imessage")).toMatchObject({ configured: true, chat: { name: ALEX }, chats: [{ id: second }] });
    expect(readdirSync(join(workspaceDir, "credentials"))).toEqual([second]);
    expect(db.sqlite.prepare("SELECT DISTINCT connection FROM channel_messages").all().map((row) => row.connection)).toEqual([second]);
    runtime.disconnect("imessage");
    expect([runtime.isConnected("imessage"), readdirSync(join(workspaceDir, "credentials"))]).toEqual([false, []]);
  });

  it("pauses, looks who is there and fails for each chat by itself", async () => {
    const all = twoChats(), { runtime, ask, check, sent, chats } = all;
    await both(all);
    for (let i = 0; i < 13; i++) ask("number", String(i));
    ask("mail", "calm");
    await check();
    const of = (chat: string) => sent.filter(([to]) => to === chat).length, problems = () => runtime.status("imessage").chats!.map(({ problem }) => problem);
    expect([of("number"), of("mail")]).toEqual([12, 1]);
    expect(problems()).toEqual([expect.stringContaining("so it has paused"), undefined]);
    // The messenger as a whole needs a look too.
    expect(runtime.status("imessage").problem).toContain("so it has paused");
    ask("number"); ask("mail");
    await check();
    expect([of("number"), of("mail")]).toEqual([12, 2]);
    chats.mail!.people = [ALEX, "stranger@example.com"];
    ask("mail");
    await check();
    expect([of("mail"), problems()[1]]).toEqual([2, expect.stringContaining("people in this chat have changed")]);
    await runtime.setEnabled("imessage", false, runtime.status("imessage").chats![0]!.id);
    await runtime.setEnabled("imessage", true, runtime.status("imessage").chats![0]!.id);
    ask("number");
    await check();
    expect([of("number"), problems()[0]]).toEqual([13, undefined]);
  });

  it("answers in no chat while Solum is incognito, also when that begins between two of them", async () => {
    const all = twoChats(), { ask, check, sent, connector } = all, { send } = connector;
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
    const all = twoChats(), { runtime, ask, check, sent } = all, others = () => runtime.status("imessage").others;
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
    runtime.disconnect("imessage", runtime.status("imessage").chats![1]!.id);
    ask("mail");
    await check();
    expect([others(), sent.length]).toEqual([undefined, 1]);
  });

  it("asks about a few at once, takes a no for good without the address, and forgets all of it with the last chat", async () => {
    const all = twoChats(), { runtime, ask, check, chats } = all, others = () => runtime.status("imessage").others ?? [];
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
    runtime.disconnect("imessage");
    expect(db.sqlite.prepare("SELECT * FROM channel_others").all()).toEqual([]);
  });

  it("does not list a connected chat again, takes the same one in its place, and says when a login is gone", async () => {
    const all = twoChats(), { runtime, ask, check, sent } = all, [first] = await both(all), like = { url: "", password: "", like: first };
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
