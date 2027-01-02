import { createHash } from "node:crypto";
import http from "node:http";
import https from "node:https";
import type { Socket } from "node:net";
import { BRIDGE_PORT, DEVICE_KINDS, DEVICE_RIGHTS, DeviceFileRefusal, DeviceRecordRefusal, reasonOf, textOf, told, type DeviceDoor, type DeviceFileWhy, type DeviceRecordChange, type DeviceRecordWhy, type DeviceRight, type Devices, type SolumText } from "@solum/core";
import { ChatRefused, type DeviceChat } from "./deviceChat.js";
import { HOME_LIMITS, HomeDoor, type HomeDoorStatus } from "./homeDoor.js";
import { Brake, INBOX_SERVER_LIMITS, readBody, Refused } from "./inboxServer.js";
import type { DevicesAwake } from "./devicesAwake.js";
import { validTimeZone } from "./questionClock.js";
import { asObject, InputError, optBoolean, optCount, optEnum, optString, optStrings, reqString, type Input } from "./validate.js";

/** Connections, times and tries are those of the inbox for agents. */
const { connections: MOST, headersMs, requestMs, connectionMs, wrong, requests } = INBOX_SERVER_LIMITS;
/** Only for a part of a file, and only when its token is good. It may take long, but not stand still. */
export const FILE_PART_MS = { whole: 10 * 60_000, still: 30_000 } as const;
const HOUR = 60 * 60_000;
type Known = NonNullable<ReturnType<Devices["whose"]>>;

/** All that a paired device can do, each with the right that it needs. What is not here does not exist for it. */
/** The files and the chat have more than one route each, below. */
const ROUTES: Record<string, { method: "GET" | "POST"; right: DeviceRight; run(devices: Devices, device: Known, body: Input, query: Input): object }> = {
  "/v1/note": { method: "POST", right: "note", run: (devices, device, body) => devices.writeNote(device, { text: reqString(body, "text"), key: reqString(body, "key") }) },
  "/v1/today": { method: "GET", right: "today", run: (devices, device, _body, query) => devices.dueToday(device, zoneOf(query)) },
  "/v1/ahead": { method: "GET", right: "ahead", run: (devices, device, _body, query) => devices.ahead(device, zoneOf(query)) },
  "/v1/files": {
    method: "POST", right: "files", run: (devices, device, body) => {
      const { size } = body;
      if (typeof size !== "number") throw new InputError("size must be a number.");
      return devices.startFile(device, { key: reqString(body, "key"), name: reqString(body, "name"), size, text: optString(body, "text"), note: optString(body, "note"), keepPlace: optBoolean(body, "keepPlace"), spoken: optBoolean(body, "spoken") });
    },
  },
  "/v1/done": {
    method: "POST", right: "done", run: (devices, device, body) => {
      const done = optBoolean(body, "done");
      if (done === undefined) throw new InputError("done is required.");
      return devices.checkOff(device, { id: reqString(body, "id"), done, key: reqString(body, "key") });
    },
  },
};

/** One file that is on its way: how far it is, the next part of it, its end, or that it is not to come any more. */
const FILE = /^\/v1\/files\/([0-9a-f]{32})(\/done)?$/;
const FILE_STATUS: Record<DeviceFileWhy, number> = { gone: 404, offset: 409, damaged: 409, too_large: 413, place: 415, too_many: 429, day_full: 429, no_room: 507 };

/** One record. What stands there is only an id, whatever it is. */
const RECORD = /^\/v1\/records\/([^/]+)$/;
const RECORD_STATUS: Record<DeviceRecordWhy, number> = { gone: 404, not_now: 409, changed: 409, read_only: 409, not_whole: 409, tag: 409 };

/** An app that is newer than this Solum hears what it can ask for. */
class UnknownRight extends InputError {}
/** Refused as a whole, so the user is never asked for less than the device wanted. */
function rightsOf(body: Input): DeviceRight[] {
  const may = optStrings(body, "may") ?? [];
  if (may.some((right) => !(DEVICE_RIGHTS as readonly string[]).includes(right))) throw new UnknownRight(`A device can ask for: ${DEVICE_RIGHTS.join(", ")}.`);
  return may as DeviceRight[];
}

/** The same for no token, a wrong one, a used code and a device that was ended, so that a stranger learns nothing from it. */
const unknown = () => new Refused(401, "This needs a good token.", { "WWW-Authenticate": "Bearer" });

