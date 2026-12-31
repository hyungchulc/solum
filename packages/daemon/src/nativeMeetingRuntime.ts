import { allowedCallApps, callAppOf, isIncognito, meetingChoice, MeetingSigns, Recordings, told, type CallApp, type MeetingWatchStatus, type OneDb, type OthersState } from "@solum/core";
import { CallSound } from "./callSound.js";
import type { MeetingLook, NativeMeetingPort } from "./nativeMeetingOwner.js";

type Timer = ReturnType<typeof setTimeout>;
export interface MeetingClock { after: (delay: number, callback: () => void) => Timer; cancel: (timer: Timer) => void; now: () => number }
const realClock: MeetingClock = {
  after(delay, callback) { const timer = setTimeout(callback, delay); timer.unref(); return timer; },
  cancel: clearTimeout, now: () => performance.now(),
};
const LOOK_MS = 3000, FAILED_MS = 15_000;
/** How old a look may be for a call to count. One helper that ended does not end a recording, and one that stays away does. */
const FRESH_MS = 30_000;

/** The sound of the others for one recording. It has a helper of its own, so that nothing of it is left when that has ended. */
interface Ear { lease: string; port: NativeMeetingPort; sound: CallSound; /** Of the call that the user has said yes to, and then no other one. */ only?: CallApp; app?: CallApp; over: boolean; timer?: Timer }

/**
 * Notices calls while the user wants that, and hears the call app for a recording that is being made. It records nothing itself: the window
 * does, with its one microphone, and asks here before it begins. Every choice is read again before each step.
 */
export class NativeMeetingRuntime {
  private launch?: () => NativeMeetingPort;
  private readonly signs = new MeetingSigns();
  private readonly recordings: Recordings;
  private active = false;
  private closed = false;
  private epoch = 0;
  private timer?: Timer;
  private port?: NativeMeetingPort;
  /** Nobody is told of a call, and none begins by itself, while the screen is locked or dark. */
  private awake = false;
  private lookedAt = -Infinity;
  private failures = 0;
  private problem?: MeetingWatchStatus["problem"];
  private permission: MeetingWatchStatus["permission"] = "unknown";
  private ear?: Ear;
  private readonly looks = new Set<NativeMeetingPort>();
  /** What macOS shows as the names of the programs, because one of them may be excluded by that. */
  private readonly names = new Map<string, string>();

  constructor(private readonly db: OneDb, private readonly clock: MeetingClock = realClock) { this.recordings = new Recordings(db); }

  /** Only the start of solumd by the app does this, with the helper from the same bundle. */
  attach(launch: () => NativeMeetingPort): void { this.launch = launch; }

  status(): MeetingWatchStatus {
    const supported = !!this.launch && !this.closed, choice = meetingChoice(this.db);
    if (!supported) return { supported, notice: false, own: [], others: false, permission: "unknown" };
    const call = this.shown(choice.notice), alive = !!this.recordings.state()?.alive;
    // Whoever records already needs no offer, also not after they have ended it.
    if (call && alive) this.signs.take("other");
    return {
      supported, ...choice, permission: this.permission, ...(this.active && this.problem && { problem: this.problem }),
      ...(call && { call: { id: call.id, app: call.app.name, state: call.over ? "over" : call.taken ? "taken" : choice.own.includes(call.app.id) && this.signs.mayBeOwn() ? "own" : "ask" } }),
    };
  }
  private allowed(): CallApp[] { return allowedCallApps(this.db, this.names); }
  /** Asks for the apps that are not excluded. One can turn out to be only by the names in the answer, and one without a name cannot be told, so both are left out of it. */
  private async see(port: NativeMeetingPort): Promise<MeetingLook | undefined> {
    const seen = await port.look(this.allowed().flatMap(({ bundles }) => bundles));
    if (!seen) return undefined;
    for (const [program, name] of Object.entries(seen.names)) this.names.set(program, name);
    const apps = this.allowed().filter(({ bundles }) => bundles.some((one) => this.names.has(one)));
    return { ...seen, using: seen.using.filter((name) => apps.some((app) => app === callAppOf(name))) };
  }
  /** Nothing of a call while something stands in the way. A recording that began by itself ends when its call is not here any more. */
  private shown(notice: boolean) {
    const { call } = this.signs;
    if (!notice || !this.active || !this.awake || !call || this.clock.now() - this.lookedAt > FRESH_MS || isIncognito(this.db) || !this.allowed().includes(call.app)) return undefined;
    return call;
  }

  /**
   * What becomes of a call: recorded by a press, recorded by itself, or neither. It is decided once and only as it stands now, so two windows
   * never both begin, and a "Not now" holds until the call is over.
   */
  decide(id: string, what: "record" | "own" | "no"): MeetingWatchStatus {
    const { call } = this.status();
    if (call?.id !== id || !(call.state === "own" || (call.state === "ask" && what !== "own"))) throw told(Error, "Stale call: it is over, or it was decided already.");
    this.signs.take(what === "record" ? "asked" : what);
    return this.status();
  }

  /** Asked once more in the moment in which a recording begins by itself, because the microphone took its time to open. */
  mayBegin(id: string): boolean {
    const { notice, own } = meetingChoice(this.db), call = this.shown(notice);
    return call?.id === id && !call.over && call.taken === "own" && own.includes(call.app.id) && this.signs.mayBeOwn();
  }

