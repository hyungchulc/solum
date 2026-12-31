import { buildQuickCaptureRecord } from "../../../../packages/core/src/capture/quickCapture";
import { hostOf, readCode } from "./code";
import { dueListOf, type DueList } from "./due";
import type { Keep, WaitingNote } from "./keep";
import { ask, Unreachable, type Answer, type Fetch } from "./requests";

/** Where the system keeps passwords, on this one phone only. Null when there is none. */
export interface Secrets { get(name: string): Promise<string | null>; set(name: string, value: string): Promise<void>; delete(name: string): Promise<void> }

/** What this app can do. A computer that knows more is no trouble. */
export const WISHES = ["note", "today"] as const;
export type Right = typeof WISHES[number];
/** In characters, as solumd counts them. */
export const NOTE_LIMIT = 20_000;

/** The two places for a token: the one of the computer that lets this phone in, and the one of a computer that is asked. */
const PLACES = ["solum.token.1", "solum.token.2"] as const;
type Place = typeof PLACES[number];

export interface Computer {
  /** Which device this phone is there. */
  id: string;
  address: string; place: Place;
  /** How this phone is called there. */
  name: string;
  may: string[];
  /** It does not let this phone in any more: ended there, or restored from a backup. */
  ended?: boolean;
}
/** A computer that has the code and waits for the yes of the person there. */
export interface Asked { id: string; address: string; place: Place; name: string; check: string; until: string }

/** Why something waits. `later` is that the computer has said so. */
export type Trouble = "unreachable" | "ended" | "not_allowed" | "later";
export type PairTrouble = "no_code" | "used" | "address" | "later" | "unreachable" | "refused";

export interface Note extends WaitingNote {
  /** It was sent as another device, so it may be there twice when it is sent again. The person decides. */
  unsure?: boolean;
}
export interface PhoneState {
  computer?: Computer;
  asked?: Asked;
  notes: Note[];
  /** Why the notes wait. */
  trouble?: Trouble;
  sending: boolean;
  due?: DueList;
  /** Why the list is not newer. */
  dueTrouble?: Trouble;
  looking: boolean;
}

export interface World { keep: Keep; secrets: Secrets; fetch: Fetch; now(): number; key(): string }

/**
 * The phone's side of docs/devices.md, without anything of a screen: pairing, the notes that wait, and what is due. The screens show
 * `state` and call the rest. Nothing here is written to a log.
 */
export class Phone {
  state: PhoneState;
  private readonly listeners = new Set<() => void>();
  private sends?: Promise<void>;
  private once = false;
  private looks?: Promise<void>;
  private until = 0;
  private begun?: Promise<void>;

  constructor(private readonly world: World) {
    this.state = { notes: [], sending: false, looking: false };
    this.refresh();
  }

  /** What was kept from another install of the app is good for nothing here. A keychain can outlive the app. */
  begin(): Promise<void> {
    const { keep, secrets } = this.world;
    return this.begun ??= (async () => {
      if (keep.get("begun")) return;
      for (const place of PLACES) await secrets.delete(place);
      keep.set("begun", true);
    })();
  }

  readonly subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  private show(change: Partial<PhoneState>) { this.state = { ...this.state, ...change }; for (const listener of this.listeners) listener(); }
  /** What is on the disk is what is true. */
  private refresh(change: Partial<PhoneState> = {}) {
    const { keep } = this.world, computer = keep.get<Computer>("computer");
    const notes = keep.notes().map((note) => ({ ...note, ...(note.sentAs && computer && note.sentAs !== computer.id && { unsure: true }) }));
    this.show({ computer, asked: keep.get<Asked>("asked"), notes, due: keep.get<DueList>("due"), ...change });
  }

  // Pairing

  /** Sends the code once. After that, `asked` has the number that both show, and `asks` says what became of it. */
  async pair(text: string, name: string): Promise<PairTrouble | null> {
    const code = readCode(text), { keep, secrets, fetch } = this.world;
    if (!code) return "no_code";
    await this.begin();
    let answer: Answer;
    try { answer = await ask(fetch, code.address, "POST", "/v1/pair", { body: { secret: code.secret, name, may: WISHES } }); } catch { return "unreachable"; }
    const { status, data: { id, token, check, until } } = answer;
    if (status !== 200) return status === 401 ? "used" : status === 403 ? "address" : "later";
    if (typeof id !== "string" || typeof token !== "string" || typeof check !== "string" || typeof until !== "string") return "address";
    const place = PLACES.find((one) => one !== keep.get<Computer>("computer")?.place)!;
    await secrets.set(place, token);
    keep.set("asked", { id, address: code.address, place, name, check, until } satisfies Asked);
    this.refresh();
    return null;
  }

