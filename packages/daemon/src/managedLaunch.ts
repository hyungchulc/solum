import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { fstatSync, writeSync } from "node:fs";
import { addAbortSignal } from "node:stream";
import type { IncomingMessage, ServerResponse } from "node:http";
import { Socket } from "node:net";
import type { OneDb, StartProgress } from "@solum/core";
import { NativeCaptureWriterBridge, captureWriterKey } from "./nativeCaptureWriterBridge.js";

const challengeLength = 65; // 32 random bytes, encoded as lowercase hex + LF.
const timeoutMs = 5_000;
const marker = "SOLUM_MANAGED_READY ";
const progressMarker = "SOLUM_MANAGED_PROGRESS ";
/** The app shows it once a second. */
const progressEveryMs = 500;
export const MANAGED_HTTP_HEADER = "x-solum-managed-token";
// The readiness receipt is public; this separate domain derives an HTTP capability only from the private frame.
const httpDomain = "solum-managed-http-v1\0";
const tokenPattern = /^[0-9a-f]{64}$/;
export const MANAGED_NONCE_HEADER = "x-solum-managed-nonce";
export const MANAGED_PROOF_HEADER = "x-solum-managed-proof";
const proofDomain = "solum-managed-proof-v1\0";
const proofPath = "/api/managed-proof";
/** The request comes right behind the proof, but one long step of solumd can lie between the two. The app waits as long (`BUSY_TIMEOUT` there). */
const proofLifetimeMs = 60_000;
export type ManagedHttpVerifier = (req: IncomingMessage, res: ServerResponse) => boolean;
export interface ManagedLaunch { digest: string; verifyHttpToken: ManagedHttpVerifier; captureWriter?: ManagedWriterChannel }

/** Owned optional inherited stream, never a general renderer capability. The
 * descriptor hint selects a transport only, not authority. Startup challenge
 * independently derives the key; production admission remains false until a
 * signed helper and actual direct native gesture are independently verified. */
class ManagedWriterChannel {
  private attached=false;
  private closed=false;
  private bridge?:NativeCaptureWriterBridge;
  constructor(private readonly socket:Socket,private readonly key:Buffer,private readonly digest:string){
    socket.unref();socket.on("error",this.close);socket.once("close",this.close);socket.once("end",this.close);
  }
  attach(db:OneDb,stillOwned:()=>boolean):void{
    if(this.closed||this.attached)return;
    this.attached=true;
    try{
      this.bridge=new NativeCaptureWriterBridge(db,this.socket,this.key,this.digest,stillOwned);
    }catch{this.close();}
  }
  close=()=>{
    if(this.closed)return;this.closed=true;
    this.bridge?.close();this.key.fill(0);this.socket.destroy();
  };
}
function adoptWriterSocket(hint:string|undefined):Socket|undefined{
  if(hint===undefined)return undefined;
  // Native allocates an exclusive high descriptor; never stdin, stdout,
  // stderr, arbitrary filenames/listeners or a runtime-provided socket URL.
  if(!/^[0-9]+$/.test(hint)||hint.length>4)throw new Error("Invalid private writer descriptor.");
  const fd=Number(hint);
  if(fd<64||fd>4096||String(fd)!==hint||!fstatSync(fd).isSocket())throw new Error("Invalid private writer descriptor.");
  const socket=new Socket({fd,readable:true,writable:true});
  // A TCP descriptor is never a private inherited local control stream.
  if(socket.remoteAddress!==undefined||socket.localAddress!==undefined||socket.remotePort!==undefined||socket.localPort!==undefined){
    socket.destroy();throw new Error("Invalid private writer transport.");
  }
  return socket;
}

function rawValues(req: IncomingMessage, name: string): string[] {
  const values: string[] = [];
  for (let i = 0; i < req.rawHeaders.length; i += 2) {
    if (req.rawHeaders[i]?.toLowerCase() === name) values.push(req.rawHeaders[i + 1] ?? "");
  }
  return values;
}

function refuseManaged(res: ServerResponse, status = 401): false {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "Connection": "close" });
  res.end('{"error":"Managed daemon authentication required."}');
  return false;
}

/** A managed authority must be canonical and address the actual listening port. */
function trustedManagedAuthority(req: IncomingMessage): boolean {
  const hosts = rawValues(req, "host"), origins = rawValues(req, "origin");
  const port = req.socket.localPort;
  if (hosts.length !== 1 || origins.length > 1 || !port) return false;
  const host = hosts[0]!;
  return ["127.0.0.1", "localhost"].some(name => host === `${name}:${port}` || port === 80 && host === name);
}

