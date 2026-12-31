import { buildQuickCaptureRecord } from "../../../../packages/core/src/capture/quickCapture";
import { Chat, type Line } from "./chat";
import { addressOf, hostOf, readCode } from "./code";
import { fetchAt, isHome, PATIENT_MS, search, type HomeLine, type Reach } from "./home";
import { aheadListOf, dueListOf, type AheadList, type DueList } from "./due";
import type { Keep, WaitingFile, WaitingNote } from "./keep";
import { Records } from "./records";
import { ask, Unreachable, type Answer, type Fetch } from "./requests";

/** Where the system keeps passwords, on this one phone only. Null when there is none. */
export interface Secrets { get(name: string): Promise<string | null>; set(name: string, value: string): Promise<void>; delete(name: string): Promise<void> }

/** What this app can do. A computer that knows more is no trouble. */
export const WISHES = ["note", "today", "done", "ahead", "chat", "files", "records", "change"] as const;
export type Right = typeof WISHES[number];
/** In characters, as solumd counts them. */
export const NOTE_LIMIT = 20_000;

/** So much of a file goes in one request, so that a break loses little. */
const PART = 2 * 1024 * 1024;

/** The two places for a token: the one of the computer that lets this phone in, and the one of a computer that is asked. */
const PLACES = ["solum.token.1", "solum.token.2"] as const;
type Place = typeof PLACES[number];

export interface Computer extends Reach {
  /** Which device this phone is there. */
  id: string;
  place: Place;
  /** How this phone is called there. */
  name: string;
  may: string[];
  /** What this Solum can allow at all. */
  knows?: string[];
  /** It does not let this phone in any more: ended there, or restored from a backup. */
  ended?: boolean;
}
/** A computer that has the code and waits for the yes of the person there. */
export interface Asked extends Reach { id: string; place: Place; name: string; check: string; until: string }

/** Why something waits. `later` is that the computer has said so. */
export type Trouble = "unreachable" | "ended" | "not_allowed" | "later";
export type PairTrouble = "no_code" | "used" | "address" | "later" | "unreachable" | "refused";

export interface Note extends WaitingNote {
  /** It was sent as another device, so it may be there twice when it is sent again. The person decides. */
  unsure?: boolean;
  files: WaitingFile[];
}
export interface PhoneState {
  computer?: Computer;
  asked?: Asked;
  notes: Note[];
  /** Why the notes wait. */
  trouble?: Trouble;
  /** Why the photos of notes wait, when it is something else. */
  fileTrouble?: Trouble | "day_full" | "too_many" | "no_room";
  sending: boolean;
  due?: DueList;
  /** Why the lists are not newer. */
  dueTrouble?: Trouble;
  ahead?: AheadList;
  /** What was checked off here and is not in the list yet: whether it is done, and whether the computer knows. */
  checked: Record<string, { done: boolean; waits: boolean }>;
  /** Why the checks wait. */
  checkTrouble?: Trouble;
  /** Whether this phone tells by itself what is due. */
  remind: boolean;
  looking: boolean;
  /** The phone does not let the app into the network at home. */
  denied?: boolean;
}

export interface Files { read(place: string, at: number, length: number): Promise<Uint8Array<ArrayBuffer>>; /** As hex. */ sha256(place: string): Promise<string>; delete(place: string): void }
export interface World { keep: Keep; secrets: Secrets; fetch: Fetch; now(): number; key(): string; /** The storage of the app, for photos and files. */ files: Files; /** To the computer in the network at home. */ home?: HomeLine; /** Tests wait shorter. */ rest?: (ms: number) => Promise<void> }

/**
 * The phone's side of docs/devices.md, without anything of a screen: pairing, the notes that wait, and what is due. The screens show
 * `state` and call the rest. Nothing here is written to a log.
 */
export class Phone {
  state: PhoneState;
  /** What the computer has said about tasks since the last list. */
  private settled: Record<string, boolean> = {};
  private readonly listeners = new Set<() => void>();
  private sends?: Promise<void>;
  private once = false;
  private looks?: Promise<void>;
  private until = 0;
  private begun?: Promise<void>;

  /** The chat has its own state and takes the same way. */
  readonly chat: Chat;
  readonly records: Records;

