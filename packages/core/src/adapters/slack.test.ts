import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OneDb } from "../db/oneDb.js";
import { SentLog } from "../models/sentLog.js";
import { updateSettings } from "../settings/settings.js";
import { ChannelRuntime, startChannels } from "./channelRuntime.js";
import { plainText, Slack, slackParts, slackText } from "./slack.js";
import { APP_TOKEN, BOT_TOKEN, CHAT, DM, FakeSlack, OWNER, TEAM, TOKENS } from "./slack.testServer.js";

const CODE = "solum-0123456789abcdef";
const login = { url: "", password: TOKENS, code: CODE };

let dir: string;
let db: OneDb;
let slack: FakeSlack;
let channels: ChannelRuntime;
let asked: string[];
let seen: (string[] | undefined)[];
let reply: string;
/** Added to the real time. */
let ahead: number;
let onAnswer: () => unknown;
const runtimes: ChannelRuntime[] = [];

function runtime(database = db) {
  const made = new ChannelRuntime(database, async ({ text, attachments }) => { asked.push(text); seen.push(attachments?.map(({ kind, name }) => name ? `${kind} ${name}` : kind)); await onAnswer(); return { reply }; }, { slack: (to) => new Slack(to, slack.place, () => Date.now() + ahead) }, () => Date.now() + ahead);
  runtimes.push(made);
  return made;
}
const check = (on = channels) => on.run(new AbortController().signal);
const problem = () => channels.status("slack").problem;
/** Until the connection has brought all that was written so far. */
const arrived = () => vi.waitFor(() => expect(slack.line.acks.length).toBeGreaterThan(0));
const state = () => db.sqlite.prepare("SELECT state FROM channel_messages WHERE channel = 'slack' ORDER BY rowid").all().map((row) => row.state);

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "solum-slack-"));
  db = new OneDb({ workspaceDir: dir });
  slack = new FakeSlack();
  asked = [];
  seen = [];
  reply = "An answer";
  ahead = 0;
  onAnswer = () => {};
  channels = runtime();
  await slack.listen();
});

