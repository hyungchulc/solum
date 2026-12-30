/**
 * Which ids of agents the app shows (#524). An id is a name that an agent gives itself, so it can be anything. One that
 * looks like a key or like a folder of the user is not put on the screen, and so is not asked about either. Without any
 * import, because the app uses the same rule.
 */
const CONTROL_CHARS = /[\x00-\x1f\x7f]/;
const PRIVATE_HOME_START = /^(?:\/Users\/|\/home\/|[A-Za-z]:\\Users\\)/;
export const PRIVATE_HOME = /(?:\/Users\/|\/home\/|[A-Za-z]:\\Users\\)/;
// From the start of a word: "task-scheduler" is no key.
export const CREDENTIAL_SHAPE = /\b(?:ya29\.|sk-[A-Za-z0-9]{8,}|gh[pousr]_[A-Za-z0-9]{8,}|xox[abpr]-|AKIA[0-9A-Z]{12,}|eyJ[A-Za-z0-9_-]{16,}|Bearer\s)/i;

/** The id as the app shows it, or undefined where it does not. */
export function showableAgentId(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const id = value.normalize("NFC").trim();
  if (!id || id.length > 120 || CONTROL_CHARS.test(id)) return undefined;
  return PRIVATE_HOME_START.test(id) || CREDENTIAL_SHAPE.test(id) ? undefined : id;
}
