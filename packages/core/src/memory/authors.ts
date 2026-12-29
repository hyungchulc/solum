import type { MemoryProposal } from "../types.js";

/** Stands for the user as an author. No agent gets a name that begins like that. */
export const THE_USER = "@user";
/** An entry that nobody is known to have written. */
export const NOBODY = "";

const USER = ["user", "desktop_ui"], NO_NAMES = ["unknown", "markdown-import"];

/** Who has written what a proposal says. Agents name themselves, so none of them can pass for the user with it. */
export function authorOf({ agent, authorModel, provenance }: Pick<MemoryProposal, "agent" | "authorModel" | "provenance">): string {
  if (provenance === "user_direct" && USER.includes(authorModel)) return THE_USER;
  const name = agent ?? authorModel;
  return name.startsWith("@") || USER.includes(name) || NO_NAMES.includes(name) ? NOBODY : name;
}

/** An entry with no author at all counts as one by nobody known. */
export const isBy = (authors: string[], author: string | undefined) => author === undefined || (authors.length ? authors : [NOBODY]).includes(author);

export const linesIn = (text: string) => text.normalize("NFC").split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