afterEach(async () => {
  for (const each of runtimes.splice(0)) each.close();
  await slack.close();
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

async function connect() {
  slack.write(CODE);
  await channels.connect("slack", login, CHAT, [OWNER]);
  await check();
}

describe("Slack", () => {
  it("finds only the direct messages that brought the code, and gives nothing away", async () => {
    slack.write("Hello, it is me", { channel: "D0OTHER", user: "U0OTHER" });
    expect(await channels.chats("slack", login)).toEqual([]);
    slack.write(`Is it ${CODE}?`, { channel: "D0OTHER", user: "U0OTHER" });
    // Written there by an app, not by the person.
    slack.write(CODE, { channel: "D0OTHER", user: "U0OTHER", bot_id: "B1" });
    slack.write(CODE);
    // The other way round is the same two tokens.
    for (const password of [TOKENS, `${APP_TOKEN} ${BOT_TOKEN}`]) {
      expect(await channels.chats("slack", { ...login, password })).toEqual([{ id: CHAT, name: "Made up @solum", people: [OWNER] }]);
    }
    for (const code of [undefined, "", "Hello"]) await expect(channels.chats("slack", { ...login, code })).rejects.toThrow("Send the code");
    await expect(channels.connect("slack", login, `${TEAM}/D0OTHER`, ["U0OTHER"])).rejects.toThrow("have changed");
    // A chat with somebody of another company.
    slack.chats[0]!.is_ext_shared = true;
    expect(await channels.chats("slack", login)).toEqual([]);
    expect([channels.isConnected("slack"), slack.lines.length]).toEqual([false, 0]);
    for (const { params } of slack.calls) expect(JSON.stringify(params)).not.toMatch(/xox|xapp/);
  });

  it("answers two people over one connection, each in their own chat, and asks about a third one", async () => {
    await connect();
    const other = { channel: "D0OTHER", user: "U0OTHER" }, chat = `${TEAM}/D0OTHER`, like = () => ({ url: "", password: "", code: CODE, like: channels.status("slack").chats![0]!.id });
    slack.write("Hello", other);
    await arrived();
    await check();
    expect(channels.status("slack").others).toMatchObject([{ chat: { id: chat, name: "U0OTHER", people: ["U0OTHER"] } }]);
    expect(await channels.chats("slack", like())).toEqual([]);
    slack.write(CODE, other);
    expect(await channels.chats("slack", like())).toEqual([{ id: chat, name: "Made up @solum", people: ["U0OTHER"] }]);
    await channels.connect("slack", like(), chat, ["U0OTHER"]);
    expect(channels.status("slack").others).toBeUndefined();
    await check();
    const { line } = slack, before = line.acks.length;
    slack.write("One"); slack.write("Two", other); slack.write("Three", { channel: "D0THIRD", user: "U0THIRD" });
    await vi.waitFor(() => expect(line.acks).toHaveLength(before + 3));
    slack.calls = [];
    await check();
    expect(slack.sent.map(({ channel }) => channel)).toEqual([DM, "D0OTHER"]);
    expect(asked).toEqual(["One", "Two"]);
    // From the one connection, without reading a chat.
    expect([slack.line, slack.times("conversations.history")]).toEqual([line, 0]);
    expect(channels.status("slack").others).toMatchObject([{ chat: { id: `${TEAM}/D0THIRD` } }]);
    // Only the other one is off. What was written before that and after is told apart in each chat.
    await channels.setEnabled("slack", false, channels.status("slack").chats![1]!.id);
    slack.write("Off", other); slack.write("On");
    await check(); await check();
    expect(asked).toEqual(["One", "Two", "On"]);
    await channels.setEnabled("slack", true, channels.status("slack").chats![1]!.id);
    slack.write("Back", other);
    await check();
    expect(asked).toEqual(["One", "Two", "On", "Back"]);
    expect(problem()).toBeUndefined();
  });

  it("checks both tokens, and never shows them", async () => {
    for (const [password, text] of [["", "bot token"], [APP_TOKEN, "bot token"], [BOT_TOKEN, "app-level token"], ["xoxp-1234567890123 xapp-1", "bot token"], [`${BOT_TOKEN}\u0000 ${APP_TOKEN}`, "bot token"]] as const) {
      await expect(channels.chats("slack", { ...login, password })).rejects.toThrow(`This is not the ${text}`);
    }
    expect(slack.calls).toEqual([]);
    await expect(channels.chats("slack", { ...login, password: `${BOT_TOKEN}x ${APP_TOKEN}` })).rejects.toThrow("refused the bot token");
    await expect(channels.chats("slack", { ...login, password: `${BOT_TOKEN} ${APP_TOKEN}x` })).rejects.toThrow("refused the app-level token");
    // A server that repeats what it got.
    for (const answer of [{ body: { ok: false, error: BOT_TOKEN } }, { status: 500, body: BOT_TOKEN }, { status: 302, headers: { Location: "https://example.com/" }, body: "" }, { body: `not JSON ${BOT_TOKEN}` }]) {
      slack.answers["auth.test"] = () => answer;
      const error = await channels.chats("slack", login).catch((failure: Error) => failure) as Error;
      expect(error.message).toMatch(/^Slack /);
      expect(error.message + String(error.cause)).not.toContain("made-up");
    }
    slack.answers = { "conversations.list": () => ({ body: { ok: false, error: "missing_scope", needed: "im:read" } }) };
    await expect(channels.chats("slack", login)).rejects.toThrow("lacks a permission");
  });

  it.each(["wss://slack.com.example.com/x", "wss://example.com/?slack.com", "ws://wss.slack.com/x", "wss://wss.slack.com:444/x", "wss://a:b@wss.slack.com/x", "https://wss.slack.com/", "nothing"])("does not go to %s", async (url) => {
    const real = new Slack(login);
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ ok: true, url, team_id: TEAM })));
    try {
      await expect(real.chats()).rejects.toThrow("not Slack’s own");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("answers what the owner writes, once, and leaves out everything else", async () => {
    slack.write("Before");
    await connect();
    const row = slack.write("What is <next> & <https://example.com|this>?".replace("<next>", "&lt;next&gt;").replace(" & ", " &amp; "));
    slack.write("By a bot", { bot_id: "B1" });
    slack.write("By another person", { user: "U0OTHER" });
    slack.write("Elsewhere", { channel: "D0OTHER" });
    for (const subtype of ["message_changed", "message_deleted", "channel_join", "reaction_added", "me_message", "bot_message"]) slack.write(subtype, { subtype });
    slack.line.send(slack.envelope(slack.row("Of another workspace"), { id: "other", team_id: "T0OTHER" }));
    slack.line.send(slack.envelope(slack.row("Of a shared chat"), { id: "shared", is_ext_shared_channel: true }));
    // Not something to handle, and still acknowledged.
    slack.line.send({ type: "slash_commands", envelope_id: "command", payload: { text: "x" } });
    for (const odd of ["{", "null", "[]", '{"type":"events_api"}', '{"type":"events_api","envelope_id":"odd","payload":{"event":null}}']) slack.line.send(odd);
    // Again, as when the first acknowledgement was lost.
    slack.deliver(row, { id: "again" });
    await vi.waitFor(() => expect(slack.line.acks).toEqual(expect.arrayContaining(["other", "shared", "command", "odd", "again"])));
    expect(slack.line.acks).toHaveLength(15);
    await check();
    slack.deliver(row, { id: "later" });
    await vi.waitFor(() => expect(slack.line.acks).toContain("later"));
    await check();
    expect(asked).toEqual(["What is <next> & this (https://example.com)?"]);
    expect(slack.sent).toEqual([{ channel: DM, text: "An answer", mrkdwn: "false", parse: "none", link_names: "false", unfurl_links: "false", unfurl_media: "false" }]);
    expect(problem()).toBeUndefined();
    expect(slack.lines).toHaveLength(1);
    expect(db.listAudit().find(({ action }) => action === "send_message")).toMatchObject({ allowed: true, provenance: "approved_plan", actor: "channel:slack", target: CHAT });
    // Neither text is kept.
    expect(JSON.stringify(db.sqlite.prepare("SELECT * FROM channel_messages").all())).not.toMatch(/next|answer"/);
  });

  it("answers a text that came with files, and gives one answer to files alone, live and read later", async () => {
    await connect();
    const files = [{ name: "q3 &amp; q4.pdf", mimetype: "application/pdf" }, { name: "x.png", mimetype: "image/png" }, { subtype: "slack_audio", mimetype: "audio/webm" }, { mode: "tombstone" }];
    slack.write("What is in this?", { subtype: "file_share", files });
    await arrived();
    await check();
    expect([asked, seen]).toEqual([["What is in this?"], [["file q3 & q4.pdf", "photo", "voice"]]]);
    // Read from the chat after a restart, once without a word about what it is.
    channels.close();
    await vi.waitFor(() => expect(slack.line.open).toBe(false));
    slack.write("", { subtype: "file_share" });
    slack.write("", { files: [{ mimetype: "video/mp4" }] });
    channels = runtime();
    await check();
    expect([asked.slice(1), seen.slice(1), slack.sent.length]).toEqual([[""], [["file", "video"]], 2]);
  });

  it("reads a message that somebody else wrote and the person has sent on, live and later, and no preview of an address", async () => {
    await connect();
    // As Slack sends them: the text of the message itself is empty when nothing was written beside it.
    const shared = { is_share: true, is_msg_unfurl: true, author_name: "Mina Seo", text: "Can we move the review to *Thursday*?\nRoom 5 &amp; 6", fallback: "[August 29th] Mina Seo: Can we", files: [{ name: "plan.pdf", mimetype: "application/pdf" }] };
    slack.write("", { attachments: [shared] });
    await arrived();
    await check();
    expect(asked).toEqual(["> Mina Seo:\n> Can we move the review to *Thursday*?\n> Room 5 & 6"]);
    expect(seen).toEqual([["file plan.pdf"]]);
    expect(slack.sent).toHaveLength(1);
    channels.close();
    await vi.waitFor(() => expect(slack.line.open).toBe(false));
    slack.write("What do I say to that?", { attachments: [{ ...shared, files: undefined }, { is_msg_unfurl: true, from_url: "https://example.com", text: "A preview" }] });
    channels = runtime();
    await check();
    expect(asked[1]).toBe("What do I say to that?\n\n> Mina Seo:\n> Can we move the review to *Thursday*?\n> Room 5 & 6");
  });

  it("acknowledges while a model is still answering", async () => {
    await connect();
    let go = () => {};
    onAnswer = () => new Promise<void>((resolve) => { go = resolve; });
    slack.write("First");
    await arrived();
    const running = check();
    await vi.waitFor(() => expect(asked).toEqual(["First"]));
    slack.write("Second");
    await vi.waitFor(() => expect(slack.line.acks).toHaveLength(2));
    onAnswer = () => {};
    go();
    await running;
    await check();
    // It was written before the answer was sent, so there is one to both.
    expect(asked).toEqual(["First", "First\nSecond"]);
    expect(slack.sent).toHaveLength(1);
  });

  it("answers a thread in the thread", async () => {
    await connect();
    const parent = slack.write("On top");
    slack.write("In the thread", { thread_ts: parent.ts });
    await vi.waitFor(() => expect(slack.line.acks).toHaveLength(2));
    await check();
    expect(slack.sent.map(({ thread_ts }) => thread_ts)).toEqual([undefined, parent.ts]);
  });

  it("sends text that can mention nobody and link nowhere", async () => {
    await connect();
    reply = "<!channel> <@U1> & <https://example.com|here>";
    slack.write("Say it");
    await arrived();
    await check();
    expect(slack.sent[0]!.text).toBe("&lt;!channel&gt; &lt;@U1&gt; &amp; &lt;https://example.com|here&gt;");
  });

  it("reads what was written while it was closed, also in threads, and answers nothing twice after a restart", async () => {
    await connect();
    const parent = slack.write("Before the stop");
    await arrived();
    await check();
    channels.close();
    await vi.waitFor(() => expect(slack.line.open).toBe(false));
    for (let i = 0; i < 105; i++) slack.write("Noise", { user: "U0OTHER" });
    slack.write("While closed");
    slack.write("While closed, in the thread", { thread_ts: slack.rows.at(-2)!.ts });
    // This parent is further away than one page.
    slack.write("In an old thread", { thread_ts: parent.ts });
    const restarted = runtime();
    // Slack hands an old one over again too.
    await check(restarted);
    slack.deliver(parent, { id: "again" });
    await vi.waitFor(() => expect(slack.line.acks).toContain("again"));
    await check(restarted);
    expect(asked).toEqual(["Before the stop", "While closed", "While closed, in the thread", "In an old thread"]);
    expect(slack.sent.at(-1)!.thread_ts).toBe(parent.ts);
  });

  /** Writes while no Solum listens. */
  const whileClosed = async (write: () => void) => {
    channels.close();
    await vi.waitFor(() => expect(slack.line.open).toBe(false));
    write();
    channels = runtime();
  };
  const cursor = () => String(db.sqlite.prepare("SELECT cursor FROM channel_connections").get()!.cursor).split("/")[1]!;

  it("finds one message behind more noise than it holds or reads at once, and moves its place only then", async () => {
    await connect();
    const before = cursor();
    await whileClosed(() => {
      slack.write("Behind it all");
      for (let i = 0; i < 2300; i++) slack.write("Noise", { user: "U0OTHER" });
    });
    await check();
    // 20 pages are not all of it yet.
    expect([asked, cursor()]).toEqual([[], before]);
    await check();
    expect([asked, cursor()]).toEqual([["Behind it all"], before]);
    // Written meanwhile, and stopped in the middle.
    await whileClosed(() => { slack.write("Later"); });
    for (let i = 0; i < 7; i++) await check();
    expect(asked).toEqual(["Behind it all", "Later"]);
    expect(cursor()).toBe(slack.rows.filter(({ user }) => user !== "U0BOT").at(-1)!.ts);
    expect(slack.sent).toHaveLength(2);
  });

  it("reads the replies of a thread to their end before its place moves, also when Slack fails in between", async () => {
    await connect();
    const before = cursor();
    await whileClosed(() => {
      const parent = slack.write("On top");
      for (let i = 0; i < 5; i++) slack.write(`Reply ${i}`, { thread_ts: parent.ts });
    });
    slack.page = 2;
    slack.answers["conversations.replies"] = ({ cursor: at }) => at === "4" ? { status: 503, body: "" } : undefined;
    await check();
    expect([asked, cursor()]).toEqual([[], before]);
    expect(problem()).toContain("error 503");
    // More, but Slack does not say where.
    slack.answers["conversations.replies"] = () => ({ body: { ok: true, messages: [], has_more: true } });
    await check();
    expect([asked, cursor(), problem()]).toEqual([[], before, "Slack answered in a way that Solum does not understand."]);
    slack.answers = {};
    await check();
    expect(asked).toEqual(["On top", [0, 1, 2, 3, 4].map((i) => `Reply ${i}`).join("\n")]);
    expect(problem()).toBeUndefined();
  });

  it("begins again when the place where it was has run out", async () => {
    await connect();
    await whileClosed(() => {
      const parent = slack.write("On top");
      for (let i = 0; i < 5; i++) slack.write(`Reply ${i}`, { thread_ts: parent.ts });
    });
    slack.page = 4;
    slack.answers["conversations.replies"] = ({ cursor: at }) => at ? { body: { ok: false, error: "invalid_cursor" } } : undefined;
    await check();
    expect(problem()).toContain("invalid_cursor");
    slack.answers = {};
    await check();
    expect(asked.join("\n").split("\n")).toHaveLength(6);
    expect(problem()).toBeUndefined();
  });

  it("keeps what was written between two pages for the next time, and goes past a thread that was deleted", async () => {
    await connect();
    let late: string | undefined;
    await whileClosed(() => { slack.write("In time", { thread_ts: slack.write("On top").ts }); });
    slack.delivers = false;
    slack.answers["conversations.replies"] = ({ ts }) => {
      // The chat was read already. Without care, the reply after it would move the place past it.
      if (!late) { late = slack.write("Between").ts; slack.write("In the thread after it", { thread_ts: ts! }); }
      return undefined;
    };
    await check();
    expect(cursor() < late!).toBe(true);
    slack.answers["conversations.replies"] = () => ({ body: { ok: false, error: "thread_not_found" } });
    ahead += 61_000;
    await check();
    expect(asked.join("\n").split("\n").sort()).toEqual(["Between", "In the thread after it", "In time", "On top"]);
    expect(slack.sent).toHaveLength(asked.length);
    expect(problem()).toBeUndefined();
  });

  it("takes from the connection only events of the app that it is for, and finds the others in the chat", async () => {
    await connect();
    slack.delivers = false;
    const row = slack.write("Hello");
    slack.line.send(slack.envelope(row, { id: "other app", api_app_id: "A0OTHER" }));
    slack.line.send(slack.envelope(slack.row("Never in the chat"), { id: "no app", api_app_id: undefined }));
    await vi.waitFor(() => expect(slack.line.acks).toEqual(["other app", "no app"]));
    await check();
    expect(asked).toEqual([]);
    ahead += 61_000;
    await check();
    expect(asked).toEqual(["Hello"]);
  });

  it("reads and sends nothing with a token of another workspace", async () => {
    await connect();
    channels.close();
    channels = runtime();
    slack.answers["auth.test"] = () => ({ body: { ok: true, team_id: "T0OTHER" } });
    slack.calls = [];
    slack.write("Hello");
    await check();
    await check();
    expect(slack.calls.map(({ method }) => method)).toEqual(["auth.test"]);
    expect(problem()).toContain("in another workspace");
    await expect(new Slack(login, slack.place).send(CHAT, "x")).rejects.toThrow("in another workspace");
    expect(slack.sent).toEqual([]);
  });

  it("asks again for an acknowledged message when Solum stops before the answer, and never sends one twice", async () => {
    await connect();
    const stop = new AbortController();
    onAnswer = () => { stop.abort(); };
    slack.write("Hello");
    await arrived();
    await channels.run(stop.signal);
    expect(slack.sent).toEqual([]);
    onAnswer = () => {};
    channels.close();
    channels = runtime();
    await check();
    expect(slack.sent).toHaveLength(1);
    // Stopped in the middle of sending.
    db.sqlite.exec("UPDATE channel_messages SET state = 'sending'; UPDATE channel_connections SET cursor = since || '/0000000000.000000/'");
    db.sqlite.prepare("UPDATE channel_connections SET cursor = ?").run(`${slack.rows[0]!.ts}/${slack.rows[0]!.ts}/`);
    channels.close();
    channels = runtime();
    await check();
    expect([slack.sent.length, state()]).toEqual([1, ["unsure"]]);
  });

  it.each(["warning", "refresh_requested"])("opens the next connection when Slack says %s, and loses nothing", async (reason) => {
    await connect();
    const [first] = slack.lines;
    first!.send({ type: "disconnect", reason, debug_info: { host: "made-up" } });
    first!.send(slack.envelope(slack.write("On the old one"), { id: "old" }));
    await vi.waitFor(() => expect(first!.acks).toContain("old"));
    // Too soon after the first one, so it waits a little.
    await vi.waitFor(async () => { ahead += 5000; await check(); expect(slack.lines).toHaveLength(2); });
    slack.write("On the new one");
    await arrived();
    await check();
    expect(asked).toEqual(["On the old one", "On the new one"]);
    expect(problem()).toBeUndefined();
  });

  it("opens the next connection at once after a long one", async () => {
    await connect();
    ahead += 3 * 3_600_000;
    slack.line.send({ type: "disconnect", reason: "refresh_requested" });
    await vi.waitFor(() => expect(slack.lines).toHaveLength(2));
  });

  it("waits longer each time while Slack cannot be reached", async () => {
    await connect();
    slack.answers["apps.connections.open"] = () => ({ status: 503, body: "" });
    slack.line.cut();
    await vi.waitFor(async () => { await check(); expect(slack.times("apps.connections.open")).toBeGreaterThan(2); ahead += 1000; });
    const before = slack.times("apps.connections.open");
    for (let i = 0; i < 600; i++) { ahead += 5000; await check(); }
    // 50 minutes, with 2.5 to 5 minutes between two tries in the end.
    expect(slack.times("apps.connections.open") - before).toBeLessThan(28);
    expect(slack.times("apps.connections.open") - before).toBeGreaterThan(9);
    expect(problem()).toContain("error 503");
    slack.answers = {};
    slack.write("Are you there?");
    ahead += 300_000;
    await check();
    expect(asked).toEqual(["Are you there?"]);
    expect(problem()).toBeUndefined();
  });

  it("connects again when the clock was a year ahead while Slack could not be reached", async () => {
    await connect();
    ahead = 365 * 86_400_000;
    slack.answers["apps.connections.open"] = () => ({ status: 503, body: "" });
    slack.line.cut();
    await vi.waitFor(async () => { await check(); expect(slack.times("apps.connections.open")).toBeGreaterThan(2); ahead += 1000; });
    ahead = 0;
    slack.answers = {};
    slack.write("Are you there?");
    await check();
    expect(asked).toEqual(["Are you there?"]);
    expect(problem()).toBeUndefined();
  });

  it("notices a connection that is dead, or that belongs to another app, and answers all the same", async () => {
    await connect();
    slack.delivers = false;
    slack.write("Can you hear me?");
    await check();
    expect(asked).toEqual([]);
    ahead += 61_000;
    await check();
    expect(asked).toEqual(["Can you hear me?"]);
    expect(slack.lines).toHaveLength(2);
  });

  it("gives up on a server that never says hello", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      slack.write(CODE);
      await channels.connect("slack", login, CHAT, [OWNER]);
      slack.hello = false;
      const running = check();
      while (!slack.lines.length) await new Promise(setImmediate);
      await vi.advanceTimersByTimeAsync(10_000);
      await running;
      expect(problem()).toBe("Slack cannot be reached.");
    } finally {
      vi.useRealTimers();
    }
  });

  it("stops asking once a token is revoked, until the user connects again", async () => {
    await connect();
    slack.answers["conversations.info"] = () => ({ body: { ok: false, error: "token_revoked" } });
    slack.write("Hello");
    await arrived();
    await check();
    await vi.waitFor(() => expect(slack.line.open).toBe(false));
    const before = slack.calls.length;
    for (let i = 0; i < 5; i++) { ahead += 600_000; await check(); }
    expect(slack.calls).toHaveLength(before);
    expect(problem()).toContain("refused the bot token, so Solum has stopped");
    expect([asked, slack.sent]).toEqual([[], []]);
  });

  it("stops when Socket Mode is switched off there", async () => {
    await connect();
    slack.line.send({ type: "disconnect", reason: "link_disabled" });
    await vi.waitFor(() => expect(slack.line.open).toBe(false));
    const before = slack.calls.length;
    ahead += 600_000;
    await check();
    expect([slack.calls.length, problem()]).toEqual([before, expect.stringContaining("Socket Mode is switched off")]);
  });

  it("waits as long as Slack asks before it sends again, and asks the model once", async () => {
    await connect();
    let refusals = 0;
    slack.answers["chat.postMessage"] = () => refusals++ ? undefined : { status: 429, headers: { "Retry-After": "1" }, body: { ok: false, error: "ratelimited" } };
    slack.write("Hello");
    await arrived();
    const began = Date.now();
    await check();
    expect(Date.now() - began).toBeGreaterThanOrEqual(990);
    expect([asked.length, slack.sent.length, state()]).toEqual([1, 2, ["answered"]]);
    expect(problem()).toBeUndefined();
  });

  it.each([
    ["switched off", async () => { await channels.setEnabled("slack", false); }, undefined],
    ["shared with somebody else", () => { slack.chats[0]!.user = "U0OTHER"; }, "people in this chat have changed"],
  ])("sends nothing after a pause when the chat was %s meanwhile", async (_, change, text) => {
    await connect();
    slack.answers["chat.postMessage"] = async () => { slack.answers = {}; await change(); return { status: 429, headers: { "Retry-After": "1" }, body: "" }; };
    slack.write("Hello");
    await arrived();
    await check();
    expect(slack.sent).toHaveLength(1);
    // Off aborts the pending HTTP response before the 429 is observable; we cannot
    // claim a definite refusal even though this synthetic server eventually refuses it.
    expect(state()).toEqual([text ? "failed" : "unsure"]);
    if (text) expect(problem()).toContain(text);
    expect(new SentLog(db).list().entries.map(({ status }) => status)).toEqual([text ? "unsent" : "error"]);
  });

  it("does not send again after a long pause, and calls the method no more before its end", async () => {
    await connect();
    slack.answers["chat.postMessage"] = () => ({ status: 429, headers: { "Retry-After": "900" }, body: "" });
    slack.write("One");
    await arrived();
    await check();
    expect(problem()).toBe("An answer was not sent. Slack asks Solum to wait for 900 seconds.");
    slack.write("Two");
    await vi.waitFor(() => expect(slack.line.acks).toHaveLength(2));
    await check();
    expect(slack.sent).toHaveLength(1);
  });

  it.each([
    [{ body: { ok: false, error: "internal_error" } }, "cannot tell whether", "unsure", "error"],
    [{ status: 503, body: "" }, "cannot tell whether", "unsure", "error"],
    [{ body: "cut of" }, "cannot tell whether", "unsure", "error"],
    [{ body: { ok: false, error: "is_archived" } }, "was not sent. Slack answered with the error is_archived.", "failed", "unsent"],
  ])("says honestly what became of an answer after %j", async (answer, text, expected, listed) => {
    await connect();
    slack.answers["chat.postMessage"] = () => answer;
    slack.write("Hello");
    await arrived();
    await check();
    await check();
    expect([slack.sent.length, state()]).toEqual([1, [expected]]);
    expect(problem()).toContain(text);
    expect(new SentLog(db).list().entries.map(({ status }) => status)).toEqual([listed]);
  });

  it("writes an answer into the list of what left this computer, with its text only when the user wants that", async () => {
    await connect();
    reply = "word ".repeat(1500);
    slack.write("One");
    await arrived();
    await check();
    const [entry] = new SentLog(db).list().entries;
    expect(entry).toMatchObject({ usedFor: "channel", name: "Slack", place: { at: "host", name: "Slack" }, parts: [{ kind: "answer", count: 2 }], status: "ok", hasText: false });
    updateSettings(db, { privacy: { keepSentText: true } });
    slack.write("Two");
    await vi.waitFor(() => expect(slack.line.acks.length).toBeGreaterThan(3));
    await check();
    const log = new SentLog(db);
    expect(log.text(log.list().entries[0]!.id)).toEqual({ answer: reply });
  });

  it("sends an answer in Markdown as text that can be read", async () => {
    await connect();
    reply = "## Plan\n**Book** it at [the inn](https://example.com/a?b=1&c=2):\n- one\n\n| Day | Price |\n|---|---|\n| Fri | 40 |\n\n```\na && b\n```";
    slack.write("Where shall we stay?");
    await arrived();
    await check();
    expect(slack.sent.map(({ text }) => text)).toEqual([slackText("Plan\nBook it at the inn (https://example.com/a?b=1&c=2):\n• one\n\n• Fri – 40\n\na && b")]);
  });

  it("ends the connection when it is switched off, and leaves out what was written until it is on again", async () => {
    await connect();
    const [line] = slack.lines;
    await channels.setEnabled("slack", false);
    await vi.waitFor(() => expect(line!.open).toBe(false));
    const row = slack.write("While off");
    await check();
    expect(slack.lines).toHaveLength(1);
    await channels.setEnabled("slack", true);
    await check();
    // Slack tries an old one again.
    slack.deliver(row);
    slack.write("While on");
    await vi.waitFor(() => expect(slack.line.acks).toHaveLength(2));
    await check();
    expect(asked).toEqual(["While on"]);
    await channels.disconnect("slack");
    await vi.waitFor(() => expect(slack.line.open).toBe(false));
    expect(readdirSync(join(dir, "credentials"))).toEqual([]);
  });

  it("ends its connection when another Solum switches the chat off, and when Solum stops", async () => {
    slack.write(CODE);
    await channels.connect("slack", login, CHAT, [OWNER]);
    const stop = startChannels(channels, { intervalMs: 20 });
    await vi.waitFor(() => expect(slack.lines).toHaveLength(1));
    await vi.waitFor(() => runtime().setEnabled("slack", false));
    await vi.waitFor(() => expect(slack.line.open).toBe(false));
    await vi.waitFor(() => runtime().setEnabled("slack", true));
    await vi.waitFor(() => expect(slack.lines).toHaveLength(2));
    await stop();
    await vi.waitFor(() => expect(slack.line.open).toBe(false));
  });

  it("keeps both tokens in one place, and in nothing else", async () => {
    await connect();
    const [name] = readdirSync(join(dir, "credentials"));
    expect(readFileSync(join(dir, "credentials", name!), "utf8")).toBe(TOKENS);
    for (const { name: table } of db.sqlite.prepare("SELECT name FROM sqlite_schema WHERE type = 'table'").all()) {
      expect(JSON.stringify(db.sqlite.prepare(`SELECT * FROM "${table}"`).all())).not.toContain("made-up");
    }
  });

  it("stops when the chat is no longer between the owner and the app", async () => {
    await connect();
    slack.chats[0]!.is_ext_shared = true;
    slack.write("Hello");
    await arrived();
    await check();
    expect([asked, slack.sent]).toEqual([[], []]);
    expect(problem()).toContain("people in this chat have changed");
  });
});

