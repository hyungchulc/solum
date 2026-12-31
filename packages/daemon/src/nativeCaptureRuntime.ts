import { captureChoice, getSettings, isIncognito, isPausedForSpace, mayCapture, type OneDb } from "@solum/core";
import type { NativeCapturePort } from "./nativeCaptureOwner.js";

/** Why nothing is recorded although it is switched on. */
export type CaptureWait = "starting" | "permission" | "incognito" | "disk" | "helper";
export interface CaptureStatus {
  /** Only the Mac app has the part that looks at the screen. */
  supported: boolean;
  state: "off" | "paused" | "waiting" | "recording";
  why?: CaptureWait;
  /** What macOS said last. Unknown until somebody has asked. */
  permission: "allowed" | "missing" | "unknown";
  /** Since when it is switched on. */
  since?: string;
  /** The last capture that was stored since Solum started. */
  last?: string;
}
type Timer = ReturnType<typeof setTimeout>;
interface Clock { after: (delay: number, callback: () => void) => Timer; cancel: (timer: Timer) => void }
const realClock: Clock = {
  after(delay, callback) { const timer = setTimeout(callback, delay); timer.unref(); return timer; },
  cancel: clearTimeout,
};
/** Until the permission is asked for again, and the first and the longest wait after a helper that failed. */
export const PERMISSION_MS = 15_000;
const FAILED_MS = 15_000, FAILED_MOST_MS = 5 * 60_000;

/**
 * Records while the user's choice says so, one picture at a time. The choice is read before every step, so nothing here has to be told
 * to stop, and after a restart it goes on where the choice still holds. The writer reads it once more in the step that stores.
 */
export class NativeCaptureRuntime {
  private launch?: (authorized: () => boolean) => NativeCapturePort;
  private active = false;
  private closed = false;
  private epoch = 0;
  private timer?: Timer;
  /** The pause that the timer waits for, when it is the one between two pictures. */
  private between?: number;
  private port?: NativeCapturePort;
  private why?: CaptureWait = "starting";
  private permission: CaptureStatus["permission"] = "unknown";
  private failures = 0;
  private last?: string;
  private pending?: Promise<void>;
  private readonly looks = new Set<NativeCapturePort>();

  constructor(private readonly db: OneDb, private readonly clock: Clock = realClock) {}

  /** Only the start of solumd by the app does this, with the helper from the same bundle. */
  attach(launch: (authorized: () => boolean) => NativeCapturePort): void { this.launch = launch; }

  status(): CaptureStatus {
    const { permission, last } = this;
    if (!this.launch || this.closed) return { supported: false, state: "off", permission: "unknown" };
    const { on, paused, since } = captureChoice(this.db);
    if (!on) return { supported: true, state: "off", permission };
    const base = { supported: true, permission, since, ...(last && { last }) };
    if (paused) return { ...base, state: "paused" };
    const why = this.blocked() ?? this.why;
    return why ? { ...base, state: "waiting", why } : { ...base, state: "recording" };
  }
  /** What stands in the way in Solum itself. It goes on by itself afterwards. */
  private blocked(): CaptureWait | undefined { return isIncognito(this.db) ? "incognito" : isPausedForSpace(this.db) ? "disk" : undefined; }
  private interval(): number { return Math.max(1, getSettings(this.db).connections.captureIntervalSec) * 1000; }

  /** Begins or ends, as the choice is now. Called at the start and after every change. */
  follow(): void {
    if (!this.launch || this.closed) return;
    if (!mayCapture(this.db)) { if (this.active) this.stop(); return; }
    if (!this.active) { this.active = true; this.why = "starting"; this.failures = 0; this.wait(0); return; }
    if (this.timer !== undefined && this.between !== undefined && this.between !== this.interval()) this.waitBetween();
  }
  private stop(): void {
    ++this.epoch;
    this.active = false;
    this.cancel();
    // Whatever is under way cannot be stored any more after this line.
    this.port?.close();
    this.port = undefined;
  }
  private cancel(): void {
    if (this.timer !== undefined) this.clock.cancel(this.timer);
    this.timer = this.between = undefined;
  }
  private wait(ms: number): void {
    this.cancel();
    const { epoch } = this;
    this.timer = this.clock.after(ms, () => {
      this.timer = this.between = undefined;
      const work = this.step(epoch).catch(() => { if (epoch === this.epoch) this.failed(); });
      this.pending = work;
      void work.then(() => { if (this.pending === work) this.pending = undefined; });
    });
  }
  private waitBetween(): void { const ms = this.interval(); this.wait(ms); this.between = ms; }
  private endPort(): void { this.port?.close(); this.port = undefined; }
  private failed(): void {
    this.endPort();
    this.why = "helper";
    this.wait(Math.min(FAILED_MOST_MS, FAILED_MS * 2 ** Math.min(this.failures++, 10)));
  }
  private missing(): void {
    this.endPort();
    this.permission = "missing"; this.why = "permission"; this.failures = 0;
    this.wait(PERMISSION_MS);
  }

  private async step(epoch: number): Promise<void> {
    if (epoch !== this.epoch) return;
    if (!mayCapture(this.db)) { this.stop(); return; }
    // The helper does not even look which windows are open then.
    if (this.blocked()) { this.endPort(); this.waitBetween(); return; }
    if (!this.port?.alive) {
      const port = this.port = this.launch!(() => epoch === this.epoch && mayCapture(this.db));
      const allowed = await port.open();
      if (epoch !== this.epoch) return;
      if (allowed === false) { this.missing(); return; }
      if (allowed === undefined) { this.failed(); return; }
      this.permission = "allowed";
    }
    const { port } = this;
    this.why = undefined;
    const outcome = await port!.capture();
    if (epoch !== this.epoch) return;
    if (outcome === "stored") this.last = new Date().toISOString();
    if (!port!.alive) { if (port!.permitted === false) this.missing(); else this.failed(); return; }
    this.failures = 0;
    this.waitBetween();
  }

  /**
   * What macOS allows now, and with `ask` after its question to the user. A helper of its own answers, because one that runs already can
   * have an old answer. It takes no picture and needs no yes.
   */
  async look(ask = false): Promise<CaptureStatus> {
    if (!this.launch || this.closed) return this.status();
    const port = this.launch(() => false);
    this.looks.add(port);
    try {
      let allowed = await port.open();
      if (ask && allowed === false) allowed = await port.ask();
      this.permission = allowed === undefined ? "unknown" : allowed ? "allowed" : "missing";
      if (allowed && this.active && this.why === "permission" && this.timer !== undefined) { this.why = "starting"; this.wait(0); }
    } finally {
      this.looks.delete(port);
      port.close();
    }
    return this.status();
  }

  async close(): Promise<void> {
    this.closed = true;
    this.stop();
    for (const port of this.looks) port.close();
    await this.pending?.catch(() => {});
  }
}
