import type { MemoryProposal } from "../types.js";

/** What a page would say after this proposal. `before` is what it says now, or null where none is. */
export const proposedText = ({ mode, content }: Pick<MemoryProposal, "mode" | "content">, before: string | null): string =>
  mode === "append" && before ? before + (before.endsWith("\n") ? "" : "\n") + content : content;

/** A page that is not there yet, more at the end of one, or another text. */
export type ProposedChange = "new" | "add" | "change";
export const proposedChange = (before: string | null, after: string): ProposedChange => before === null ? "new" : after.startsWith(before) ? "add" : "change";
