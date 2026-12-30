import { spawn, type ChildProcess, type SendHandle } from "node:child_process";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import net, { type Server, type Socket } from "node:net";
import { delimiter, join } from "node:path";
import { tmpdir } from "node:os";
import { TAILSCALE_APP } from "./tunnels.js";

/** For the small programs that own a port: what everybody gets there who has no business there, the same as from the inbox. */
export const DENY = `
const deny = (req, res) => { res.on("error", () => {}); if (res.headersSent) { res.destroy(); return; } res.writeHead(401, { "WWW-Authenticate": "Bearer", "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", Connection: "close" }); res.end('{"error":"This needs a good token."}'); req.resume(); };
`;

/**
 * For the same programs: `routeGone(find, port)` is done when Tailscale has said twice in a row that nothing public leads to the port. No program, no
 * answer and one that cannot be read are no proof, so it goes on asking then. With `goOn` it can be called off, and is false.
 */
export const ROUTES = `
const reaches = (config, https, port) => {
  const onPort = (record) => Object.keys(record || {}).filter((key) => key === String(https) || key.endsWith(":" + https));
  const here = (target) => typeof target === "string" && new RegExp("(?:^|:)" + port + "(?:$|/)").test(target);
  return [config, ...Object.values(config.Foreground || {}).map((one) => one || {})].some((one) => onPort(one.AllowFunnel).some((key) => one.AllowFunnel[key] === true)
    && (onPort(one.Web).some((key) => Object.values((one.Web[key] && one.Web[key].Handlers) || {}).some((handler) => here(handler && handler.Proxy)))
      || onPort(one.TCP).some((key) => here((one.TCP[key] || {}).TCPForward))));
};
const isClear = (program, port) => new Promise((resolve) => {
  if (!program) return resolve(false);
  require("node:child_process").execFile(program, ["funnel", "status", "--json"], { cwd: require("node:os").tmpdir(), env: { ...process.env, TAILSCALE_BE_CLI: "1" }, timeout: 5000, killSignal: "SIGKILL", windowsHide: true, maxBuffer: 8 * 1024 * 1024 }, (error, stdout) => {
    if (error) return resolve(false);
    let config; try { config = JSON.parse(stdout) ?? {}; } catch { return resolve(false); }
    resolve(typeof config === "object" && !Array.isArray(config) && ![443, 8443, 10000].some((https) => reaches(config, https, port)));
  });
});
const routeGone = async (find, port, goOn = () => true) => {
  for (let clear = 0, wait = 200; ; wait = Math.min(5000, wait * 1.3)) {
    clear = await isClear(find(), port) ? clear + 1 : 0;
    if (!goOn()) return false;
    if (clear > 1) return true;
    await new Promise((resolve) => setTimeout(resolve, clear ? 200 : wait));
  }
};
`;

/** Of a proof that each side of a connection gives, so that neither the secret nor a proof that is good again ever goes over it. */
const PROOF = `
const proof = (secret, ...parts) => require("node:crypto").createHmac("sha256", secret).update(JSON.stringify(parts)).digest("hex");
/** What is given comes from anybody, and only 64 small hex digits are a proof. */
const same = (given, right) => /^[0-9a-f]{64}$/.test(given) && require("node:crypto").timingSafeEqual(Buffer.from(given), Buffer.from(right));
/** Calls got with each line. When that gives a function, it is over, what came after the line goes back to the socket, and the function goes on. */
const lines = (socket, got) => {
  let text = Buffer.alloc(0);
  const heard = (chunk) => {
    text = Buffer.concat([text, chunk]);
    for (let at; (at = text.indexOf(10)) >= 0;) {
      const line = text.subarray(0, at).toString("latin1"); text = text.subarray(at + 1);
      const then = got(line);
      if (then) { socket.pause(); socket.off("data", heard); if (text.length) socket.unshift(text); return then(); }
    }
    if (text.length > 1000) socket.destroy();
  };
  socket.on("data", heard);
};
`;
const HELLO = "SOLUM-KEEPER";