  constructor(private readonly world: World) {
    const line: Line = { keep: world.keep, now: world.now, key: world.key, computer: () => world.keep.get<Computer>("computer"), request: (method, path, more = {}) => this.request(method, path, more) };
    this.chat = new Chat(line, world.rest);
    this.records = new Records(line);
    this.state = { notes: [], checked: {}, remind: false, sending: false, looking: false };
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
    const files = keep.files(), notes = keep.notes().map((note) => ({ ...note, files: files.filter((one) => one.note === note.key), ...(note.sentAs && computer && note.sentAs !== computer.id && { unsure: true }) }));
    const checked = { ...Object.fromEntries(Object.entries(this.settled).map(([id, done]) => [id, { done, waits: false }])), ...Object.fromEntries(keep.checks().map(({ id, done }) => [id, { done, waits: true }])) };
    this.show({ computer, asked: keep.get<Asked>("asked"), notes, due: keep.get<DueList>("due"), ahead: keep.get<AheadList>("ahead"), checked, remind: !!keep.get("remind"), ...change });
  }

  // Pairing

  /** Sends the code once. After that, `asked` has the number that both show, and `asks` says what became of it. */
  async pair(text: string, name: string): Promise<PairTrouble | null> {
    const code = readCode(text), { keep, secrets } = this.world;
    if (!code) return "no_code";
    await this.begin();
    let answer: Answer;
    try { answer = await this.reach(code, "POST", "/v1/pair", { body: { secret: code.secret, name, may: WISHES }, waitMs: 2 * PATIENT_MS }, true); } catch { return "unreachable"; }
    const { status, data: { id, token, check, until } } = answer;
    if (status !== 200) return status === 401 ? "used" : status === 403 ? "address" : "later";
    if (typeof id !== "string" || typeof token !== "string" || typeof check !== "string" || typeof until !== "string") return "address";
    const place = PLACES.find((one) => one !== keep.get<Computer>("computer")?.place)!;
    await secrets.set(place, token);
    keep.set("asked", { id, ...reachOf(code), place, name, check, until } satisfies Asked);
    this.refresh();
    return null;
  }

  /** Whether the person at the computer has said yes. `refused` is a no, or that the time was over. */
  async asks(): Promise<"waiting" | "allowed" | PairTrouble> {
    const { keep, secrets } = this.world, asked = keep.get<Asked>("asked");
    if (!asked) return "refused";
    const token = await secrets.get(asked.place);
    let answer: Answer;
    try { answer = token ? await this.reach(asked, "GET", "/v1/device", { token }) : { status: 401, data: {} }; } catch { return "unreachable"; }
    // Meanwhile the person can have given up here, or asked another computer.
    if (keep.get<Asked>("asked")?.id !== asked.id) return "refused";
    const { status, data } = answer;
    if (status === 401) { await this.giveUp(); return "refused"; }
    if (status !== 200) return "later";
    if (data.state !== "allowed") return "waiting";
    const before = keep.get<Computer>("computer");
    keep.set("computer", { id: asked.id, ...reachOf(asked), place: asked.place, name: asked.name, ...rightsOf(data) } satisfies Computer);
    keep.set("asked", undefined);
    // The lists were those of the other computer, and so was what was checked off in them.
    this.forgetLists();
    if (before && !(before.address && before.address === asked.address) && !(before.key && before.key === asked.key)) for (const { key } of keep.checks()) keep.dropCheck(key);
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
    keep.set("computer", undefined); this.forgetLists();
    for (const { key } of keep.checks()) keep.dropCheck(key);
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
    if (!rightsOf(got.data).may.includes(right)) return "asked";
    void this.open();
    return "allowed";
  }

  // What is written

  /** It is on the disk after this, whatever happens next. Null when there is nothing to save. */
  write(written: string, files: readonly Pick<WaitingFile, "name" | "place" | "size" | "spoken">[] = []): string | null {
    const text = plain(written);
    if (files.length ? text.length > NOTE_LIMIT : !canSave(text)) return null;
    const key = this.world.key();
    this.world.keep.add({ key, text, writtenAt: this.world.now() }, files.map((file) => ({ ...file, key: this.world.key(), note: key })));
    this.refresh();
    void this.send();
    return key;
  }

