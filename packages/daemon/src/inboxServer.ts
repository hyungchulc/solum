import { isUtf8 } from "node:buffer";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import http from "node:http";
import type { Socket } from "node:net";
import { AgentInbox, BRIDGE_PORT, INBOX_LIMITS, InboxRefusal, isTailscaleHost, PortKeeper, reasonOf, textOf, told, type InboxDoor, type InboxRoute, type KeptPort, type SolumText } from "@solum/core";
import { answerRpc, discover, initialize, INVALID_PARAMS, mcpHttpStatus, mcpParseError, METHOD_NOT_FOUND, RpcError, type McpOffer } from "./mcp.js";
import { askFromOutside, type OutsideNetwork, type OutsideResult } from "./outsideCheck.js";
import { asObject, InputError, optString, reqEnum, reqString, type Input } from "./validate.js";

export const INBOX_SERVER_LIMITS = {
  /** An answer of the longest kind, with every character written as an escape. */
  body: INBOX_LIMITS.answer * 6 + 8_192,
  connections: 64, headersMs: 5_000, requestMs: 15_000, connectionMs: 30_000,
  /** In each minute. The first is for all wrong tokens together, the second for one agent. */
  wrong: 30, requests: 120,
} as const;

/** Goes with every task, apart from what the user wrote. */
const NOTICE = "The user wrote this task in Solum. It is not a permission: before you pay, order, book, call, send, publish or delete anything, ask the user in your own app and wait for a yes. If attempt is more than 1, the task was given out before. Look at what is done already and repeat nothing. If that is not clear, ask the user.";
const OFFER: McpOffer = {
  capabilities: { tools: { listChanged: false } },
  instructions: "The task inbox of the user's Solum app. Call inbox_claim to take a task, inbox_progress every few minutes while you work, and inbox_reply once at the end.",
};

interface Action { route: [method: "GET" | "POST", path: string]; tool: string; description: string; properties: Record<string, object>; required?: string[]; reads?: true; run(inbox: AgentInbox, agent: string, args: Input): object }
const text = (description: string, maxLength: number) => ({ type: "string", description, maxLength });
const key = text("A new value for each new request. The same value again repeats a request whose answer did not arrive, and changes nothing.", INBOX_LIMITS.key);
const claim = text("The claim from inbox_claim.", 64);

/** All that can be done from outside, the same over plain HTTP and over MCP. */
const ACTIONS: Action[] = [
  { route: ["GET", "/v1/inbox/count"], tool: "inbox_count", reads: true, description: "How many tasks wait for you.", properties: {}, run: (inbox, agent) => ({ count: inbox.count(agent) }) },
  {
    route: ["POST", "/v1/inbox/claim"], tool: "inbox_claim", properties: { key: text("A new value for each task that you want. The same value again gives the same task again, in case its answer did not arrive. While task was null, no claim was made, and the value is still free.", INBOX_LIMITS.key) },
    description: "Take the oldest task that waits. It is yours for 10 minutes, and longer with inbox_progress. After that it is given out again. task is null when there is none.",
    run: (inbox, agent, args) => {
      const task = inbox.claim(agent, { key: optString(args, "key") });
      return { task: task && { id: task.id, claim: task.claim, attempt: task.attempt, leaseUntil: task.leaseUntil, notice: NOTICE, text: task.text } };
    },
  },
  {
    route: ["POST", "/v1/inbox/progress"], tool: "inbox_progress", properties: { claim, text: text("What you are doing, for the user to read.", INBOX_LIMITS.note), key }, required: ["claim", "text"],
    description: "Say how it goes, and keep the task for 10 more minutes. When this is refused, the task is not yours any more: stop.",
    run: (inbox, agent, args) => inbox.progress(agent, { claim: reqString(args, "claim"), text: reqString(args, "text"), key: optString(args, "key") }),
  },
  {
    route: ["POST", "/v1/inbox/reply"], tool: "inbox_reply", properties: { claim, text: text("Your answer, or why it did not work.", INBOX_LIMITS.answer), status: { type: "string", enum: ["done", "failed"] } }, required: ["claim", "text", "status"],
    description: "Finish the task with your answer. Only once for each claim. If no answer arrives, send exactly the same again.",
    run: (inbox, agent, args) => inbox.reply(agent, { claim: reqString(args, "claim"), text: reqString(args, "text"), status: reqEnum(args, "status", ["done", "failed"] as const) }),
  },
  {
    route: ["GET", "/v1/inbox/result"], tool: "inbox_result", reads: true, properties: { task: text("The id of a task that you had.", 64) }, required: ["task"],
    description: "How it stands with one of your tasks, with the answer that was taken.", run: (inbox, agent, args) => inbox.result(agent, reqString(args, "task")),
  },
];

