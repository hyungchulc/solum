import {
  canRetrieveItem, filterRetrievableItems,
  type RetrievalAccessPolicy, type RetrievalItemMeta, type RetrievalPrincipal,
} from "../security/retrievalRbac.js";

/**
 * The retrieval-stage RBAC of one question (#159): the person it runs for, as a front end has verified them, and the
 * company's rules from `security/retrievalRbac.ts`. A question without one is read under the lists of
 * `docs/team-access.md` alone, exactly as before.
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
 * A memory page as the filter reads it: its path in the memory decides. Its front matter is not read here, so a policy
 * that names tags keeps every page back (`docs/team-access.md`).
 */
export const pageCandidate = (entryId: string, path: string): RetrievalItemMeta => ({ id: entryId, path });

/**
 * Runs `filterRetrievableItems` over the candidates of one collection step, before anything is ranked, counted or put
 * into a request. A kept back candidate is gone from the result: only its number is left, never its id, title or text.
 * A malformed policy or an empty principal keeps every candidate back.
 */
export function gateCandidates<T>(rbac: RetrievalRbac, candidates: readonly T[], metaOf: (candidate: T) => RetrievalItemMeta): { kept: T[]; denied: number } {
  // The place of each candidate travels on its metadata, so the filter hands back the same objects in the same order.
  const metas = candidates.map((candidate, place) => ({ ...metaOf(candidate), place }));
  const kept = filterRetrievableItems(rbac.principal, metas, rbac.policy);
  return { kept: kept.map(({ place }) => candidates[place]!), denied: candidates.length - kept.length };
}

/**
 * Whether one candidate may enter retrieval. The same rules as `gateCandidates`, for a candidate that is looked at on its
 * own: a page path while the memory is searched, or an entry that is read by its id.
 */
export function gateCandidate(rbac: RetrievalRbac, meta: RetrievalItemMeta): boolean {
  return canRetrieveItem(rbac.principal, meta, rbac.policy).allowed;
}
