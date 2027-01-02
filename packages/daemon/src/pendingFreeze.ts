import { randomUUID } from "node:crypto";

/** What is known of a screen that somebody draws on, for the question that follows (#954). Nothing of it is written to disk. */
export interface PendingFreeze {
  id: string;
  /** When the picture was taken, ISO 8601 in UTC. */
  at: string;
  app: string;
  title: string;
  /** The text of the whole screen, as soon as it was read on this computer. Undefined when the user's rules refuse what is there. Data from the screen. */
  text: Promise<string | undefined>;
}

/** How long one stays when nobody lets go of it, such as after a crash of the overlay. */
export const FREEZE_TTL_MS = 30 * 60_000;
/** At most this many frozen screens are held; a newer one puts out the oldest. */
export const MAX_FREEZES = 4;
/** Most text kept from the screen for one frozen screen. A question only needs what can be read in it. */
const MAX_TEXT = 200_000;

/**
 * Frozen screens of the last few minutes, by the id that `home/moment` reads. Only the Mac app can freeze a screen
 * and only after the helper of the screen capture took a picture of the moment; nothing here stores one. Every entry
 * is forgotten when it is released (the overlay closed without asking), when it expires, or when the daemon closes.
 */
export class PendingFreezes {
  private readonly items = new Map<string, { frame: PendingFreeze; until: number }>();
  constructor(private readonly now: () => number = () => Date.now()) {}

  /** Keeps one frozen screen for the question that follows and returns it with its id. */
  keep(frame: Omit<PendingFreeze, "id">): PendingFreeze {
    this.sweep();
    while (this.items.size >= MAX_FREEZES) {
      const oldest = this.items.keys().next().value;
      if (oldest === undefined) break;
      this.items.delete(oldest);
    }
    const frozen: PendingFreeze = { ...frame, id: randomUUID(), text: frame.text.then((text) => text?.slice(0, MAX_TEXT), () => "") };
    this.items.set(frozen.id, { frame: frozen, until: this.now() + FREEZE_TTL_MS });
    return frozen;
  }

  /** The frozen screen with this exact id, if it is still here. It stays for a next question about the same mark. */
  get(id: string): PendingFreeze | undefined {
    this.sweep();
    return this.items.get(id)?.frame;
  }

  /** Forgets one frozen screen at once, such as when the overlay closes without a question. */
  release(id: string): boolean {
    this.sweep();
    return this.items.delete(id);
  }

  clear(): void {
    this.items.clear();
  }

  get size(): number {
    this.sweep();
    return this.items.size;
  }

  private sweep(): void {
    const now = this.now();
    for (const [id, item] of this.items) if (item.until <= now) this.items.delete(id);
  }
}