/** Private derived token in memory; no persisted or returned credential. Proof is one shot on each socket. */
export function managedHttpVerifier(challenge: Buffer): ManagedHttpVerifier {
  const token = Buffer.from(createHash("sha256").update(httpDomain).update(challenge).digest("hex"), "ascii");
  const expected = createHash("sha256").update(token).digest();
  const proofs = new WeakMap<IncomingMessage["socket"], number>();
  const spent = new WeakSet<IncomingMessage["socket"]>();
  // Bounded global proof work; clients cannot retain unbounded nonce/session state.
  let budget = 512, refill = performance.now();
  return (req, res) => {
    const now = performance.now();
    if (spent.has(req.socket)) return refuseManaged(res);
    const previous = proofs.get(req.socket);
    // Any next request consumes the proof, even if malformed/unauthorized.
    if (previous !== undefined) { proofs.delete(req.socket); spent.add(req.socket); }
    const refuse = (status = 401) => { spent.add(req.socket); return refuseManaged(res, status); };
    if (!trustedManagedAuthority(req)) return refuse(403);
    const nonces = rawValues(req, MANAGED_NONCE_HEADER);
    const tokens = rawValues(req, MANAGED_HTTP_HEADER);
    if (req.url === proofPath) {
      if (previous !== undefined || req.method !== "GET" || req.httpVersion !== "1.1" ||
        nonces.length !== 1 || !tokenPattern.test(nonces[0]!) || tokens.length !== 0 ||
        rawValues(req, "origin").length !== 0 ||
        rawValues(req, "sec-fetch-site").length !== 0 ||
        rawValues(req, "transfer-encoding").length !== 0 ||
        rawValues(req, "expect").length !== 0 ||
        rawValues(req, "upgrade").length !== 0 ||
        !["", "0"].includes(req.headers["content-length"] ?? "") ||
        (req.headers.connection ?? "").toLowerCase().split(",").some(value => value.trim() === "close")) {
        return refuse();
      }
      budget = Math.min(512, budget + (now - refill) * 0.256);
      refill = now;
      if (budget < 1) return refuse(429);
      budget--;
      proofs.set(req.socket, now);
      const proof = createHmac("sha256", token).update(proofDomain).update(nonces[0]!, "ascii").digest("hex");
      res.writeHead(204, { [MANAGED_PROOF_HEADER]: proof, "Cache-Control": "no-store" });
      res.end();
      return false;
    }
    if (previous === undefined || now - previous > proofLifetimeMs || nonces.length !== 0 ||
      tokens.length !== 1 || !tokenPattern.test(tokens[0]!) ||
      !timingSafeEqual(expected, createHash("sha256").update(tokens[0]!, "ascii").digest())) return refuse();
    // The connection has served its single authorized request. Never reuse it.
    res.shouldKeepAlive = false;
    res.setHeader("Connection", "close");
    return redactManagedToken(req);
  };
}

/** A managed gate handles proof/denial before dispatch and redacts accepted credentials. */
export function allowManagedHttp(req: IncomingMessage, res: ServerResponse, verify?: ManagedHttpVerifier): boolean {
  return verify ? verify(req, res) : true;
}

function redactManagedToken(req: IncomingMessage): boolean {
  // Materialize both lazily parsed views before touching rawHeaders: Node uses the original header count to build them.
  const headers = req.headers, distinct = req.headersDistinct;
  delete headers[MANAGED_HTTP_HEADER];
  delete distinct[MANAGED_HTTP_HEADER];
  // Keep the original array length for Node's parser bookkeeping while removing the capability and its name.
  for (let i = 0; i < req.rawHeaders.length; i += 2) if (req.rawHeaders[i]?.toLowerCase() === MANAGED_HTTP_HEADER) {
    req.rawHeaders[i] = "X-Solum-Managed-Redacted";
    req.rawHeaders[i + 1] = "";
  }
  return true;
}

function isPipe(fd: number): boolean {
  try {
    const stat = fstatSync(fd);
    // Node child_process pipes can be Unix sockets, whereas a native
    // launcher may use OS pipes. Never read from a terminal or file.
    // On Windows isFIFO() always says no, and only the mode itself is right.
    return (stat.mode & 0o170000) === 0o010000 || stat.isSocket();
  } catch {
    return false;
  }
}

/** The app asks for an orderly end with this line. On Windows it is the only way, because no signal asks there. */
const quitOrder = "quit\n";

/**
 * The frame of an app that keeps its end of stdin open. After it only `quit` as the first line says something, and the end: the app is gone
 * then, whatever the reason was.
 */
function readOpenFrame(frame: Buffer, signal: AbortSignal, ownerGone: () => void, asked: () => void): Promise<number> {
  const input = process.stdin;
  return new Promise((resolve, reject) => {
    let used = 0, gone = false, order = "";
    const end = () => {
      if (gone) return;
      gone = true;
      if (used < frame.length) reject(new Error("The app has gone.")); else ownerGone();
    };
    input.on("data", (chunk: Buffer) => {
      const rest = chunk.subarray(frame.length - used);
      // An app that calls off its start at once sends both together. Anything else is no frame.
      if (used < frame.length && rest.length && !quitOrder.startsWith(rest.toString("latin1"))) { reject(new Error("Invalid launch frame.")); return; }
      if (used < frame.length && (used += chunk.copy(frame, used)) === frame.length) resolve(used);
      if (!rest.length || order.length >= quitOrder.length) return;
      order = (order + rest.toString("latin1")).slice(0, quitOrder.length);
      if (order === quitOrder) asked();
    });
    for (const event of ["end", "close", "error"]) input.once(event, end);
    signal.addEventListener("abort", () => reject(new Error("Timed out.")), { once: true });
    // Nobody is to be kept waiting by it.
    (input as unknown as Socket).unref?.();
  });
}