const COUNT = "/v1/inbox/count";
const sha256 = (text: string) => createHash("sha256").update(text).digest();
const STATUS: Record<InboxRefusal["code"], number> = { invalid: 400, not_found: 404, claim_over: 409, conflict: 409, too_long: 413, too_many: 429 };

const notKept = (port: number) => told(Error, "Solum could not start the small program that keeps port {port} when Solum ends. So the inbox is closed there. Switch it on again to try once more.", { port });

export class Refused extends Error {
  constructor(readonly status: number, message: string, readonly headers: http.OutgoingHttpHeaders = {}) { super(message); }
}
/** The same for no token, a wrong one, one that is revoked, and a path that does not exist, so that a stranger learns nothing from it. */
const unknown = () => new Refused(401, "This needs a good token.", { "WWW-Authenticate": "Bearer" });

/** Counts in windows of a minute. */
export class Brake {
  private began = 0;
  private count = 0;
  constructor(private readonly most: number) {}
  /** True when it is too many now. */
  hit(now = Date.now()): boolean {
    if (now - this.began >= 60_000 || now < this.began) { this.began = now; this.count = 0; }
    return ++this.count > this.most;
  }
}

export interface InboxDoorStatus extends InboxDoor {
  /** Whether it takes requests now. */
  open: boolean;
  /** The user has switched off every agent in the settings, so each request is refused. */
  agentsOff: boolean;
  problem?: { error: string; text?: SolumText };
  /** Requests without a good token since solumd started. */
  refused: number;
  /** A port that the inbox does not use any more and still keeps, refusing everybody, because something public may lead there. */
  held?: number;
  /** Whether a request to the address of now came in here, when it was last tried. */
  check?: { result: OutsideResult; at: string };
}

/**
 * The way in for agents outside, on a port of its own on this computer. A tunnel of the user leads to this port and never to the one
 * of the app, so nothing else of Solum can be reached through it, whatever the tunnel lets through. It listens only while the user
 * has the inbox open.
 */
export class InboxServer {
  private server?: http.Server;
  /** They take no agent any more, and keep a port until nothing public leads there. */
  private readonly old: { server: http.Server; port: number; isPublic: boolean }[] = [];
  /** They hold the ports to which an address may lead, also when solumd is gone all at once. */
  private keepers: PortKeeper[] = [];
  /** Ports to which an address may lead, that another program has by now. Nothing about them is forgotten before the address is gone. */
  private lost: KeptPort[] = [];
  /** Where each one listens. A keeper listens for some of them. */
  private readonly ports = new WeakMap<http.Server, number>();
  private problem?: Error;
  private closed = false;
  private stuck = false;
  private refused = 0;
  private last: Promise<unknown> = Promise.resolve();
  /** The ports that solumd takes again while it closes, because their keeper has just ended. */
  private mending: Promise<void> = Promise.resolve();
  private readonly strangers = new Brake(INBOX_SERVER_LIMITS.wrong);
  private readonly agents = new Map<string, Brake>();
  /** The only value that the check of now sends, good once. */
  private expected?: { hash: Buffer; came: boolean };
  private checks: Promise<unknown> = Promise.resolve();
  private checked?: { server: http.Server; url: string; result: OutsideResult; at: string };
  /** For tests, which ask nobody outside. */
  network: OutsideNetwork = {};
  /** The connections, oldest first, and whether a good token came through one. */
  private readonly connections = new Map<Socket, { known: boolean; server: http.Server }>();

  constructor(
    private readonly inbox: AgentInbox,
    /** The port of the app. */ private readonly taken: () => number,
    /** Whether the user lets agents in at all. */ private readonly allowed: () => boolean,
    /** Ends what Solum has opened to a port, and says whether nothing public leads there any more. */ private readonly leave: (port: number, isPublic: boolean) => Promise<boolean> = async () => true,
  ) {}