export interface DeviceDoorStatus extends DeviceDoor {
  /** Whether it takes requests now. */
  open: boolean;
  problem?: { error: string; text?: SolumText };
  /** Requests without a good token or code since solumd started. */
  refused: number;
  /** How many questions of devices came in the last 24 hours. */
  asked: number;
  /** Whether Solum keeps this computer awake now. Missing where it cannot. */
  keepsAwake?: boolean;
  /** The way in from the network at home. Missing while it is switched off. */
  home?: HomeDoorStatus;
}
/** The way that a request has come. `host` is what it must have as its address, and `strangers` counts the bad ones of who sent it. */
interface Way { server: http.Server; host?: string; strangers: Brake }

/**
 * The way in for the user's own devices, on a port of its own of this computer. The user leads a private address there, such as with
 * Tailscale Serve. So the app and `/api` cannot be reached through it, and neither can a device come in through the public address of
 * the inbox for agents. It listens only while the user lets devices in. With `HomeDoor` it takes the same requests from the network at home,
 * once the user has said yes to that too.
 */
export class DeviceServer {
  private server?: http.Server;
  private problem?: Error;
  private closed = false;
  private refused = 0;
  private last: Promise<unknown> = Promise.resolve();
  private readonly strangers = new Brake(wrong);
  private readonly brakes = new Map<string, Brake>();
  /** The connections, oldest first, and the device that has shown its token on one. */
  private readonly connections = new Map<Socket, string | undefined>();
  /** When a connection is cut off: `whole`, and `asked` while its request is still coming. */
  private readonly clocks = new WeakMap<Socket, { whole?: NodeJS.Timeout; asked?: NodeJS.Timeout }>();
  private tidy?: NodeJS.Timeout;
  /** Tests wait shorter. */
  partMs: { whole: number; still: number } = FILE_PART_MS;
  /** The Home chat. It needs the whole of solumd, so it comes after this. */
  chat?: DeviceChat;
  readonly home: HomeDoor;

  constructor(private readonly devices: Devices, /** The port of the app. */ private readonly taken: () => number, private readonly awake: DevicesAwake) {
    this.home = new HomeDoor(devices, {
      port: () => (!this.closed && this.server ? this.devices.door().port : undefined), oneByOne: (work) => this.oneByOne(work),
      // TLS 1.3 only: with it, who listens in the network does not even see the certificate.
      make: (tls) => this.serve(https.createServer({ ...this.times(), ...tls, minVersion: "TLSv1.3", handshakeTimeout: HOME_LIMITS.handshakeMs, ALPNProtocols: ["http/1.1"] }), "secureConnection").on("tlsClientError", (_, socket) => socket.destroy()),
    });
  }

  status(): DeviceDoorStatus {
    const text = textOf(this.problem), home = this.home.status();
    return { ...this.devices.door(), open: !!this.server, refused: this.refused, asked: this.devices.questions.today(), ...(this.awake.possible && { keepsAwake: this.awake.on }), ...(home && { home }), ...(this.problem && { problem: { error: this.problem.message, ...(text && { text }) } }) };
  }

  /** Only solumd calls this, when it starts. A problem is shown to the user and stops nothing else. */
  start(): Promise<void> {
    // Also while the door is closed. After a restore, this is where files go that were on their way before it.
    const sweep = () => { try { this.devices.files.sweep(); } catch (error) { console.error(`Files that devices did not finish could not be removed yet: ${(error as Error).message}`); } };
    if (!this.closed) { sweep(); this.tidy ??= setInterval(sweep, HOUR).unref(); }
    return this.oneByOne(async () => {
      const { enabled, port } = this.devices.door();
      if (enabled) await this.open(port).catch((error: Error) => { this.problem = error; });
      this.stayAwake();
    }).then(() => (this.closed ? undefined : this.home.start()));
  }

  /** What is not given stays as it is when its turn comes, so another window that has closed the door is not overruled. */
  change(change: Partial<DeviceDoor>): Promise<void> {
    return this.oneByOne(async () => {
      const before = this.devices.door(), { enabled, port } = { ...before, ...change };
      if ((enabled || port !== before.port) && (!Number.isInteger(port) || port < 1024 || port > 65_535 || port === this.taken() || port === BRIDGE_PORT)) throw told(TypeError, "Choose a port from 1024 to 65535 that Solum does not use for something else.");
      if (enabled) await this.open(port);
      // The network at home needs a new yes when the door opens again.
      else { this.shut(); this.home.off(); }
      this.devices.setDoor(change);
      this.problem = undefined;
      await this.home.settle();
      this.stayAwake();
    });
  }

