import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OneDb } from "../db/oneDb.js";
import { ChannelRuntime } from "./channelRuntime.js";
import { messageParts, Telegram } from "./telegram.js";

const TOKEN = "4242:made-up_token-for-the-tests";
const CODE = "solum-0123456789abcdef";
const OWNER = { id: 7, type: "private", first_name: "Owner", username: "owner" };
const login = { url: "", password: TOKEN, code: CODE };

/** Answers like api.telegram.org: what lies before an offset is gone, and so is all but the last of it for a negative one. */
class FakeTelegram {
  pending: { update_id: number; message: Record<string, unknown> }[] = [];
  next = 500;
  sent: { chat_id: number; text: string }[] = [];
  calls: string[] = [];
  status: Record<string, number> = {};
  chat: object = OWNER;
  readonly fetch = vi.fn(async (input: unknown, init?: RequestInit) => {
    const [, token, method] = /^https:\/\/api\.telegram\.org\/bot([^/]+)\/(\w+)$/.exec(String(input))!;
    const body = JSON.parse(String(init!.body));
    this.calls.push(method!);
    const answer = (status: number, result?: unknown) => new Response(JSON.stringify(status === 200 ? { ok: true, result } : { ok: false, error_code: status, description: "x" }), { status });
    if (token !== TOKEN) return answer(401);
    if (this.status[method!]) return answer(this.status[method!]!);
    if (method === "getUpdates") {
      const { offset, limit } = body;
      if (offset < 0) this.pending = this.pending.slice(offset);
      else if (offset > 0) this.pending = this.pending.filter(({ update_id }) => update_id >= offset);
      return answer(200, this.pending.slice(0, limit));
    }
    if (method === "getChat") return answer(200, this.chat);
    if (method === "sendMessage") {
      if (body.text.length > 4096) return answer(400);
      this.sent.push(body);
      return answer(200, {});
    }
    return answer(404);
  }) as unknown as typeof fetch;

  write(text: string | undefined, extra: Record<string, unknown> = {}) {
    const id = this.next++;
    this.pending.push({ update_id: id, message: { message_id: id, date: Math.floor(Date.now() / 1000), text, chat: OWNER, from: { id: OWNER.id, is_bot: false }, ...extra } });
  }
}

let dir: string;
let db: OneDb;
let telegram: FakeTelegram;
let channels: ChannelRuntime;
let asked: string[];
let reply: string;
const check = () => channels.run(new AbortController().signal);

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "solum-telegram-"));
  db = new OneDb({ workspaceDir: dir });
  telegram = new FakeTelegram();
  asked = [];
  reply = "An answer";
  channels = new ChannelRuntime(db, async ({ text }) => { asked.push(text); return { reply }; }, { telegram: (to) => new Telegram(to, telegram.fetch) });
});

afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

async function connect() {
  telegram.write(CODE);
  await channels.connect("telegram", login, "7", ["7"]);
}