const KEEPER = `
const net = require("node:net"), http = require("node:http"), fs = require("node:fs"), { randomBytes } = require("node:crypto");
${DENY}${ROUTES}${PROOF}
const port = Number(process.argv[1]), MOST = 128;
let held, secret, programs = [], asks = false, web, round = 0;
/** The solumd that has it now, when that is not the one that started it. */
let owner;
/** Connections that solumd has opened and that wait for somebody from outside, and those from outside that wait for one. */
const idle = [], waiting = [];
const find = () => programs.find((one) => { try { fs.accessSync(one, fs.constants.X_OK); return true; } catch { return false; } });
const alone = () => !process.connected && !owner;
// Tailscale knows nothing of an address of another service. Then only the user knows when it is closed, and tells it to the next solumd.
const watch = () => {
  const mine = ++round;
  if (alone() && asks) void routeGone(find, port, () => mine === round && alone()).then((gone) => { if (gone) process.exit(0); });
};
const join = (outside, inside) => {
  for (const [one, other] of [[outside, inside], [inside, outside]]) one.on("close", () => other.destroy());
  inside.write("go\\n"); outside.pipe(inside); inside.pipe(outside); outside.resume(); inside.resume();
};
const next = (list) => { for (let one; (one = list.shift());) if (!one.destroyed) return one; };
const refuse = (socket) => { web.emit("connection", socket); socket.resume(); };
/** From solumd: it has shown that it knows the secret. */
const known = (socket, what) => {
  if (what === "channel") {
    if (!owner || idle.length > 32) return socket.destroy();
    socket.write("ok\\n"); const outside = next(waiting);
    if (outside) join(outside, socket); else idle.push(socket);
    return;
  }
  if (what !== "owner") return socket.destroy();
  owner?.destroy(); owner = socket; socket.setKeepAlive(true, 5000);
  socket.on("close", () => {
    if (owner !== socket) return;
    owner = undefined; for (const one of [...idle.splice(0), ...waiting.splice(0)]) one.destroy();
    watch();
  });
  socket.write("ok\\n");
  lines(socket, (line) => { if (line === "free") process.exit(0); if (line === "still") socket.write("holds\\n"); if (line.startsWith("asks ")) asks = line === "asks true"; });
  socket.resume();
};
const shake = (socket) => {
  const mine = randomBytes(24).toString("hex"); let theirs;
  lines(socket, (line) => {
    if (!theirs) {
      theirs = line.slice(${HELLO.length + 1});
      if (!/^[0-9a-f]{48}$/.test(theirs)) return () => socket.destroy();
      socket.write(mine + " " + proof(secret, "keeper", port, theirs, mine) + "\\n"); return;
    }
    const [what, given = ""] = line.split(" ");
    if (!same(given, proof(secret, "solumd", port, theirs, mine, what))) return () => socket.destroy();
    return () => { socket.setTimeout(0); known(socket, what); };
  });
};
const serve = () => {
  web = http.createServer({ maxHeaderSize: 16384, headersTimeout: 10000, requestTimeout: 10000 }, deny); web.maxRequestsPerSocket = 1;
  const server = net.createServer((socket) => {
    socket.on("error", () => {}).setTimeout(30000, () => socket.destroy());
    socket.once("data", (chunk) => {
      socket.pause(); socket.unshift(chunk);
      if (chunk.subarray(0, ${HELLO.length}).toString("latin1") === ${JSON.stringify(HELLO)}) { shake(socket); socket.resume(); return; }
      if (!owner) return refuse(socket);
      const inside = next(idle);
      if (inside) join(socket, inside); else { waiting.push(socket); setTimeout(() => { const at = waiting.indexOf(socket); if (at >= 0) { waiting.splice(at, 1); refuse(socket); } }, 5000); }
    });
  }).on("error", () => process.exit(1)).listen(held);
  server.maxConnections = MOST;
};
process.on("message", (message, handle) => {
  if (message === "free") process.exit(0);
  if (message === "still") { if (held) process.send("holds"); return; }
  ({ asks } = message);
  if (!handle) return;
  held = handle; ({ programs, secret } = message); process.send("holds");
}).on("disconnect", () => { if (!held) process.exit(0); serve(); watch(); });
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, () => {});
`;

export interface KeptPort { port: number; secret: string }

