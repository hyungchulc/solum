import { tagsOfPage } from "../memory/forestGrants.js";
import {
  canRetrieveItem, filterRetrievableItems, RETRIEVAL_RBAC_LIMITS,
  type RetrievalAccessPolicy, type RetrievalItemMeta, type RetrievalPrincipal,
} from "../security/retrievalRbac.js";

/**
 * One retrieval-stage gate of a question (#159): the person it runs for, as a front end has verified them, and the
 * company's rules from `security/retrievalRbac.ts`. A question without one is read under the lists of
 * `docs/team-access.md` alone, exactly as before. A question can have two at once: the stored active policy and an
 * explicit `opts.rbac`, and then a candidate has to pass both.
 */
export interface RetrievalRbac {
  principal: RetrievalPrincipal;
  policy: RetrievalAccessPolicy;
}

/**
 * A One DB record as the filter reads it: its tags decide, because a record has no folder. Tags that cannot be read are
 * given as malformed, so that the record is kept back instead of passing as one without tags.
 */
export const recordCandidate = (recordId: string, tags: readonly string[]): RetrievalItemMeta => ({ id: `record:${recordId}`, tags });

/**
 * Tags that cannot be read: one malformed tag keeps a candidate back whatever the policy says (`cleanItem` refuses it),
 * so a page whose front matter cannot be parsed is kept back for everybody and never passes as a page without tags.
 */
export const MALFORMED_TAGS: readonly string[] = [""];

/**
 * A memory page as the filter reads it: its path in the memory and the tags of its YAML front matter (`pageTagsOf`).
 * `tags` left out means that the tags of the page are not known here; a policy that names tags keeps such a page back.
 */
export const pageCandidate = (entryId: string, path: string, tags?: readonly string[]): RetrievalItemMeta =>
  ({ id: entryId, path, ...(tags !== undefined && { tags }) });

/** How much of a page the front matter reader looks at. A block that does not close inside this bound cannot be read. */
export const FRONT_MATTER_LIMITS = { chars: 16 * 1024, lines: 200 } as const;

const CONTROL_CHARS = /[\x00-\x08\x0b-\x1f\x7f]/;
// A plain YAML tag carries none of the flow indicators, nor the block scalar marker. Anything else is a shape this
// small reader does not understand and counts as a front matter it cannot read.
const NOT_PLAIN = /[\[\]{}|>]/;