  /** Begins or ends, as the choice is now. Called at the start and after every change. */
  follow(): void {
    if (!this.launch || this.closed) return;
    const { notice, others } = meetingChoice(this.db);
    if (!others) this.deaf();
    if (notice === this.active) return;
    if (notice) { this.active = true; this.problem = undefined; this.wait(0); } else this.stop();
  }
  private stop(): void {
    ++this.epoch;
    this.active = this.awake = false;
    if (this.timer !== undefined) this.clock.cancel(this.timer);
    this.timer = undefined;
    this.signs.forget();
    this.endPort();
  }
  private endPort(): void { const { port } = this; this.port = undefined; port?.close(); }
  private wait(ms: number): void {
    const { epoch } = this;
    this.timer = this.clock.after(ms, () => {
      this.timer = undefined;
      void this.step(epoch).catch(() => FAILED_MS).then((next) => { if (epoch === this.epoch) this.wait(next); });
    });
  }
  /** One look, and how long to wait for the next one. */
  private async step(epoch: number): Promise<number> {
    const { notice } = meetingChoice(this.db);
    if (!notice) { this.stop(); return 0; }
    // Not even looked then. A call that goes on afterwards is the same one.
    if (isIncognito(this.db)) { this.endPort(); return LOOK_MS; }
    if (!this.port?.alive) {
      const port = this.port = this.launch!(), allowed = await port.open();
      if (epoch !== this.epoch) return 0;
      if (allowed === undefined) return this.failed();
      this.permission = allowed ? "allowed" : "missing";
    }
    const seen = await this.see(this.port!);
    if (epoch !== this.epoch) return 0;
    if (!seen) return this.failed();
    this.awake = seen.awake; this.lookedAt = this.clock.now(); this.failures = 0;
    this.problem = seen.known ? undefined : "system";
    this.signs.look(seen.using, this.clock.now());
    return LOOK_MS;
  }
  private failed(): number { this.endPort(); this.problem = "helper"; return this.failures++ ? FAILED_MS : LOOK_MS; }

  /** What macOS allows now, and with `ask` after its question to the user. A helper of its own answers, because one that runs can have an old answer. */
  async look(ask = false): Promise<MeetingWatchStatus> {
    if (!this.launch || this.closed) return this.status();
    const port = this.launch();
    this.looks.add(port);
    try {
      let allowed = await port.open();
      if (ask && allowed === false) allowed = await port.ask();
      this.permission = allowed === undefined ? "unknown" : allowed ? "allowed" : "missing";
    } finally { this.looks.delete(port); port.close(); }
    return this.status();
  }

  /** For a recording that has begun: looks for the call app and hears it, if the user wants that. False when only the microphone will be in it. */
  hear(lease: string): boolean {
    if (this.ear?.lease === lease) return true;
    this.deaf();
    if (!this.launch || this.closed || !meetingChoice(this.db).others || isIncognito(this.db)) return false;
    const { call } = this.signs, only = call && !call.over && (call.taken === "asked" || call.taken === "own") ? call.app : undefined;
    const ear: Ear = { lease, port: this.launch(), sound: new CallSound(), only, over: false };
    this.ear = ear;
    this.listenAfter(ear, 0);
    return true;
  }
  private listenAfter(ear: Ear, ms: number): void {
    ear.timer = this.clock.after(ms, () => {
      ear.timer = undefined;
      void this.attend(ear).catch(() => this.end(ear)).then(() => { if (!ear.over && this.ear === ear) this.listenAfter(ear, LOOK_MS); });
    });
  }
  /** Whether it may still be heard, asked again after every wait. Nobody would get the sound when the window has not been heard of for a minute. */
  private mayHear(ear: Ear): boolean {
    return !ear.over && this.ear === ear && meetingChoice(this.db).others && !isIncognito(this.db) && this.recordings.holds(ear.lease)
      && !!this.recordings.state()?.alive && (!ear.app || this.allowed().includes(ear.app));
  }
  private async attend(ear: Ear): Promise<void> {
    if (!this.mayHear(ear)) { this.end(ear); return; }
    if (ear.app) return;
    if (!ear.port.alive) {
      const allowed = await ear.port.open();
      if (allowed !== undefined) this.permission = allowed ? "allowed" : "missing";
      if (!allowed || !this.mayHear(ear)) { this.end(ear); return; }
    }
    const seen = await this.see(ear.port);
    if (!seen || !seen.known || !this.mayHear(ear)) { this.end(ear); return; }
    const names = seen.awake ? seen.using.map(callAppOf) : [], app = this.allowed().find((one) => names.includes(one) && one === (ear.only ?? one));
    if (!app) return;
    ear.app = app;
    const on = await ear.port.listen(app.bundles, (at, pcm) => { if (this.ear === ear && !ear.over) ear.sound.add(at, pcm); }, () => this.end(ear));
    if (!on || !this.mayHear(ear)) this.end(ear);
  }
  /** It does not come back in the same recording: the user sees that it is only the microphone from there on. */
  private end(ear: Ear): void {
    ear.over = ear.sound.over = true;
    if (ear.timer !== undefined) this.clock.cancel(ear.timer);
    ear.timer = undefined;
    ear.port.close();
  }
  private deaf(): void { const { ear } = this; this.ear = undefined; if (ear) this.end(ear); }

  /** What to put under a piece of the microphone, for the recording that it was begun for. What came until its end stays usable. */
  soundOf(lease: string): CallSound | undefined { return this.ear?.lease === lease ? this.ear.sound : undefined; }
  othersOf(lease: string): OthersState | undefined {
    const { ear } = this;
    if (ear?.lease !== lease) return undefined;
    return ear.over ? { state: "off" } : ear.app ? { state: "on", app: ear.app.name, heard: ear.sound.heard } : { state: "waiting" };
  }
  /** The recording is over. There is only one, so without a lease, from another window, it was that one too. */
  quiet(lease = this.ear?.lease): void { this.signs.stopped(); if (this.ear?.lease === lease) this.deaf(); }

  close(): void {
    this.closed = true;
    this.stop(); this.deaf();
    for (const port of this.looks) port.close();
  }
}
