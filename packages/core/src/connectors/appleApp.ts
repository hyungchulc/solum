import type { McpError } from "../adapters/mcpReach.js";
import { told, type SolumText } from "../texts.js";
import { runAutomation } from "./automation.js";

/** How the app answered last. */
export type AppleAppState = "not-asked" | "allowed" | "refused" | "no-answer" | "unknown";
export interface AppleAppOptions { platform?: NodeJS.Platform; /** Only a test gives another one. */ program?: string; now?: () => Date; /** The first one waits for a person who reads the question of macOS. */ waitMs?: { ask: number; read: number }; maxBytes?: number }

export interface AppleAppKind {
  script: string;
  maxBytes: number;
  /** The error numbers that say that the user, or macOS for the user, does not allow it. */
  refusals: readonly number[];
  Failed: new (message: string) => McpError;
  /** Keeps how the app has answered. */
  note(state: AppleAppState, at: string): void;
  texts: Record<"mac" | "busy" | "stopped" | "much" | "refused" | "silent" | "code" | "failed", SolumText["key"]>;
}

/** One app of macOS that Solum asks over its scripting interface, and what its answers and silences mean. Each app has one of its own. */
export class AppleApp {
  private now?: { stop: AbortController; done: Promise<void> };

  constructor(private readonly kind: AppleAppKind, private readonly options: AppleAppOptions) {}

  get supported() { return (this.options.platform ?? process.platform) === "darwin"; }
  get running() { return !!this.now; }

  /** One at a time: the app answers one question after the other anyway, and Stop has to know which one is meant. */
  async during<T>(signal: AbortSignal, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const { Failed, texts } = this.kind;
    if (!this.supported) throw told(Failed, texts.mac);
    if (this.now) throw told(Failed, texts.busy);
    const stop = new AbortController(), result = work(AbortSignal.any([signal, stop.signal]));
    this.now = { stop, done: result.then(() => {}, () => {}) };
    try { return await result; } finally { this.now = undefined; }
  }

  /** Ends what is being read, and waits until the program is over. */
  async stop(): Promise<void> {
    const now = this.now;
    now?.stop.abort();
    await now?.done;
  }

  async ask<T>(wanted: object, signal: AbortSignal, wait: "ask" | "read" = "read"): Promise<T> {
    const { script, refusals, Failed, texts } = this.kind, { program, waitMs = { ask: 120_000, read: 60_000 }, maxBytes = this.kind.maxBytes } = this.options;
    const end = await runAutomation(script, wanted, { program, timeoutMs: waitMs[wait], maxBytes, signal });
    // Stopped, switched off, or somebody has chosen otherwise: whatever came until then counts for nothing.
    if (signal.aborted || ("failed" in end && end.failed === "stopped")) throw told(Failed, texts.stopped);
    const note = (state: AppleAppState) => this.kind.note(state, (this.options.now?.() ?? new Date()).toISOString());
    if ("answer" in end) {
      note("allowed");
      return end.answer as T;
    }
    // It has answered, only with too much.
    if (end.failed === "much") throw told(Failed, texts.much);
    const code = "code" in end ? end.code : 0;
    if (refusals.includes(code)) {
      note("refused");
      throw told(Failed, texts.refused);
    }
    // It took too long, it is not open, or it was quit in the middle.
    if (end.failed === "late" || [-1712, -600, -609].includes(code)) {
      note("no-answer");
      throw told(Failed, texts.silent);
    }
    note("unknown");
    throw code ? told(Failed, texts.code, { code }) : told(Failed, texts.failed);
  }
}
