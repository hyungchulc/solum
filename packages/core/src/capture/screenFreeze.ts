/** What `POST /api/capture/freeze` is asked and answers: the screen as it stands now, for a person who draws on it and asks about a part of it (#954). */

/** A point on the screens, in the coordinates of macOS: points from the top left corner of the main display. */
export interface ScreenPoint { x: number; y: number }

/** Why there is no picture. The overlay has a sentence for each. */
export type FreezeRefusal = "unsupported" | "incognito" | "disk" | "permission" | "secure" | "excluded" | "helper";

/** The screen of a moment ago, handed over as soon as its picture is there. Its text is still being read then and stays with the daemon. */
export interface FrozenScreen {
  state: "frozen";
  /** What `home/moment` takes instead of the id of a capture record. */
  id: string;
  /** When the picture was taken, ISO 8601 in UTC. */
  at: string;
  /** The app in front when it was taken, from the screen: data, never the user's words. */
  app: string;
  /** The title of the window in front, from the screen: data, never the user's words. */
  title: string;
  /** The whole screen below the menu bar as Base64 of a JPEG. Nothing of it is on disk. */
  picture: string;
}

export interface FreezeRefused {
  state: "refused";
  reason: FreezeRefusal;
  /** The permission of macOS to record the screen, when the daemon knows: unknown until somebody has asked. */
  permission?: "missing" | "unknown";
}

/** What `POST /api/capture/freeze` answers: the screen, or why there is none. */
export type FreezeAnswer = FrozenScreen | FreezeRefused;
