/**
 * The screen as it stands now, for a person who draws on it and asks about the marked part (#954).
 *
 * What `POST /api/capture/freeze` is asked and answers. Nothing here captures, stores, uploads or calls a model.
 * The desktop app imports this file too, so nothing here may need Node at run time.
 */

/** A point on the screens, in the coordinates of macOS: points from the top left corner of the main display. */
export interface ScreenPoint { x: number; y: number }

/**
 * Why there is no picture. The closed list the daemon answers with, so the overlay can say what happened
 * instead of failing silently. Every one of them refuses the picture.
 */
export const FREEZE_REFUSALS = ["unsupported", "incognito", "disk", "permission", "secure", "excluded", "helper"] as const;
export type FreezeRefusal = (typeof FREEZE_REFUSALS)[number];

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

/** Whether an answer of `POST /api/capture/freeze` has a picture that can be drawn on. */
export function isFrozenScreen(answer: unknown): answer is FrozenScreen {
  if (!answer || typeof answer !== "object" || Array.isArray(answer)) return false;
  const value = answer as Partial<FrozenScreen>;
  return value.state === "frozen"
    && typeof value.id === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value.id)
    && typeof value.at === "string" && Number.isFinite(Date.parse(value.at))
    && typeof value.app === "string" && typeof value.title === "string"
    && typeof value.picture === "string" && value.picture.length > 0 && value.picture.length <= 8 * 1024 * 1024
    && /^[A-Za-z0-9+/]+={0,2}$/.test(value.picture);
}