/** One tag as the front matter writes it, or null when it is not a plain, non-empty tag that the filter can read. */
function frontMatterTag(raw: string): string | null {
  let tag = raw.trim();
  const quoted = /^"(.*)"$/.exec(tag) ?? /^'(.*)'$/.exec(tag);
  if (quoted) tag = quoted[1]!.trim();
  else if (/^["']|["']$/.test(tag)) return null;
  if (tag.startsWith("#")) tag = tag.slice(1).trim();
  if (!tag || CONTROL_CHARS.test(tag) || NOT_PLAIN.test(tag)) return null;
  if (tag.includes(": ") || tag.endsWith(":")) return null;
  if (tag.length > RETRIEVAL_RBAC_LIMITS.tag) return null;
  return tag;
}

/**
 * Whether every `tags` entry of a front matter block has one of the forms `tagsOfPage` reads (`[a, b]`, `a, b`, or a
 * `- a` list below `tags:`), with plain tags only. Anything else in that entry is a block this reader will not guess at.
 */
function frontMatterTagsValid(lines: readonly string[]): boolean {
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    // YAML never indents with a tab, and no line of a front matter carries a control character.
    if (line.startsWith("\t") || CONTROL_CHARS.test(line)) return false;
    const match = /^\s*tags\s*:\s*(.*)$/.exec(line);
    if (!match) continue;
    const inline = match[1]!.trim();
    if (inline === "") {
      let j = i + 1;
      for (; j < lines.length; j++) {
        const item = /^\s*-\s+(.+)$/.exec(lines[j]!);
        if (!item) break;
        if (frontMatterTag(item[1]!) === null) return false;
      }
      // An indented line under `tags:` that is not a `- tag` item is a value of another shape.
      if (j < lines.length && /^\s+\S/.test(lines[j]!)) return false;
      i = j - 1;
      continue;
    }
    if (inline.startsWith("[")) {
      const inner = inline.slice(1, -1).trim();
      if (!inline.endsWith("]") || inline.slice(1, -1).includes("[") || inline.slice(1, -1).includes("]")) return false;
      if (inner && !inner.split(",").every((part) => frontMatterTag(part) !== null)) return false;
      continue;
    }
    if (NOT_PLAIN.test(inline) || inline.includes("]")) return false;
    if (!inline.split(",").every((part) => frontMatterTag(part) !== null)) return false;
  }
  return true;
}

/**
 * The tags of a page for the retrieval gate (#159), read from the YAML front matter block that a memory page carries at
 * its top. The tags themselves come from the Memory Forest helper `tagsOfPage` (`tags: [a, b]`, `tags: a, b`, or a `- a`
 * list). A page without a front matter block carries no tags (`[]`). A front matter that cannot be read back — no
 * closing `---` inside the bound, a `tags` value in another shape, or a tag that is not a plain non-empty tag — gives
 * `MALFORMED_TAGS`, which keeps the page back for everybody whatever the policy says.
 */
export function pageTagsOf(content: string): readonly string[] {
  if (typeof content !== "string") return MALFORMED_TAGS;
  const text = content.normalize("NFC").replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  if (!text.startsWith("---\n")) return [];
  const block: string[] = [];
  let closed = false;
  for (const line of text.slice(4, FRONT_MATTER_LIMITS.chars).split("\n", FRONT_MATTER_LIMITS.lines)) {
    if (/^---[ \t]*$/.test(line)) { closed = true; break; }
    block.push(line);
  }
  if (!closed) return MALFORMED_TAGS;
  if (!frontMatterTagsValid(block)) return MALFORMED_TAGS;
  // The same helper that Memory Forest read grants use, over exactly the block that was checked above.
  const tags = tagsOfPage(`---\n${block.join("\n")}\n---`);
  return tags.length > RETRIEVAL_RBAC_LIMITS.values ? MALFORMED_TAGS : tags;
}

/**
 * Runs `filterRetrievableItems` over the candidates of one collection step, before anything is ranked, counted or put
 * into a request. Every gate has to allow a candidate: when a stored company policy and an explicit `opts.rbac` are
 * both there, a candidate is kept only when both allow it, so a looser explicit rbac cannot open what the stored
 * policy keeps back. A gate with a malformed policy or an empty principal keeps every candidate back. A kept back
 * candidate is gone from the result: only its number is left, never its id, title or text.
 */
export function gateCandidates<T>(gates: readonly RetrievalRbac[], candidates: readonly T[], metaOf: (candidate: T) => RetrievalItemMeta): { kept: T[]; denied: number } {
  // The place of each candidate travels on its metadata, so each filter hands back the same objects in the same order.
  const metas = candidates.map((candidate, place) => ({ ...metaOf(candidate), place }));
  let kept: (RetrievalItemMeta & { place: number })[] = metas;
  for (const gate of gates) kept = filterRetrievableItems(gate.principal, kept, gate.policy);
  return { kept: kept.map(({ place }) => candidates[place]!), denied: candidates.length - kept.length };
}

/**
 * Whether one candidate may enter retrieval. The same rules as `gateCandidates`, for a candidate that is looked at on its
 * own: a page while the memory is searched or read, or a record that is read by its id.
 */
export function gateCandidate(gates: readonly RetrievalRbac[], meta: RetrievalItemMeta): boolean {
  return gates.every((gate) => canRetrieveItem(gate.principal, meta, gate.policy).allowed);
}
