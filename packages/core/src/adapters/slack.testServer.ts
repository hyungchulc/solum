import { createHash } from "node:crypto";
import http from "node:http";
import type { Socket } from "node:net";
import type { SlackPlace } from "./slack.js";

/** Made up. No real Slack has them. */
export const BOT_TOKEN = "xoxb-made-up-bot-token", APP_TOKEN = "xapp-1-made-up-app-token", TOKENS = `${BOT_TOKEN} ${APP_TOKEN}`;
export const TEAM = "T0MADEUP", BOT = "U0BOT", OWNER = "U0OWNER", DM = "D0OWNER", CHAT = `${TEAM}/${DM}`;

export interface Row { type: string; user?: string; text: string; ts: string; thread_ts?: string; latest_reply?: string; subtype?: string; bot_id?: string; files?: object[]; attachments?: object[]; channel: string }
type Answer = { status?: number; headers?: Record<string, string>; body: unknown };

/** One text frame of a server, which is never masked. */
function frame(text: string, opcode = 1) {
  const body = Buffer.from(text), { length } = body;
  const head = length < 126 ? Buffer.from([0x80 | opcode, length]) : length < 65536 ? Buffer.from([0x80 | opcode, 126, length >> 8, length & 255]) : Buffer.alloc(10);
  if (length >= 65536) { head[0] = 0x80 | opcode; head[1] = 127; head.writeBigUInt64BE(BigInt(length), 2); }
  return Buffer.concat([head, body]);
}

export class Line {
  readonly acks: string[] = [];
  open = true;
  private rest = Buffer.alloc(0);

  constructor(private readonly socket: Socket) {
    socket.on("data", (chunk) => { this.rest = Buffer.concat([this.rest, chunk]); this.read(); });
    socket.on("close", () => { this.open = false; });
    socket.on("error", () => { this.open = false; });
  }

  /** The short masked frames that a client sends. */
  private read() {
    while (this.rest.length >= 2) {
      const opcode = this.rest[0]! & 15, small = this.rest[1]! & 127, at = small === 126 ? 4 : 2, length = small === 126 ? this.rest.readUInt16BE(2) : small;
      if (this.rest.length < at + 4 + length) return;
      const mask = this.rest.subarray(at, at + 4), body = Buffer.from(this.rest.subarray(at + 4, at + 4 + length)).map((byte, i) => byte ^ mask[i % 4]!);
      this.rest = this.rest.subarray(at + 4 + length);
      if (opcode === 1) this.acks.push((JSON.parse(Buffer.from(body).toString()) as { envelope_id: string }).envelope_id);
      if (opcode === 8) { this.socket.end(frame("", 8)); this.open = false; }
    }
  }

  send(message: unknown) { this.socket.write(frame(typeof message === "string" ? message : JSON.stringify(message))); }
  /** As when the network goes away. */
  cut() { this.open = false; this.socket.destroy(); }
}

/** Answers like slack.com: the Web API over HTTP and Socket Mode over a WebSocket, both on 127.0.0.1. */
export class FakeSlack {
  rows: Row[] = [];
  lines: Line[] = [];
  calls: { method: string; token: string; params: Record<string, string> }[] = [];
  /** What a method answers instead, for as long as it returns something. */
  answers: Record<string, (params: Record<string, string>) => Answer | undefined | Promise<Answer | undefined>> = {};
  chats: Record<string, unknown>[] = [{ id: DM, is_im: true, user: OWNER }, { id: "D0OTHER", is_im: true, user: "U0OTHER" }];
  hello = true;
  app = "A0MADEUP";
  /** Slack may send less than was asked for. */
  page = 200;
  /** Whether new messages go out over the connection. */
  delivers = true;
  socketUrl = () => `${this.url.replace("http", "ws")}/link/?ticket=made-up`;
  private count = 0;
  private seconds = Math.floor(Date.now() / 1000);