  /** Whether the person at the computer has said yes. `refused` is a no, or that the time was over. */
  async asks(): Promise<"waiting" | "allowed" | PairTrouble> {
    const { keep, secrets, fetch } = this.world, asked = keep.get<Asked>("asked");
    if (!asked) return "refused";
    const token = await secrets.get(asked.place);
    let answer: Answer;
    try { answer = token ? await ask(fetch, asked.address, "GET", "/v1/device", { token }) : { status: 401, data: {} }; } catch { return "unreachable"; }
    // Meanwhile the person can have given up here, or asked another computer.
    if (keep.get<Asked>("asked")?.id !== asked.id) return "refused";
    const { status, data } = answer;
    if (status === 401) { await this.giveUp(); return "refused"; }
    if (status !== 200) return "later";
    if (data.state !== "allowed") return "waiting";
    const before = keep.get<Computer>("computer");
    keep.set("computer", { id: asked.id, address: asked.address, place: asked.place, name: asked.name, may: rightsOf(data) } satisfies Computer);
    keep.set("asked", undefined);
    // The list was the one of the other computer.
    keep.set("due", undefined);
    if (before) await secrets.delete(before.place);
    this.until = 0;
    this.refresh({ trouble: undefined, dueTrouble: undefined });
    // A look at the computer of before can still be on its way.
    void Promise.resolve(this.looks).then(() => this.open());
    return "allowed";
  }

  async giveUp(): Promise<void> {
    const { keep, secrets } = this.world, asked = keep.get<Asked>("asked");
    keep.set("asked", undefined);
    this.refresh();
    if (asked) await secrets.delete(asked.place);
  }

  /** The token goes. The computer has this phone in its list until the person ends it there. The notes stay. */
  async forget(): Promise<void> {
    const { keep, secrets } = this.world, computer = keep.get<Computer>("computer");
    keep.set("computer", undefined); keep.set("due", undefined);
    this.refresh({ trouble: undefined, dueTrouble: undefined });
    if (computer) await secrets.delete(computer.place);
  }

  /** Asks the person at the computer for a right that was switched off there. */
  async askFor(right: Right): Promise<"asked" | "allowed" | "lately" | Trouble> {
    const got = await this.request("POST", "/v1/rights", { body: { may: [right] } });
    if (typeof got === "string") return got;
    if (got.status === 429) return "lately";
    if (got.status !== 200) return "later";
    this.know(this.world.keep.get<Computer>("computer")?.id, rightsOf(got.data));
    if (!rightsOf(got.data).includes(right)) return "asked";
    void this.open();
    return "allowed";
  }

  // What is written

  /** It is on the disk after this, whatever happens next. Null when there is nothing to save. */
  write(written: string): string | null {
    const text = plain(written);
    if (!canSave(text)) return null;
    const key = this.world.key();
    this.world.keep.add({ key, text, writtenAt: this.world.now() });
    this.refresh();
    void this.send();
    return key;
  }

  /** What is half written. It is on the disk like all else, and a computer never sees it. */
  draft(name: string): string { return this.world.keep.get<string>(`draft.${name}`) ?? ""; }
  keepDraft(name: string, text: string): void { this.world.keep.set(`draft.${name}`, text || undefined); }

  /** False when it is on its way already. */
  rewrite(key: string, written: string): boolean {
    const text = plain(written);
    if (!canSave(text)) return false;
    this.world.keep.rewrite(key, text);
    this.refresh();
    void this.send();
    return this.state.notes.some((note) => note.key === key && note.text === text);
  }

  drop(key: string): void { this.world.keep.drop(key); this.refresh(); }

  /** The person says that a note which may be there already is to be sent all the same. */
  sendAgain(key: string): void { this.world.keep.sentAs(key, null); this.refresh(); void this.send(); }

  /** Everything that the app does when it is opened. */
  async open(): Promise<void> { await Promise.all([this.send(), this.look()]); }

  /** Sends what waits, one after the other. While it runs, a second call lets it look once more. */
  send(): Promise<void> {
    if (this.sends) { this.once = true; return this.sends; }
    return this.sends = (async () => {
      this.show({ sending: true });
      let trouble: Trouble | undefined;
      try {
        do { this.once = false; trouble = await this.sendAll(); } while (this.once && !trouble);
      } finally { this.sends = undefined; this.refresh({ sending: false, trouble }); }
    })();
  }