  /** What is half written. It is on the disk like all else, and a computer never sees it. */
  draft(name: string): string { return this.world.keep.get<string>(`draft.${name}`) ?? ""; }
  keepDraft(name: string, text: string): void { this.world.keep.set(`draft.${name}`, text || undefined); }

  /** False when it is on its way already. */
  rewrite(key: string, written: string): boolean {
    const text = plain(written), more = this.world.keep.files().some(({ note }) => note === key);
    if (more ? text.length > NOTE_LIMIT : !canSave(text)) return false;
    this.world.keep.rewrite(key, text);
    this.refresh();
    void this.send();
    return this.state.notes.some((note) => note.key === key && note.text === text);
  }

  drop(key: string): void {
    const { keep, files } = this.world, gone = keep.files().filter(({ note }) => note === key);
    for (const one of gone) keep.dropFile(one.key);
    keep.drop(key);
    this.refresh();
    for (const { place } of gone) files.delete(place);
  }

  /** The person sends a photo with the place in it, or does not send it. */
  decideFile(key: string, send: boolean): void {
    const { keep, files } = this.world, one = keep.files().find((file) => file.key === key);
    if (!one) return;
    if (send) keep.fileWithPlace(key);
    else {
      keep.dropFile(key); files.delete(one.place);
      const note = keep.notes().find((note) => note.key === one.note), left = keep.files().some((file) => file.note === one.note);
      // A photo alone was all of it. What was written goes on by itself, unless it has gone with another photo already.
      if (note && !left && (note.sentAs || !canSave(note.text))) keep.drop(note.key);
    }
    this.refresh();
    void this.send();
  }

  /** The person says that a note which may be there already is to be sent all the same. */
  sendAgain(key: string): void { this.world.keep.sentAs(key, null); this.refresh(); void this.send(); }

  /** Checks a task off, or takes that back. What was not sent yet and is taken back is as if it had not been. */
  check(id: string, done: boolean): void {
    const { keep, now, key } = this.world, last = keep.checks().filter((one) => one.id === id).at(-1);
    if (last?.done === done) return;
    if (last && !last.sentAs) keep.dropCheck(last.key);
    else keep.addCheck({ key: key(), id, done, at: now() });
    this.refresh();
    void this.send();
  }

  /** What is told by this phone goes by the lists, see `remindersOf`. */
  setRemind(on: boolean): void { this.world.keep.set("remind", on || undefined); this.refresh(); }

  /** Everything that the app does when it is opened. */
  async open(): Promise<void> { await Promise.all([this.send(), this.look(), this.records.send(), this.learn()]); }

  /** Sends what waits, one after the other. While it runs, a second call lets it look once more. */
  send(): Promise<void> {
    if (this.sends) { this.once = true; return this.sends; }
    return this.sends = (async () => {
      this.show({ sending: true });
      let trouble: Trouble | undefined, checkTrouble: Trouble | undefined;
      try {
        do {
          this.once = false;
          trouble = await this.sendNotes();
          // One right can be off while the other is on. Everything else stops both.
          checkTrouble = trouble && trouble !== "not_allowed" ? trouble : await this.sendChecks();
        } while (this.once && (!trouble || !checkTrouble));
      } finally { this.sends = undefined; this.refresh({ sending: false, trouble, checkTrouble }); }
    })();
  }