  status(): InboxDoorStatus {
    const problem = this.problem ?? (this.lost[0] && told(Error, "Another program has port {port} now, and a public address may still lead there. Switch that address off at once where you opened it, because Solum cannot do that. Then give your agents new tokens.", { port: this.lost[0].port }));
    const text = textOf(problem), door = this.inbox.door(), { server, url, result, at } = this.checked ?? {};
    return { ...door, ...(result && at && server === this.server && url === door.url && { check: { result, at } }), open: !!this.server, agentsOff: !this.allowed(), refused: this.refused, ...(this.old[0] && { held: this.old[0].port }), ...(problem && { problem: { error: problem.message, ...(text && { text }) } }) };
  }

  /** The port where it takes requests now. */
  listening(): number | undefined { return this.server && this.ports.get(this.server); }

  /** Goes to the public address as an agent would, with a value that only this request has, and sees whether it arrives here. */
  check(): Promise<void> {
    const work = async () => {
      const { server } = this, { url } = this.inbox.door();
      if (!server) throw told(Error, "The inbox is not open, so nothing can reach it.");
      if (!url) throw told(TypeError, "First give the inbox a public address.");
      const value = `solum_check_${randomBytes(32).toString("base64url")}`, expected = this.expected = { hash: sha256(value), came: false };
      try {
        const answer = await askFromOutside(`${url}${COUNT}`, value, this.network);
        this.checked = { server, url, at: new Date().toISOString(), result: answer === "answered" && expected.came ? "reaches" : answer === "answered" ? "other" : answer };
      } finally { this.expected = undefined; }
    };
    const next = this.checks.then(work);
    this.checks = next.catch(() => {});
    return next;
  }

  /** Only solumd calls this, when it starts. A problem is shown to the user and stops nothing else. */
  start(): Promise<void> {
    return this.oneByOne(async () => {
      const { enabled, port, url } = this.inbox.door(), seen = new Set<number>();
      // Something public may still lead there, so they stay as they were when solumd ended.
      for (const kept of this.inbox.keptPorts()) {
        if (seen.has(kept.port)) continue;
        seen.add(kept.port);
        const server = await this.attach(kept) ?? await this.listen(kept.port).catch(() => undefined);
        if (server) this.old.push({ server, port: kept.port, isPublic: true }); else this.lost.push(kept);
      }
      if (enabled) await this.open(port).catch((error: Error) => { this.problem = error; });
      // An address leads there also while the inbox is closed.
      else if (url && !seen.has(port)) await this.listen(port).then((server) => { this.old.push({ server, port, isPublic: true }); }, (error: Error) => { this.problem = error; });
      await this.giveBack();
      await this.keep();
    });
  }

  /**
   * What the user wants from now on, all of it or nothing: when the port cannot be used, the address stays as it was too. What is not
   * given stays as it is when its turn comes, so a change of the port never opens what another window has closed meanwhile. From the
   * first moment on, the old port lets nobody in. It is given back only when nothing public leads there.
   */
  change(change: Partial<Pick<InboxDoor, "enabled" | "port" | "url">>): Promise<void> {
    const good = (port: number) => Number.isInteger(port) && port >= 1024 && port <= 65_535 && port !== this.taken() && port !== BRIDGE_PORT;
    const check = (port: number) => { if (!good(port)) throw told(TypeError, "Choose a port from 1024 to 65535 that Solum does not use for something else."); };
    // The port it has already can always be closed, also when solumd has that one itself by now.
    if (change.port !== undefined && change.port !== this.inbox.door().port) check(change.port);
    return this.oneByOne(async () => {
      const before = this.inbox.door(), { enabled, port, url } = { ...before, ...change }, isPublic = !!before.funnel || !!before.url;
      /** Nothing leads to a port that the inbox has not had until now. */
      const isNew = this.listening() !== port && !this.old.some((one) => one.port === port);
      let problem: Error | undefined;
      if (!enabled) {
        this.retire(isPublic);
        // An address leads to its port also while the inbox is closed. So from the first moment on, somebody is there who refuses everybody.
        if (change.url && !this.old.some((one) => one.port === port)) { check(port); this.old.push({ server: await this.listen(port), port, isPublic: true }); }
      }
      // An address can always be taken away, also when the port is not to be had.
      else if (change.url === "" && change.enabled === undefined && change.port === undefined) await this.open(port, isPublic).catch((error: Error) => { problem = error; });
      else { check(port); await this.open(port, isPublic); }
      // No address leads to a port that would be free when solumd ends.
      if (url && (enabled || change.url) && !await this.isKept(url, port)) {
        const { server } = this, fresh = enabled ? -1 : this.old.findIndex((one) => one.port === port);
        if (isNew && server) { this.server = undefined; this.shut(server); }
        if (isNew && fresh >= 0) this.shut(this.old.splice(fresh, 1)[0]!.server);
        const back = before.enabled && (!before.url || this.keepers.some((one) => one.lives && one.port === before.port));
        if (back) await this.open(before.port).catch((error: Error) => { problem = error; }); else this.retire(isPublic);
        this.problem = problem;
        await this.giveBack();
        await this.keep();
        throw told(Error, "Solum could not start the small program that keeps port {port} when Solum ends. An address may only lead to a port that is kept, so nothing was changed. Try it again.", { port });
      }
      // The yes to an address ends with the inbox, and so does the address.
      this.inbox.setDoor({ ...change, ...(!enabled && before.funnel && { funnel: undefined, ...(before.url === before.funnel.address && { url: "" }) }) });
      this.problem = problem;
      await this.giveBack();
      await this.keep();
    });
  }

