import { spawn, type ChildProcessByStdio } from "node:child_process";
import type { Readable, Writable } from "node:stream";
import { getSettings, MAX_CAPTURE_PICTURE_BYTES, NativeCaptureWriter, type FreezeRefused, type ScreenPoint, type OneDb, type NativeCaptureContext, type NativeCaptureFrame, type NativeCaptureSample } from "@solum/core";
import type { TrustedHelper } from "./nativeSpeechOwner.js";

export type CaptureChild = ChildProcessByStdio<Writable, Readable, null>;
type Packet = Record<string, unknown>;
/** One picture in Base64, its text and the window. */
const REPLY_BYTES = 12 * 1024 * 1024;
const STATUS_MS = 10_000, CAPTURE_MS = 120_000;
const packet = (value: unknown): Packet | undefined => value && typeof value === "object" && !Array.isArray(value) ? value as Packet : undefined;
const rulesOf = (db: OneDb) => {
  const { connections, privacy } = getSettings(db);
  return {
    enabled: connections.repriseCaptureEnabled, excludedApps: privacy.excludeApps, excludedTitles: privacy.excludeApps,
    excludedNotificationApps: privacy.excludeNotificationApps, excludedNotificationKeywords: privacy.excludeNotificationKeywords,
    skipSecureFields: privacy.skipSecureFields,
  };
};

export type CaptureOutcome = "stored" | "unchanged" | "skipped";
/** The screen of this moment in memory, as soon as its picture is there. */
export interface TakenScreen {
  state: "frozen";
  at: string;
  app: string;
  title: string;
  picture: Buffer;
  /** What can be read on it, when it was read: empty when it could not be, and undefined when the user's rules refuse what is there. */
  text: Promise<string | undefined>;
}
export type FreezeOutcome = TakenScreen | FreezeRefused;
const refused = (reason: FreezeRefused["reason"]): FreezeRefused => ({ state: "refused", reason });
const noPermission = (permission: "missing" | "unknown"): FreezeRefused => ({ state: "refused", reason: "permission", permission });
/** What the helper may ask the grant for, and what becomes of the picture. */
interface Grant {
  /** Of the writer, for a picture that is stored. */
  ticket?: string;
  checked: boolean;
  allowed: boolean;
  /** The screen that somebody asks about, with the one place that its picture goes to. */
  question?: { context: Packet; take: (frame?: NativeCaptureFrame) => void; taken: boolean };
}
export interface NativeCapturePort {
  /** Whether macOS allows it, as the helper of this moment says. Undefined when it does not answer. */
  readonly permitted: boolean | undefined;
  readonly alive: boolean;
  /** Starts the helper and asks it for the permission. It looks at nothing else and asks the user nothing. */
  open(): Promise<boolean | undefined>;
  /** Lets macOS ask the user. */
  ask(): Promise<boolean | undefined>;
  /** Prepare OCR without a real picture or a grant. */
  warm(): Promise<boolean | undefined>;
  capture(): Promise<CaptureOutcome>;
  /**
   * Takes one picture of the screen now for a mark, also while recording is off (#954). It stores nothing.
   * Undefined when this helper cannot do it at this moment: it reads another screen, or it has ended.
   */
  freeze?(ask: boolean, at?: ScreenPoint): Promise<FreezeOutcome | undefined>;
  close(): void;
}

/**
 * The one helper that looks at the screen, over the pipes that solumd made for it. No route, port or other program gets to them. For each
 * picture the helper first says which window is in front, the writer answers for exactly that one, and only then macOS is asked for pixels.
 * The helper sends the picture as soon as the pixels are there, and the text later: the picture is stored at once, the text when it was
 * read. Anything that says no to the text removes the whole capture, its picture too. A stored capture is HEIC at 0.85, as in Reprise (#955).
 */
export class NativeCaptureOwner implements NativeCapturePort {
  permitted: boolean | undefined;
  private child?: CaptureChild;
  private busy = false;
  private serial = 0;
  private epoch = 0;
  /** Whether what the helper remembers of the screen is what is stored. */
  private kept = false;
  /** Whether the capture under way got its picture already, before its text. */
  private framed = false;
  private readonly writer: NativeCaptureWriter;
  private pending?: {
    id: number; type: string; resolve: (result: Packet | undefined) => void; timer?: ReturnType<typeof setTimeout>;
    grant?: Grant;
  };
  private input: Buffer[] = [];
  private inputBytes = 0;

