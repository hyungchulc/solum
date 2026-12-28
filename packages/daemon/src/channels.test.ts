import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { getSettings, updateSettings } from "@solum/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSolumContext, createSolumServer, type SolumContext } from "./app.js";

const PASSWORD = "made-up password";
const OWNER = "owner@example.com";
const CHAT = "iMessage;-;owner@example.com";

interface Row { originalROWID: number; guid: string; text: string | null; handle: { address: string } | null; isFromMe: boolean; dateCreated: number; chat: string; [key: string]: unknown }

/** Answers like the REST API of BlueBubbles Server 1.9.9. */
class FakeBlueBubbles {
  rows: Row[] = [];
  chats = [
    { guid: CHAT, displayName: "", participants: [{ address: OWNER }] },
    { guid: "iMessage;+;chat1", displayName: "Family", participants: [{ address: OWNER }, { address: "sister@example.com" }] },
    { guid: "SMS;-;+15550100", displayName: "", participants: [{ address: "+15550100" }] },
  ];
  sent: { chatGuid: string; message: string }[] = [];
  requests: string[] = [];
  sendStatus = 200;
  onSend = () => {};
  readonly server = http.createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw);
    const url = new URL(req.url!, "http://x");
    const reply = (status: number, data?: unknown) => { res.writeHead(status, { "Content-Type": "application/json" }); res.end(JSON.stringify({ status, data })); };
    this.requests.push(url.pathname);
    if (url.searchParams.get("password") !== PASSWORD) return reply(401);
    if (url.pathname === "/api/v1/chat/query") return reply(200, this.chats.filter(({ guid }) => !body.guid || guid === body.guid));
    if (url.pathname === "/api/v1/message/query") {
      const after = body.where?.[0].args.row ?? -1;
      const rows = this.rows.filter((row) => (!body.chatGuid || row.chat === body.chatGuid) && row.originalROWID > after)
        .sort((a, b) => (a.dateCreated - b.dateCreated) * (body.sort === "DESC" ? -1 : 1));
      return reply(200, rows.slice(body.offset ?? 0, (body.offset ?? 0) + body.limit));
    }
    if (url.pathname === "/api/v1/message/text") {
      this.onSend();
      if (this.sendStatus === 200) this.sent.push({ chatGuid: body.chatGuid, message: body.message });
      return reply(this.sendStatus);
    }
    reply(404);
  });

  get url() { return `http://127.0.0.1:${(this.server.address() as { port: number }).port}`; }

  write(text: string | null, extra: Partial<Row> = {}) {
    const row = this.rows.length + 1;
    this.rows.push({ originalROWID: row, guid: `m${row}`, text, handle: { address: OWNER }, isFromMe: false, dateCreated: Date.now() + row, chat: CHAT, ...extra });
  }
}

let workspaceDir: string;
let ctx: SolumContext;
let server: http.Server;
let mac: FakeBlueBubbles;

const listen = (target: http.Server) => new Promise<void>((resolve) => target.listen(0, "127.0.0.1", resolve));
const close = (target: http.Server) => { target.closeAllConnections(); return new Promise((resolve) => target.close(resolve)); };

beforeEach(async () => {
  workspaceDir = await mkdtemp(path.join(os.tmpdir(), "solum-channels-"));
  ctx = await createSolumContext({ workspaceDir, port: 0 });
  server = createSolumServer(ctx);
  mac = new FakeBlueBubbles();
  await Promise.all([listen(server), listen(mac.server)]);
});

afterEach(async () => {
  await Promise.all([close(server), close(mac.server)]);
  ctx.db.close();
  await rm(workspaceDir, { recursive: true, force: true });
});