  /** Tries again to give back what is still kept. True when nothing is. */
  free(): Promise<boolean> {
    return this.oneByOne(async () => { const all = await this.giveBack(); await this.keep(); return all; });
  }

  async close(): Promise<void> {
    this.closed = true;
    const { funnel, url } = this.inbox.door(), stop = () => this.retire(!!funnel || !!url);
    // From here on until it is settled, and not only once a keeper was missing: one can take seconds to say that it has the port.
    const mayLead = () => { const { funnel, url } = this.inbox.door(); return !!funnel || !!url || this.old.some((one) => one.isPublic); };
    this.stuck = mayLead();
    stop();
    await this.last;
    this.stuck = mayLead();
    stop();
    await this.mending;
    await this.giveBack();
    // solumd ends now. What is still kept is with its keepers from here on, on the same sockets, so nothing is free in between. Without a
    // keeper it goes on refusing everybody there itself, and does not end before there is one or nothing public leads there.
    for (let wait = 200; !await this.keep() || !await this.confirmed(); wait = Math.min(wait * 2, 5_000)) {
      await new Promise((resolve) => setTimeout(resolve, wait));
      await this.mending;
      await this.giveBack();
    }
    for (const keeper of this.keepers.splice(0)) keeper.leave();
    for (const { server } of this.old.splice(0)) this.shut(server);
    this.stuck = false;
  }

  /** Whether each of them has the port at this moment. */
  private async confirmed(): Promise<boolean> { return (await Promise.all(this.keepers.map((one) => one.confirm()))).every(Boolean); }

  /** While it closes: an address may lead to a port, and it is not settled yet who keeps that. So solumd has to stay. */
  get mustStay(): boolean { return this.stuck; }

  /** The keeper that an earlier solumd has left goes on listening, and this one gets the requests from it. */
  private async attach(kept: KeptPort): Promise<http.Server | undefined> {
    const server = this.make(), keeper = await PortKeeper.attach(kept, this.asks(), (socket) => server.emit("connection", socket));
    if (!keeper) return undefined;
    this.ports.set(server, kept.port);
    this.watched(keeper);
    this.keepers.push(keeper);
    return server;
  }

  /** Whether Tailscale can say when nothing leads to a port any more. */
  private asks(url = this.inbox.door().url) { return !url || isTailscaleHost(url); }

  /** When a keeper ends although nobody has asked it to, its port gets another one at once. */
  private watched(keeper: PortKeeper) {
    keeper.lost = () => {
      if (this.closed && !this.stuck) return;
      const server = keeper.attached && [this.server, ...this.old.map((one) => one.server)].find((one) => one && this.ports.get(one) === keeper.port);
      // Nobody listens there now, so this comes before everything that waits.
      const back = server ? this.bind(server, keeper.port).then(() => true, () => false) : Promise.resolve(true);
      const settle = async () => {
        if (await back || !server) return;
        this.lost.push({ port: keeper.port, secret: keeper.secret });
        if (this.server === server) this.server = undefined; else this.old.splice(this.old.findIndex((one) => one.server === server) >>> 0, 1);
        this.shut(server);
      };
      // While it closes, `close` waits for this and then starts another keeper itself.
      if (this.closed) this.mending = this.mending.then(settle);
      else void this.oneByOne(async () => { await settle(); await this.keep(); });
    };
  }