it("reads what the user typed out of Slack's own notation", () => {
  expect(plainText("a &lt;b&gt; &amp;lt; <https://example.com> <https://example.com|example.com> <mailto:a@example.com|a@example.com>")).toBe("a <b> &lt; https://example.com https://example.com a@example.com");
  expect(plainText("<@U1> <#C1|general> <!here> <!subteam^S1|@team> 1 < 2")).toBe("@U1 general !here @team 1 < 2");
  expect(slackText("<!here> & <a>")).toBe("&lt;!here&gt; &amp; &lt;a&gt;");
});

it("cuts messages so that they still fit once they are escaped", () => {
  const text = `${"<&>".repeat(3000)} ${"😀".repeat(3000)}`, parts = slackParts(text);
  for (const part of parts) { expect(slackText(part).length).toBeLessThanOrEqual(4000); expect(Buffer.from(part).toString()).toBe(part); }
  expect(parts.join("")).toBe(text.replace(" ", ""));
});

describe("independent bounded catch-up", () => {
  it("drains 501 missed rows oldest first without advancing the watermark past overflow", async () => {
    slack.write(CODE);
    const adapter = new Slack(login, slack.place, () => Date.now() + ahead);
    try {
      const start = await adapter.start(CHAT);
      slack.delivers = false;
      const oldest = slack.write("oldest legitimate request");
      for(let i=0;i<500;i++) slack.write("newer noise", {user:"U0OTHER"});
      const first = await adapter.receive(CHAT,start,0);
      expect(first.messages).toHaveLength(500);
      expect(first.messages[0]!.id.endsWith(oldest.ts)).toBe(true);
      expect(first.cursor.split("/")[1]).toBe(start.split("/")[1]);
      const second = await adapter.receive(CHAT,first.cursor,0);
      expect(second.messages).toHaveLength(1);
      expect(second.cursor.split("/")[1]).toBe(slack.rows.at(-1)!.ts);
      expect(new Set([...first.messages,...second.messages].map(x=>x.id)).size).toBe(501);
    } finally { adapter.close(); }
  });

  it("preserves the old watermark across crash before draining the next batch", async () => {
    slack.write(CODE);
    const adapter = new Slack(login, slack.place);
    let restart: Slack | undefined;
    try {
      const start=await adapter.start(CHAT);
      slack.delivers=false;
      for(let i=0;i<501;i++) slack.write(String(i));
      const first=await adapter.receive(CHAT,start,0);
      expect(first.messages).toHaveLength(500);
      adapter.close();
      restart = new Slack(login, slack.place);
      const replay=await restart.receive(CHAT,first.cursor,0);
      expect(replay.messages.map(x=>x.id)).toEqual(first.messages.map(x=>x.id));
      const last=await restart.receive(CHAT,replay.cursor,0);
      expect(last.messages.map(x=>x.text)).toEqual(["500"]);
    } finally { adapter.close(); restart?.close(); }
  });

  it("follows a nonempty history cursor even if Slack returns a short page and omits has_more", async () => {
    slack.write(CODE);
    const adapter=new Slack(login,slack.place);
    try {
      const start=await adapter.start(CHAT);
      slack.delivers=false;
      const older=slack.write("older page");
      const newer=slack.write("newer page");
      slack.answers["conversations.history"]=({cursor})=>({body:cursor==="older"
        ? {ok:true,messages:[older],response_metadata:{next_cursor:""}}
        : {ok:true,messages:[newer],response_metadata:{next_cursor:"older"}}});
      const rows=await adapter.receive(CHAT,start,0);
      expect(rows.messages.map(x=>x.text)).toEqual(["older page","newer page"]);
    } finally {adapter.close();}
  });

  it("reads more threads than fit in one check, and moves on only after the last one", async () => {
    slack.write(CODE);
    const adapter=new Slack(login,slack.place);
    try {
      const parents=Array.from({length:21},(_,i)=>slack.write(String(i)));
      const start=await adapter.start(CHAT);
      slack.delivers=false;
      for(const parent of parents) slack.write("reply",{thread_ts:parent.ts});
      const first=await adapter.receive(CHAT,start,0);
      expect([first.messages,first.cursor.split("/")[1]]).toEqual([[],start.split("/")[1]]);
      const second=await adapter.receive(CHAT,first.cursor,0);
      expect(second.messages).toHaveLength(21);
      expect(second.cursor.split("/")[1]).toBe(slack.rows.at(-1)!.ts);
    } finally {adapter.close();}
  });

  it("follows replies cursor even when the first page is short and incomplete", async () => {
    slack.write(CODE);
    const adapter = new Slack(login, slack.place);
    try {
      const parent=slack.write("parent");
      const start = await adapter.start(CHAT);
      slack.delivers=false;
      const omitted=slack.write("older reply",{thread_ts:parent.ts});
      const returned=slack.write("newer reply",{thread_ts:parent.ts});
      slack.answers["conversations.replies"]=({cursor})=>({body:cursor === "page2"
        ? {ok:true,messages:[omitted],has_more:false,response_metadata:{next_cursor:""}}
        : {ok:true,messages:[returned],has_more:true,response_metadata:{next_cursor:"page2"}}});
      const first=await adapter.receive(CHAT,start,0);
      expect(first.messages.map(x=>x.text)).toEqual(["older reply","newer reply"]);
      expect(first.cursor.split("/")[1]).toBe(returned.ts);
      expect(slack.calls.filter(x=>x.method==="conversations.replies").map(x=>x.params.cursor)).toEqual([undefined,"page2"]);
    } finally { adapter.close(); }
  });

  it("refuses incomplete repeat-cursor scans without advancing the persisted cursor", async () => {
    await connect();
    const parent=slack.write("parent");
    await arrived(); await check();
    channels.close();
    const prior=db.sqlite.prepare("SELECT cursor FROM channel_connections").get()!.cursor;
    slack.delivers=false;
    const returned=slack.write("reply",{thread_ts:parent.ts});
    slack.answers["conversations.replies"]=()=>({body:{ok:true,messages:[returned],has_more:true,response_metadata:{next_cursor:"repeat"}}});
    channels=runtime(); await check();
    expect(problem()).toContain("does not understand");
    expect(db.sqlite.prepare("SELECT cursor FROM channel_connections").get()!.cursor).toBe(prior);
    expect(asked).toEqual(["parent"]);
    slack.answers={}; await check();
    expect(asked).toEqual(["parent","reply"]);
  });

  it("acknowledges an app-mismatched envelope without admitting its message, and checks bot authorization", async () => {
    slack.write(CODE);
    const adapter=new Slack(login,slack.place);
    try {
      const start=await adapter.start(CHAT);
      const first=await adapter.receive(CHAT,start,0);
      slack.line.send(slack.envelope(slack.row("wrong app identity"),{api_app_id:"A0OTHER",id:"foreign-app"}));
      slack.line.send(slack.envelope(slack.row("wrong installed bot"),{id:"foreign-bot",authorizations:[{team_id:TEAM,user_id:"U0OTHER",is_bot:true}]}));
      slack.line.send(slack.envelope(slack.row("correct installed bot"),{id:"correct-bot",authorizations:[{team_id:TEAM,user_id:"U0BOT",is_bot:true}]}));
      await vi.waitFor(()=>expect(slack.line.acks).toEqual(expect.arrayContaining(["foreign-app","foreign-bot","correct-bot"])));
      const second=await adapter.receive(CHAT,first.cursor,0);
      expect(second.messages.map(x=>x.text)).toEqual(["correct installed bot"]);
    } finally { adapter.close(); }
  });

  it("does not send to a chat naming a different bot workspace", async () => {
    const adapter=new Slack(login,slack.place);
    try {
      await expect(adapter.send("T0OTHER/"+DM,"private answer")).rejects.toThrow("in another workspace");
      expect(slack.sent).toEqual([]);
    } finally { adapter.close(); }
  });

  it("aborts an in-flight local HTTP send as uncertain after closing, not a definite refusal", async () => {
    const adapter=new Slack(login,slack.place);
    let release=()=>{};
    slack.answers["chat.postMessage"]=()=>new Promise(resolve=>{release=()=>resolve({body:{ok:true,ts:"1234567890.000001",channel:DM}})});
    try {
      const pending=adapter.send(CHAT,"synthetic answer").catch(error=>error);
      await vi.waitFor(()=>expect(slack.sent).toHaveLength(1));
      adapter.close();
      expect(await pending).toMatchObject({refused:false});
      await expect(adapter.send(CHAT,"another")).rejects.toMatchObject({refused:true});
      expect(slack.sent).toHaveLength(1);
    } finally { release(); adapter.close(); }
  });
});
