import { createHash } from "node:crypto";
import http from "node:http";
import type { Socket } from "node:net";
import { BRIDGE_PORT, DEVICE_RIGHTS, reasonOf, textOf, told, type DeviceDoor, type DeviceRight, type Devices, type SolumText } from "@solum/core";
import { Brake, INBOX_SERVER_LIMITS, readBody, Refused } from "./inboxServer.js";
import { asObject, InputError, optBoolean, optStrings, reqString, type Input } from "./validate.js";

/** Connections, times and tries are those of the inbox for agents. */
const { connections: MOST, headersMs, requestMs, connectionMs, wrong, requests } = INBOX_SERVER_LIMITS;
type Known = NonNullable<ReturnType<Devices["whose"]>>;

/** All that a paired device can do, each with the right that it needs. What is not here does not exist for it. */
const ROUTES: Record<string, { method: "GET" | "POST"; right: DeviceRight; run(devices: Devices, device: Known, body: Input): object }> = {
  "/v1/note": { method: "POST", right: "note", run: (devices, device, body) => devices.writeNote(device, { text: reqString(body, "text"), key: reqString(body, "key") }) },
  "/v1/today": { method: "GET", right: "today", run: (devices, device) => devices.dueToday(device) },
  "/v1/ahead": { method: "GET", right: "ahead", run: (devices, device) => devices.ahead(device) },
  "/v1/done": {
    method: "POST", right: "done", run: (devices, device, body) => {
      const done = optBoolean(body, "done");
      if (done === undefined) throw new InputError("done is required.");
      return devices.checkOff(device, { id: reqString(body, "id"), done, key: reqString(body, "key") });
    },
  },
};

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
}