/**
 * An opt-in launcher sends a fresh challenge through its own child's stdin. With `SOLUM_MANAGED_LIFELINE=1` it keeps the
 * write end open for as long as it lives, and `ownerGone` is called once when that ends (#725). `asked` is called when the
 * app asks for the end through the same pipe (#757). Without, it closes the write end. Complete the bounded handshake before opening a
 * listener or touching the workspace. Ordinary CLI starts ignore stdin.
 */
export async function readManagedLaunch(ownerGone: () => void, asked: () => void): Promise<ManagedLaunch | undefined> {
  const managed = process.env.SOLUM_MANAGED_LAUNCH;
  const lifeline = process.env.SOLUM_MANAGED_LIFELINE === "1";
  delete process.env.SOLUM_MANAGED_LIFELINE;
  const writerHint=process.env.SOLUM_MANAGED_WRITER_FD;
  // Do not delegate descriptor hints to later CLI/plugin children. Hint alone
  // is never read in a normal non-managed launch and never grants authority.
  delete process.env.SOLUM_MANAGED_WRITER_FD;
  if (managed === undefined) return undefined;
  if (managed !== "1" || !isPipe(0) || !isPipe(1)) {
    throw new Error("Managed daemon launch requires redirected stdin and stdout.");
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const frame = Buffer.alloc(challengeLength);
  let used = 0;
  let writerSocket:Socket|undefined;
  // Without the app nobody reads these any more. An orderly end must not become a crash by that.
  for (const output of [process.stdout, process.stderr]) output.on("error", () => {});
  try {
    if (lifeline) used = await readOpenFrame(frame, controller.signal, ownerGone, asked);
    else for await (const chunk of addAbortSignal(controller.signal, process.stdin)) {
      if (!Buffer.isBuffer(chunk) || used + chunk.length > frame.length) {
        throw new Error("Invalid launch frame.");
      }
      chunk.copy(frame, used);
      used += chunk.length;
    }
    // latin1, not ascii, so a byte with its high bit set cannot masquerade
    // as an ASCII hex character.
    const text = frame.toString("latin1");
    if (used !== frame.length || !/^[0-9a-f]{64}\n$/.test(text)) {
      throw new Error("Invalid launch frame.");
    }
    const challenge = frame.subarray(0, 64);
    const digest=createHash("sha256").update(challenge).digest("hex");
    writerSocket=adoptWriterSocket(writerHint);
    const captureWriter=writerSocket?new ManagedWriterChannel(writerSocket,captureWriterKey(challenge),digest):undefined;
    return { digest, verifyHttpToken: managedHttpVerifier(challenge), ...(captureWriter&&{captureWriter}) };
  } catch {
    writerSocket?.destroy();
    throw new Error("Managed daemon launch challenge is missing, invalid, or timed out.");
  } finally {
    clearTimeout(timer);
    frame.fill(0);
  }
}

/**
 * What the start is doing, for the window of the app (#726). The app gives up when nothing new has come for a while, so
 * this is said only when something has really gone on. Only fixed names and numbers.
 */
export function managedProgress(digest: string, write: (line: string) => void = (line) => { writeSync(1, line); }): (progress: StartProgress) => void {
  let step = "", at = 0;
  return (progress) => {
    const now = performance.now();
    if (progress.step === step && !progress.quiet && now - at < progressEveryMs) return;
    step = progress.step;
    at = now;
    // The app that is gone is noticed elsewhere, and with a full pipe there is only less to see.
    try { write(progressMarker + JSON.stringify({ version: 1, digest, ...progress }) + "\n"); } catch { /* See above. */ }
  };
}

/**
 * A launcher matches this receipt from its own child against the digest of
 * its fresh challenge, expected PID and port. A receipt is not a reusable
 * authentication token and does not authorize any HTTP request.
 */
export function announceManagedReady(digest: string, port: number): void {
  const frame = Buffer.from(marker + JSON.stringify({ version: 1, digest, pid: process.pid, port }) + "\n");
  try {
    // One small record, no retry of partial writes. If the parent went away
    // or the pipe is full, the managed launch does not declare readiness.
    if (writeSync(1, frame) !== frame.length) throw new Error("Short write.");
  } catch {
    throw new Error("Managed daemon readiness could not be delivered.");
  }
}