  constructor(private readonly db: OneDb, private readonly launch: () => CaptureChild, private readonly stillAuthorized: () => boolean) {
    this.writer = new NativeCaptureWriter(db, () => this.authorized() && this.permitted === true && this.alive);
  }

  /**
   * One picture of the screen now, for a mark the user is about to draw (#954). It works while recording is off,
   * because the shortcut is the user's own ask for this one picture: the helper is told the switch is on for this
   * call alone, and every other rule stays (excluded apps and titles, password fields, incognito, the permission of
   * macOS, a full disk). Nothing is written to the workspace. The answer is there with the picture; the text of the
   * screen follows in it. A refusal is always returned as one of the closed reasons, never as an empty answer.
   */
  async freeze(ask: boolean, at?: ScreenPoint): Promise<FreezeOutcome | undefined> {
    if (this.alive ? this.busy || this.pending : await this.open() === undefined) return undefined;
    this.busy = true;
    const epoch = this.epoch, done = () => { if (this.epoch === epoch) this.busy = false; };
    let taken: FreezeOutcome | undefined;
    try { taken = await this.question(ask, at); } finally { if (taken?.state !== "frozen") done(); }
    if (taken?.state === "frozen") void taken.text.then(done);
    return taken;
  }
  private async question(ask: boolean, at?: ScreenPoint): Promise<FreezeOutcome | undefined> {
    const allowed = () => this.permitted;
    if (allowed() === false && ask) await this.ask();
    if (allowed() !== true) return noPermission(allowed() === false ? "missing" : "unknown");
    if (!this.authorized()) return undefined;
    // Somebody may press the key right after they have gone to another window, so the one in front can still change.
    for (let tries = 0; tries < 3; tries++) {
      const privacy = { ...rulesOf(this.db), enabled: true };
      const prepared = await this.exchange("prepare", { privacy, question: at ?? {} }, STATUS_MS);
      if (!prepared) return undefined;
      if (prepared.permitted !== true) return noPermission("missing");
      const context = packet(prepared.context);
      if (!context) return refused("excluded");
      if (privacy.skipSecureFields && context.secureFieldActive === true) return refused("secure");
      let take!: (frame?: NativeCaptureFrame) => void;
      const picture = new Promise<NativeCaptureFrame | undefined>((resolve) => { take = resolve; });
      const end = this.exchange("capture", { privacy }, CAPTURE_MS, { checked: false, allowed: false, question: { context, take, taken: false } });
      const frame = await Promise.race([picture, end.then(() => undefined)]);
      if (frame) {
        const app = packet(context.activeApp)?.name, { windowTitle } = context;
        return {
          state: "frozen", at: Number.isFinite(Date.parse(frame.capturedAt)) ? frame.capturedAt : new Date().toISOString(),
          app: typeof app === "string" ? app : "", title: typeof windowTitle === "string" ? windowTitle : "", picture: frame.picture,
          text: end.then((final) => {
            if (!final) return "";
            const sample = sampleOf(final.sample);
            return sample && sameScreen(context, sample.context as unknown as Packet) && typeof sample.text === "string" ? sample.text : undefined;
          }),
        };
      }
      const final = await end;
      if (!final) return undefined;
      if (final.permitted !== true) return noPermission("missing");
    }
    return refused("helper");
  }

  private authorized(): boolean { try { return this.stillAuthorized() === true; } catch { return false; } }
  get alive(): boolean { return !!this.child && this.child.exitCode === null && this.child.signalCode === null; }

