import { captureDelay, noteInterruption, awaitingCaptureScope, captureChoice, getSettings, isIncognito, isPausedForSpace, mayCapture, type CaptureStatus, type CaptureWait, type OneDb, type ScreenPoint } from "@solum/core";
import type { FreezeOutcome, NativeCapturePort } from "./nativeCaptureOwner.js";

type Timer = ReturnType<typeof setTimeout>;
interface Clock { after: (delay: number, callback: () => void) => Timer; cancel: (timer: Timer) => void }
const realClock: Clock = {
  after(delay, callback) { const timer = setTimeout(callback, delay); timer.unref(); return timer; },
  cancel: clearTimeout,
};
/** At most 15 automatic launches in an hour without permission. */
export const PERMISSION_MS = 30_000;
export function trayCapture({ state, why }: CaptureStatus) {
  return { capture: state, ...(state === "waiting" && why && { captureWait: why }) };
}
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
  private denials = 0;
  private waitingSince = 0;
  private deniedSince?: number;
  private revoked = false;
  private check = 0;
  private checking?: Promise<CaptureStatus>;
  private asking = false;
  private blockedBy?: CaptureWait;
  private gap?: "permission" | "incognito" | "paused" | null;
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
    // A workspace that recorded a window before the whole display is recorded waits for one more yes, once.
    if (!on && awaitingCaptureScope(this.db)) return { supported: true, state: "waiting", why: "scope", permission, ...(since && { since }) };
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
    const { on, paused } = captureChoice(this.db);
    if (!on || paused) {
      if (this.active) this.stop();
      if (!on) this.last = undefined;
      this.interruption(paused ? "paused" : null);
      return;
    }
    const blocked = this.blocked();
    if (this.active && this.blockedBy !== blocked) this.stop();
    if (!this.active) {
      this.active = true; this.why = "starting"; this.failures = this.denials = 0;
      this.waitingSince = Date.now();
      this.blockedBy = blocked;
      if (blocked) this.interruption(blocked === "incognito" ? "incognito" : null);
      else captureDelay(this.db, { since: this.waitingSince, permission: false, revoked: false });
      this.wait(0); return;
    }
    if (this.timer !== undefined && this.between !== undefined && this.between !== this.interval()) this.waitBetween();
  }
  private interruption(reason: "permission" | "incognito" | "paused" | null): void {
    if (this.gap === reason) return;
    try {
      const open = noteInterruption(this.db, reason ?? undefined);
      this.gap = reason;
      this.deniedSince = reason === "permission" ? open?.from : undefined;
    } catch { /* A disk that cannot keep a gap must not prevent a stop or a retry. */ }
  }
  private stop(): void {
    captureDelay(this.db);
    this.revoked = false;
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
    this.revoked ||= this.permission === "allowed";
    this.permission = "missing"; this.why = "permission"; this.failures = 0;
    this.interruption("permission");
    captureDelay(this.db, { since: this.deniedSince ?? this.waitingSince, permission: true, revoked: this.revoked });
    this.wait(Math.min(FAILED_MOST_MS, PERMISSION_MS * 2 ** Math.min(this.denials++, 10)));
  }

  private async step(epoch: number): Promise<void> {
    if (epoch !== this.epoch) return;
    if (!mayCapture(this.db)) { this.follow(); return; }
    // The helper does not even look which windows are open then.
    const blocked = this.blocked();
    this.blockedBy = blocked;
    if (blocked) {
      this.endPort(); captureDelay(this.db);
      this.interruption(blocked === "incognito" ? "incognito" : null);
      this.waitBetween(); return;
    }
    if (!this.port?.alive) {
      const port = this.port = this.launch!(() => epoch === this.epoch && mayCapture(this.db) && !this.blocked());
      const allowed = await port.open();
      if (epoch !== this.epoch) return;
      if (allowed === false) { this.missing(); return; }
      if (allowed === undefined) { this.failed(); return; }
      this.permission = "allowed";
      this.denials = 0; this.revoked = false;
      this.waitingSince = this.deniedSince ?? this.waitingSince;
      this.interruption(null);
      this.why = "preparing";
      if (!this.last) captureDelay(this.db, { since: this.waitingSince, permission: false, revoked: false });
      else captureDelay(this.db);
      const ready = await port.warm();
      if (epoch !== this.epoch) return;
      if (ready === false) { this.missing(); return; }
      if (!ready) { this.failed(); return; }
      if (!mayCapture(this.db) || this.blocked()) { this.follow(); return; }
    }
    const { port } = this;
    this.why = undefined;
    const outcome = await port!.capture();
    if (epoch !== this.epoch) return;
    if (outcome === "stored") { this.last = new Date().toISOString(); captureDelay(this.db); }
    if (!port!.alive) { if (port!.permitted === false) this.missing(); else this.failed(); return; }
    this.failures = 0;
    this.waitBetween();
  }

  /**
   * What macOS allows now, and with `ask` after its question to the user. A helper of its own answers, because one that runs already can
   * have an old answer. It takes no picture and needs no yes.
   */
  async look(ask = false): Promise<CaptureStatus> {
    if (!this.launch || this.closed || this.blocked()) return this.status();
    if (this.checking && (!ask || this.asking)) return this.checking;
    const check = ++this.check;
    this.asking = ask;
    const work = this.probe(ask, check);
    this.checking = work;
    try { return await work; }
    finally { if (this.checking === work) this.checking = undefined; }
  }

  private async probe(ask: boolean, check: number): Promise<CaptureStatus> {
    const port = this.launch!(() => false);
    this.looks.add(port);
    try {
      let allowed = await port.open();
      if (ask && allowed === false) allowed = await port.ask();
      if (check !== this.check || this.closed) return this.status();
      if (allowed === false && this.active && this.why !== "permission") {
        // A fresh denial invalidates even an in-flight grant from an older helper.
        ++this.epoch;
        this.missing();
      } else if (allowed === undefined) {
        if (!this.active) this.permission = "unknown";
      } else {
        this.permission = allowed ? "allowed" : "missing";
        if (allowed && this.active && this.why === "permission") {
          ++this.epoch; this.endPort(); this.why = "starting"; this.wait(0);
        }
      }
    } finally {
      this.looks.delete(port);
      port.close();
    }
    return this.status();
  }

  /**
   * One picture of the screen now, for somebody who draws on it and asks (#954). It does not need recording to be on: the
   * user's own ask for this one picture is the consent. What stands in the way of recording in Solum (incognito, a
   * full disk) refuses it, and the helper keeps every other rule. Nothing is stored. The helper of the recording takes it
   * when it is there and not reading a screen of its own; otherwise one is started for it, which ends when the text is read.
   */
  async freeze(ask = false, at?: ScreenPoint): Promise<FreezeOutcome> {
    if (!this.launch || this.closed) return { state: "refused", reason: "unsupported" };
    const blocked = this.blocked();
    if (blocked) return { state: "refused", reason: blocked === "incognito" ? "incognito" : "disk" };
    const running = this.port?.alive ? await this.port.freeze?.(ask, at) : undefined;
    if (running) return running;
    let port: NativeCapturePort | undefined, taken: FreezeOutcome | undefined;
    const done = () => { this.looks.delete(port!); port!.close(); };
    try {
      this.looks.add(port = this.launch(() => true));
      taken = await port.freeze?.(ask, at);
    } catch { /* Such as a helper that is not the one of this app. */ }
    if (taken?.state === "frozen") void taken.text.finally(done);
    else if (port) done();
    return taken ?? { state: "refused", reason: "helper" };
  }

  async close(): Promise<void> {
    this.closed = true;
    this.stop();
    for (const port of this.looks) port.close();
    await this.pending?.catch(() => {});
  }
}