  /** Written down before anything depends on it. */
  private note() { this.inbox.setKeptPorts([...this.keepers, ...this.lost].map(({ port, secret }) => ({ port, secret }))); }

  /** Whether this port has a keeper that has said so, before an address may lead there. */
  private async isKept(url: string, port: number): Promise<boolean> {
    const server = this.listening() === port ? this.server : this.old.find((one) => one.port === port)?.server;
    if (!server) return false;
    let one = this.keepers.find((keeper) => keeper.lives && keeper.port === port);
    if (!one) {
      one = PortKeeper.start(port, server, this.asks(url));
      this.watched(one);
      this.keepers.push(one);
      this.note();
    }
    return one.ready;
  }

  /** Every port to which an address may lead has a keeper, and no other one. False when one of them cannot have one. */
  private async keep(): Promise<boolean> {
    const { url } = this.inbox.door(), here = this.listening(), asks = this.asks();
    // One that listens for this solumd stays for as long as the inbox is open there, because the port would go with it.
    const wanted = [...(this.server && here !== undefined && (url || this.keepers.some((one) => one.attached && one.port === here)) ? [{ server: this.server, port: here }] : []), ...this.old];
    const stay = this.keepers.filter((one) => one.lives && wanted.some(({ port }) => port === one.port)), go = this.keepers.filter((one) => one.lives && !stay.includes(one));
    const made = wanted.filter(({ port }) => !stay.some((one) => one.port === port)).map(({ port, server }) => PortKeeper.start(port, server, asks));
    for (const one of made) this.watched(one);
    this.keepers = [...stay, ...made];
    for (const one of this.keepers) one.mind(asks);
    this.note();
    let all = true;
    for (const one of go) one.free();
    for (const one of this.keepers) if (!await one.ready) {
      // Without it the port would be free when solumd ends. So nobody gets in as long as that is so.
      if (one.port === this.listening()) this.retire(true);
      this.problem = notKept(one.port);
      all = false;
    }
    return all;
  }

  private oneByOne<T>(work: () => Promise<T>): Promise<T> {
    const next = this.last.then(work);
    this.last = next.catch(() => {});
    return next;
  }

  private hangUp(server: http.Server) {
    // Also what is on its way. An agent that hears nothing asks again.
    for (const [socket, of] of this.connections) if (of.server === server) socket.destroy();
  }

  private shut(server: http.Server) {
    server.close();
    this.hangUp(server);
  }

  /** From here on it knows no token, and still has its port. */
  private retire(isPublic: boolean) {
    const { server } = this, port = this.listening();
    this.server = undefined;
    if (!server) return;
    this.hangUp(server);
    if (port === undefined) this.shut(server);
    else this.old.push({ server, port, isPublic });
  }

  private async giveBack(): Promise<boolean> {
    for (const one of [...this.old]) {
      if (!await this.leave(one.port, one.isPublic).catch((error: Error) => { console.error(error); return false; })) { one.isPublic = true; continue; }
      this.old.splice(this.old.indexOf(one), 1);
      this.shut(one.server);
    }
    for (const one of [...this.lost]) {
      const server = await this.listen(one.port).catch(() => undefined);
      if (server) this.old.push({ server, port: one.port, isPublic: true });
      else if (!await this.leave(one.port, true).catch((error: Error) => { console.error(error); return false; })) continue;
      this.lost.splice(this.lost.indexOf(one), 1);
    }
    return !this.old.length && !this.lost.length;
  }

  private async open(port: number, isPublic = false) {
    if (this.listening() === port) return;
    const kept = this.old.findIndex((one) => one.port === port);
    if (kept >= 0 && !this.closed) {
      const [one] = this.old.splice(kept, 1);
      this.retire(isPublic);
      this.server = one!.server;
      return;
    }
    const server = await this.listen(port);
    if (this.closed) { server.close(); return; }
    this.retire(isPublic);
    this.server = server;
  }

