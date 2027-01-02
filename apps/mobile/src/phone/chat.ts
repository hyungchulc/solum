import type { Keep, Unasked } from "./keep";
import type { Answer } from "./requests";
import type { Computer, Trouble } from "./phone";
import { phoneZone } from "./shared";

export interface Who { id: string; name: string; may?: string; available?: boolean }
export interface Turn { number: number; text: string; answer: string; who: Who; at: string; state: string; from?: string; files?: string[]; sources?: { label: string; kind: string; title: string }[]; onComputer?: boolean }
export interface Running { id: string; state: string; text: string; answer: string; who: Who; at: string; from?: string; doing?: string }
/** A question that the computer has and that has not gone out yet. */
export interface Next { id: string; state: "waiting" | "held"; text: string; at: string; from?: string; reason?: string }
export interface Asks { id: string; kind: "tool" | "place" | "task"; title: string; turn?: number; /** The one that is being answered and waits for this. */ question?: string }
interface Part { role?: string; who: Who; place: string; system: string; prompt: string; tokens: number; usd: number }
/** What Solum asks, as the computer shows it. A yes counts for exactly this. */
export interface Whole extends Asks { shown: string; who?: Who; server?: string; tool?: string; description?: string; readOnly?: boolean; outside?: boolean; input?: unknown; onlyNo?: boolean; web?: boolean; exact?: boolean; workers?: Part[]; last?: Part; tokens?: number; usd?: number }

/** Why there is no chat, or a question does not go out: what the computer says as `why`, or that there is no way to it. */
export type ChatTrouble = Trouble | "not_now" | "stays_here" | "who" | "nobody" | "too_many" | "day_full" | "conflict";
/** The person is asked before it goes out: it waited so long, it may be there already, or somebody else would answer than was shown. */
export interface Question extends Unasked { why?: "old" | "unsure" | "who" }
export interface ChatState {
  /** There was an answer of the computer since it was opened. */
  known: boolean;
  who?: Who; questions?: { left: number; most: number };
  turns: Turn[]; now?: Running; /** What goes on while something newer is answered. */ beside: Running[]; busy: boolean; next: Next[]; asks: Asks[];
  /** Whether there are turns before the first one here. */
  more: boolean;
  /** Why there is nothing newer. */
  trouble?: ChatTrouble;
  /** Written here and not on the computer yet. */
  mine: Question[];
  /** Why they wait. */
  waits?: ChatTrouble;
}

/** After this a question may have lost its sense. */
const OLD = 3 * 3_600_000;
const EMPTY: Omit<ChatState, "mine"> = { known: false, turns: [], beside: [], busy: false, next: [], asks: [], more: false };

/** What of the phone it uses: one way to the computer, with one token and one waiting time. */
export interface Line { keep: Keep; now(): number; key(): string; computer(): Computer | undefined; request(method: "GET" | "POST" | "DELETE", path: string, more?: { body?: object; waitMs?: number }): Promise<Answer | Trouble> }

/**
 * The Home chat of the computer, from the phone. What was said is only in the memory of the app and is asked for each time, and what was
 * written here and has not come through is on the disk. Only while the chat is on the screen does it look for something new.
 */
export class Chat {
  state: ChatState;
  private readonly listeners = new Set<() => void>();
  private conversation?: string | null;
  /** Counts each time the chat is opened, so that what was asked before says nothing any more. */
  private opened = 0;
  private sends?: Promise<void>;
  private once = false;
  private until = 0;

