import http from "node:http";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BlueBubbles } from "../adapters/blueBubbles.js";
import { ChannelRuntime, type ChannelId } from "../adapters/channelRuntime.js";
import { ChannelError, getDefaultChannelAdapters, type ChannelConnector } from "../adapters/channels.js";
import { Devices } from "../adapters/devices.js";
import { McpServers } from "../adapters/mcpServers.js";
import { Slack } from "../adapters/slack.js";
import { CHAT, FakeSlack, OWNER, TOKENS } from "../adapters/slack.testServer.js";
import { Telegram } from "../adapters/telegram.js";
import { Calendars } from "../calendar/calendars.js";
import { OneDb } from "../db/oneDb.js";
import { RecordSearch } from "../db/recordSearch.js";
import { MemoryHub } from "../memory/memoryHub.js";
import { recordReceipt } from "../models/chatRecords.js";
import { Notices } from "../notices.js";
import { SchedulerEngine } from "../scheduler/scheduler.js";
import { Credentials } from "../security/credentials.js";
import { DEFAULT_EXCLUSION_RULES } from "../security/ingestFilter.js";
import { PasswordsLocked } from "../security/passwordGate.js";
import { told } from "../texts.js";
import { CLIENT_ID, FakeGoogle, visitCallback } from "./google.testServer.js";
import { openGoogleConnection } from "./google.js";
import { NOT_WATCHED, Outages, WATCHED } from "./outages.js";
import { CONNECTOR_CATALOG } from "./registry.js";