  async open(): Promise<boolean | undefined> {
    this.close();
    let child: CaptureChild;
    try { child = this.launch(); } catch { return undefined; }
    this.child = child;
    const ended = () => { if (this.child === child) this.close(); };
    child.stdout.on("data", (chunk: Buffer) => { if (this.child === child) this.consume(chunk); });
    child.on("error", ended); child.on("close", ended); child.stdin.on("error", ended);
    return this.permission("status");
  }
  ask(): Promise<boolean | undefined> { return this.permission("ask"); }
  async warm(): Promise<boolean | undefined> {
    if (!this.alive || !this.authorized() || !this.permitted) return undefined;
    // Vision may take several minutes on the first run. No ticket or private data is held here.
    const answer = await this.exchange("warm", {});
    return this.permitted = answer?.permitted as boolean | undefined;
  }
  private async permission(type: "status" | "ask"): Promise<boolean | undefined> {
    const answer = await this.exchange(type, {}, STATUS_MS);
    return this.permitted = answer?.permitted as boolean | undefined;
  }

  /** Nothing more can be stored after this call, whatever still comes. Ends only the helper that was started here. */
  close(): void {
    ++this.epoch;
    this.writer.pause(); this.busy = false; this.kept = false; this.input = []; this.inputBytes = 0;
    const { pending, child } = this;
    this.pending = undefined; this.child = undefined;
    if (pending) { clearTimeout(pending.timer); pending.resolve(undefined); }
    if (!child) return;
    child.stdin.destroy(); child.stdout.destroy();
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  }

  /** One picture at most. Without the permission, or when the helper says something else than it should, it is ended. */
  async capture(): Promise<CaptureOutcome> {
    if (!this.alive || this.busy || !this.authorized() || !this.writer.arm()) return "skipped";
    this.busy = true;
    const epoch = this.epoch, fresh = !this.kept;
    this.kept = false; this.framed = false;
    let ticket: string | null = null;
    const allowed = (answer: Packet | undefined): answer is Packet => {
      if (this.epoch !== epoch || !answer) return false;
      if ((this.permitted = answer.permitted as boolean)) return true;
      this.close();
      return false;
    };
    try {
      const prepared = await this.exchange("prepare", { privacy: rulesOf(this.db) }, STATUS_MS);
      if (!allowed(prepared) || !packet(prepared.context)) return "skipped";
      if (!(ticket = this.writer.begin(prepared.context as unknown as NativeCaptureContext))) return "skipped";
      const grant = { ticket, checked: false, allowed: false };
      const final = await this.exchange("capture", { privacy: rulesOf(this.db), fresh }, CAPTURE_MS, grant);
      if (!allowed(final) || !grant.allowed) return "skipped";
      if (final.unchanged === true) { this.kept = true; return "unchanged"; }
      const sample = sampleOf(final.sample);
      if (!sample) return "skipped";
      // A picture came first: the text joins the capture that is stored already, or the whole capture is dropped.
      if (this.framed) {
        this.kept = !!this.writer.attachText(ticket, sample);
      } else {
        this.kept = !!this.writer.commit(ticket, sample);
      }
      return this.kept ? "stored" : "skipped";
    } catch {
      // Such as a full disk. The next try begins with a new helper.
      if (this.epoch === epoch) this.close();
      return "skipped";
    } finally {
      if (this.epoch === epoch) { if (ticket) this.writer.cancel(ticket); this.busy = false; }
    }
  }

