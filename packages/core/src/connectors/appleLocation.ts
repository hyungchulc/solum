import type { OneDb } from "../db/oneDb.js";

/** Whether the user has switched it on, and whether they want it exact. No export, sync or restore takes it along: it is a yes for this Mac. */
export const APPLE_LOCATION_KEY = "appleLocation.connection";

export interface AppleLocationStatus {
  /** Only the Mac app can ask macOS. */
  supported: boolean;
  on: boolean;
  /** Not rounded to about a kilometre. */
  exact: boolean;
}

/**
 * The user's own switch for the location of this Mac (#490). Only the window of the app can ask macOS, so solumd has no position, no way
 * to get one and nothing that could keep one. What macOS allows is macOS's own answer, and is asked there each time.
 */
export class AppleLocation {
  constructor(private readonly db: OneDb, private readonly platform: NodeJS.Platform = process.platform) {}

  status(): AppleLocationStatus {
    const supported = this.platform === "darwin", stored = supported ? this.db.getSetting<{ on?: unknown; exact?: unknown }>(APPLE_LOCATION_KEY) : null;
    return { supported, on: stored?.on === true, exact: stored?.on === true && stored.exact === true };
  }

  /** Switched off, it also forgets that it was exact. */
  set({ on, exact }: Pick<AppleLocationStatus, "on" | "exact">): AppleLocationStatus {
    if (on && this.platform === "darwin") this.db.setSetting(APPLE_LOCATION_KEY, { on, exact });
    else this.db.sqlite.prepare("DELETE FROM settings WHERE key = ?").run(APPLE_LOCATION_KEY);
    return this.status();
  }
}
