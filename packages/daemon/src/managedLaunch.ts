import { createHash } from "node:crypto";
import { fstatSync, writeSync } from "node:fs";
import { addAbortSignal } from "node:stream";

const challengeLength = 65; // 32 random bytes, encoded as lowercase hex + LF.
const timeoutMs = 5_000;
const marker = "SOLUM_MANAGED_READY ";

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
export async function readManagedLaunch(): Promise<string | undefined> {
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
    return createHash("sha256").update(frame.subarray(0, 64)).digest("hex");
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