  /** The token is worth nothing from here on, and what the device has open or on its way is cut off. */
  end(id: string): boolean {
    const ended = this.devices.end(id);
    this.brakes.delete(id);
    for (const [socket, device] of this.connections) if (device === id) socket.destroy();
    this.home.cut(id);
    return ended;
  }

  /** Closes the way from the network at home, and nothing else. */
  homeOff(): Promise<void> { return this.oneByOne(async () => this.home.off()); }

  /** The code for pairing, with the ways that are open now. */
  newCode() { return this.devices.newCode(this.home.reach()); }

  async close(): Promise<void> {
    this.closed = true;
    clearInterval(this.tidy);
    this.shut(); this.home.stop();
    await this.last;
    this.shut(); this.home.stop();
  }

  private oneByOne(work: () => Promise<void>): Promise<void> {
    const next = this.last.then(work);
    this.last = next.catch(() => {});
    return next;
  }

  private shut() {
    this.server?.close();
    this.server = undefined;
    this.stayAwake();
    for (const socket of this.connections.keys()) socket.destroy();
  }

  /** Only while a device can come in. */
  private stayAwake() { this.awake.for("devices", !this.closed && !!this.server && this.devices.door().awake); }

  private async open(port: number) {
    const address = this.server?.address();
    if (address && typeof address === "object" && address.port === port) return;
    const server = this.serve(http.createServer(this.times()), "connection");
    await new Promise<void>((resolve, reject) => {
      server.once("error", (error: NodeJS.ErrnoException) => reject(error.code === "EADDRINUSE" ? told(Error, "Another program uses port {port}. Choose another one.", { port })
        : told(Error, "The port for devices could not be opened: {reason}", { reason: reasonOf(error) })));
      server.listen(port, "127.0.0.1", resolve);
    });
    server.removeAllListeners("error").on("error", (error) => console.error(`The port for devices: ${error.message}`));
    this.shut();
    if (this.closed) server.close();
    else this.server = server;
  }

  /** Node has one time for all requests, so it is the one of a part of a file. `watched` and `handle` cut off every other one much earlier. */
  private times() { return { headersTimeout: headersMs, requestTimeout: this.partMs.whole, connectionsCheckingInterval: 1_000, maxHeaderSize: 16_384 }; }

  private serve<S extends http.Server>(server: S, begins: "connection" | "secureConnection"): S {
    // So that a tunnel that keeps connections cannot mix two devices, and ending one cuts off only its own.
    server.maxRequestsPerSocket = 1;
    // How many come in from the network at home is counted there.
    server.on(begins, (socket: Socket) => void (begins === "connection" ? this.take(socket) : this.watched(socket))).on("request", (req, res) => void this.handle(req, res, server));
    return server;
  }

  /** The oldest goes when a place is needed, strangers first. */
  private take(socket: Socket) {
    if (this.connections.size >= MOST) {
      const all = [...this.connections], [oldest] = all.find(([, device]) => !device) ?? all[0]!;
      oldest.destroy();
      this.connections.delete(oldest);
    }
    this.connections.set(socket, undefined);
    this.watched(socket).on("close", () => this.connections.delete(socket));
  }

  private watched(socket: Socket): Socket {
    const clocks = { whole: setTimeout(() => socket.destroy(), connectionMs), asked: undefined };
    this.clocks.set(socket, clocks);
    return socket.on("error", () => {}).on("close", () => { clearTimeout(clocks.whole); clearTimeout(clocks.asked); });
  }

  /** Another end for this connection. `still` is how long nothing may come. */
  private clock(socket: Socket, whole: number, still = 0) {
    const clocks = this.clocks.get(socket)!;
    clearTimeout(clocks.whole); clearTimeout(clocks.asked);
    clocks.whole = setTimeout(() => socket.destroy(), whole);
    socket.setTimeout(still, still ? () => socket.destroy() : undefined);
  }

  private isOpen({ server }: Way) { return this.server === server || this.home.has(server); }

