import http from "node:http";
import type { Socket } from "node:net";
import { BRIDGE_PORT, DEVICE_RIGHTS, reasonOf, textOf, told, type DeviceDoor, type DeviceRight, type Devices, type SolumText } from "@solum/core";
import { Brake, INBOX_SERVER_LIMITS, readBody, Refused } from "./inboxServer.js";
import { asObject, InputError, optStrings, reqString, type Input } from "./validate.js";

/** Connections, times and tries are those of the inbox for agents. */
const { connections: MOST, headersMs, requestMs, connectionMs, wrong, requests } = INBOX_SERVER_LIMITS;
type Known = NonNullable<ReturnType<Devices["whose"]>>;

/** All that a paired device can do, each with the right that it needs. What is not here does not exist for it. */
const ROUTES: Record<string, { method: "GET" | "POST"; right: DeviceRight; run(devices: Devices, device: Known, body: Input): object }> = {
  "/v1/note": { method: "POST", right: "note", run: (devices, device, body) => devices.writeNote(device, { text: reqString(body, "text"), key: reqString(body, "key") }) },
  "/v1/today": { method: "GET", right: "today", run: (devices, device) => devices.dueToday(device) },
};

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
      body = { error: status === 500 ? "Internal error." : (error as Error).message };
    }
    res.writeHead(status, { ...headers, "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", Connection: "close" });
    res.end(JSON.stringify(body));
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
      return device.waits ? { state: "waiting" } : { state: "allowed", name: device.name, may: device.may };
    }
    if (device.waits) throw new Refused(403, "The user has not said yes yet.");
    const route = Object.hasOwn(ROUTES, path) ? ROUTES[path] : undefined;
    if (!route) throw new Refused(404, "There is nothing here.");
    only(req, route.method);
    const body = route.method === "POST" ? jsonOf(await readBody(req)) : {};
    // The user can have ended the device or closed the door meanwhile. After this line, nothing waits before it is done.
    if (this.server !== server) throw new Refused(503, "The door for devices is closed.");
    const now = this.devices.whose(token!);
    if (now?.id !== device.id) throw this.stranger();
    if (!now.may.includes(route.right)) throw new Refused(403, "The user has not allowed this device to do that.");
    this.devices.seen(now.id);
    return route.run(this.devices, now, body);
  }

  private async pair(req: http.IncomingMessage, server: http.Server): Promise<object> {
    only(req, "POST");
    const raw = await readBody(req);
    if (this.server !== server) throw new Refused(503, "The door for devices is closed.");
    try {
      const body = jsonOf(raw), may = optStrings(body, "may") ?? [], other = may.find((right) => !(DEVICE_RIGHTS as readonly string[]).includes(right));
      // Refused as a whole, before the code is looked at, so the user is never asked for less than the device wanted.
      if (other !== undefined) throw new InputError(`A device can ask for: ${DEVICE_RIGHTS.join(", ")}.`);
      const asked = this.devices.ask(reqString(body, "secret"), { name: reqString(body, "name"), may: may as DeviceRight[] });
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

function jsonOf(raw: string): Input {
  let body: unknown;
  try { body = JSON.parse(raw); } catch { throw new InputError("The body is not valid JSON."); }
  return asObject(body, "The body");
}
