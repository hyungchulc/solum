import { ASSISTANT_ICONS } from "../settings/assistantIdentity.js";

// No Node modules here: the app draws these.

/** The icons that the assistant has, without the one of Solum itself: an agent of somebody else must not look like it. */
export const AGENT_ICONS: readonly string[] = ASSISTANT_ICONS.filter((icon) => icon !== "solum");

/** For how many days a new token can be good. 0 is for one without an end. */
export const TOKEN_DAYS = [0, 30, 90, 365] as const;
/** The card says it from this long before the end of a token. */
export const TOKEN_ENDS_SOON_MS = 7 * 86_400_000;