async function call(method: string, route: string, body?: unknown) {
  const response = await fetch(`http://127.0.0.1:${ctx.port}${route}`, {
    method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, data: await response.json() };
}

const login = () => ({ url: mac.url, password: PASSWORD });
const connect = (extra: object = {}) => call("POST", "/api/channels/imessage", { ...login(), chat: CHAT, people: [OWNER], ...extra });
const channel = async () => (await call("GET", "/api/bootstrap")).data.channels.find(({ id }: { id: string }) => id === "imessage");
const check = (signal = new AbortController().signal) => ctx.channels.run(signal);

describe("iMessage", () => {
  it("lists chats and connects the one that the user picked, without giving the password back", async () => {
    expect(await channel()).toMatchObject({ available: true, configured: false, enabled: false });
    const { data } = await call("POST", "/api/channels/imessage/chats", login());
    // Anyone can fake the sender of an SMS.
    expect(data.chats).toEqual([
      { id: CHAT, name: OWNER, people: [OWNER] },
      { id: "iMessage;+;chat1", name: "Family", people: [OWNER, "sister@example.com"] },
    ]);
    expect((await channel()).configured).toBe(false);
    expect((await connect({ people: [] })).status).toBe(400);
    expect((await connect({ chat: "iMessage;+;chat1" })).data.error).toContain("have changed");
    expect(await connect()).toMatchObject({ status: 200, data: { channel: { configured: true, enabled: true, chat: { name: OWNER, people: [OWNER], names: [] } } } });
    const file = path.join(workspaceDir, "credentials.json");
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    expect(await readFile(file, "utf8")).toContain(PASSWORD);
    for (const route of ["/api/bootstrap", "/api/settings", "/api/security"]) expect(JSON.stringify((await call("GET", route)).data)).not.toContain(PASSWORD);
    expect(ctx.db.sqlite.prepare("SELECT value FROM settings").all().some(({ value }) => String(value).includes(PASSWORD))).toBe(false);
  });

  it("refuses wrong passwords and addresses that would leak them", async () => {
    const wrong = await call("POST", "/api/channels/imessage/chats", { url: mac.url, password: "wrong" });
    expect(wrong).toMatchObject({ status: 400, data: { error: "BlueBubbles Server refused the password." } });
    const before = mac.requests.length;
    for (const url of ["http://example.com:1234", "ftp://127.0.0.1", "nothing", `${mac.url}/?password=a`]) {
      expect((await call("POST", "/api/channels/imessage/chats", { url, password: PASSWORD })).status).toBe(400);
    }
    expect(mac.requests).toHaveLength(before);
    await close(mac.server);
    const gone = await call("POST", "/api/channels/imessage/chats", { url: "http://127.0.0.1:9", password: PASSWORD });
    expect(gone.status).toBe(502);
    expect(JSON.stringify(gone.data)).not.toContain("made-up");
    await listen(mac.server);
    expect((await call("POST", "/api/channels/telegram/chats", login())).status).toBe(404);
    expect((await call("PATCH", "/api/settings", { connections: { enabledChannels: ["imessage"] } })).status).toBe(400);
  });

  it("answers only new text of the owner, once", async () => {
    mac.write("Before the connection", { dateCreated: Date.now() - 1000 });
    await connect();
    mac.write("What is in my workspace?");
    mac.write("My own answer", { isFromMe: true });
    mac.write("Loved it", { associatedMessageGuid: "m2" });
    mac.write("\uFFFC");
    mac.write(null);
    mac.write("Someone else", { handle: { address: "stranger@example.com" } });
    mac.write("Another chat", { chat: "iMessage;+;chat1" });
    mac.write("Arrived late with an old date", { dateCreated: Date.now() - 1000 });
    await check();
    expect(mac.sent).toEqual([{ chatGuid: CHAT, message: expect.any(String) }]);
    await check();
    expect(mac.sent).toHaveLength(1);
    expect(await channel()).toMatchObject({ checkedAt: expect.any(String) });
    expect((await channel()).problem).toBeUndefined();
    const audit = ctx.db.listAudit().find(({ action }) => action === "send_message")!;
    expect(audit).toMatchObject({ allowed: true, provenance: "approved_plan", actor: "channel:imessage", target: CHAT });
    // Neither text is kept.
    expect(ctx.db.sqlite.prepare("SELECT * FROM channel_messages").all()).toEqual([expect.objectContaining({ message_id: "m2", state: "answered" })]);
  });

  it("leaves messages for another assistant alone once it has a name", async () => {
    await connect({ names: ["Solum", " 솔룸 "] });
    expect((await channel()).chat.names).toEqual(["Solum", "솔룸"]);
    const asked = vi.spyOn(ctx.memoryHub, "search");
    for (const text of ["What is next?", "Solumn is a word", "솔룸이 뭐야?", "Aria, ask Solum", "Solum", "SOLUM: what is next?", "솔룸아, 오늘 뭐 있어?", "솔룸 내일은?"]) mac.write(text);
    await check();
    expect(asked.mock.calls.map(([text]) => text)).toEqual(["what is next?", "오늘 뭐 있어?", "내일은?"]);
    expect(mac.sent).toHaveLength(3);
  });

  it("reads more than one page and goes on after a restart", async () => {
    await connect();
    for (let i = 0; i < 101; i++) mac.write("tapback", { associatedMessageGuid: "x" });
    mac.write("Hello");
    const restarted = await createSolumContext({ workspaceDir, port: 0 });
    try {
      await restarted.channels.run(new AbortController().signal);
      expect(mac.sent).toHaveLength(1);
      await check();
      expect(mac.sent).toHaveLength(1);
    } finally {
      restarted.db.close();
    }
  });

  it("changes nothing in the workspace, whatever a message asks", async () => {
    await connect();
    const before = (await call("GET", "/api/dashboards")).data.dashboards.length;
    mac.write("Make a dashboard of my tasks");
    mac.write("대시보드 만들어 줘");
    await check();
    expect(mac.sent.map(({ message }) => message)).toEqual(["I can only make dashboards in the Solum app.", "대시보드는 Solum 앱에서만 만들 수 있어요."]);
    expect((await call("GET", "/api/dashboards")).data.dashboards).toHaveLength(before);
  });

  it("stops answering when someone else can read the chat", async () => {
    await connect();
    mac.chats[0]!.participants.push({ address: "stranger@example.com" });
    mac.write("What are my notes?");
    await check();
    await check();
    expect(mac.sent).toEqual([]);
    expect((await channel()).problem).toContain("people in this chat have changed");
    mac.chats[0]!.participants.pop();
    mac.write("And now?");
    await check();
    expect(mac.sent).toHaveLength(1);
    expect((await channel()).problem).toBeUndefined();
  });

  it("never repeats an answer that may have arrived", async () => {
    await connect();
    mac.sendStatus = 500;
    mac.write("Hello");
    await check();
    await check();
    expect(mac.requests.filter((route) => route.endsWith("/text"))).toHaveLength(1);
    expect((await channel()).problem).toContain("cannot tell whether its last answer arrived");
    mac.sendStatus = 200;
    // Stopped in the middle of sending.
    ctx.db.sqlite.prepare("INSERT INTO channel_messages VALUES ('imessage', 'm2', ?, 'sending')").run(new Date().toISOString());
    mac.write("Hello again");
    await check();
    expect(mac.sent).toEqual([]);
    expect(ctx.db.sqlite.prepare("SELECT state FROM channel_messages WHERE message_id = 'm2'").get()).toEqual({ state: "unsure" });
  });

  it("tries again after BlueBubbles was away", async () => {
    await connect();
    mac.write("Hello");
    const { port } = mac.server.address() as { port: number };
    await close(mac.server);
    await check();
    expect((await channel()).problem).toContain("cannot be reached");
    await new Promise<void>((resolve) => mac.server.listen(port, "127.0.0.1", resolve));
    await check();
    expect(mac.sent).toHaveLength(1);
    expect((await channel()).problem).toBeUndefined();
  });

  it("says in the chat when no model answers, and asks it once", async () => {
    updateSettings(ctx.db, { models: { defaultProvider: "ollama:none" } });
    await connect();
    mac.write("Hello");
    await check();
    await check();
    expect(mac.sent.map(({ message }) => message)).toEqual(["I could not answer this. Solum says why under Connections."]);
    expect((await channel()).problem).toContain("A message got no answer.");
  });

  it("answers nothing that was written while it was off or after it was disconnected", async () => {
    await connect();
    expect((await call("PATCH", "/api/settings", { connections: { enabledChannels: [] } })).status).toBe(200);
    mac.write("While off");
    await check();
    expect(await channel()).toMatchObject({ configured: true, enabled: false });
    expect((await call("PATCH", "/api/settings", { connections: { enabledChannels: ["imessage"] } })).status).toBe(200);
    await check();
    expect(mac.sent).toEqual([]);
    mac.write("While on");
    await check();
    expect(mac.sent).toHaveLength(1);
    expect((await call("DELETE", "/api/channels/imessage")).status).toBe(200);
    expect((await call("DELETE", "/api/channels/imessage")).status).toBe(404);
    mac.write("After");
    await check();
    expect(mac.sent).toHaveLength(1);
    expect(await readFile(path.join(workspaceDir, "credentials.json"), "utf8")).toBe("{}");
    expect(getSettings(ctx.db).connections.enabledChannels).toEqual([]);
  });

  it("drops an answer when the user switches the chat off meanwhile, and lets only one Solum answer", async () => {
    await connect();
    mac.write("Hello");
    const search = ctx.memoryHub.search.bind(ctx.memoryHub);
    vi.spyOn(ctx.memoryHub, "search").mockImplementationOnce(async (...args) => {
      const other = await createSolumContext({ workspaceDir, port: 0 });
      await other.channels.run(new AbortController().signal);
      other.db.close();
      updateSettings(ctx.db, { connections: { enabledChannels: [] } });
      return search(...args);
    });
    await check();
    expect(mac.sent).toEqual([]);
  });

  it("asks again for a message when Solum stops while a model is answering", async () => {
    await connect();
    mac.write("Hello");
    const stop = new AbortController();
    const search = ctx.memoryHub.search.bind(ctx.memoryHub);
    vi.spyOn(ctx.memoryHub, "search").mockImplementationOnce(async (...args) => { stop.abort(); return search(...args); });
    await check(stop.signal);
    expect(mac.sent).toEqual([]);
    await check();
    expect(mac.sent).toHaveLength(1);
  });
});