const MINUTE = 60_000, HOUR = 60 * MINUTE, NOW = Date.UTC(2026, 11, 28, 9), PASSWORD = "made-up-secret", HOST = "calendar-of-ann";
const CONTEXT = join(import.meta.dirname, "..");
let dir: string, db: OneDb, now: number, after: (() => unknown)[];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "solum-outages-"));
  db = new OneDb({ workspaceDir: dir });
  now = NOW;
  after = [];
});
afterEach(async () => {
  for (const end of after.reverse()) await end();
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

const outages = () => new Outages(db, () => now);
/** As after a restart: nothing but the file of the database is left. */
function restart() { db.close(); db = new OneDb({ workspaceDir: dir }); }
/** All that the bell knows of connections. */
async function bell() {
  const hub = new MemoryHub(dir);
  await Promise.all([hub.init(), new SchedulerEngine(db).init()]);
  return (await new Notices(db, hub).list(new Date(now))).notices.filter((notice) => notice.kind === "connection_stopped");
}
async function listen(answer: http.RequestListener) {
  const server = http.createServer(answer);
  await new Promise<void>((resolve) => { server.listen(0, "127.0.0.1", resolve); });
  after.push(() => { server.closeAllConnections(); return new Promise((resolve) => { server.close(resolve); }); });
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

/** A chat that is connected already. `real` is the connector that asks from then on. */
async function messenger(id: ChannelId, real: () => ChannelConnector) {
  let connected = false;
  const stub: ChannelConnector = { url: "", chats: async () => [{ id: "7", name: "Me", people: ["7"] }], people: async () => ["7"], start: async () => "", receive: async () => ({ messages: [], cursor: "" }), send: async () => {} };
  const make = () => new ChannelRuntime(db, async () => ({ reply: "" }), { [id]: () => (connected ? real() : stub) }, () => now);
  await make().connect(id, { url: "", password: PASSWORD }, "7", ["7"]);
  connected = true;
  const one = { runtime: make(), check: () => one.runtime.run(new AbortController().signal), again: () => { one.runtime = make(); } };
  return one;
}
/** What a service answers to a request of a messenger. Null when nobody is there. */
const service = (says: { status: number | null; body?: object }) => (async () => {
  if (says.status === null) throw new TypeError("fetch failed");
  return new Response(JSON.stringify(says.body ?? { ok: true, result: [], data: [] }), { status: says.status });
}) as unknown as typeof fetch;

async function calendar(says: { status: number }) {
  const url = await listen((_, res) => {
    if (says.status !== 200) { res.writeHead(says.status).end(); return; }
    const one = (props: string) => res.writeHead(207).end(`<d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:response><d:href>/c/</d:href><d:propstat><d:prop>${props}</d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response></d:multistatus>`);
    one(`<d:current-user-principal><d:href>/c/</d:href></d:current-user-principal><c:calendar-home-set><d:href>/c/</d:href></c:calendar-home-set><d:resourcetype><c:calendar/></d:resourcetype><d:displayname>Work</d:displayname>`);
  });
  const make = () => new Calendars(db, () => DEFAULT_EXCLUSION_RULES, { now: () => new Date(now), zone: "Asia/Seoul", lookup: async () => [] });
  let calendars = make();
  after.push(() => calendars.close());
  const { id, calendars: [work] } = await calendars.add({ kind: "caldav", address: url, name: HOST, username: "ann", password: PASSWORD }, new AbortController().signal);
  await calendars.choose(id, work!.id, true);
  await calendars.sync(id);
  expect(calendars.get(id)).toMatchObject({ lastOk: new Date(now).toISOString() });
  return { id, get: () => calendars, check: () => calendars.sync(id), again: async () => { await calendars.close(); calendars = make(); } };
}

/** For each connection: how it comes to refuse the sign-in, with what Solum really does then, and how the person mends it. */
const refusals: Record<string, () => Promise<{ stop(): Promise<unknown>; mend(): Promise<unknown> }>> = {
  async telegram() {
    const says: Parameters<typeof service>[0] = { status: 200 }, chat = await messenger("telegram", () => new Telegram({ password: `123:${"a".repeat(30)}` }, service(says), () => now));
    await chat.check();
    return { stop: () => { says.status = 401; return chat.check(); }, mend: () => { says.status = 200; return chat.check(); } };
  },
  async imessage() {
    const says: Parameters<typeof service>[0] = { status: 200 }, chat = await messenger("imessage", () => new BlueBubbles("http://127.0.0.1:1234", PASSWORD, service(says)));
    await chat.check();
    return { stop: () => { says.status = 401; return chat.check(); }, mend: () => { says.status = 200; return chat.check(); } };
  },
  async slack() {
    const slack = new FakeSlack(), runtime = new ChannelRuntime(db, async () => ({ reply: "" }), { slack: (login) => new Slack(login, slack.place, () => now) }, () => now), code = "solum-0123456789abcdef";
    after.push(() => slack.close(), () => runtime.close());
    await slack.listen();
    const check = () => runtime.run(new AbortController().signal), connect = async () => { slack.write(code); await runtime.connect("slack", { url: "", password: TOKENS, code }, CHAT, [OWNER]); };
    await connect();
    await check();
    return {
      // It hears of it with the next look into the chat, which comes by itself even when nobody writes.
      stop: () => { slack.answers["conversations.history"] = () => ({ body: { ok: false, error: "token_revoked" } }); now += 10 * MINUTE; return check(); },
      mend: async () => { slack.answers = {}; await runtime.disconnect("slack"); await connect(); await check(); },
    };
  },
  async calendar() {
    const says = { status: 200 }, account = await calendar(says);
    return { stop: () => { says.status = 401; return account.check(); }, mend: () => { says.status = 200; return account.get().renew(account.id, { password: "another-one" }, new AbortController().signal); } };
  },
  async google() {
    const fake = new FakeGoogle();
    await fake.listen();
    const google = openGoogleConnection(db, { endpoints: fake.endpoints, now: () => now });
    after.push(() => fake.close(), () => google.close());
    await google.saveClient({ clientId: CLIENT_ID });
    const signIn = async () => {
      const address = new URL((await google.beginSignIn({ serviceId: "calendar" })).address!);
      await visitCallback(address.searchParams.get("redirect_uri")!, { state: address.searchParams.get("state")!, code: fake.grant(address.searchParams) });
      await google.settled();
      google.store.markConnected("google", "calendar");
    };
    await signIn();
    return { stop: () => { fake.refreshFailure = "invalid_grant"; now += HOUR; return expect(google.accessToken()).rejects.toThrow(); }, mend: () => { fake.refreshFailure = undefined; return signIn(); } };
  },
  // How a sign-in really ends there is in `mcpAccounts.test.ts`, which has the service for it.
  async mcp() {
    const servers = new McpServers(db);
    after.push(() => servers.close());
    const url = await listen((_, res) => { res.writeHead(500).end(); }), { id } = await servers.add({ name: HOST, url, keep: true });
    const account = async (state: string) => { db.sqlite.prepare("UPDATE mcp_servers SET account = ? WHERE id = ?").run(JSON.stringify({ state, issuer: "https://sign-in.example" }), id); };
    await account("in");
    return { stop: () => account("needed"), mend: () => account("in") };
  },
};

describe("every connection", () => {
  it("can say that it has stopped, or it is written down why it does not have to", () => {
    const runtime = new ChannelRuntime(db, async () => ({ reply: "" })), decided = [...Object.keys(WATCHED), ...Object.keys(NOT_WATCHED)];
    // A connector of the catalog that is only planned has no code yet: neither a file of its own nor a messenger.
    const file = (id: string) => existsSync(join(CONTEXT, "connectors", `${id.replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase())}.ts`));
    const built = [...CONNECTOR_CATALOG.filter(({ id, status }) => status === "available" || file(id)).map(({ id }) => id), ...getDefaultChannelAdapters().map(({ id }) => id).filter((id) => runtime.isAvailable(id)), "calendar", "mcp"];
    expect(built.filter((id) => !decided.includes(id))).toEqual([]);
    expect(built).toEqual(expect.arrayContaining(["google", "apple-notes", "telegram", "slack", "imessage"]));
    // Whatever is signed in keeps its secret in `Credentials`. A new folder there is a new connection, so somebody has to say here whose it is.
    const owners: Record<string, string> = { credentials: "telegram", "credentials-calendar": "calendar", "credentials-devices": "devices", "credentials-mcp": "mcp", "credentials-connectors": "google", "credentials-memory": "memory", "credentials-models": "model-keys", "credentials-sync": "sync" };
    const sources = (readdirSync(CONTEXT, { recursive: true }) as string[]).filter((name) => name.endsWith(".ts") && !/\.test\w*\.ts$/.test(name)).map((name) => readFileSync(join(CONTEXT, name), "utf8"));
    const folders = new Set(sources.flatMap((text) => [...text.matchAll(/"(credentials(?:-[a-z]+)?)"/g)].map(([, folder]) => folder!)));
    expect([...folders].filter((folder) => !decided.includes(owners[folder] ?? ""))).toEqual([]);
    expect(folders.size).toBeGreaterThanOrEqual(5);
    expect(Object.values(NOT_WATCHED).every((why) => why.length > 20)).toBe(true);
    // And how each really stops is tried below.
    expect(Object.keys(refusals).sort()).toEqual(Object.keys(WATCHED).sort());
  });

  it.each(Object.keys(WATCHED))("tells of a refused sign-in at once, once, and until it is mended: %s", async (source) => {
    const one = await refusals[source]!();
    expect(await bell()).toEqual([]);
    await one.stop();
    const [first, ...others] = await bell();
    expect([first, others]).toEqual([expect.objectContaining({ source, cause: "sign_in", seen: false, since: new Date(now).toISOString() }), []]);
    // No address, no name at the service and no secret is written down.
    expect(JSON.stringify(db.sqlite.prepare("SELECT * FROM connection_outages").all())).not.toMatch(/ann|@|made-up|127\.0|example|http/);

    now += 5 * HOUR;
    await new Notices(db, new MemoryHub(dir)).markSeen([first!.id], new Date(now));
    expect(await bell()).toEqual([{ ...first, seen: true }]);
    await one.mend();
    expect(await bell()).toEqual([]);
    now += 5 * HOUR;
    await one.stop();
    const [next] = await bell();
    expect([next!.id === first!.id, next!.seen, next!.since]).toEqual([false, false, new Date(now).toISOString()]);
  });
});

describe("more than one chat of a messenger", () => {
  it("names the chat that stopped, and tells one outage when all of them did", () => {
    const add = db.sqlite.prepare("INSERT INTO channel_connections (channel, id, consent, enabled, since, cursor, url, chat, names) VALUES ('telegram', ?, 'x', 1, 0, '', '', ?, '[]')");
    add.run("a", JSON.stringify({ id: "1", name: "Me", people: [] }));
    add.run("b", JSON.stringify({ id: "2", name: "Family", people: [] }));
    outages().stopped("telegram", "b", "sign_in");
    expect(outages().list()).toMatchObject([{ name: "Telegram: Family", account: "b", cause: "sign_in" }]);
    outages().stopped("telegram", "a", "sign_in");
    expect(outages().list()).toMatchObject([{ name: "Telegram", cause: "sign_in" }]);
    // The name of a chat can be a number, so it is in no row.
    expect(JSON.stringify(db.sqlite.prepare("SELECT * FROM connection_outages").all())).not.toContain("Family");
    outages().works("telegram", "a"); outages().works("telegram", "b");
    expect(outages().list()).toEqual([]);
  });
});

describe("one that cannot be reached", () => {
  it("is told after two hours of tries and not before, keeps its start over a restart, and ends by itself", async () => {
    const says: Parameters<typeof service>[0] = { status: 200 }, chat = await messenger("telegram", () => new Telegram({ password: `123:${"a".repeat(30)}` }, service(says), () => now));
    const pass = async (minutes: number) => { for (let i = 0; i < minutes; i++) { now += MINUTE; await chat.check(); } };
    await pass(1);
    says.status = null;
    await pass(10);
    expect(await bell()).toEqual([]);
    says.status = 200;
    await pass(1);
    now += 4 * HOUR;
    says.status = null;
    await pass(1);
    const since = new Date(now).toISOString();
    await pass(60);
    restart(); chat.again();
    await pass(59);
    expect(await bell()).toEqual([]);
    await pass(1);
    const [told] = await bell();
    expect(told).toMatchObject({ source: "telegram", name: "Telegram", of: "messages", cause: "away", since, seen: false });
    restart(); chat.again();
    await pass(30);
    expect(await bell()).toEqual([told]);
    says.status = 200;
    await pass(1);
    expect(await bell()).toEqual([]);
  });

  it("does not count the time in which the computer slept", async () => {
    const says: Parameters<typeof service>[0] = { status: 200 }, chat = await messenger("telegram", () => new Telegram({ password: `123:${"a".repeat(30)}` }, service(says), () => now));
    says.status = null;
    await chat.check();
    now += 9 * HOUR;
    expect(await bell()).toEqual([]);
    // The network is not back yet.
    await chat.check();
    expect(await bell()).toEqual([]);
  });

  it("is the same outage when the same comes back soon, so who has seen it is not told again", () => {
    db.sqlite.exec("INSERT INTO channel_connections VALUES ('slack', 'c', 'x', 1, 0, '', '', '{}', '[]')");
    const away = (hours: number) => { for (let i = 0; i < hours * 12; i++) { outages().stopped("slack", "c", "away"); now += 5 * MINUTE; } };
    away(3);
    const [first] = outages().list();
    outages().works("slack", "c");
    expect(outages().list()).toEqual([]);
    now += HOUR;
    // It begins anew all the same: it has worked since.
    const since = new Date(now).toISOString();
    away(1);
    expect(outages().list()).toEqual([]);
    away(2);
    expect(outages().list()).toEqual([{ ...first, since }]);
    outages().works("slack", "c");
    now += 4 * HOUR;
    away(3);
    expect(outages().list()[0]!.id).not.toBe(first!.id);
    // A refusal is another reason and is told at once. Being offline then does not hide it.
    const { id } = outages().list()[0]!;
    outages().stopped("slack", "c", "sign_in");
    outages().stopped("slack", "c", "away");
    const [refused] = outages().list();
    expect([refused!.cause, refused!.id === id]).toEqual(["sign_in", false]);
    db.sqlite.exec("UPDATE channel_connections SET enabled = 0");
    expect(outages().list()).toEqual([]);
    db.sqlite.exec("UPDATE channel_connections SET enabled = 1");
    expect(outages().list()).toEqual([]);
  });

  it("is not one whose password the keychain does not give out, for as long as that takes", async () => {
    const chat = await messenger("telegram", () => new Telegram({ password: `123:${"a".repeat(30)}` }, service({ status: 200 }), () => now)), account = await calendar({ status: 200 });
    const get = vi.spyOn(Credentials.prototype, "get").mockImplementation(async () => { throw told(PasswordsLocked, "Solum cannot read its saved passwords, because the keychain is locked. Unlock it, and press “Try again” in the notices."); });
    after.push(() => get.mockRestore());
    for (let i = 0; i < 36; i++) { now += 5 * MINUTE; await chat.check(); await account.check(); }
    expect(get.mock.calls.length).toBeGreaterThan(36);
    expect([await bell(), account.get().get(account.id)!.problem]).toEqual([[], expect.objectContaining({ locked: true })]);
    // Gone is something else than locked: only the person can bring it back.
    get.mockResolvedValue(undefined);
    await chat.check();
    expect(await bell()).toEqual([expect.objectContaining({ source: "telegram", cause: "sign_in" })]);
  });

  it("is not a stop, nor a service that asks for a pause", async () => {
    const stop = new AbortController(), fail = (error: Error) => outages().watch("slack", "c", stop.signal, () => Promise.reject(error)).catch(() => {});
    await fail(new ChannelError("Wait", true, 1000));
    stop.abort();
    await fail(new ChannelError("Stopped"));
    expect(db.sqlite.prepare("SELECT COUNT(*) AS n FROM connection_outages").get()!.n).toBe(0);
  });
});

describe("a calendar that has stopped", () => {
  it("says for its events when they were read last, for as long as it is so", async () => {
    const says = { status: 200 }, account = await calendar(says), read = new Date(now).toISOString();
    const { id: work } = db.sqlite.prepare("SELECT id FROM calendars").get()!, mine = db.createRecord({ type: "event", title: "Dentist", provenance: "web" }), other = db.createRecord({ type: "event", title: "Mine", provenance: "user_direct" });
    db.sqlite.prepare("INSERT INTO calendar_events (calendar_id, uid, day, href, record_id, starts, seen) VALUES (?, 'u', '', '/c/u.ics', ?, 0, '{}')").run(work!, mine.id);
    const ids = [mine.id, other.id];
    expect(outages().lastReads(ids)).toEqual(new Map());
    now += 15 * MINUTE;
    says.status = 503;
    // It is tried less and less often. Two hours count from the first try that failed.
    await account.check();
    const since = new Date(now).toISOString();
    while (now < Date.parse(since) + 2 * HOUR - MINUTE) { now += MINUTE; await account.get().runDue(); }
    expect([outages().lastReads(ids), account.get().list()[0]!.stopped]).toEqual([new Map(), undefined]);
    now += MINUTE; await account.get().runDue();
    expect([outages().lastReads(ids), account.get().list()[0]!.stopped]).toEqual([new Map([[mine.id, read]]), since]);
    expect(await bell()).toMatchObject([{ source: "calendar", name: HOST, of: "calendar", cause: "away", since, lastRead: read }]);
    await account.again();
    expect((await bell()).length).toBe(1);
    says.status = 200;
    await account.check();
    expect([outages().lastReads(ids), account.get().list()[0]!.stopped, await bell()]).toEqual([new Map(), undefined, []]);
  });

  it("goes along with its events to a model, to an agent and to a paired device, and with no other record", async () => {
    const says = { status: 200 }, account = await calendar(says), read = new Date(now).toISOString(), { id: work } = db.sqlite.prepare("SELECT id FROM calendars").get()!;
    const at = new Date(now).toISOString(), [mine, other] = ["Dentist heron", "Mine heron"].map((title) => db.createRecord({ type: "event", title, provenance: "web", startAt: at }));
    db.sqlite.prepare("INSERT INTO calendar_events (calendar_id, uid, day, href, record_id, starts, seen) VALUES (?, 'u', '', '/c/u.ics', ?, 0, '{}')").run(work!, mine!.id);
    const texts = async () => (await new RecordSearch(db).search("heron")).map((hit) => recordReceipt(db, hit)!).map(({ source, lastRead }) => [source.title, lastRead]).sort();
    const due = () => Object.fromEntries(new Devices(db, () => now).dueToday({ id: "d", name: "Phone" }).items.map(({ title, lastRead }) => [title, lastRead]));
    expect([await texts(), due()]).toEqual([[["Dentist heron", undefined], ["Mine heron", undefined]], { "Dentist heron": undefined, "Mine heron": undefined }]);
    says.status = 401;
    now += MINUTE;
    await account.check();
    expect([await texts(), due()]).toEqual([[["Dentist heron", read], ["Mine heron", undefined]], { "Dentist heron": read, "Mine heron": undefined }]);
  });

  it("is found when it had stopped before this version, and ends when it is switched off or removed", async () => {
    const says = { status: 200 }, account = await calendar(says);
    says.status = 401;
    now += HOUR;
    await account.check();
    const at = new Date(now).toISOString();
    db.sqlite.exec("DELETE FROM connection_outages");
    now += 20 * HOUR;
    expect(await bell()).toMatchObject([{ cause: "sign_in", since: at }]);
    await account.get().setEnabled(account.id, false);
    expect(await bell()).toEqual([]);
    await account.get().setEnabled(account.id, true);
    await account.check();
    expect((await bell()).length).toBe(1);
    await account.get().remove(account.id, true);
    expect([await bell(), db.sqlite.prepare("SELECT COUNT(*) AS n FROM connection_outages").get()!.n]).toEqual([[], 0]);
  });
});