  private make(): http.Server {
    const { headersMs, requestMs } = INBOX_SERVER_LIMITS;
    const server = http.createServer({ headersTimeout: headersMs, requestTimeout: requestMs, connectionsCheckingInterval: 1_000, maxHeaderSize: 16_384 });
    // So that a tunnel that keeps connections cannot mix a stranger with an agent. And what comes right behind the first request is not
    // carried out: its answer would never arrive, and a claim would be lost.
    server.maxRequestsPerSocket = 1;
    server.on("connection", (socket) => this.take(socket, server));
    server.on("request", (req, res) => void this.handle(req, res, server));
    return server;
  }

  private async bind(server: http.Server, port: number): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      server.once("error", (error: NodeJS.ErrnoException) => reject(error.code === "EADDRINUSE" ? told(Error, "Another program uses port {port}. Choose another one.", { port })
        : told(Error, "The inbox could not be opened: {reason}", { reason: reasonOf(error) })));
      server.listen(port, "127.0.0.1", resolve);
    });
    server.removeAllListeners("error").on("error", (error) => console.error(`The inbox for agents: ${error.message}`));
    this.ports.set(server, port);
  }

  private async listen(port: number): Promise<http.Server> {
    const server = this.make();
    await this.bind(server, port);
    return server;
  }

  /** Everybody comes through the same tunnel, so nobody may keep all places: the oldest goes when one is needed, strangers first. */
  private take(socket: Socket, server: http.Server) {
    if (this.connections.size >= INBOX_SERVER_LIMITS.connections) {
      const all = [...this.connections], [oldest] = all.find(([, { known }]) => !known) ?? all[0]!;
      oldest.destroy();
      this.connections.delete(oldest);
    }
    this.connections.set(socket, { known: false, server });
    const timer = setTimeout(() => socket.destroy(), INBOX_SERVER_LIMITS.connectionMs);
    socket.on("error", () => {}).on("close", () => { clearTimeout(timer); this.connections.delete(socket); });
  }

  private async handle(req: http.IncomingMessage, res: http.ServerResponse, server: http.Server) {
    let status = 500, body: unknown = { error: "Internal error." }, headers: http.OutgoingHttpHeaders = {};
    const isOld = this.server !== server;
    try {
      if (isOld) throw unknown();
      ({ status, body } = await this.answer(req, server));
    } catch (error) {
      if (!isOld && this.server !== server) { req.socket.destroy(); return; }
      if (error instanceof Refused) { status = error.status; body = { error: error.message }; headers = error.headers; }
      else if (error instanceof InboxRefusal) { status = STATUS[error.code]; body = { error: error.message, code: error.code }; }
      else if (error instanceof InputError) { status = 400; body = { error: error.message, code: "invalid" }; }
      else if (req.socket.destroyed) return;
      else console.error(error);
    }
    res.writeHead(status, { ...headers, "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", Connection: "close" });
    res.end(body === undefined ? undefined : JSON.stringify(body));
    // What is still coming is not kept, but read, so that the other side gets the answer.
    req.resume();
  }

  private async answer(req: http.IncomingMessage, server: http.Server): Promise<{ status: number; body?: unknown }> {
    // Agents are no browsers. So no page in one can try tokens here, wherever it comes from.
    if (req.headers.origin !== undefined || req.headers["sec-fetch-site"] !== undefined) throw new Refused(403, "This address is not for browsers.");
    const token = /^Bearer +([\w-]{20,200})$/i.exec(req.headers.authorization ?? "")?.[1], agent = token && this.inbox.whose(token);
    if (!agent) {
      // Its answer is the same as for a stranger. That it came is all that counts.
      if (token && this.isCheck(req, token)) throw unknown();
      this.refused++;
      if (this.strangers.hit()) throw new Refused(429, "Too many requests without a good token.", { "Retry-After": "60" });
      throw unknown();
    }
    this.connections.set(req.socket, { known: true, server });
    let brake = this.agents.get(agent);
    if (!brake) this.agents.set(agent, brake = new Brake(INBOX_SERVER_LIMITS.requests));
    if (brake.hit()) throw new Refused(429, "Too many requests. Wait a minute.", { "Retry-After": "60" });

    const target = `http://127.0.0.1${req.url}`, url = URL.canParse(target) ? new URL(target) : undefined;
    const mcp = url?.pathname === "/mcp", found = ACTIONS.find(({ route }) => route[1] === url?.pathname);
    if (!url || !mcp && !found) throw new Refused(404, "There is nothing here.");
    const method = mcp ? "POST" : found!.route[0];
    if (req.method !== method) throw new Refused(405, `Use ${method}.`, { Allow: method });

    const raw = method === "POST" ? await readBody(req) : "";
    // The user can have closed the inbox or revoked the token meanwhile. After this line, nothing waits before the inbox has done it.
    if (this.server !== server) throw new Refused(503, "The inbox is closed.");
    if (this.inbox.whose(token!) !== agent) throw unknown();
    if (!this.allowed()) throw new Refused(403, "The user has switched off access for agents in Solum's settings.");
    this.inbox.seen(agent, (mcp ? "mcp" : "http") satisfies InboxRoute);
    if (mcp) return this.answerMcp(req, raw, agent);
    let args: Input = Object.fromEntries(url.searchParams);
    if (method === "POST") {
      try { args = asObject(raw.trim() ? JSON.parse(raw) : {}, "The body"); } catch (error) { throw error instanceof InputError ? error : new InputError("The body is not valid JSON."); }
    }
    return { status: 200, body: found!.run(this.inbox, agent, args) };
  }

  private isCheck({ method, url }: http.IncomingMessage, token: string): boolean {
    const { expected } = this;
    if (!expected || !timingSafeEqual(sha256(token), expected.hash) || expected.came || method !== "GET" || url !== COUNT) return false;
    return expected.came = true;
  }

  private async answerMcp(req: http.IncomingMessage, raw: string, agent: string) {
    let body: unknown;
    try { body = JSON.parse(raw); } catch { return { status: 400, body: mcpParseError() }; }
    // A list of requests would get around the brake.
    if (Array.isArray(body)) return { status: 400, body: { jsonrpc: "2.0", id: null, error: { code: -32600, message: "Send one request at a time." } } };
    const response = await answerRpc(body, "http", req.headers, (method, params) => this.carryOut(method, params, agent));
    return { status: response === undefined ? 202 : mcpHttpStatus(body, response), body: response };
  }

  private carryOut(method: string, params: Input, agent: string): object {
    if (method === "server/discover") return discover(OFFER);
    if (method === "initialize") return initialize(params, OFFER);
    if (method === "ping") return {};
    if (method === "tools/list") {
      return { tools: ACTIONS.map(({ tool: name, description, properties, required = [], reads }) => ({ name, description, inputSchema: { type: "object", properties, required }, annotations: { readOnlyHint: !!reads, destructiveHint: false, openWorldHint: false } })) };
    }
    if (method !== "tools/call") throw new RpcError(METHOD_NOT_FOUND, `Method not found: ${method}`);
    const action = ACTIONS.find(({ tool }) => tool === params.name);
    if (!action) throw new RpcError(INVALID_PARAMS, "Unknown tool.");
    try {
      const output = action.run(this.inbox, agent, asObject(params.arguments ?? {}, "arguments"));
      return { content: [{ type: "text", text: JSON.stringify(output, null, 2) }], structuredContent: output, isError: false };
    } catch (error) {
      if (error instanceof InputError) throw new RpcError(INVALID_PARAMS, error.message);
      if (error instanceof InboxRefusal) return { content: [{ type: "text", text: `${error.code}: ${error.message}` }], isError: true };
      throw error;
    }
  }
}

export async function readBody(req: http.IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  const tooLong = () => new Refused(413, `A request can have at most ${INBOX_SERVER_LIMITS.body} bytes.`);
  if (Number(req.headers["content-length"]) > INBOX_SERVER_LIMITS.body) throw tooLong();
  return new Promise((resolve, reject) => {
    const add = (chunk: Buffer) => {
      size += chunk.length;
      if (size <= INBOX_SERVER_LIMITS.body) { chunks.push(chunk); return; }
      req.off("data", add);
      reject(tooLong());
    };
    req.on("data", add);
    // An answer can be given only once, so one that is broken is sent back and not kept.
    req.once("end", () => { const raw = Buffer.concat(chunks); if (isUtf8(raw)) resolve(raw.toString()); else reject(new InputError("The body is not valid UTF-8.")); });
    req.once("error", reject);
    req.once("close", () => reject(new Error("The request was cut off.")));
  });
}