  private async handle(req: http.IncomingMessage, res: http.ServerResponse, server: http.Server) {
    const home = this.home.wayOf(server, req.socket), way: Way = { server, strangers: this.strangers, ...home };
    // Closed in the moment in which it came.
    if (!home && this.server !== server) { req.socket.destroy(); return; }
    let status = 200, body: object, headers: http.OutgoingHttpHeaders = {};
    const clocks = this.clocks.get(req.socket)!, over = setTimeout(() => {
      if (res.headersSent) req.socket.destroy();
      else req.socket.end("HTTP/1.1 408 Request Timeout\r\nConnection: close\r\n\r\n", () => req.socket.destroy());
    }, requestMs);
    clocks.asked = over;
    req.once("end", () => clearTimeout(over));
    try {
      body = await this.answer(req, way);
    } catch (error) {
      if (!this.isOpen(way) || req.socket.destroyed) { req.socket.destroy(); return; }
      if (error instanceof Refused) ({ status, headers } = error);
      else if (error instanceof DeviceFileRefusal) {
        status = FILE_STATUS[error.why];
        if (error.more.again !== undefined) headers = { "Retry-After": `${Math.ceil(error.more.again / 1000)}` };
      } else if (error instanceof DeviceRecordRefusal) status = RECORD_STATUS[error.why];
      else if (error instanceof InputError || error instanceof TypeError) status = 400;
      else { console.error(error); status = 500; }
      body = { error: status === 500 ? "Internal error." : (error as Error).message, ...(error instanceof UnknownRight && { knows: DEVICE_RIGHTS }),
        ...(error instanceof DeviceFileRefusal && { why: error.why, ...(error.more.at !== undefined && { at: error.more.at }) }), ...(error instanceof ChatRefused && error.said),
        ...(error instanceof DeviceRecordRefusal && { why: error.why, ...error.more }) };
    }
    const text = JSON.stringify(body), always = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", Connection: "close" };
    // The device has kept the answer with this mark, so it need not come again over a phone line when nothing is different.
    const mark = status === 200 && req.method === "GET" ? `"${createHash("sha256").update(text).digest("base64url")}"` : undefined, same = mark !== undefined && marksOf(req).includes(mark);
    if (same) res.writeHead(304, { ...always, ETag: mark });
    else res.writeHead(status, { ...headers, ...(mark && { ETag: mark }), ...always, "Content-Type": "application/json; charset=utf-8", "Content-Length": Buffer.byteLength(text) }).write(text);
    // What is still coming is not kept, but read before the connection ends. A system that ends one with something unread takes the answer away
    // from the other side, and Windows always does.
    const end = () => res.end();
    if (req.complete) end(); else req.once("end", end).once("close", end);
    req.resume();
  }

  /** Counts a try that was no good. After too many in a minute, others wait. A good token or code is never held up by that. */
  private stranger({ strangers }: Way, why: Error = unknown()): Error {
    this.refused++;
    return strangers.hit() ? new Refused(429, "Too many requests without a good token.", { "Retry-After": "60" }) : why;
  }

  private async answer(req: http.IncomingMessage, way: Way): Promise<object> {
    // The app on the device is no browser. So no page in one can try anything here, wherever it comes from.
    if (req.headers.origin !== undefined || req.headers["sec-fetch-site"] !== undefined) throw this.stranger(way, new Refused(403, "This address is not for browsers."));
    if (!this.isMine(req.headers.host, way)) throw this.stranger(way, new Refused(403, "This is not the address of this computer for devices."));
    const target = `http://127.0.0.1${req.url}`, url = URL.canParse(target) ? new URL(target) : undefined, path = url?.pathname ?? "";
    if (path === "/v1/pair") return this.pair(req, way);

    const token = /^Bearer +([\w-]{20,200})$/i.exec(req.headers.authorization ?? "")?.[1], device = token && this.devices.whose(token);
    if (!device) throw this.stranger(way);
    if (way.host) this.home.knows(req.socket, device.id); else this.connections.set(req.socket, device.id);
    let brake = this.brakes.get(device.id);
    if (!brake) this.brakes.set(device.id, brake = new Brake(requests));
    if (brake.hit()) throw new Refused(429, "Too many requests. Wait a minute.", { "Retry-After": "60" });
    if (path === "/v1/device") {
      only(req, "GET");
      return device.waits ? { state: "waiting" } : this.standing(device);
    }
    if (device.waits) throw new Refused(403, "The user has not said yes yet.");
    const file = FILE.exec(path);
    if (file) return this.file(req, way, token!, device, file[1]!, !!file[2]);
    if (path === "/v1/chat" || path.startsWith("/v1/chat/")) return this.talk(req, way, token!, device, path);
    if (path === "/v1/records" || path.startsWith("/v1/records/")) return this.records(req, way, token!, device, path);
    const route = Object.hasOwn(ROUTES, path) ? ROUTES[path] : undefined, wishes = path === "/v1/rights";
    if (!route && !wishes) throw new Refused(404, "There is nothing here.");
    only(req, route?.method ?? "POST");
    const body = req.method === "POST" ? jsonOf(await readBody(req)) : {};
    // After this line, nothing waits before it is done. Asking for a right needs none.
    const now = this.isStill(way, token!, device, route?.right);
    const query = url ? Object.fromEntries(url.searchParams) : {};
    return route ? route.run(this.devices, now, body, query) : this.wish(now, body);
  }

