import { spawn } from "node:child_process";
import { once } from "node:events";
import type { TrustedHelper } from "./nativeSpeechOwner.js";

/** One request to the program of the Mac app, in a process of its own. `close` is called in any case. */
export interface HelperRun {
  /** Exactly `length` bytes of its answer, or nothing when it has ended or says nothing for too long. */
  take(length: number): Promise<Buffer | undefined>;
  /** Whether it could be started at all. Known for sure once `take` has answered. */
  started(): boolean;
  /** Ends it, and returns when it is gone. */
  close(): Promise<void>;
}

/**
 * Starts the program for one thing. It is the one that recognizes speech, so that the app has only one to build, sign and check. It gets
 * the request on its input, never as arguments. `patience` is how long it may say nothing. Undefined when it is not the one any more that
 * came with the app.
 */
export function askHelper(helper: TrustedHelper, word: string, request: readonly (string | Uint8Array)[], patience: number, signal?: AbortSignal): HelperRun | undefined {
  signal?.throwIfAborted();
  if (!helper.current()) return undefined;
  const child = spawn(helper.path, [word], { env: { PATH: "/usr/bin:/bin" }, stdio: ["pipe", "pipe", "ignore"], windowsHide: true });
  const gone = once(child, "close").catch(() => undefined), stop = () => { child.kill("SIGKILL"); };
  let failed = false, waiting: Buffer = Buffer.alloc(0);
  child.on("error", () => { failed = true; });
  child.stdin.on("error", () => undefined);
  signal?.addEventListener("abort", stop, { once: true });
  const pieces = child.stdout[Symbol.asyncIterator]() as AsyncIterator<Buffer>;
  for (const part of request) child.stdin.write(part);
  child.stdin.end();
  return {
    async take(length) {
      const have = [waiting];
      let size = waiting.length;
      while (size < length) {
        const timer = setTimeout(stop, patience);
        const { value, done } = await pieces.next().catch(() => ({ value: undefined, done: true as const })).finally(() => clearTimeout(timer));
        if (done || !value) return undefined;
        have.push(value);
        size += value.length;
      }
      const all = Buffer.concat(have, size);
      waiting = all.subarray(length);
      return all.subarray(0, length);
    },
    started: () => !failed,
    async close() {
      signal?.removeEventListener("abort", stop);
      stop();
      // It is not gone while there is something in the pipe that nobody has read.
      child.stdout.destroy();
      if (!failed) await gone;
    },
  };
}