  private async sendAll(): Promise<Trouble | undefined> {
    const { keep } = this.world;
    for (const { key } of keep.notes()) {
      const computer = keep.get<Computer>("computer");
      if (!computer) return undefined;
      if (computer.ended) return "ended";
      // As it is now. The person can have changed or deleted it since.
      const note = keep.notes().find((one) => one.key === key);
      if (!note || note.refused || (note.sentAs && note.sentAs !== computer.id)) continue;
      if (this.until > this.world.now()) return "later";
      keep.sentAs(key, computer.id);
      const got = await this.request("POST", "/v1/note", { body: { text: note.text, key } }, computer);
      const taken = typeof got !== "string" && got.status === 200 && typeof got.data.saved === "string";
      if (taken) { keep.drop(key); this.refresh(); continue; }
      // Solum itself has said no, so this one is not there, unless a time before had no answer.
      if (typeof got !== "string" ? got.status >= 400 && got.status < 500 : got === "ended" || got === "not_allowed") { if (!note.sentAs) keep.sentAs(key, null); }
      if (typeof got === "string") return got;
      if (got.status === 400 || got.status === 413) { keep.refuse(key); this.refresh(); continue; }
      return "later";
    }
    return undefined;
  }

  // What is due

  look(): Promise<void> {
    return this.looks ??= (async () => {
      const { keep, now } = this.world, computer = keep.get<Computer>("computer");
      if (!computer) return;
      this.show({ looking: true });
      let dueTrouble: Trouble | undefined;
      try {
        const before = keep.get<DueList>("due"), got = this.until > now() ? "later" : await this.request("GET", "/v1/today", { etag: before?.etag }, computer);
        // It can have ended meanwhile, and then nothing of it is kept here.
        const still = keep.get<Computer>("computer");
        if (typeof got === "string") dueTrouble = got;
        else if (still?.id !== computer.id || still.ended) dueTrouble = "ended";
        else if (got.status === 304 && before) keep.set("due", { ...before, at: now() });
        else {
          const list = got.status === 200 ? dueListOf(got.data, now(), got.etag) : null;
          if (list) keep.set("due", list); else dueTrouble = "later";
        }
      } finally { this.refresh({ looking: false, dueTrouble }); }
    })().finally(() => { this.looks = undefined; });
  }

  // To the computer that lets this phone in

  private async request(method: "GET" | "POST", path: string, more: { body?: object; etag?: string }, computer = this.world.keep.get<Computer>("computer")): Promise<Answer | Trouble> {
    if (!computer || computer.ended) return "ended";
    let token: string | null;
    // Before the phone is unlocked for the first time after a start, the system gives nothing out.
    try { token = await this.world.secrets.get(computer.place); } catch { return "later"; }
    // On a phone that was set up from the backup of this one, all is there but the token.
    if (!token) return this.end(computer);
    let answer: Answer;
    try { answer = await ask(this.world.fetch, computer.address, method, path, { token, ...more }); } catch (error) { if (error instanceof Unreachable) return "unreachable"; throw error; }
    if (answer.status === 401) return this.end(computer);
    if (answer.status === 403) { await this.standing(computer, token); return "not_allowed"; }
    if (answer.status === 429 && path !== "/v1/rights") this.until = this.world.now() + (answer.retryAfter ?? 60) * 1000;
    return answer;
  }

  /** It keeps the notes, and says what to do. What came from the computer goes with the pairing. */
  private async end({ id, place }: Computer): Promise<Trouble> {
    const { keep, secrets } = this.world, computer = keep.get<Computer>("computer");
    if (computer?.id === id && !computer.ended) {
      keep.set("computer", { ...computer, ended: true }); keep.set("due", undefined);
      this.refresh();
      await secrets.delete(place);
    }
    return "ended";
  }

  /** What this phone may do by now. */
  private async standing({ id, address }: Computer, token: string) {
    try {
      const { status, data } = await ask(this.world.fetch, address, "GET", "/v1/device", { token });
      if (status === 200 && data.state === "allowed") this.know(id, rightsOf(data));
    } catch { /* The next time. */ }
  }

  private know(id: string | undefined, may: string[]) {
    const { keep } = this.world, computer = keep.get<Computer>("computer");
    if (computer?.id !== id || !computer) return;
    keep.set("computer", { ...computer, may });
    // What it may not see any more, it does not keep.
    if (!may.includes("today")) keep.set("due", undefined);
    this.refresh();
  }
}

const rightsOf = ({ may }: Record<string, unknown>) => Array.isArray(may) ? may.filter((right): right is string => typeof right === "string") : [];

/** SQLite ends a text at a zero, and solumd leaves it out too. */
const plain = (text: string) => text.replaceAll("\0", "");

/** The rules of the quick note on the computer say whether there is something in it. */
export const canSave = (text: string) => text.length <= NOTE_LIMIT && !!buildQuickCaptureRecord({ type: "note", text });
/** How the note will be called on the computer. */
export const titleOf = (text: string) => buildQuickCaptureRecord({ type: "note", text })?.title ?? "";
export { hostOf };
