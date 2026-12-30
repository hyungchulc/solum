import { told } from "../texts.js";

/** What the user has written for a draft. It has no field for a copy: whoever gets it is in `to`. */
export interface AppleMailDraft { to: string[]; subject: string; text: string }
export const APPLE_MAIL_DRAFT_LIMITS = { to: 20, address: 254, subject: 500, text: 100_000 } as const;

// One address and nothing beside it: no name, no list, no second address, and no character that nobody sees.
const PART = String.raw`[^\s\p{C}\p{DI}\u2800@<>()[\]\\,;:"]`, NAME = PART.replace('"]', '"/.]'), ADDRESS = new RegExp(`^${PART}+@${NAME}+(?:\\.${NAME}+)+$`, "u");
export const isOneAddress = (text: string) => text.length <= APPLE_MAIL_DRAFT_LIMITS.address && ADDRESS.test(text);

/** The address of who has sent a mail, without the name, which anyone can choose. Nothing when it is not clear. */
export function addressOf(sender: string): string | undefined {
  const address = (/<([^<>]*)>\s*$/.exec(sender)?.[1] ?? sender).trim();
  return isOneAddress(address) ? address : undefined;
}

/** The draft exactly as it goes into Mail. The app shows this one and solumd makes it again, so both are the same. */
export function appleMailDraft({ to, subject, text }: AppleMailDraft): AppleMailDraft {
  const { to: most, subject: line, text: long } = APPLE_MAIL_DRAFT_LIMITS, draft = { to: to.map((address) => address.trim().normalize("NFC")).filter(Boolean), subject: subject.trim().normalize("NFC"), text: text.normalize("NFC") };
  if (!draft.to.length || draft.to.length > most) throw told(TypeError, "Write between 1 and {count} addresses.", { count: most });
  const wrong = draft.to.find((address) => !isOneAddress(address)), twice = draft.to.find((address, i) => draft.to.findIndex((other) => other.toLowerCase() === address.toLowerCase()) < i);
  if (wrong !== undefined) throw told(TypeError, "This is not one whole address: {address}", { address: wrong.slice(0, 300) });
  if (twice !== undefined) throw told(TypeError, "This address is there twice: {address}", { address: twice });
  if (/\p{Cc}/u.test(draft.subject) || draft.subject.length > line) throw told(TypeError, "The subject must be one line of at most {count} characters.", { count: line });
  if (draft.text.length > long) throw told(TypeError, "The text must have at most {count} characters.", { count: long });
  if (!draft.subject && !draft.text.trim()) throw told(TypeError, "Write a subject or a text.");
  return draft;
}
