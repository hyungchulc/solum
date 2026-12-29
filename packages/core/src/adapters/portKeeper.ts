import { spawn, type ChildProcess, type SendHandle } from "node:child_process";
import { randomBytes } from "node:crypto";
import http from "node:http";
import type { Server } from "node:net";
import { delimiter, join } from "node:path";
import { tmpdir } from "node:os";
import { TAILSCALE_APP } from "./tunnels.js";

/** For the small programs that own a port: what everybody gets there who has no business there, the same as from the inbox. */
export const DENY = `
const deny = (req, res) => { res.on("error", () => {}); if (res.headersSent) { res.destroy(); return; } res.writeHead(401, { "WWW-Authenticate": "Bearer", "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", Connection: "close" }); res.end('{"error":"This needs a good token."}'); req.resume(); };
`;

/**
 * For the same programs: `routeGone(find, port)` is done when Tailscale has said twice in a row that nothing public leads to the port. No program, no
 * answer and one that cannot be read are no proof, so it goes on asking then.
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
const routeGone = async (find, port) => {
  for (let clear = 0, wait = 200; ; wait = Math.min(5000, wait * 1.3)) {
    clear = await isClear(find(), port) ? clear + 1 : 0;
    if (clear > 1) return;
    await new Promise((resolve) => setTimeout(resolve, clear ? 200 : wait));
  }
};
`;

/** How the next solumd says that the port is its own. */
const GIVE_BACK = "X-Solum-Give-Back";

const KEEPER = `
const http = require("node:http"), fs = require("node:fs"), { createHash, timingSafeEqual } = require("node:crypto");
${DENY}${ROUTES}
const port = Number(process.argv[1]), hash = (text) => createHash("sha256").update(text).digest();
let held, secret, programs = [], asks = false;
const find = () => programs.find((one) => { try { fs.accessSync(one, fs.constants.X_OK); return true; } catch { return false; } });
process.on("message", (message, handle) => {
  if (message === "free") process.exit(0);
  ({ asks } = message);
  if (!handle) return;
  held = handle; ({ programs } = message); secret = hash(message.secret); process.send("holds");
}).on("disconnect", () => {
  if (!held) process.exit(0);
  const server = http.createServer({ maxHeaderSize: 16384, headersTimeout: 10000, requestTimeout: 10000 }, (req, res) => {
    if (!timingSafeEqual(hash(String(req.headers[${JSON.stringify(GIVE_BACK.toLowerCase())}] ?? "")), secret)) return deny(req, res);
    res.writeHead(204, { Connection: "close" }).end(() => process.exit(0));
  }).on("error", () => process.exit(1)).listen(held);
  server.maxConnections = 64;
  // Tailscale knows nothing of an address of another service. Then only the user knows when it is closed, and tells it to the next solumd.
  if (asks) void routeGone(find, port).then(() => process.exit(0));
});
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, () => {});
`;

/**
 * A small program that has the same listening socket as solumd, from when a public address of the user's own leads to that port. While solumd lives
 * it does nothing. When solumd ends, is killed or crashes, it is there already, so no other program can take the port in between. It refuses
 * everybody until Tailscale says that nothing public leads there, or until the next solumd takes the port back.
 */
export class PortKeeper {
  readonly secret = randomBytes(32).toString("base64url");
  /** False when it could not start. */
  readonly ready: Promise<boolean>;
  private readonly child: ChildProcess;
  private over = false;

  constructor(readonly port: number, server: Server, private asks: boolean) {
    const programs = [...(process.env.PATH ?? "").split(delimiter).filter(Boolean).map((dir) => join(dir, process.platform === "win32" ? "tailscale.exe" : "tailscale")), TAILSCALE_APP.path];
    // In a session of its own, so that what ends solumd with all that it has started does not end this.
    this.child = spawn(process.execPath, ["-e", KEEPER, String(port)], { cwd: tmpdir(), detached: true, windowsHide: true, stdio: ["ignore", "ignore", "ignore", "ipc"] });
    this.ready = new Promise((resolve) => {
      const failed = (error?: Error | null) => { if (error) console.error(`The port of the inbox cannot be kept: ${error.message}`); this.over = true; resolve(false); };
      this.child.on("error", failed).on("exit", () => failed()).once("message", () => resolve(true));
      // Only what is under the server: as a server, the other program would take connections from the start.
      this.child.send({ secret: this.secret, programs, asks }, (server as unknown as { _handle: SendHandle })._handle, (error) => { if (error) failed(error); });
    });
    this.child.unref(); this.child.channel?.unref();
  }

  get lives(): boolean { return !this.over; }

  /** Whether Tailscale can say when nothing leads there any more. */
  mind(asks: boolean) { if (asks !== this.asks) this.tell({ asks: this.asks = asks }); }

  /** Nothing public leads there. */
  free() { this.tell("free"); }

  /** From here on it is alone with the port. */
  leave() { if (this.child.connected) this.child.disconnect(); }

  private tell(message: object | string) { if (this.child.connected) this.child.send(message, () => {}); }

  /** Whether a keeper of an earlier solumd was there and has gone. Anybody else on that port gets a value that is good for nothing else. */
  static takeBack(port: number, secret: string): Promise<boolean> {
    return new Promise((resolve) => {
      const ask = http.get({ host: "127.0.0.1", port, agent: false, timeout: 2_000, headers: { [GIVE_BACK]: secret } }, (answer) => { answer.resume(); resolve(answer.statusCode === 204); });
      ask.on("timeout", () => ask.destroy()).on("error", () => resolve(false));
    });
  }
}