const proof = (secret: string, ...parts: (string | number)[]) => createHmac("sha256", secret).update(JSON.stringify(parts)).digest("hex");
const same = (given: string, right: string) => /^[0-9a-f]{64}$/.test(given) && timingSafeEqual(Buffer.from(given), Buffer.from(right));

/** One line, and what came after it goes back to the socket. Undefined when the other side ends or takes too long. */
function lineFrom(socket: Socket, ms?: number): Promise<string | undefined> {
  return new Promise((resolve) => {
    let text = Buffer.alloc(0);
    const done = (line?: string) => { clearTimeout(timer); socket.off("data", heard).off("close", gone).pause(); resolve(line); };
    const gone = () => done(), timer = ms ? setTimeout(() => { done(); socket.destroy(); }, ms) : undefined;
    const heard = (chunk: Buffer) => {
      text = Buffer.concat([text, chunk]);
      const at = text.indexOf(10);
      if (at < 0) { if (text.length > 1000) { done(); socket.destroy(); } return; }
      done(text.subarray(0, at).toString("latin1"));
      if (text.length > at + 1) socket.unshift(text.subarray(at + 1));
    };
    socket.on("data", heard).on("close", gone).resume();
    if (socket.destroyed) done();
  });
}

/**
 * A connection to the keeper of a port, once it has shown that it is the one. Whoever else listens there gets a random number and nothing more,
 * and cannot answer it.
 */
async function reach({ port, secret }: KeptPort, what: "owner" | "channel"): Promise<Socket | undefined> {
  const socket = net.connect({ host: "127.0.0.1", port, noDelay: true }).on("error", () => {}), mine = randomBytes(24).toString("hex");
  socket.write(`${HELLO} ${mine}\n`);
  const [theirs = "", given = ""] = (await lineFrom(socket, 3_000))?.split(" ") ?? [];
  if (!/^[0-9a-f]{48}$/.test(theirs) || !same(given, proof(secret, "keeper", port, mine, theirs))) { socket.destroy(); return undefined; }
  socket.write(`${what} ${proof(secret, "solumd", port, mine, theirs, what)}\n`);
  if (await lineFrom(socket, 3_000) !== "ok") { socket.destroy(); return undefined; }
  return socket;
}

/** How many connections wait at the keeper for the next requests. */
const READY = 6;

/**
 * A small program that has the same listening socket as solumd, from when a public address leads to that port. While solumd lives it does nothing.
 * When solumd ends, is killed or crashes, it is there already, so no other program can take the port in between. It refuses everybody until
 * Tailscale says that nothing public leads there. The next solumd does not take the port back: it opens connections to the keeper, and the
 * keeper gives each one a request from outside. So the port has one owner for as long as the keeper runs. When the keeper itself is killed, the port is free until solumd has taken it again.
 */
export class PortKeeper {
  /** False when it could not start or did not say in time that it has the port. */
  readonly ready: Promise<boolean>;
  readonly secret: string;
  /** It alone listens there, and this solumd gets the requests from it. */
  readonly attached: boolean;
  private child?: ChildProcess;
  private owner?: Socket;
  private over = false;
  /** Called when it is gone although nobody has asked it to. */
  lost?: () => void;

