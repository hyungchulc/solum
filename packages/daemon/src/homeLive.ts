import type { AnswerLive, HomeDoing, HomeLive } from "@solum/core";

/** At the latest after this, what is there of an answer is on the disk too, for the case that Solum ends in the middle. A long text is written less often. */
const KEEP_MS = 3000, KEEP_MS_PER_CHAR = 1 / 20;
/** How long a window waits for the next word before it asks again. */
export const LIVE_WAIT_MS = 20_000;

/** The answer of one turn while it is written. Every window reads the same, and it is only put together when one of them looks. */
export class TurnLive implements AnswerLive {
  /** Grows with each change, so that a window can say what it has already. */
  at = 1;
  /** A tool or a program of the user can have changed something outside of Solum. */
  acted = false;
  private read?: () => string;
  private what?: HomeDoing;
  private ended = false;
  private kept = "";
  private timer?: NodeJS.Timeout;
  private readonly waiting = new Set<() => void>();

  /** Nothing is added once `signal` is there: the text of a turn that was stopped is the one from that moment. */
  constructor(readonly turn: string, private readonly signal: AbortSignal, private readonly keep: (partial: string) => void) {}

  text(read: (() => string) | undefined): void {
    if (this.signal.aborted || this.ended || !read && !this.read) return;
    this.read = read;
    if (read) this.what = undefined;
    this.changed();
    this.timer ??= setTimeout(() => this.save(), KEEP_MS + this.kept.length * KEEP_MS_PER_CHAR).unref();
  }

  doing(what: HomeDoing | undefined): void {
    if (this.signal.aborted || this.ended || JSON.stringify(what) === JSON.stringify(this.what)) return;
    this.what = what;
    this.changed();
  }

  acts(): void { this.acted = true; }

  get partial(): string { return this.read?.() ?? ""; }

  state(): Pick<HomeLive, "partial" | "doing"> { return { partial: this.partial, ...(this.what && { doing: this.what }) }; }

  /** The turn is over, and its text is where it belongs. */
  end(): void {
    clearTimeout(this.timer);
    this.ended = true;
    this.read = this.what = undefined;
    this.changed();
  }

  async next(after: number, signal: AbortSignal, ms = LIVE_WAIT_MS): Promise<HomeLive> {
    if (this.at <= after && !this.ended && !signal.aborted) await new Promise<void>((resolve) => {
      const done = () => { clearTimeout(timer); signal.removeEventListener("abort", done); this.waiting.delete(done); resolve(); };
      const timer = setTimeout(done, ms).unref();
      signal.addEventListener("abort", done);
      this.waiting.add(done);
    });
    return { turn: this.turn, at: this.at, ...this.state(), ended: this.ended };
  }

  private changed(): void {
    this.at++;
    for (const wake of [...this.waiting]) wake();
  }

  private save(): void {
    this.timer = undefined;
    const { partial } = this;
    if (this.ended || partial === this.kept) return;
    this.keep(this.kept = partial);
  }
}