  /** The user can have ended the device, taken the right or closed the door since the request began. */
  private isStill(way: Way, token: string, { id }: Known, right?: DeviceRight, seen = true): Known {
    if (!this.isOpen(way)) throw new Refused(503, "The door for devices is closed.");
    const now = this.devices.whose(token);
    if (now?.id !== id) throw this.stranger(way);
    if (right && !now.may.includes(right)) throw new Refused(403, "The user has not allowed this device to do that.");
    if (right && seen) this.devices.seen(id);
    return now;
  }

  private async talk(req: http.IncomingMessage, way: Way, token: string, device: Known, path: string): Promise<object> {
    if (!this.chat) throw new Refused(404, "There is nothing here.");
    const body = req.method === "POST" ? jsonOf(await readBody(req)) : {}, gone = new AbortController(), left = () => gone.abort();
    req.socket.once("close", left);
    try {
      const query = Object.fromEntries(new URL(`http://127.0.0.1${req.url}`).searchParams);
      return await this.chat.answer({ method: req.method!, path, query, body, still: () => this.isStill(way, token, device, "chat", false), gone: gone.signal });
    } finally { req.socket.off("close", left); }
  }

  private async records(req: http.IncomingMessage, way: Way, token: string, device: Known, path: string): Promise<object> {
    const { records } = this.devices, given = RECORD.exec(path)?.[1], still = (right: DeviceRight) => this.isStill(way, token, device, right, false);
    if (path !== "/v1/records" && given === undefined) throw new Refused(404, "There is nothing here.");
    only(req, ...(given === undefined ? ["GET"] : ["GET", "POST"]));
    const body = req.method === "POST" ? jsonOf(await readBody(req)) : undefined, now = still("records");
    // To change something, a device has to be allowed to read it as well.
    if (body) still("change");
    this.devices.seen(now.id, 60_000);
    if (given === undefined) {
      const query = Object.fromEntries(new URL(`http://127.0.0.1${req.url}`).searchParams);
      return records.list(now, { words: optString(query, "q"), kind: optEnum(query, "kind", DEVICE_KINDS), after: optString(query, "after"), limit: optCount(query, "limit") }, () => still("records"));
    }
    let id = given;
    // One that is not written well is no record either.
    try { id = decodeURIComponent(given); } catch { /* As it came. */ }
    if (!body) return records.one(now, id);
    return { state: "changed", record: this.devices.changeRecord(now, { id, version: reqString(body, "version"), change: changeOf(body), key: reqString(body, "key") }) };
  }

