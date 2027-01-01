import { spawn, type ChildProcessByStdio } from "node:child_process";
import type { Readable, Writable } from "node:stream";
import { getSettings, MAX_CAPTURE_PICTURE_BYTES, NativeCaptureWriter, type FreezeOutcome, type OneDb, type NativeCaptureContext, type NativeCaptureSample } from "@solum/core";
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
  /** Takes one picture of the screen now for a mark, also while recording is off (#954). It stores nothing. */
  freeze?(ask: boolean): Promise<FreezeOutcome>;
  close(): void;
}

/**
 * The one helper that looks at the screen, over the pipes that solumd made for it. No route, port or other program gets to them. For each
 * picture the helper first says which window is in front, the writer answers for exactly that one, and only then macOS is asked for pixels.
 */
export class NativeCaptureOwner implements NativeCapturePort {
  permitted: boolean | undefined;
  private child?: CaptureChild;
  private busy = false;
  private serial = 0;
  private epoch = 0;
  /** Whether what the helper remembers of the screen is what is stored. */
  private kept = false;
  /** The screen context that a freeze prepared, to check again when the helper asks for the grant. */
  private frozenContext?: Packet;
  private readonly writer: NativeCaptureWriter;
  private pending?: {
    id: number; type: string; resolve: (result: Packet | undefined) => void; timer?: ReturnType<typeof setTimeout>;
    grant?: { ticket?: string; checked: boolean; allowed: boolean };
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
   * macOS, a full disk). Nothing is written to the workspace; the answer keeps the JPEG only in memory. A refusal is
   * always returned as one of the closed reasons, never as an empty answer.
   */
  async freeze(ask: boolean): Promise<FreezeOutcome> {
    if (!this.alive) {
      const allowed = await this.open();
      if (allowed === undefined) return { state: "refused", reason: "helper" };
    }
    const allowed = () => this.permitted;
    if (allowed() === false && ask) await this.ask();
    if (allowed() !== true) return { state: "refused", reason: "permission", permission: allowed() === false ? "missing" : "unknown" };
    if (this.busy || this.pending) return { state: "refused", reason: "busy" };
    if (!this.authorized()) return { state: "refused", reason: "helper" };
    // The policy of the moment with the recording switch on for this one deliberate picture only.
    const privacy = { ...rulesOf(this.db), enabled: true };
    const prepared = await this.exchange("prepare", { privacy }, STATUS_MS);
    if (!prepared) return allowed() === false ? { state: "refused", reason: "permission", permission: "missing" } : { state: "refused", reason: "helper" };
    if (prepared.permitted !== true) return { state: "refused", reason: "permission", permission: "missing" };
    const context = packet(prepared.context);
    if (!context) return { state: "refused", reason: "excluded" };
    const skipSecure = getSettings(this.db).privacy.skipSecureFields;
    if (skipSecure && context.secureFieldActive === true) return { state: "refused", reason: "secure" };
    const grant = { checked: false, allowed: false };
    this.frozenContext = context;
    let final: Packet | undefined;
    try {
      final = await this.exchange("capture", { privacy, fresh: true }, CAPTURE_MS, grant);
    } finally {
      this.frozenContext = undefined;
    }
    if (!final) return allowed() === false ? { state: "refused", reason: "permission", permission: "missing" } : { state: "refused", reason: "helper" };
    if (final.permitted !== true) return { state: "refused", reason: "permission", permission: "missing" };
    if (!grant.allowed) return { state: "refused", reason: "excluded" };
    const sample = sampleOf(final.sample);
    if (!sample?.picture) return { state: "refused", reason: "excluded" };
    const taken = packet(sample.context) ?? context;
    if (skipSecure && taken.secureFieldActive === true) return { state: "refused", reason: "secure" };
    const active = packet(taken.activeApp);
    return {
      state: "frozen",
      at: typeof sample.capturedAt === "string" && Number.isFinite(Date.parse(sample.capturedAt)) ? sample.capturedAt : new Date().toISOString(),
      app: typeof active?.name === "string" ? active.name : "",
      title: typeof taken.windowTitle === "string" ? taken.windowTitle : "",
      text: typeof sample.text === "string" ? sample.text : "",
      picture: sample.picture.toString("base64"),
    };
  }

  private authorized(): boolean { try { return this.stillAuthorized() === true; } catch { return false; } }
  /** The context the helper asks the grant for is the very window and inventory that the freeze prepared. */
  private sameFrozenContext(context: Packet): boolean {
    const prepared = this.frozenContext;
    if (!prepared) return false;
    return ["windowIdentity", "displayId", "windowTitle", "hasCompleteSourceInventory"].every(key => prepared[key] === context[key])
      && JSON.stringify(prepared.activeApp) === JSON.stringify(context.activeApp)
      && JSON.stringify(prepared.visibleApps) === JSON.stringify(context.visibleApps)
      && JSON.stringify(prepared.visibleWindowTitles) === JSON.stringify(context.visibleWindowTitles);
  }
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
    this.kept = false;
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
      this.kept = !!this.writer.commit(ticket, sample);
      return this.kept ? "stored" : "skipped";
    } catch {
      // Such as a full disk. The next try begins with a new helper.
      if (this.epoch === epoch) this.close();
      return "skipped";
    } finally {
      if (this.epoch === epoch) { if (ticket) this.writer.cancel(ticket); this.busy = false; }
    }
  }

  private exchange(type: string, fields: Packet, ms?: number, grant?: { ticket?: string; checked: boolean; allowed: boolean }): Promise<Packet | undefined> {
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
    if (value.type === "revalidate") {
      const { grant } = pending;
      if (pending.type !== "capture" || !grant || grant.checked || !packet(value.context)) return false;
      grant.checked = true;
      this.permitted = value.permitted;
      try {
        grant.allowed = this.permitted === true && (grant.ticket
          ? this.writer.revalidate(grant.ticket, value.context as unknown as NativeCaptureContext)
          : this.sameFrozenContext(packet(value.context)!));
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

function sampleOf(value: unknown): NativeCaptureSample | undefined {
  const sample = packet(value);
  if (!sample || !packet(sample.context)) return undefined;
  const { context, text, capturedAt, picture } = sample;
  if (picture !== undefined && (typeof picture !== "string" || picture.length > Math.ceil(MAX_CAPTURE_PICTURE_BYTES / 3) * 4)) return undefined;
  return { context, text, capturedAt, ...(picture !== undefined && { picture: Buffer.from(picture as string, "base64") }) } as NativeCaptureSample;
}

/** Exactly the file of the app, looked at again before each start. It gets no key, no folder of the workspace and no search path of the user. */
export const startCaptureHelper = (helper: TrustedHelper) => (): CaptureChild => {
  if (!helper.current()) throw new Error("Native helper unavailable");
  return spawn(helper.path, ["--owned-capture-v3"], { stdio: ["pipe", "pipe", "ignore"], shell: false, env: { PATH: "/usr/bin:/bin", LANG: "en_US.UTF-8" } });
};