  readonly server = http.createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const method = req.url!.slice("/api/".length), params = Object.fromEntries(new URLSearchParams(raw)), token = (req.headers.authorization ?? "").slice("Bearer ".length);
    this.calls.push({ method, token, params });
    const { status = 200, headers = {}, body } = await this.answers[method]?.(params) ?? this.answer(method, token, params);
    res.writeHead(status, { "Content-Type": "application/json", ...headers });
    res.end(typeof body === "string" ? body : JSON.stringify(body));
  });

  constructor() {
    this.server.on("upgrade", (req, socket) => {
      const accept = createHash("sha1").update(`${req.headers["sec-websocket-key"]}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64");
      socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
      const line = new Line(socket as Socket);
      this.lines.push(line);
      if (this.hello) line.send({ type: "hello", num_connections: 1, debug_info: { host: "made-up" }, connection_info: { app_id: this.app } });
    });
  }

  private answer(method: string, token: string, { channel, latest, oldest, limit, ts, text, thread_ts, cursor }: Record<string, string>): Answer {
    if (token !== (method === "apps.connections.open" ? APP_TOKEN : BOT_TOKEN)) return { body: { ok: false, error: "invalid_auth" } };
    const inChat = this.rows.filter((row) => row.channel === channel).sort((a, b) => a.ts < b.ts ? 1 : -1);
    const strip = ({ channel: _, ...row }: Row) => ({ ...row, ...(() => {
      const replies = inChat.filter((reply) => reply.thread_ts === row.ts && reply.ts !== row.ts);
      return replies.length ? { thread_ts: row.ts, reply_count: replies.length, latest_reply: replies[0]!.ts } : {};
    })() });
    switch (method) {
      case "auth.test": return { body: { ok: true, team: "Made up", team_id: TEAM, user: "solum", user_id: BOT, bot_id: "B0BOT" } };
      case "apps.connections.open": return { body: { ok: true, url: this.socketUrl() } };
      case "conversations.list": return { body: { ok: true, channels: this.chats, response_metadata: { next_cursor: "" } } };
      case "conversations.info": {
        const found = this.chats.find(({ id }) => id === channel);
        return { body: found ? { ok: true, channel: found } : { ok: false, error: "channel_not_found" } };
      }
      case "conversations.history": {
        const rows = inChat.filter((row) => (!row.thread_ts || row.thread_ts === row.ts || row.subtype === "thread_broadcast") && (!latest || row.ts < latest));
        return { body: { ok: true, messages: rows.slice(0, Number(limit)).map(strip), has_more: rows.length > Number(limit) } };
      }
      case "conversations.replies": {
        const rows = inChat.filter((row) => row.ts === ts || (row.thread_ts === ts && (!oldest || row.ts > oldest))).reverse();
        const at = Number(cursor ?? 0), end = at + Math.min(this.page, Number(limit));
        const more = rows.length > end;
        return { body: { ok: true, messages: rows.slice(at, end).map(strip), has_more: more, ...(more && { response_metadata: { next_cursor: String(end) } }) } };
      }
      case "chat.postMessage": {
        const row = this.row(text!, { user: BOT, bot_id: "B0BOT", channel, ...(thread_ts && { thread_ts }) });
        this.rows.push(row);
        this.deliver(row);
        return { body: { ok: true, channel, ts: row.ts } };
      }
      default: return { body: { ok: false, error: "unknown_method" } };
    }
  }

  get url() { return `http://127.0.0.1:${(this.server.address() as { port: number }).port}`; }
  /** For the connector: the same as for Slack, but on this computer. */
  get place(): SlackPlace { return { api: `${this.url}/api`, allows: ({ protocol, host }) => protocol === "ws:" && host === new URL(this.url).host }; }
  get line() { return this.lines.at(-1)!; }
  get sent() { return this.calls.filter(({ method }) => method === "chat.postMessage").map(({ params }) => params); }
  times(method: string) { return this.calls.filter((call) => call.method === method).length; }

  row(text: string, extra: Partial<Row> = {}): Row {
    // Always later than the one before, as in Slack.
    this.seconds = Math.max(this.seconds, Math.floor(Date.now() / 1000));
    return { type: "message", user: OWNER, text, ts: `${this.seconds + 1}.${String(++this.count).padStart(6, "0")}`, channel: DM, ...extra };
  }

  envelope({ channel, ...row }: Row, { id = `e${this.calls.length}-${row.ts}`, ...payload }: { id?: string; [key: string]: unknown } = {}) {
    return { type: "events_api", envelope_id: id, accepts_response_payload: false, payload: { type: "event_callback", team_id: TEAM, api_app_id: "A0MADEUP", event_id: `Ev${row.ts}`, event: { ...row, channel, channel_type: "im", event_ts: row.ts }, ...payload } };
  }

  deliver(row: Row, extra: { id?: string; [key: string]: unknown } = {}) {
    if (this.delivers && this.lines.at(-1)?.open) this.line.send(this.envelope(row, extra));
  }

  /** Somebody writes it in Slack. */
  write(text: string, extra: Partial<Row> = {}) {
    const row = this.row(text, extra);
    this.rows.push(row);
    this.deliver(row);
    return row;
  }

  listen = () => new Promise<void>((resolve) => this.server.listen(0, "127.0.0.1", resolve));
  close() {
    for (const line of this.lines) line.cut();
    this.server.closeAllConnections();
    return new Promise((resolve) => this.server.close(resolve));
  }
}