  private async file(req: http.IncomingMessage, way: Way, token: string, device: Known, id: string, done: boolean): Promise<object> {
    const { files } = this.devices, { socket } = req;
    if (done) {
      only(req, "POST");
      const body = jsonOf(await readBody(req)), { size } = body, sha256 = reqString(body, "sha256");
      if (typeof size !== "number" || !/^[0-9a-f]{64}$/i.test(sha256)) throw new InputError("size and sha256 must be those of the whole file.");
      const now = this.isStill(way, token, device, "files");
      // To read a large file once more takes a moment.
      this.clock(socket, this.partMs.whole);
      return files.finish(now, id, { size, sha256 }, () => this.isOpen(way));
    }
    only(req, "GET", "PUT", "DELETE");
    const now = this.isStill(way, token, device, "files");
    if (req.method === "GET") return files.state(now, id);
    if (req.method === "DELETE") { files.cancel(now, id); return { id, state: "gone" }; }
    const at = Number(/^\d{1,12}$/.exec(new URL(`http://127.0.0.1${req.url}`).searchParams.get("at") ?? "")?.[0] ?? NaN);
    if (Number.isNaN(at)) throw new InputError("at must say from which byte on this is.");
    this.clock(socket, this.partMs.whole, this.partMs.still);
    try {
      // The connection stays when a part is refused, so that the device hears why.
      return await files.take(now, id, at, { bytes: req.iterator({ destroyOnReturn: false }), stop: () => socket.destroy() });
    } finally { this.clock(socket, connectionMs); }
  }

  /** How it stands with a device that is let in. */
  private standing({ id, name, may }: Known): object {
    const wish = this.devices.wishes().find(({ device }) => device === id);
    // Both ways in, so that a device that came by one finds the other, and the new address when the router has given out another one.
    const home = this.home.reach(), { address } = this.devices.door();
    return { state: "allowed", name, may, knows: DEVICE_RIGHTS, ...(home && { reach: { ...(address && { address }), home: home.at, key: home.key } }), ...(wish && { asks: wish.more, until: wish.until }) };
  }

  private wish(device: Known, body: Input): object {
    const wanted = rightsOf(body);
    if (!wanted.length) throw new InputError("may must have something that the device wants to do.");
    this.devices.seen(device.id);
    const { again } = this.devices.wish(device.id, wanted);
    if (again !== undefined) throw new Refused(429, "The user has not said yes to that, and is not asked again so soon.", { "Retry-After": `${Math.ceil(again / 1000)}` });
    return this.standing(device);
  }

  private async pair(req: http.IncomingMessage, way: Way): Promise<object> {
    only(req, "POST");
    const raw = await readBody(req);
    if (!this.isOpen(way)) throw new Refused(503, "The door for devices is closed.");
    try {
      // The rights are looked at before the code, so that a wrong one does not use it up.
      const body = jsonOf(raw), may = rightsOf(body), asked = this.devices.ask(reqString(body, "secret"), { name: reqString(body, "name"), may });
      if (asked) return { state: "waiting", ...asked };
    } catch (error) { throw this.stranger(way, error as Error); }
    throw this.stranger(way);
  }

  /** The name in the address that the user gave, or from the network at home the very numbers. A website whose name leads to this computer has another one. */
  private isMine(host: string | undefined, way: Way): boolean {
    if (way.host) return host === way.host;
    const { address } = this.devices.door(), url = `http://${host}`;
    return !!address && host !== undefined && URL.canParse(url) && new URL(url).hostname === new URL(address).hostname;
  }
}

function only({ method: used }: http.IncomingMessage, ...methods: string[]) {
  if (!methods.includes(used!)) throw new Refused(405, `Use ${methods.join(" or ")}.`, { Allow: methods.join(", ") });
}

/** The time zone that a phone named for the lists, or else the computer's. A zone that Solum does not know is refused. */
function zoneOf(query: Input): string | undefined {
  const timeZone = optString(query, "timeZone");
  if (timeZone !== undefined && !validTimeZone(timeZone)) throw new InputError("timeZone must be an IANA time zone, such as America/New_York.");
  return timeZone;
}

/** Null for `dueAt` is no day. What each field can be, `DeviceRecords` says. */
function changeOf(body: Input): DeviceRecordChange {
  const change = asObject(body.change, "change");
  for (const [name, value] of Object.entries(change)) if (value === null && name !== "dueAt") throw new InputError(`${name} cannot be null.`);
  for (const name of ["title", "body", "status", "priority", "dueAt"]) optString(change, name);
  optStrings(change, "tags");
  return change as DeviceRecordChange;
}

/** A proxy on the way that packs answers marks an ETag as weak. */
const marksOf = (req: http.IncomingMessage) => (req.headers["if-none-match"] ?? "").split(",").map((mark) => mark.trim().replace(/^W\//, ""));

function jsonOf(raw: string): Input {
  let body: unknown;
  try { body = JSON.parse(raw); } catch { throw new InputError("The body is not valid JSON."); }
  return asObject(body, "The body");
}