  private exchange(type: string, fields: Packet, ms?: number, grant?: Grant): Promise<Packet | undefined> {
    if (!this.child || this.pending) return Promise.resolve(undefined);
    const id = ++this.serial;
    return new Promise((resolve) => {
      const timer = ms === undefined ? undefined : setTimeout(() => this.close(), ms);
      timer?.unref();
      this.pending = { id, type, resolve, timer, grant };
      this.child!.stdin.write(JSON.stringify({ type, id, ...fields }) + "\n");
    });
  }
  private consume(chunk: Buffer) {
    for (let rest = chunk; rest.length;) {
      const end = rest.indexOf(10), part = end < 0 ? rest : rest.subarray(0, end);
      this.input.push(part); this.inputBytes += part.length;
      if (this.inputBytes > REPLY_BYTES) { this.close(); return; }
      if (end < 0) return;
      const line = Buffer.concat(this.input);
      this.input = []; this.inputBytes = 0;
      rest = rest.subarray(end + 1);
      let value: Packet | undefined;
      try { value = packet(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(line))); } catch { /* Not one of ours. */ }
      if (!value || !this.handle(value)) { this.close(); return; }
    }
  }
  private handle(value: Packet): boolean {
    const { pending } = this;
    if (!pending || value.id !== pending.id || typeof value.permitted !== "boolean") return false;
    if (value.type === "frame") {
      const { grant } = pending;
      // The picture comes only after the daemon's yes to exactly this screen, and at most once. Its checks are the writer's.
      if (pending.type !== "capture" || !grant || !grant.checked || !grant.allowed) return false;
      const frame = frameOf(value.frame);
      if (!frame) return false;
      if (grant.question) {
        // The writer is not given anything: the picture stays in memory for this one answer, after the same check of the
        // screen and of the password field that the writer makes for a stored capture.
        if (grant.question.taken || !sameScreen(grant.question.context, frame.context as unknown as Packet)) return false;
        grant.question.taken = true;
        grant.question.take(getSettings(this.db).privacy.skipSecureFields && frame.context.secureFieldActive ? undefined : frame);
        return true;
      }
      this.framed = true;
      try { this.writer.commitPicture(grant.ticket!, frame); } catch { return false; }
      return true;
    }
    if (value.type === "revalidate") {
      const { grant } = pending;
      if (pending.type !== "capture" || !grant || grant.checked || !packet(value.context)) return false;
      grant.checked = true;
      this.permitted = value.permitted;
      try {
        grant.allowed = this.permitted === true && (grant.question
          ? sameScreen(grant.question.context, packet(value.context)!)
          : this.writer.revalidate(grant.ticket!, value.context as unknown as NativeCaptureContext));
      } catch { return false; }
      this.child!.stdin.write(JSON.stringify({ type: "grant", id: pending.id, allowed: grant.allowed }) + "\n");
      return true;
    }
    if (value.type !== { status: "status", ask: "asked", warm: "ready", prepare: "prepared", capture: "sample" }[pending.type]) return false;
    // It may decline before any pixels, but nothing of the screen comes without a yes to exactly this window.
    if (pending.type === "capture" && (value.sample != null || value.unchanged === true) && !pending.grant?.allowed) return false;
    clearTimeout(pending.timer); this.pending = undefined; pending.resolve(value);
    return true;
  }
}

/** The very window and inventory that the helper prepared, and no password field that was not there then. */
function sameScreen(prepared: Packet, context: Packet): boolean {
  return ["windowIdentity", "displayId", "windowTitle", "hasCompleteSourceInventory", "activeApp", "visibleApps", "visibleWindowTitles", "secureFieldActive"]
    .every((key) => JSON.stringify(prepared[key]) === JSON.stringify(context[key]));
}

function sampleOf(value: unknown): NativeCaptureSample | undefined {
  const sample = packet(value);
  if (!sample || !packet(sample.context)) return undefined;
  const { context, text, capturedAt, picture } = sample;
  if (picture !== undefined && (typeof picture !== "string" || picture.length > Math.ceil(MAX_CAPTURE_PICTURE_BYTES / 3) * 4)) return undefined;
  return { context, text, capturedAt, ...(picture !== undefined && { picture: Buffer.from(picture as string, "base64") }) } as NativeCaptureSample;
}

/** One picture that came before its text, in Base64, as one line of the wire. */
function frameOf(value: unknown): NativeCaptureFrame | undefined {
  const frame = packet(value);
  if (!frame || !packet(frame.context) || typeof frame.capturedAt !== "string" || typeof frame.picture !== "string") return undefined;
  const { context, capturedAt, picture } = frame;
  if (picture.length === 0 || picture.length > Math.ceil(MAX_CAPTURE_PICTURE_BYTES / 3) * 4) return undefined;
  return { context: context as unknown as NativeCaptureContext, capturedAt, picture: Buffer.from(picture, "base64") };
}

/** Exactly the file of the app, looked at again before each start. It gets no key, no folder of the workspace and no search path of the user. */
export const startCaptureHelper = (helper: TrustedHelper) => (): CaptureChild => {
  if (!helper.current()) throw new Error("Native helper unavailable");
  return spawn(helper.path, ["--owned-capture-v3"], { stdio: ["pipe", "pipe", "ignore"], shell: false, env: { PATH: "/usr/bin:/bin", LANG: "en_US.UTF-8" } });
};