  private async sendNotes(): Promise<Trouble | undefined> {
    const { keep } = this.world;
    for (const { key } of keep.notes()) {
      const computer = keep.get<Computer>("computer");
      if (!computer) return undefined;
      if (computer.ended) return "ended";
      // As it is now. The person can have changed or deleted it since.
      const note = keep.notes().find((one) => one.key === key);
      if (!note || note.refused || (note.sentAs && note.sentAs !== computer.id)) continue;
      if (this.until > this.world.now()) return "later";
      if (keep.files().some((file) => file.note === key)) {
        const trouble = await this.sendFiles(note, computer);
        this.refresh({ fileTrouble: trouble });
        // Of a photo that has to wait, the other notes know nothing.
        if (trouble === "unreachable" || trouble === "ended" || trouble === "later") return trouble;
        continue;
      }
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

  /** The files of one note, one after the other. The text goes with each, and the computer makes one note of them. */
  private async sendFiles(note: WaitingNote, computer: Computer): Promise<PhoneState["fileTrouble"]> {
    const { keep, files } = this.world, sent = note.sentAs === computer.id;
    let there = sent;
    for (const { key, name, place, size, keepPlace, why, spoken } of keep.files().filter((file) => file.note === note.key)) {
      if (why) continue;
      keep.sentAs(note.key, computer.id);
      const start = { key, name, size, note: note.key, ...(note.text.trim() && { text: note.text }), ...(keepPlace && { keepPlace }), ...(spoken && { spoken }) };
      // Once more from the beginning, when the computer has lost it or it came through damaged.
      for (let tries = 0; ; tries++) {
        const got = await this.sendFile(start, place, computer);
        if (got === "again" && tries < 2) continue;
        if (got === "saved") { there = true; keep.dropFile(key); files.delete(place); break; }
        // Nothing of the note is there yet, so it can still be changed.
        const no = got === "too_large" || got === "place" || got === "refused" || got === "not_allowed" || got === "day_full" || got === "too_many" || got === "no_room";
        if (no && !there) keep.sentAs(note.key, null);
        if (got === "too_large" || got === "place" || got === "refused") { keep.fileWhy(key, got); break; }
        this.refresh();
        return got === "again" ? "later" : got;
      }
      this.refresh();
    }
    if (there && !keep.files().some((file) => file.note === note.key)) keep.drop(note.key);
    this.refresh();
    return undefined;
  }

  private async sendFile(start: { key: string; size: number }, place: string, computer: Computer): Promise<"saved" | "again" | "too_large" | "place" | "refused" | NonNullable<PhoneState["fileTrouble"]>> {
    const { files } = this.world, { size } = start;
    const no = (got: Answer) => {
      const { why } = got.data;
      if (why === "offset") return undefined;
      if (why === "gone" || why === "damaged") return "again" as const;
      if (why === "too_large" || why === "place" || why === "day_full" || why === "too_many" || why === "no_room") return why;
      return got.status === 400 || got.status === 413 ? "refused" as const : "later" as const;
    };
    let got = await this.request("POST", "/v1/files", { body: start }, computer);
    if (typeof got === "string") return got;
    if (got.status !== 200) return no(got) ?? "later";
    if (got.data.state === "saved") return "saved";
    const { id } = got.data;
    for (let at = Number(got.data.at), stuck = 0; at < size;) {
      got = await this.request("PUT", `/v1/files/${id}?at=${at}`, { bytes: await files.read(place, at, Math.min(PART, size - at)), waitMs: 120_000 }, computer);
      if (typeof got === "string") return got;
      const wrong = got.status === 200 ? undefined : no(got), next = Number(got.data.at);
      if (wrong) return wrong;
      // The computer says where to go on. When it does not get further, something else is wrong.
      if (!(next > at) && ++stuck > 3 || Number.isNaN(next)) return "later";
      at = next;
    }
    got = await this.request("POST", `/v1/files/${id}/done`, { body: { size, sha256: await files.sha256(place) }, waitMs: 60_000 }, computer);
    if (typeof got === "string") return got;
    return got.status === 200 && got.data.state === "saved" ? "saved" : no(got) ?? "again";
  }

  private async sendChecks(): Promise<Trouble | undefined> {
    const { keep } = this.world;
    for (const { key, id, done, sentAs } of keep.checks()) {
      const computer = keep.get<Computer>("computer");
      if (!computer) return undefined;
      if (computer.ended) return "ended";
      // It was taken back meanwhile, or another device has sent it: then the next list says what is true.
      if (!keep.checks().some((one) => one.key === key)) continue;
      if (sentAs && sentAs !== computer.id) { keep.dropCheck(key); this.refresh(); continue; }
      if (this.until > this.world.now()) return "later";
      keep.checkSentAs(key, computer.id);
      const got = await this.request("POST", "/v1/done", { body: { id, done, key } }, computer);
      if (typeof got === "string") return got;
      if (got.status !== 200 && got.status !== 400) return "later";
      // Every answer is final. Archived, deleted and gone are no longer open either.
      if (got.status === 200) this.settled[id] = got.data.state !== "open";
      keep.dropCheck(key);
      this.refresh();
    }
    return undefined;
  }

  // What is due

  look(): Promise<void> {
    return this.looks ??= (async () => {
      const { keep } = this.world, computer = keep.get<Computer>("computer");
      if (!computer) return;
      this.show({ looking: true });
      let dueTrouble: Trouble | undefined;
      try {
        dueTrouble = await this.fetchList(computer, "/v1/today", "due", dueListOf);
        // Only with the right, so that a phone that may only see today is not refused each time.
        if ((!dueTrouble || dueTrouble === "not_allowed") && keep.get<Computer>("computer")?.may.includes("ahead")) {
          const trouble = await this.fetchList(computer, "/v1/ahead", "ahead", aheadListOf);
          if (trouble && trouble !== "not_allowed") dueTrouble = trouble;
        }
      } finally { this.refresh({ looking: false, dueTrouble }); }
    })().finally(() => { this.looks = undefined; });
  }

  private async fetchList<List extends { at: number; etag?: string }>(computer: Computer, path: string, name: "due" | "ahead", listOf: (data: Record<string, unknown>, at: number, etag?: string) => List | null): Promise<Trouble | undefined> {
    const { keep, now } = this.world, before = keep.get<List>(name);
    if (this.until > now()) return "later";
    // What was checked off since goes with the next list, and the answer to an older question can be without it.
    const settled = { ...this.settled }, got = await this.request("GET", path, { etag: before?.etag }, computer);
    if (typeof got === "string") return got;
    // It can have ended meanwhile, and then nothing of it is kept here.
    const still = keep.get<Computer>("computer");
    if (still?.id !== computer.id || still.ended) return "ended";
    if (got.status === 304 && before) { keep.set(name, { ...before, at: now() }); return undefined; }
    const list = got.status === 200 ? listOf(got.data, now(), got.etag) : null;
    if (!list) return "later";
    keep.set(name, list);
    if (name === "due") for (const id of Object.keys(settled)) delete this.settled[id];
    return undefined;
  }

  private forgetLists() { this.world.keep.set("due", undefined); this.world.keep.set("ahead", undefined); this.settled = {}; this.chat.forget(); this.records.forget(); }

  // To the computer that lets this phone in

  /** Until when the phone does not look for the computer at home first, and in which networks it has looked for a new address. */
  private away = 0;
  private readonly searched = new Map<string, number>();

  /** At home first, then the other way. With `once`, a request that may have come through does not go a second way. */
  private async reach(way: Reach, method: "GET" | "POST" | "PUT" | "DELETE", path: string, more: Parameters<typeof ask>[4], once = false): Promise<Answer> {
    const { home: line, fetch, now } = this.world, { address, home = [], key } = way;
    let why = new Unreachable(true);
    const at = async (to: string) => {
      try { const answer = await ask(fetchAt(line!, key!, once ? PATIENT_MS : undefined), `https://${to}`, method, path, more); this.away = 0; if (this.state.denied) this.show({ denied: false }); return answer; } catch (error) {
        if (!(error instanceof Unreachable)) throw error;
        why = error;
        if (error.denied && !this.state.denied) this.show({ denied: true });
        return undefined;
      }
    };
    if (line && key && !(address && this.away > now())) {
      for (const to of home) { const answer = await at(to); if (answer) return answer; if (once && !why.unsent) throw why; }
      this.away = now() + 60_000;
    }
    if (address) try { return await ask(fetch, address, method, path, more); } catch (error) { if (!(error instanceof Unreachable) || once) throw error; why = error; }
    if (line && key && !once && !why.denied) {
      const place = (await line.networks()).map(({ address, prefix }) => `${address}/${prefix}`).join(" ");
      if (place && !((this.searched.get(place) ?? -Infinity) > now() - 600_000)) {
        this.searched.set(place, now());
        const found = await search(line, way), computer = this.world.keep.get<Computer>("computer");
        if (found) {
          if (computer?.key === key) this.world.keep.set("computer", { ...computer, home: [found] });
          const answer = await at(found);
          if (answer) return answer;
        }
      }
    }
    throw why;
  }

  /** Where the computer is reached by now: it can have got another address, or the network at home was switched on or off. */
  private async learn(): Promise<void> {
    const computer = this.world.keep.get<Computer>("computer");
    if (!this.world.home || !computer || this.until > this.world.now()) return;
    const got = await this.request("GET", "/v1/device", {}, computer);
    if (typeof got === "string" || got.status !== 200 || got.data.state !== "allowed") return;
    const { reach } = got.data as { reach?: Partial<Record<keyof Reach, unknown>> };
    this.know(computer.id, rightsOf(got.data));
    const still = this.world.keep.get<Computer>("computer");
    if (still?.id !== computer.id) return;
    const { address, home, key, ...rest } = still, near = listed(reach?.home)?.filter(isHome) ?? [], said = typeof reach?.key === "string" && /^[\w-]{43}$/.test(reach.key) ? reach.key : undefined, other = typeof reach?.address === "string" ? addressOf(reach.address) : undefined;
    // By the network at home it has just shown its key, so another one there is a mistake. By the other way it says the one that is true now.
    if (!address && said !== key) return;
    // Without a network with a yes, the last addresses stay, for when it is there again.
    this.world.keep.set("computer", { ...rest, ...((address ?? other) && { address: address ?? other }), ...(said && { key: said, home: near.length ? near : home ?? [] }) } satisfies Computer);
    this.refresh();
  }

  private async request(method: "GET" | "POST" | "PUT" | "DELETE", path: string, more: { body?: object; bytes?: Uint8Array<ArrayBuffer>; etag?: string; waitMs?: number }, computer = this.world.keep.get<Computer>("computer")): Promise<Answer | Trouble> {
    if (!computer || computer.ended) return "ended";
    let token: string | null;
    // Before the phone is unlocked for the first time after a start, the system gives nothing out.
    try { token = await this.world.secrets.get(computer.place); } catch { return "later"; }
    // On a phone that was set up from the backup of this one, all is there but the token.
    if (!token) return this.end(computer);
    let answer: Answer;
    try { answer = await this.reach(computer, method, path, { token, ...more }); } catch (error) { if (error instanceof Unreachable) return "unreachable"; throw error; }
    if (answer.status === 401) return this.end(computer);
    if (answer.status === 403) { await this.standing(computer, token); return "not_allowed"; }
    // With a reason it is only about this one thing, and can last a day.
    if (answer.status === 429 && path !== "/v1/rights" && !answer.data.why) this.until = this.world.now() + (answer.retryAfter ?? 60) * 1000;
    return answer;
  }

  /** It keeps the notes, and says what to do. What came from the computer goes with the pairing. */
  private async end({ id, place }: Computer): Promise<Trouble> {
    const { keep, secrets } = this.world, computer = keep.get<Computer>("computer");
    if (computer?.id === id && !computer.ended) {
      keep.set("computer", { ...computer, ended: true }); this.forgetLists();
      this.refresh();
      await secrets.delete(place);
    }
    return "ended";
  }

  /** What this phone may do by now. */
  private async standing({ id, ...way }: Computer, token: string) {
    try {
      const { status, data } = await this.reach(way, "GET", "/v1/device", { token });
      if (status === 200 && data.state === "allowed") this.know(id, rightsOf(data));
    } catch { /* The next time. */ }
  }

  private know(id: string | undefined, rights: { may: string[]; knows?: string[] } & Reach) {
    const { keep } = this.world, computer = keep.get<Computer>("computer");
    if (computer?.id !== id || !computer) return;
    keep.set("computer", { ...computer, ...rights });
    // What it may not see any more, it does not keep.
    for (const [right, list] of [["today", "due"], ["ahead", "ahead"]] as const) if (!rights.may.includes(right)) keep.set(list, undefined);
    if (!rights.may.includes("records")) this.records.forget();
    this.refresh();
  }
}

const listed = (list: unknown) => Array.isArray(list) ? list.filter((right): right is string => typeof right === "string") : undefined;
const rightsOf = ({ may, knows }: Record<string, unknown>) => ({ may: listed(may) ?? [], knows: listed(knows) });
const reachOf = ({ address, home, key }: Reach): Reach => ({ ...(address && { address }), ...(key && { home, key }) });

/** SQLite ends a text at a zero, and solumd leaves it out too. */
const plain = (text: string) => text.replaceAll("\0", "");

/** The rules of the quick note on the computer say whether there is something in it. */
export const canSave = (text: string) => text.length <= NOTE_LIMIT && !!buildQuickCaptureRecord({ type: "note", text });
/** How the note will be called on the computer. */
export const titleOf = (text: string) => buildQuickCaptureRecord({ type: "note", text })?.title ?? "";
export { hostOf };