/**
 * The way in for the user's own devices, on a port of its own of this computer. The user leads a private address there, such as with
 * Tailscale Serve. So the app and `/api` cannot be reached through it, and neither can a device come in through the public address of
 * the inbox for agents. It listens only while the user lets devices in.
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

  constructor(private readonly devices: Devices, /** The port of the app. */ private readonly taken: () => number) {}

  status(): DeviceDoorStatus {
    const text = textOf(this.problem);
    return { ...this.devices.door(), open: !!this.server, refused: this.refused, ...(this.problem && { problem: { error: this.problem.message, ...(text && { text }) } }) };
  }

  /** Only solumd calls this, when it starts. A problem is shown to the user and stops nothing else. */
  start(): Promise<void> {
    return this.oneByOne(async () => {
      const { enabled, port } = this.devices.door();
      if (enabled) await this.open(port).catch((error: Error) => { this.problem = error; });
    });
  }

  /** What is not given stays as it is when its turn comes, so another window that has closed the door is not overruled. */
  change(change: Partial<DeviceDoor>): Promise<void> {
    return this.oneByOne(async () => {
      const before = this.devices.door(), { enabled, port } = { ...before, ...change };
      if ((enabled || port !== before.port) && (!Number.isInteger(port) || port < 1024 || port > 65_535 || port === this.taken() || port === BRIDGE_PORT)) throw told(TypeError, "Choose a port from 1024 to 65535 that Solum does not use for something else.");
      if (enabled) await this.open(port);
      else this.shut();
      this.devices.setDoor(change);
      this.problem = undefined;
    });
  }

  /** The token is worth nothing from here on, and what the device has open or on its way is cut off. */
  end(id: string): boolean {
    const ended = this.devices.end(id);
    this.brakes.delete(id);
    for (const [socket, device] of this.connections) if (device === id) socket.destroy();
    return ended;
  }

  async close(): Promise<void> {
    this.closed = true;
    this.shut();
    await this.last;
    this.shut();
  }

  private oneByOne(work: () => Promise<void>): Promise<void> {
    const next = this.last.then(work);
    this.last = next.catch(() => {});
    return next;
  }

  private shut() {
    this.server?.close();
    this.server = undefined;
    for (const socket of this.connections.keys()) socket.destroy();
  }

  private async open(port: number) {
    const address = this.server?.address();
    if (address && typeof address === "object" && address.port === port) return;
    const server = http.createServer({ headersTimeout: headersMs, requestTimeout: requestMs, connectionsCheckingInterval: 1_000, maxHeaderSize: 16_384 });
    // So that a tunnel that keeps connections cannot mix two devices, and ending one cuts off only its own.
    server.maxRequestsPerSocket = 1;
    server.on("connection", (socket) => this.take(socket)).on("request", (req, res) => void this.handle(req, res, server));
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

  /** The oldest goes when a place is needed, strangers first. */
  private take(socket: Socket) {
    if (this.connections.size >= MOST) {
      const all = [...this.connections], [oldest] = all.find(([, device]) => !device) ?? all[0]!;
      oldest.destroy();
      this.connections.delete(oldest);
    }
    this.connections.set(socket, undefined);
    const timer = setTimeout(() => socket.destroy(), connectionMs);
    socket.on("error", () => {}).on("close", () => { clearTimeout(timer); this.connections.delete(socket); });
  }

  private async handle(req: http.IncomingMessage, res: http.ServerResponse, server: http.Server) {
    let status = 200, body: object, headers: http.OutgoingHttpHeaders = {};
    try {
      body = await this.answer(req, server);
    } catch (error) {
      if (this.server !== server || req.socket.destroyed) { req.socket.destroy(); return; }
      if (error instanceof Refused) ({ status, headers } = error);
      else if (error instanceof InputError || error instanceof TypeError) status = 400;
      else { console.error(error); status = 500; }
      body = { error: status === 500 ? "Internal error." : (error as Error).message, ...(error instanceof UnknownRight && { knows: DEVICE_RIGHTS }) };
    }
    const text = JSON.stringify(body), always = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", Connection: "close" };
    // The device has kept the answer with this mark, so it need not come again over a phone line when nothing is different.
    const mark = status === 200 && req.method === "GET" ? `"${createHash("sha256").update(text).digest("base64url")}"` : undefined, same = mark !== undefined && marksOf(req).includes(mark);
    if (same) res.writeHead(304, { ...always, ETag: mark }).end();
    else res.writeHead(status, { ...headers, ...(mark && { ETag: mark }), ...always, "Content-Type": "application/json; charset=utf-8" }).end(text);
    // What is still coming is not kept, but read, so that the other side gets the answer.
    req.resume();
  }

  /** Counts a try that was no good. After too many in a minute, others wait. A good token or code is never held up by that. */
  private stranger(why: Error = unknown()): Error {
    this.refused++;
    return this.strangers.hit() ? new Refused(429, "Too many requests without a good token.", { "Retry-After": "60" }) : why;
  }

  private async answer(req: http.IncomingMessage, server: http.Server): Promise<object> {
    // The app on the device is no browser. So no page in one can try anything here, wherever it comes from.
    if (req.headers.origin !== undefined || req.headers["sec-fetch-site"] !== undefined) throw this.stranger(new Refused(403, "This address is not for browsers."));
    if (!this.isMine(req.headers.host)) throw this.stranger(new Refused(403, "This is not the address of this computer for devices."));
    const target = `http://127.0.0.1${req.url}`, path = URL.canParse(target) ? new URL(target).pathname : "";
    if (path === "/v1/pair") return this.pair(req, server);

    const token = /^Bearer +([\w-]{20,200})$/i.exec(req.headers.authorization ?? "")?.[1], device = token && this.devices.whose(token);
    if (!device) throw this.stranger();
    this.connections.set(req.socket, device.id);
    let brake = this.brakes.get(device.id);
    if (!brake) this.brakes.set(device.id, brake = new Brake(requests));
    if (brake.hit()) throw new Refused(429, "Too many requests. Wait a minute.", { "Retry-After": "60" });
    if (path === "/v1/device") {
      only(req, "GET");
      return device.waits ? { state: "waiting" } : this.standing(device);
    }
    if (device.waits) throw new Refused(403, "The user has not said yes yet.");
    const route = Object.hasOwn(ROUTES, path) ? ROUTES[path] : undefined, wishes = path === "/v1/rights";
    if (!route && !wishes) throw new Refused(404, "There is nothing here.");
    only(req, route?.method ?? "POST");
    const body = req.method === "POST" ? jsonOf(await readBody(req)) : {};
    // The user can have ended the device or closed the door meanwhile. After this line, nothing waits before it is done.
    if (this.server !== server) throw new Refused(503, "The door for devices is closed.");
    const now = this.devices.whose(token!);
    if (now?.id !== device.id) throw this.stranger();
    // Asking for a right needs none.
    if (!route) return this.wish(now, body);
    if (!now.may.includes(route.right)) throw new Refused(403, "The user has not allowed this device to do that.");
    this.devices.seen(now.id);
    return route.run(this.devices, now, body);
  }

  /** How it stands with a device that is let in. */
  private standing({ id, name, may }: Known): object {
    const wish = this.devices.wishes().find(({ device }) => device === id);
    return { state: "allowed", name, may, knows: DEVICE_RIGHTS, ...(wish && { asks: wish.more, until: wish.until }) };
  }

  private wish(device: Known, body: Input): object {
    const wanted = rightsOf(body);
    if (!wanted.length) throw new InputError("may must have something that the device wants to do.");
    this.devices.seen(device.id);
    const { again } = this.devices.wish(device.id, wanted);
    if (again !== undefined) throw new Refused(429, "The user has not said yes to that, and is not asked again so soon.", { "Retry-After": `${Math.ceil(again / 1000)}` });
    return this.standing(device);
  }

  private async pair(req: http.IncomingMessage, server: http.Server): Promise<object> {
    only(req, "POST");
    const raw = await readBody(req);
    if (this.server !== server) throw new Refused(503, "The door for devices is closed.");
    try {
      // The rights are looked at before the code, so that a wrong one does not use it up.
      const body = jsonOf(raw), may = rightsOf(body), asked = this.devices.ask(reqString(body, "secret"), { name: reqString(body, "name"), may });
      if (asked) return { state: "waiting", ...asked };
    } catch (error) { throw this.stranger(error as Error); }
    throw this.stranger();
  }

  /** The name in the address that the user gave. A website whose name leads to this computer has another one. */
  private isMine(host: string | undefined): boolean {
    const { address } = this.devices.door(), url = `http://${host}`;
    return !!address && host !== undefined && URL.canParse(url) && new URL(url).hostname === new URL(address).hostname;
  }
}

function only({ method: used }: http.IncomingMessage, method: string) {
  if (used !== method) throw new Refused(405, `Use ${method}.`, { Allow: method });
}

/** A proxy on the way that packs answers marks an ETag as weak. */
const marksOf = (req: http.IncomingMessage) => (req.headers["if-none-match"] ?? "").split(",").map((mark) => mark.trim().replace(/^W\//, ""));

function jsonOf(raw: string): Input {
  let body: unknown;
  try { body = JSON.parse(raw); } catch { throw new InputError("The body is not valid JSON."); }
  return asObject(body, "The body");
}
