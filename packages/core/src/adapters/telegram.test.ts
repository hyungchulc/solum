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
/** A second account of the same person. */
const SECOND = { id: 9, type: "private", first_name: "Owner\u202e at work", username: "owner2" };
const fromSecond = { chat: SECOND, from: { id: SECOND.id, is_bot: false } };
const login = { url: "", password: TOKEN, code: CODE };

/** Answers like api.telegram.org: what lies before an offset is gone, and so is all but the last of it for a negative one. */
class FakeTelegram {
  pending: { update_id: number; message: Record<string, unknown> }[] = [];
  next = 500;
  sent: { chat_id: number; text: string }[] = [];
  calls: string[] = [];
  bodies: Record<string, unknown>[] = [];
  status: Record<string, number> = {};
  chat: object = OWNER;
  readonly fetch = vi.fn(async (input: unknown, init?: RequestInit) => {
    const [, token, method] = /^https:\/\/api\.telegram\.org\/bot([^/]+)\/(\w+)$/.exec(String(input))!;
    const body = JSON.parse(String(init!.body));
    this.calls.push(method!);
    this.bodies.push(body);
    const answer = (status: number, result?: unknown) => new Response(JSON.stringify(status === 200 ? { ok: true, result } : { ok: false, error_code: status, description: "x" }), { status });
    if (token !== TOKEN) return answer(401);
    const other = await onCall[method!]?.();
    if (other instanceof Response) return other;
    if (this.status[method!]) return answer(this.status[method!]!);
    if (method === "getUpdates") {
      const { offset, limit } = body;
      if (offset < 0) this.pending = this.pending.slice(offset);
      else if (offset > 0) this.pending = this.pending.filter(({ update_id }) => update_id >= offset);
      return answer(200, this.pending.slice(0, limit));
    }
    if (method === "getChat") return answer(200, body.chat_id === SECOND.id ? SECOND : this.chat);
    if (method === "sendMessage") {
      if (body.text.length > 4096) return answer(400);
      this.sent.push(body);
      return answer(200, {});
    }
    return answer(404);
  }) as unknown as typeof fetch;

  write(text: string | undefined, extra: Record<string, unknown> = {}) {
    const id = this.next++;
    this.pending.push({ update_id: id, message: { message_id: id, date: Math.floor(now / 1000), text, chat: OWNER, from: { id: OWNER.id, is_bot: false }, ...extra } });
  }
}