  constructor(private readonly line: Line, private readonly rest = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))) {
    this.state = { ...EMPTY, mine: [] };
    this.state.mine = this.mine();
  }

  readonly subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  private show(change: Partial<ChatState> = {}) { this.state = { ...this.state, ...change, }; this.state.mine = this.mine(); for (const listener of this.listeners) listener(); }
  private mine(): Question[] {
    const { keep, now, computer } = this.line, device = computer()?.id, { who } = this.state;
    return keep.questions().map((one) => {
      const why = one.sentAs && device && one.sentAs !== device ? "unsure" : now() - one.at > OLD ? "old" : !one.sentAs && who && who.id !== one.to && "who";
      return { ...one, ...(why && { why }) };
    });
  }

  /** It is on the screen. It looks for something new until `close`. */
  open(): void {
    const mine = ++this.opened;
    void this.send();
    void (async () => {
      let at: string | undefined;
      while (mine === this.opened) {
        const last = this.state.turns.at(-1)?.number, search = [at && `after=${encodeURIComponent(at)}`, at && last !== undefined && `since=${last}`].filter(Boolean).join("&");
        const got = await this.line.request("GET", `/v1/chat${search && `?${search}`}`, { waitMs: 30_000 });
        if (mine !== this.opened) return;
        if (typeof got !== "string" && got.status === 200) { at = this.take(got.data, !!at) ? got.data.at as string : undefined; continue; }
        const trouble = troubleOf(got);
        // What is on the screen stays readable while the computer sleeps. All else means that it is not for this phone any more.
        this.show(trouble === "unreachable" || trouble === "later" ? { trouble } : { ...EMPTY, now: undefined, trouble });
        at = undefined;
        if (trouble === "ended" || trouble === "not_allowed") return;
        await this.rest(typeof got !== "string" && got.retryAfter ? Math.min(got.retryAfter, 60) * 1000 : 5_000);
      }
    })();
  }
  close(): void { this.opened++; }
  /** With the pairing. Questions that were not sent stay. */
  forget(): void { this.close(); this.conversation = undefined; this.show({ ...EMPTY, who: undefined, now: undefined, trouble: undefined, waits: undefined }); }

  /** False when it does not go with what is here, and then all of it is asked for again. */
  private take(data: Record<string, unknown>, adds: boolean): boolean {
    const { conversation, who, questions, now, beside, busy, next, asks, turns, more } = data as Partial<ChatState> & { conversation?: string | null };
    const fresh = Array.isArray(turns) ? turns : [];
    // Another conversation, or more was said meanwhile than one answer has.
    if (adds && (conversation !== this.conversation || more)) { this.show({ turns: [], more: false }); return false; }
    this.conversation = conversation;
    this.show({ known: true, who, questions, now, beside: beside ?? [], busy: !!busy, next: next ?? [], asks: asks ?? [], trouble: undefined, ...(adds ? { turns: [...this.state.turns, ...fresh] } : { turns: fresh, more: !!more }) });
    if (this.state.mine.some(({ why }) => !why)) void this.send();
    return true;
  }

  async older(): Promise<void> {
    const first = this.state.turns[0]?.number, { conversation } = this;
    if (first === undefined) return;
    const got = await this.line.request("GET", `/v1/chat?before=${first}`);
    if (typeof got === "string" || got.status !== 200 || got.data.conversation !== conversation || this.state.turns[0]?.number !== first) return;
    this.show({ turns: [...got.data.turns as Turn[], ...this.state.turns], more: !!got.data.more });
  }

  // Asking

  /** It is on the disk after this. `to` is who was shown to the person. */
  ask(text: string): boolean {
    const words = text.replaceAll("\0", "").trim(), to = this.state.who;
    if (!words || words.length > 20_000) return false;
    this.line.keep.addQuestion({ key: this.line.key(), text: words, at: this.line.now(), ...(to && { to: to.id }) });
    this.show();
    void this.send();
    return true;
  }
  /** Takes back what has not gone out. */
  drop(key: string): void { this.line.keep.dropQuestion(key); this.show(); }
  /** The person has seen that it is old, that it may be there already, or who answers now. */
  sendAnyway(key: string): void {
    const { keep, now } = this.line, one = keep.questions().find((question) => question.key === key);
    if (!one) return;
    keep.renewQuestion(key, now(), this.state.who?.id);
    this.until = 0;
    this.show({ waits: undefined });
    void this.send();
  }

  send(): Promise<void> {
    if (this.sends) { this.once = true; return this.sends; }
    return this.sends = (async () => {
      try { do { this.once = false; await this.sendAll(); } while (this.once); } finally { this.sends = undefined; this.show(); }
    })();
  }
  private async sendAll(): Promise<void> {
    const { keep, computer, now } = this.line;
    for (const { key } of keep.questions()) {
      const device = computer(), one = this.mine().find((question) => question.key === key);
      if (!device || device.ended || !device.may.includes("chat") || this.until > now()) return;
      // Nobody was shown when it was written, so the person says yes when somebody is.
      if (!one?.to || one.why) continue;
      keep.questionSentAs(key, device.id);
      const got = await this.line.request("POST", "/v1/chat", { body: { text: one.text, key, to: one.to, timeZone: phoneZone() } });
      if (typeof got !== "string" && got.status === 200) { keep.dropQuestion(key); this.show({ waits: undefined }); continue; }
      const why = troubleOf(got), who = typeof got !== "string" && got.data.who as Who | undefined;
      // It is looked first whether it is there already, so after these it is not. After the others only when it never was sent before.
      if (["who", "nobody", "too_many", "day_full"].includes(why) || (typeof got !== "string" ? got.status >= 400 && got.status < 500 : got === "ended" || got === "not_allowed") && !one.sentAs) keep.questionSentAs(key, null);
      if (typeof got !== "string") this.until = now() + (why === "who" ? 0 : Math.min(got.retryAfter ?? 20, 60) * 1000);
      this.show({ waits: why === "who" ? undefined : why, ...(who && { who }) });
      if (why !== "who") return;
    }
  }

  // The answer, and what Solum asks

  /** Stops an answer, or takes back a question that waits on the computer. */
  async stop(id: string): Promise<void> { await this.line.request("DELETE", `/v1/chat/${id}`); }

  async whole(id: string): Promise<Whole | ChatTrouble | "answered"> {
    const got = await this.line.request("GET", `/v1/chat/asks/${id}`);
    return typeof got !== "string" && got.status === 200 ? got.data as unknown as Whole : troubleOf(got);
  }
  /** `shown` is of exactly what the person has read. `changed` means: show it again. */
  async decide(id: string, allow: boolean, shown?: string): Promise<"done" | "answered" | "changed" | "computer" | ChatTrouble> {
    const got = await this.line.request("POST", `/v1/chat/asks/${id}`, { body: allow ? { allow, shown } : { allow }, waitMs: 30_000 });
    if (typeof got !== "string" && got.status === 200) { this.show({ asks: this.state.asks.filter((one) => one.id !== id) }); return "done"; }
    return troubleOf(got) as "answered";
  }
}

const WHY = ["not_now", "stays_here", "who", "nobody", "too_many", "day_full", "conflict", "answered", "changed", "computer", "gone"];
function troubleOf(got: Answer | Trouble): ChatTrouble {
  if (typeof got === "string") return got;
  const { why } = got.data;
  return (typeof why === "string" && WHY.includes(why) ? why : "later") as ChatTrouble;
}
