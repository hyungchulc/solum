import { createHash, timingSafeEqual } from "node:crypto";
import { fstatSync, writeSync } from "node:fs";
import { addAbortSignal } from "node:stream";
import type { IncomingMessage, ServerResponse } from "node:http";

const challengeLength = 65; // 32 random bytes, encoded as lowercase hex + LF.
const timeoutMs = 5_000;
const marker = "SOLUM_MANAGED_READY ";
export const MANAGED_HTTP_HEADER = "x-solum-managed-token";
// The readiness receipt is public; this separate domain derives an HTTP capability only from the private frame.
const httpDomain = "solum-managed-http-v1\0";
const tokenPattern = /^[0-9a-f]{64}$/;
export type ManagedHttpVerifier = (token: string) => boolean;
export interface ManagedLaunch { digest: string; verifyHttpToken: ManagedHttpVerifier }

/** The token is never persisted, logged, returned from an endpoint or put in a URL. Keep only its verifier in memory. */
function managedHttpVerifier(challenge: Buffer): ManagedHttpVerifier {
  const derived = createHash("sha256").update(httpDomain).update(challenge).digest("hex");
  const expected = createHash("sha256").update(derived, "ascii").digest();
  return (token) => tokenPattern.test(token) && timingSafeEqual(expected, createHash("sha256").update(token, "ascii").digest());
}

/** A managed request must carry exactly one header. Do not pass the capability to any route, MCP handler or error. */
export function allowManagedHttp(req: IncomingMessage, res: ServerResponse, verify?: ManagedHttpVerifier): boolean {
  if (!verify) return true;
  const values: string[] = [];
  for (let i = 0; i < req.rawHeaders.length; i += 2) {
    if (req.rawHeaders[i]?.toLowerCase() === MANAGED_HTTP_HEADER) values.push(req.rawHeaders[i + 1] ?? "");
  }
  if (values.length !== 1 || !verify(values[0]!)) {
    // Refuse without reading the body or revealing any route or workspace detail.
    res.writeHead(401, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "Connection": "close" });
    res.end('{"error":"Managed daemon authentication required."}');
    return false;
  }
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
    return stat.isFIFO() || stat.isSocket();
  } catch {
    return false;
  }
}

/**
 * An opt-in launcher sends a fresh challenge through its own child's stdin
 * and closes the write end. Complete the bounded handshake before opening a
 * listener or touching the workspace. Ordinary CLI starts ignore stdin.
 */
export async function readManagedLaunch(): Promise<ManagedLaunch | undefined> {
  const managed = process.env.SOLUM_MANAGED_LAUNCH;
  if (managed === undefined) return undefined;
  if (managed !== "1" || !isPipe(0) || !isPipe(1)) {
    throw new Error("Managed daemon launch requires redirected stdin and stdout.");
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const frame = Buffer.alloc(challengeLength);
  let used = 0;
  try {
    for await (const chunk of addAbortSignal(controller.signal, process.stdin)) {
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
    return { digest: createHash("sha256").update(challenge).digest("hex"), verifyHttpToken: managedHttpVerifier(challenge) };
  } catch {
    throw new Error("Managed daemon launch challenge is missing, invalid, or timed out.");
  } finally {
    clearTimeout(timer);
    frame.fill(0);
  }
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