let dir: string;
let db: OneDb;
let telegram: FakeTelegram;
let channels: ChannelRuntime;
let asked: string[];
let seen: (string[] | undefined)[];
let reply: string;
let now: number;
/** Runs before a request of this kind is answered, and can answer it itself. */
let onCall: Record<string, () => unknown>;
const check = () => channels.run(new AbortController().signal);

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "solum-telegram-"));
  db = new OneDb({ workspaceDir: dir });
  telegram = new FakeTelegram();
  asked = [];
  seen = [];
  reply = "An answer";
  now = Date.now();
  onCall = {};
  channels = new ChannelRuntime(db, async ({ text, attachments }) => { asked.push(text); seen.push(attachments?.map(({ kind, name }) => name ? `${kind} ${name}` : kind)); return { reply }; }, { telegram: (to) => new Telegram(to, telegram.fetch, () => now) }, () => now);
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
    // Looking makes Telegram forget nothing.
    expect(telegram.pending).toHaveLength(5);
    // Nor does it change what the bot gets.
    expect(telegram.bodies.every((body) => !("offset" in body) && !("allowed_updates" in body))).toBe(true);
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

  it("uses what stands below a picture, and says what came along", async () => {
    await connect();
    telegram.write(undefined, { caption: " What does this letter want? ", photo: [{ file_id: "small" }, { file_id: "large" }] });
    await check();
    telegram.write(undefined, { caption: "And this?", document: { file_name: "offer.pdf", mime_type: "application/pdf" } });
    await check();
    // An album comes as one message for each picture, and the text is below the first.
    telegram.write(undefined, { media_group_id: "55", photo: [{}], caption: "Which one?" });
    for (let i = 0; i < 2; i++) telegram.write(undefined, { media_group_id: "55", photo: [{}] });
    await check();
    // The last of it can come with the next page.
    telegram.write(undefined, { media_group_id: "55", photo: [{}] });
    await check();
    expect(asked).toEqual(["What does this letter want?", "And this?", "Which one?"]);
    expect(seen).toEqual([["photo"], ["file offer.pdf"], ["photo", "photo", "photo"]]);
    expect(telegram.sent).toHaveLength(3);
  });

  it.each([
    ["photo", { photo: [{}] }], ["video", { video: { file_name: "a.mp4" } }], ["video", { video_note: {} }], ["voice", { voice: { mime_type: "audio/ogg" } }], ["audio song.mp3", { audio: { file_name: "song.mp3" } }],
    ["animation", { animation: {}, document: { file_name: "x.gif", mime_type: "video/mp4" } }], ["photo", { document: { file_name: "x.png", mime_type: "image/png" } }], ["sticker", { sticker: {} }], ["contact", { contact: { phone_number: "1" } }],
    ["poll", { poll: { question: "Private?" } }], ["location", { location: { latitude: 1 } }], ["location", { venue: { title: "Home" }, location: {} }],
  ])("gives one answer to a %s alone, without a text", async (kind, extra) => {
    await connect();
    telegram.write(undefined, extra);
    await check();
    expect([asked, seen, telegram.sent.length]).toEqual([[""], [[kind]], 1]);
  });

  it("gives one answer to a burst of things that came alone, and another one later, also after a restart", async () => {
    await connect();
    for (let i = 0; i < 5; i++) { now += 1000; telegram.write(undefined, { photo: [{}] }); }
    await check();
    now += 5 * 60_000;
    telegram.write(undefined, { sticker: {} });
    channels = new ChannelRuntime(db, async ({ text }) => { asked.push(text); return { reply }; }, { telegram: (to) => new Telegram(to, telegram.fetch, () => now) }, () => now);
    await check();
    expect(telegram.sent).toHaveLength(1);
    // A text between them is a question like any other, and they do not bring the pause nearer.
    telegram.write("Hello?");
    for (let i = 0; i < 20; i++) telegram.write(undefined, { photo: [{}] });
    await check();
    expect([asked, telegram.sent.length, channels.status("telegram").problem]).toEqual([["", "Hello?"], 2, undefined]);
    now += 11 * 60_000;
    telegram.write(undefined, { voice: {} });
    await check();
    expect(telegram.sent).toHaveLength(3);
  });

  it("answers no edit, no reaction and no note of Telegram", async () => {
    await connect();
    telegram.write(undefined, { new_chat_photo: [{}] });
    telegram.write(undefined, { pinned_message: { text: "x", photo: [{}] } });
    const id = telegram.next++;
    telegram.pending.push({ update_id: id, edited_message: { message_id: id, text: "Changed", chat: OWNER, from: { id: 7, is_bot: false } } } as never);
    telegram.pending.push({ update_id: telegram.next++, message_reaction: { chat: OWNER } } as never);
    await check();
    expect([asked, telegram.sent]).toEqual([[], []]);
    // It asks for none of them in the first place.
    expect(telegram.bodies.filter(({ allowed_updates }) => allowed_updates).every(({ allowed_updates }) => String(allowed_updates) === "message")).toBe(true);
  });

  it("sends an answer in Markdown as text that can be read", async () => {
    await connect();
    reply = "## Plan\n**Book** it at [the inn](https://example.com/a?b=1&c=2):\n- one\n\n| Day | Price |\n|---|---|\n| Fri | 40 |\n\n```\na && b\n```";
    telegram.write("Where shall we stay?");
    await check();
    expect(telegram.sent.map(({ text }) => text)).toEqual(["Plan\nBook it at the inn (https://example.com/a?b=1&c=2):\n• one\n\n• Fri – 40\n\na && b"]);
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

  it("does not make Telegram forget a message when it cannot find the code behind many others", async () => {
    for (let i = 0; i < 105; i++) telegram.write("For another program");
    telegram.write(CODE);
    await expect(channels.chats("telegram", login)).rejects.toThrow("Too many messages wait");
    await expect(channels.connect("telegram", login, "7", ["7"])).rejects.toThrow("Too many messages wait");
    expect([telegram.pending.length, channels.isConnected("telegram")]).toEqual([106, false]);
  });

  it("looks for a chat only while none is connected, and one Solum at a time", async () => {
    telegram.write(CODE);
    let go = () => {};
    onCall.getUpdates = () => new Promise<void>((resolve) => { go = resolve; });
    const first = channels.chats("telegram", login);
    await vi.waitFor(() => expect(telegram.calls).toHaveLength(1));
    await expect(channels.connect("telegram", login, "7", ["7"])).rejects.toThrow("still busy");
    onCall = {};
    go();
    expect(await first).toHaveLength(1);
    await channels.connect("telegram", login, "7", ["7"]);
    telegram.write("A question");
    const before = telegram.calls.length;
    await expect(channels.chats("telegram", login)).rejects.toThrow("connected already");
    await expect(channels.connect("telegram", login, "7", ["7"])).rejects.toThrow("connected already");
    expect(telegram.calls).toHaveLength(before);
    await check();
    expect(asked).toEqual(["A question"]);
  });

  it("answers what is written in the second in which the chat was connected", async () => {
    for (const ms of [0, 500, 999]) {
      now = Math.floor(now / 1000) * 1000 + 5000 + ms;
      await connect();
      telegram.write(`At ${ms}`);
      await check();
      await channels.disconnect("telegram");
    }
    expect(asked).toEqual(["At 0", "At 500", "At 999"]);
  });

  it("does not ask from an old place after a long time, when Solum stopped right after an answer", async () => {
    await connect();
    telegram.write("Before");
    await check();
    // It is closed before the next check. Telegram drops what is old and counts on from a lower number.
    now += 8 * 86_400_000;
    telegram.pending = [];
    telegram.next = 3;
    telegram.write("After the holidays");
    await check();
    expect(asked).toEqual(["Before", "After the holidays"]);
    // After a short stop, the same place still says that the answer is out.
    now += 60_000;
    await check();
    expect([asked.length, telegram.pending]).toEqual([2, []]);
  });

  it("answers nothing twice when Telegram shows it again without a place", async () => {
    await connect();
    telegram.write("Once");
    await check();
    now += 23 * 3_600_000;
    db.sqlite.exec("UPDATE channel_connections SET cursor = ''");
    await check();
    expect(asked).toEqual(["Once"]);
  });

  it.each([
    ["switched off", () => channels.setEnabled("telegram", false)],
    ["switched off and on again", async () => {
      await channels.setEnabled("telegram", false);
      // It reads nothing while the check before is still under way.
      await expect(channels.setEnabled("telegram", true)).rejects.toThrow("still busy");
    }],
    ["disconnected", () => channels.disconnect("telegram")],
    ["switched off by another Solum", () => { db.sqlite.exec("UPDATE channel_connections SET enabled = 0, consent = 'other'"); }],
  ])("sends no other part of an answer once it is %s", async (_, change) => {
    await connect();
    reply = "word ".repeat(3000);
    telegram.write("Tell me more");
    onCall.sendMessage = async () => { onCall = {}; await change(); };
    await check();
    await check();
    expect(telegram.sent).toHaveLength(1);
  });

  it("waits as long as Telegram asks, and then sends the same part of an answer again", async () => {
    await connect();
    reply = "word ".repeat(3000);
    telegram.write("Tell me more");
    let sends = 0;
    // Telegram takes about one message a second in a chat, so a long answer in several parts runs into this.
    onCall.sendMessage = () => { if (++sends === 1 || sends === 3) return new Response(JSON.stringify({ ok: false, error_code: 429, description: "Too Many Requests: retry after 0", parameters: { retry_after: 0.01 } }), { status: 429 }); };
    await check();
    expect(telegram.sent.map(({ text }) => text).join(" ")).toBe(reply.trim());
    expect([asked.length, channels.status("telegram").problem]).toEqual([1, undefined]);
    // A pause of minutes is too long to hold up the other messengers. The user reads why there is no answer.
    onCall.sendMessage = () => new Response(JSON.stringify({ ok: false, error_code: 429, parameters: { retry_after: 600 } }), { status: 429 });
    telegram.sent = [];
    telegram.write("And this?");
    await check();
    expect([telegram.sent, channels.status("telegram").problem]).toEqual([[], "An answer was not sent. Telegram asks Solum to wait for a while."]);
  });

  it("sends no other part of an answer to somebody else", async () => {
    await connect();
    reply = "word ".repeat(3000);
    telegram.write("Tell me more");
    onCall.sendMessage = () => { telegram.chat = { ...OWNER, id: 9 }; };
    await check();
    await check();
    expect(telegram.sent).toHaveLength(1);
    expect(channels.status("telegram").problem).toContain("Only the first part");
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

  it("stays off when it is switched off while it is being switched on", async () => {
    await connect();
    await channels.setEnabled("telegram", false);
    for (const off of [
      () => channels.setEnabled("telegram", false),
      () => new ChannelRuntime(db, async () => ({ reply }), { telegram: (to) => new Telegram(to, telegram.fetch) }).setEnabled("telegram", false),
    ]) {
      onCall.getUpdates = async () => { onCall = {}; await off(); };
      await expect(channels.setEnabled("telegram", true)).rejects.toThrow("not switched on");
      expect(channels.status("telegram").enabled).toBe(false);
    }
    await channels.setEnabled("telegram", true);
    expect(channels.status("telegram").enabled).toBe(true);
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
    expect(channels.status("telegram").problem).toContain("Only the first part of an answer was sent");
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

describe("a second account with the same bot", () => {
  const like = () => ({ url: "", password: "", code: CODE, like: channels.status("telegram").chats![0]!.id });
  const addSecond = async () => {
    telegram.write(CODE, fromSecond);
    await check();
    // The bot has handed the code over to the check, and forgets it.
    await check();
    expect(await channels.chats("telegram", like())).toEqual([{ id: "9", name: "Owner at work @owner2", people: ["9"] }]);
    await channels.connect("telegram", like(), "9", ["9"]);
  };
  const to = () => telegram.sent.map(({ chat_id, text }) => [chat_id, text]);

  it("is found by the code, although Solum is answering, and nobody without it", async () => {
    await connect();
    await expect(channels.chats("telegram", { ...like(), code: undefined })).rejects.toThrow("Send the code");
    telegram.write("Hello", fromSecond);
    await check();
    expect(await channels.chats("telegram", like())).toEqual([]);
    await expect(channels.connect("telegram", like(), "9", ["9"])).rejects.toThrow("have changed");
    // The card can name who wrote. That alone connects nobody.
    expect(channels.status("telegram").others).toMatchObject([{ chat: { id: "9", name: "Owner at work @owner2" } }]);
    await addSecond();
    expect(channels.status("telegram").others).toBeUndefined();
    expect([asked, telegram.sent]).toEqual([[], []]);
    // Another code of the same kind, and one that is old by now.
    telegram.write("solum-aaaaaaaaaaaaaaaa", { chat: { id: 5, type: "private" }, from: { id: 5, is_bot: false } });
    await check(); await check();
    expect(await channels.chats("telegram", like())).toEqual([]);
    now += 16 * 60_000;
    expect(await channels.chats("telegram", { ...like(), code: "solum-aaaaaaaaaaaaaaaa" })).toEqual([]);
  });

  it("gets its answers, and neither account loses a message to the other", async () => {
    await connect();
    telegram.write("Waits while the second is connected");
    await addSecond();
    telegram.write("From the first"); telegram.write("From the second", fromSecond);
    await check(); await check();
    expect(asked).toEqual(["Waits while the second is connected", "From the first", "From the second"]);
    expect(to()).toEqual([[7, "An answer"], [7, "An answer"], [9, "An answer"]]);
    // Read once for both.
    telegram.calls = [];
    await check();
    expect(telegram.calls).toEqual(["getUpdates"]);
    expect(telegram.pending).toEqual([]);
  });

  it("keeps what one of them waits for, when only the other could be answered", async () => {
    await connect();
    await addSecond();
    telegram.write("First"); telegram.write("Second", fromSecond);
    // Telegram does not say who is in the first chat.
    onCall.getChat = () => telegram.bodies.at(-1)!.chat_id === 7 ? new Response("{}", { status: 500 }) : undefined;
    await check(); await check();
    expect(asked).toEqual(["Second"]);
    expect(channels.status("telegram").chats!.map(({ problem }) => problem)).toEqual(["Telegram answered with error 500.", undefined]);
    expect(telegram.pending.map(({ message }) => message.text)).toEqual(["First", "Second"]);
    onCall = {};
    await check(); await check();
    expect([asked, telegram.pending]).toEqual([["Second", "First"], []]);
  });

  it("is not held up by a pause of the first, and switching one on takes nothing from the other", async () => {
    await connect();
    await addSecond();
    for (let i = 0; i < 13; i++) { telegram.write(String(i)); await check(); }
    expect(channels.status("telegram").chats!.map(({ problem }) => problem)).toEqual([expect.stringContaining("so it has paused"), undefined]);
    for (let i = 0; i < 3; i++) { for (let j = 0; j < 60; j++) telegram.write("Noise"); telegram.write(`Second ${i}`, fromSecond); await check(); }
    await check();
    expect(to().filter(([id]) => id === 9)).toHaveLength(3);
    const [first] = channels.status("telegram").chats!;
    await channels.setEnabled("telegram", false, first!.id);
    now += 2000;
    telegram.write("While off"); telegram.write("Not lost", fromSecond);
    now += 2000;
    await channels.setEnabled("telegram", true, first!.id);
    now += 2000;
    telegram.write("While on");
    await check();
    expect(asked.slice(-2)).toEqual(["While on", "Not lost"]);
    expect(asked).not.toContain("While off");
  });

  it("is found by the code also while the only chat is paused, and later nobody has it to say again", async () => {
    await connect();
    for (let i = 0; i < 13; i++) { telegram.write(String(i)); await check(); }
    telegram.write(CODE, fromSecond);
    await check(); await check();
    expect(telegram.pending).toEqual([]);
    expect(await channels.chats("telegram", like())).toHaveLength(1);
  });

  it("loses nothing while Solum waits for the end of a turn, and looks again before it sends", async () => {
    await connect();
    await addSecond();
    const plan: [number, () => void][] = [], began = now, pass = async (ms: number) => {
      now += ms;
      for (const item of plan.splice(0)) if (item[0] <= now - began) item[1](); else plan.push(item);
    };
    channels = new ChannelRuntime(db, async ({ text, attachments }) => { asked.push(text); seen.push(attachments?.map(({ kind }) => kind)); await pass(5000); return { reply: `To ${text}` }; }, { telegram: (to) => new Telegram(to, telegram.fetch, () => now) }, () => now, pass);
    const first = (text: string | undefined, extra = {}) => () => telegram.write(text, extra), second = (text: string | undefined, extra = {}) => () => telegram.write(text, { ...fromSecond, ...extra });
    plan.push([1000, first("What is this?")], [2000, second("Hi")], [3000, first(undefined, { photo: [{}] })], [4000, second(undefined, { voice: {} })], [9000, first("no, wait")], [14_000, second("Are you there?")], [40_000, first("Thanks")], [41_000, second("Bye")]);
    for (let i = 0; i < 16; i++) { await pass(5000); await channels.run(new AbortController().signal, { byItself: true }); }
    // Whatever was sent last to each of them has seen all of its lines, and none of the other's.
    const all = (id: number) => to().filter(([chat]) => chat === id).map(([, text]) => text).join("\n");
    for (const line of ["What is this?", "no, wait", "Thanks"]) expect([all(7).split(line).length, all(9).includes(line)]).toEqual([2, false]);
    for (const line of ["Hi", "Are you there?", "Bye"]) expect([all(9).split(line).length, all(7).includes(line)]).toEqual([2, false]);
    expect([seen.some((kinds) => String(kinds) === "photo"), seen.some((kinds) => String(kinds) === "voice"), telegram.pending]).toEqual([true, true, []]);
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
  // One sign on the screen can be many here: a family, a flag and a letter of Korean in its parts.
  for (const sign of ["👨‍👩‍👧‍👦", "🇰🇷", "한".normalize("NFD"), "👍🏽"]) {
    const signs = messageParts(`a${sign.repeat(2000)}`);
    expect(signs.join("")).toBe(`a${sign.repeat(2000)}`);
    for (const part of signs) { expect(part.length).toBeLessThanOrEqual(4096); expect(part.replace(/^a/, "").replaceAll(sign, "")).toBe(""); }
  }
  // Japanese and Chinese have no spaces, so a part ends with a sentence there.
  const long = messageParts("会議は木曜日に移りました。".repeat(400));
  expect(long.every((part) => part.endsWith("。") && part.length > 2048 || part === long.at(-1))).toBe(true);
});