describe("Telegram", () => {
  it("finds only the private chat that sent the code", async () => {
    const stranger = { id: 8, type: "private", first_name: "Owner", username: "0wner" };
    telegram.write("Hello, it is me", { chat: stranger, from: { id: 8, is_bot: false } });
    telegram.write(CODE, { chat: { id: -5, type: "group", title: "Family" } });
    telegram.write(`Is it ${CODE}?`, { chat: stranger, from: { id: 8, is_bot: false } });
    telegram.write(undefined);
    expect(await channels.chats("telegram", login)).toEqual([]);
    telegram.write(CODE);
    // Looking twice finds it twice.
    for (let i = 0; i < 2; i++) expect(await channels.chats("telegram", login)).toEqual([{ id: "7", name: "Owner @owner", people: ["7"] }]);
    for (const code of [undefined, "", "Hello"]) await expect(channels.chats("telegram", { ...login, code })).rejects.toThrow("Send the code");
    await expect(channels.connect("telegram", login, "8", ["8"])).rejects.toThrow("have changed");
    expect(channels.isConnected("telegram")).toBe(false);
  });

  it("refuses a wrong token and never shows it", async () => {
    for (const password of ["", "../../x", `${TOKEN}/getMe`, "4242:short"]) await expect(channels.chats("telegram", { ...login, password })).rejects.toThrow("not the token of a bot");
    expect(telegram.calls).toEqual([]);
    await expect(channels.chats("telegram", { ...login, password: `${TOKEN}x` })).rejects.toThrow("refused the token");
    telegram.status.getUpdates = 409;
    await expect(channels.chats("telegram", login)).rejects.toThrow("Another program reads");
    const broken = new Telegram(login, (async (url: unknown) => { throw new Error(`failed: ${url}`); }) as unknown as typeof fetch);
    await expect(broken.chats()).rejects.toThrow(/^Telegram cannot be reached\.$/);
  });

  it("answers the owner once, and nothing from before, from others or from a bot", async () => {
    telegram.write("Before");
    await connect();
    telegram.write("What is next?");
    telegram.write("From a stranger", { chat: { id: 8, type: "private" }, from: { id: 8, is_bot: false } });
    telegram.write("In a group", { chat: { id: -5, type: "group" } });
    telegram.write("By a bot", { from: { id: 7, is_bot: true } });
    telegram.write(undefined, { photo: [] });
    await check();
    await check();
    expect(asked).toEqual(["What is next?"]);
    expect(telegram.sent).toEqual([{ chat_id: 7, text: "An answer", link_preview_options: { is_disabled: true } }]);
    expect(channels.status("telegram").problem).toBeUndefined();
  });

  it("tells Telegram that a message is handled only after its answer, and reads one page at a time", async () => {
    await connect();
    for (let i = 0; i < 150; i++) telegram.write("Noise", { chat: { id: 8, type: "private" }, from: { id: 8, is_bot: false } });
    telegram.write("After the noise");
    await check();
    expect(asked).toEqual([]);
    telegram.status.getChat = 500;
    await check();
    expect(channels.status("telegram").problem).toContain("error 500");
    expect(telegram.pending.at(-1)!.message.text).toBe("After the noise");
    telegram.status = {};
    await check();
    expect(asked).toEqual(["After the noise"]);
  });

  it("goes on when Telegram counts from a lower number after a quiet time", async () => {
    await connect();
    await check();
    expect(telegram.pending).toEqual([]);
    telegram.next = 3;
    telegram.write("Hello again");
    await check();
    await check();
    expect(asked).toEqual(["Hello again"]);
  });

  it("leaves out what was written while it was off", async () => {
    await connect();
    await channels.setEnabled("telegram", false);
    telegram.write("One");
    telegram.write("Two");
    await channels.setEnabled("telegram", true);
    await check();
    expect(asked).toEqual([]);
  });

  it("sends a long answer in parts, and does not repeat one that arrived in part", async () => {
    await connect();
    reply = `${"word ".repeat(1500)}end`;
    telegram.write("Tell me more");
    await check();
    expect(telegram.sent.map(({ text }) => text).join(" ")).toBe(reply);
    telegram.sent = [];
    const { fetch } = telegram;
    let parts = 0;
    channels = new ChannelRuntime(db, async () => ({ reply }), {
      telegram: (to) => new Telegram(to, (async (...args: Parameters<typeof globalThis.fetch>) => {
        if (String(args[0]).endsWith("sendMessage") && ++parts === 2) return new Response('{"ok":false}', { status: 429 });
        return fetch(...args);
      }) as typeof globalThis.fetch),
    });
    telegram.write("And more");
    await check();
    await check();
    expect(telegram.sent).toHaveLength(1);
    expect(channels.status("telegram").problem).toContain("cannot tell whether its last answer arrived");
  });

  it("stops when the chat is no longer private to the owner", async () => {
    await connect();
    telegram.chat = { ...OWNER, id: 9 };
    telegram.write("Hello");
    await check();
    expect(asked).toEqual([]);
    expect(channels.status("telegram").problem).toContain("people in this chat have changed");
  });
});

it("cuts messages where one can, and never inside a character", () => {
  expect(messageParts("  ")).toEqual([]);
  expect(messageParts("a".repeat(4096))).toHaveLength(1);
  const lines = messageParts(`${"a".repeat(3000)}\n${"b b".repeat(1000)}`);
  expect(lines[0]).toBe("a".repeat(3000));
  const faces = messageParts(`a${"😀".repeat(3000)}`);
  expect(faces.join("")).toBe(`a${"😀".repeat(3000)}`);
  for (const part of faces) { expect(part.length).toBeLessThanOrEqual(4096); expect(Buffer.from(part).toString()).toBe(part); }
});
