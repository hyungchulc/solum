import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { OneDb } from "../db/oneDb.js";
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