  private constructor(readonly port: number, private asks: boolean, by: { server: Server } | { secret: string; owner: Socket; take: (socket: Socket) => void }) {
    this.attached = "owner" in by;
    if ("owner" in by) {
      this.secret = by.secret; this.owner = by.owner; this.ready = Promise.resolve(true);
      by.owner.on("close", () => { if (!this.over) { this.over = true; this.lost?.(); } }).resume(); by.owner.unref();
      this.owner.write(`asks ${asks}\n`);
      for (let i = 0; i < READY; i++) void this.channel(by.take);
      return;
    }
    this.secret = randomBytes(32).toString("base64url");
    const programs = [...(process.env.PATH ?? "").split(delimiter).filter(Boolean).map((dir) => join(dir, process.platform === "win32" ? "tailscale.exe" : "tailscale")), TAILSCALE_APP.path];
    // In a session of its own, so that what ends solumd with all that it has started does not end this.
    const child = this.child = spawn(process.execPath, ["-e", KEEPER, String(port)], { cwd: tmpdir(), detached: true, windowsHide: true, stdio: ["ignore", "ignore", "ignore", "ipc"] });
    let holds = false;
    this.ready = new Promise((resolve) => {
      const failed = (error?: Error | null) => {
        if (error) console.error(`The port of the inbox cannot be kept: ${error.message}`);
        // One that never had the port is not tried again by itself. `ready` says so.
        clearTimeout(timer);
        const had = holds && !this.over;
        this.over = true; resolve(false);
        if (had) this.lost?.();
      };
      const timer: NodeJS.Timeout = setTimeout(() => { failed(new Error("no answer")); child.kill("SIGKILL"); }, 5_000);
      child.on("error", failed).on("exit", () => failed()).once("message", () => { clearTimeout(timer); holds = true; resolve(true); });
      // Only what is under the server: as a server, the other program would take connections from the start.
      child.send({ secret: this.secret, programs, asks }, (by.server as unknown as { _handle: SendHandle })._handle, (error) => { if (error) failed(error); });
    });
    child.unref(); child.channel?.unref();
  }

  static start(port: number, server: Server, asks: boolean): PortKeeper { return new PortKeeper(port, asks, { server }); }

  /** The one that an earlier solumd has left at this port. Undefined when it is not there, whoever else is. `take` gets each connection from outside. */
  static async attach({ port, secret }: KeptPort, asks: boolean, take: (socket: Socket) => void): Promise<PortKeeper | undefined> {
    const owner = await reach({ port, secret }, "owner");
    return owner && new PortKeeper(port, asks, { secret, owner, take });
  }

  get lives(): boolean { return !this.over; }

  /**
   * Whether it still has the port at this moment. One that somebody has just ended can look alive for a while, because the news of that is
   * on its way. After a no it counts as gone, and `lost` is called as for any other end.
   */
  async confirm(ms = 2_000): Promise<boolean> {
    if (this.over || !await this.ready) return false;
    const { owner, child } = this;
    const said = owner ? (owner.write("still\n"), (await lineFrom(owner, ms)) === "holds") : await new Promise<boolean>((resolve) => {
      const done = (holds: boolean) => { clearTimeout(timer); child!.off("message", yes).off("exit", no); resolve(holds); }, yes = () => done(true), no = () => done(false);
      const timer = setTimeout(no, ms);
      child!.on("message", yes).on("exit", no);
      if (child!.connected) child!.send("still", (error) => { if (error) no(); }); else no();
    });
    if (!owner?.destroyed) owner?.resume();
    if (this.over) return false;
    if (said) return true;
    this.over = true; owner?.destroy(); child?.kill("SIGKILL");
    this.lost?.();
    return false;
  }

  /** Whether Tailscale can say when nothing leads there any more. */
  mind(asks: boolean) {
    if (asks === this.asks) return;
    this.asks = asks;
    if (this.owner) this.owner.write(`asks ${asks}\n`); else this.tell({ asks });
  }

  /** Nothing public leads there. It ends, and the port with it when it is attached. */
  free() { this.over = true; if (this.owner) this.owner.end("free\n"); else this.tell("free"); }

  /** From here on it is alone with the port. */
  leave() { this.over = true; this.owner?.destroy(); if (this.child?.connected) this.child.disconnect(); }

  private tell(message: object | string) { if (this.child?.connected) this.child.send(message, () => {}); }

  /** Waits at the keeper for one request, and is followed by the next. */
  private async channel(take: (socket: Socket) => void): Promise<void> {
    for (let failures = 0; !this.over;) {
      const socket = await reach(this, "channel");
      if (!socket) { if (++failures > 20) { this.owner?.destroy(); return; } await new Promise((resolve) => setTimeout(resolve, 100 * failures).unref()); continue; }
      failures = 0; socket.unref();
      const ended = () => socket.destroy(); this.owner?.once("close", ended);
      const went = await lineFrom(socket); this.owner?.off("close", ended);
      if (went !== "go") { socket.destroy(); continue; }
      socket.ref(); take(socket); socket.resume();
    }
  }
}
