import { Check, RefreshCw, X } from 'lucide-react'
import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { forestProposalReviewDigest } from '../../../../packages/core/src/memory/forestReview'
import { formatMoment, formatNumber, useI18n } from '../i18n'
import { DirectiveWarning } from './DirectiveWarning'
import { EmptyState, StatusPill } from './ui'

/**
 * The Memory Forest proposal queue's review card (issue 524) — a standalone UI for the `forest_proposals` queue that
 * already lives on main (`packages/daemon/src/forestProposals.ts`):
 *
 *   GET  /api/forest-proposals/summary            -> ForestProposalSummary
 *   GET  /api/forest-proposals?status=pending     -> ForestProposalPage
 *   POST /api/forest-proposals/:id/approve         { reviewedDigest } -> { proposal, revisionId }
 *   POST /api/forest-proposals/:id/reject          -> { proposal }
 *   (both POSTs need the header X-Solum-Request: 1)
 *
 * The component owns no network call and no `api.ts` method (that file is a hot file other lanes edit), so the screen
 * that places it passes a typed client:
 *
 * ```tsx
 * const client = useMemo<ForestProposalsClient>(() => ({
 *   loadSummary: signal => api.forestProposalsSummary(signal),
 *   loadProposals: (query, signal) => api.forestProposals(query, signal),
 *   approve: (id, reviewedDigest) => api.approveForestProposal(id, reviewedDigest),
 *   reject: id => api.rejectForestProposal(id),
 * }), [api])
 * <ForestProposalsCard client={client} workspaceKey={workspaceKey} />
 * ```
 *
 * Pass a stable client (a module-level object, `useMemo` or a ref): a new function identity is a new source, so the
 * old read is aborted, what it showed is cleared at once and the queue is read again (as is a new `workspaceKey`).
 *
 * Informed approval. Approval commits the proposed text into the owner's Memory Forest as the owner's own
 * `user_direct` change (the daemon's `approve` route re-checks the agent's grant and that the page has not changed),
 * so the card never lets the owner approve by metadata alone:
 *
 * - Every waiting proposal shows the exact proposed text as a local, inert, bounded plain-text preview (a `<pre>`:
 *   no HTML, no markdown, no links to follow, no images or active content are rendered from it; it is never logged
 *   or sent anywhere by this component — it already arrived in the list answer and stays on screen only).
 * - The preview is bound to the cryptographic reviewed digest (`proposalReviewDigest`: the SHA-256 hex of the canonical
 *   reviewed change — id, path, layer, mode, baseRevision and the exact content, see
 *   `packages/core/src/memory/forestReview.ts`). Its first 16 characters are shown in the confirmation as
 *   `Review ref {ref}` and the full digest is kept with the confirmation.
 * - On confirm, the card reads the waiting queue again before calling `approve`: the proposal must still be waiting,
 *   verified fresh (`stale === false` — a missing `stale` means the forest could not be checked and is not fresh),
 *   have a reviewable text, and its freshly computed digest must equal the one reviewed. Only then is
 *   `approve(id, reviewedDigest)` called. The daemon does not trust that alone: at the commit boundary it recomputes
 *   the digest over the Memory Forest's pending proposal and verifies the queued row matches it (path, layer, mode,
 *   baseRevision, content), refusing with 409 when either differs (and re-checking the grant, 403); the Memory Forest adapter verifies the digest
 *   again inside its own commit lock before any gate, audit or page write. A change after the preview — even under the
 *   same proposal id — can therefore never be committed through the queue.
 * - If the proposal is gone, stale, changed, unreviewable, or the re-check read fails, nothing is approved: the card
 *   shows a generic sentence saying why and reads the queue again so the owner reviews the new text with a new review
 *   ref. A proposal whose text is missing, not text, or longer than the preview bound cannot be reviewed here and its
 *   approve button is disabled; rejecting it stays available (rejection writes nothing to a page).
 *
 * The style and words follow the ordinary proposal review flow in `MemoryView.tsx` (`Adds to the page` /
 * `Replaces the page`, the plain-text `<pre>` preview, `DirectiveWarning` for text that reads like orders to an AI,
 * `Evidence ({count})`, `Page changed since proposal`, `Approve & Commit`, `Reject`).
 *
 * What is not shown: any field of a row other than those typed on `ForestProposalItem` below (so `seq`, `token`,
 * `sql`, `error`-like extras never reach the DOM), and a rejected request's message (which may carry SQL, a path or
 * a token) — only a generic message with a retry. A supporting source is shown only after its query and fragment
 * are dropped and token-like text or private home paths are withheld, so a signed link or a credential in an
 * evidence reference never reaches the DOM.
 *
 * Copy for the new labels lives in `COPY` below and is rendered through it. The locale catalogs (`i18n/locales/*`)
 * are a hot file with no owner since the Mac milestone merged (AGENTS.md section 1), so this lane does not edit
 * them; the labels move into the EN/KO/JA catalogs as one block when the locale lane owns them. Words the catalogs
 * already know (Loading…, Refresh, Try again, Cancel, Reject, Approve & Commit, Pending proposals, All caught up,
 * New memory proposals will appear here for your approval., Page changed since proposal, Adds to the page, Replaces
 * the page, Evidence ({count})) keep using `t()`.
 */

export const FOREST_PROPOSAL_STATUSES = ['pending', 'approved', 'rejected'] as const
export type ForestProposalStatus = (typeof FOREST_PROPOSAL_STATUSES)[number]
/** What the user can decide on a waiting proposal. */
export type ForestProposalAction = 'approve' | 'reject'
export const FOREST_PROPOSAL_MODES = ['append', 'replace'] as const
export type ForestProposalMode = (typeof FOREST_PROPOSAL_MODES)[number]
export const FOREST_PROPOSAL_LAYERS = ['xltm', 'ltm', 'mtm', 'stm', 'daily', 'wiki'] as const
export type ForestProposalLayer = (typeof FOREST_PROPOSAL_LAYERS)[number]

/**
 * `FOREST_PROPOSAL_LIMITS.list` of `packages/core/src/memory/forestProposals.ts` (not imported here because that
 * module loads `node:` modules). The list asks for at most this many rows per page; the test keeps both limits
 * equal to the core ones.
 */
export const FOREST_PROPOSAL_LIST_LIMITS = { default: 50, max: 200 } as const

/**
 * How much of a proposed text is put in the preview. A longer proposal is shown only in part and cannot be approved
 * here (fail closed: the owner cannot review the whole change), only rejected.
 */
export const FOREST_PROPOSAL_PREVIEW_MAX_CHARS = 20_000

/** `GET /api/forest-proposals/summary`: counts, the latest decision time and how many waiting rows are stale. */
export interface ForestProposalSummary {
  pending: number
  approved: number
  rejected: number
  /** The most recent decision time of a decided row; absent when nothing has been decided. */
  lastDecidedAt?: string
  /** Waiting proposals whose page changed since the proposal was made; absent when the forest cannot be read now. */
  stale?: number
}

/**
 * One row of `GET /api/forest-proposals` (without its internal `seq`). Every field other than those typed here is
 * ignored. `content` is the proposed text the owner reviews; a waiting row without a text (or with a non-text one)
 * is shown as not reviewable and cannot be approved here.
 */
export interface ForestProposalItem {
  id: string
  agentId: string
  agentName?: string
  path: string
  layer: ForestProposalLayer
  mode: ForestProposalMode
  /** The proposed text. Kept by the daemon only while the proposal waits. */
  content?: string
  authorModel: string
  session?: string
  evidenceRefs: string[]
  baseRevision: string
  createdAt: string
  status: ForestProposalStatus
  decidedAt?: string
  decidedBy?: string
  /** Present on a waiting proposal: its page changed since it was made, so it can only be rejected. */
  stale?: boolean
}

/** `GET /api/forest-proposals` query: `status`, `limit` (1..200) and the `nextBefore` cursor as `before`. */
export interface ForestProposalQuery {
  status?: ForestProposalStatus
  limit?: number
  before?: number
}

/** `GET /api/forest-proposals` answer. */
export interface ForestProposalPage {
  proposals: ForestProposalItem[]
  /** The cursor of the next, older page; absent on the last page. */
  nextBefore?: number
}

/** The daemon calls this card makes; the screen wires each to its own `api.ts` method. */
export interface ForestProposalsClient {
  loadSummary: (signal?: AbortSignal) => Promise<ForestProposalSummary>
  loadProposals: (query?: ForestProposalQuery, signal?: AbortSignal) => Promise<ForestProposalPage>
  /** Sends the user's yes with the reviewed digest; the daemon refuses (409) unless it matches the pending proposal. */
  approve: (id: string, reviewedDigest: string) => Promise<unknown>
  reject: (id: string) => Promise<unknown>
}

export interface ForestProposalsCardProps {
  /** The typed client. A new object identity is a new source: the old read is aborted, cleared and read again. */
  client: ForestProposalsClient
  /** The workspace (or other source) the queue is read for; a change clears the shown queue and reads again. */
  workspaceKey?: string
  /** Accessible name of the region and its visible heading. */
  heading?: string
  /** Rows asked per page (1..200, 50 by default — the same bounds as the daemon). */
  pageSize?: number
  /** Point out proposed text that reads like orders to an AI (default on, as the app's privacy flag is for other views). */
  flagDirectives?: boolean
}

/** Copy for the new labels, rendered through expressions so it can move into the locale catalogs as one block. */
const COPY = {
  heading: 'Memory Forest proposals',
  approvedLabel: 'Approved',
  rejectedLabel: 'Rejected',
  lastDecidedLabel: 'Last decided',
  staleSome: '{count} changed since proposed — can only be rejected',
  staleNone: 'No page changes since proposed',
  staleUnknown: 'Page changes could not be checked',
  summaryUnavailable: 'The proposal summary is unavailable.',
  summaryRefreshFailed: 'The proposal summary could not be refreshed; the last one is shown.',
  loadFailed: 'The Memory Forest proposals could not be loaded.',
  refreshFailed: 'The Memory Forest proposals could not be refreshed. The last loaded list is shown.',
  loadMoreFailed: 'Older proposals could not be loaded.',
  approveFailed: 'The proposal could not be approved. The queue was read again to show its current state.',
  rejectFailed: 'The proposal could not be rejected. The queue was read again to show its current state.',
  approveChanged: 'The proposal changed since you reviewed it, so nothing was approved. Review the new text before approving.',
  approveGone: 'This proposal is no longer waiting, so nothing was approved. The queue was read again.',
  approveStale: 'The page changed since this proposal was made, so nothing was approved. It can only be rejected.',
  approveUnchecked: 'The current queue could not be checked, so nothing was approved. Try again.',
  approveUnreadable: 'The proposed text cannot be shown for review, so nothing was approved. It can only be rejected.',
  freshnessUnknown: 'The page change check is unavailable for this proposal, so it cannot be approved here. It can only be rejected.',
  approvedNotice: 'Approved. The change was committed to Memory Forest.',
  rejectedNotice: 'Rejected. Nothing was written to the page.',
  approve: 'Approve…',
  rejectConfirm: 'Reject proposal',
  approveQuestion: 'Approve the change to {path}?',
  approveExplain: 'The exact text above will be committed to Memory Forest as your own change. The agent’s grant is checked again, and the proposal must still match the text and review ref shown here.',  rejectQuestion: 'Reject the proposal for {path}?',
  rejectExplain: 'Nothing will be written to the page. The proposal is discarded.',
  reviewRef: 'Review ref {ref}',
  staleNote: 'The page changed since this proposal was made, so it can only be rejected.',
  previewHeading: 'Proposed text',
  previewNote: 'Plain text only. Links in it are not followed and nothing in it is run.',
  characters: '{count} characters',
  previewUnavailable: 'The proposed text is not available, so this proposal cannot be approved here. It can only be rejected.',
  previewTooLong: 'Showing the first {limit} of {total} characters. This proposal cannot be approved here; it can only be rejected.',
  agentLabel: 'Agent',
  modelLabel: 'Model',
  sessionLabel: 'Session',
  proposedAtLabel: 'Proposed',
  noEvidence: 'No supporting sources were given.',
  hiddenEvidence: 'Some supporting sources are withheld because they may carry a credential.',
  loadMore: 'Load older proposals',
} as const

type ActionFailure = 'approve' | 'reject' | 'changed' | 'gone' | 'stale' | 'unchecked' | 'unreadable'
const ACTION_FAILURE_TEXT: Record<ActionFailure, string> = {
  approve: COPY.approveFailed,
  reject: COPY.rejectFailed,
  changed: COPY.approveChanged,
  gone: COPY.approveGone,
  stale: COPY.approveStale,
  unchecked: COPY.approveUnchecked,
  unreadable: COPY.approveUnreadable,
}

type Dict = Record<string, unknown>
const isDict = (value: unknown): value is Dict => typeof value === 'object' && value !== null && !Array.isArray(value)
const isCount = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
const isText = (value: unknown): value is string => typeof value === 'string' && value.trim() !== ''
const isTime = (value: unknown): value is string => typeof value === 'string' && value.trim() !== '' && Number.isFinite(Date.parse(value))
const CONTROL_CHARS = /[\x00-\x1f\x7f]/

function parseSummary(value: unknown): ForestProposalSummary | undefined {
  if (!isDict(value) || !isCount(value.pending) || !isCount(value.approved) || !isCount(value.rejected)) return undefined
  if (value.lastDecidedAt !== undefined && !isTime(value.lastDecidedAt)) return undefined
  if (value.stale !== undefined && !isCount(value.stale)) return undefined
  return {
    pending: value.pending, approved: value.approved, rejected: value.rejected,
    ...(value.lastDecidedAt !== undefined && { lastDecidedAt: value.lastDecidedAt }),
    ...(value.stale !== undefined && { stale: value.stale }),
  }
}

function parseProposal(value: unknown): ForestProposalItem | undefined {
  if (!isDict(value)) return undefined
  const { id, agentId, path, layer, mode, authorModel, baseRevision, createdAt, status } = value
  if (!isText(id) || !isText(agentId) || !isText(path) || !isText(authorModel) || typeof baseRevision !== 'string' || !isTime(createdAt)) return undefined
  if (CONTROL_CHARS.test(id) || CONTROL_CHARS.test(agentId) || CONTROL_CHARS.test(path)) return undefined
  // The daemon only stores a relative Memory Forest page path; anything absolute, escaping or Windows-style is not shown.
  if (path.startsWith('/') || path.includes('\\') || path.includes('//') || path.split('/').includes('..')) return undefined
  if (!(FOREST_PROPOSAL_LAYERS as readonly unknown[]).includes(layer)) return undefined
  if (!(FOREST_PROPOSAL_MODES as readonly unknown[]).includes(mode)) return undefined
  if (!(FOREST_PROPOSAL_STATUSES as readonly unknown[]).includes(status)) return undefined
  const rawRefs = value.evidenceRefs
  if (rawRefs !== undefined && rawRefs !== null && !Array.isArray(rawRefs)) return undefined
  const evidenceRefs = Array.isArray(rawRefs) ? rawRefs.filter((ref): ref is string => typeof ref === 'string') : []
  if (value.agentName !== undefined && (!isText(value.agentName) || CONTROL_CHARS.test(value.agentName))) return undefined
  if (value.session !== undefined && (!isText(value.session) || CONTROL_CHARS.test(value.session))) return undefined
  if (value.decidedAt !== undefined && !isTime(value.decidedAt)) return undefined
  if (value.decidedBy !== undefined && !isText(value.decidedBy)) return undefined
  if (value.stale !== undefined && typeof value.stale !== 'boolean') return undefined
  // The proposed text is kept only when it is text; anything else is shown as not reviewable (never guessed at).
  const content = typeof value.content === 'string' ? value.content : undefined
  return {
    id, agentId, path, layer: layer as ForestProposalLayer, mode: mode as ForestProposalMode, authorModel,
    evidenceRefs, baseRevision, createdAt, status: status as ForestProposalStatus,
    ...(content !== undefined && { content }),
    ...(value.agentName !== undefined && { agentName: value.agentName }),
    ...(value.session !== undefined && { session: value.session }),
    ...(value.decidedAt !== undefined && { decidedAt: value.decidedAt }),
    ...(value.decidedBy !== undefined && { decidedBy: value.decidedBy }),
    ...(value.stale !== undefined && { stale: value.stale }),
  }
}

/** A page is valid when it holds a list of proposals; a row that does not validate is dropped, never guessed at. */
function parsePage(value: unknown): ForestProposalPage | undefined {
  if (!isDict(value) || !Array.isArray(value.proposals)) return undefined
  if (value.nextBefore !== undefined && !isCount(value.nextBefore)) return undefined
  const proposals: ForestProposalItem[] = []
  for (const row of value.proposals) {
    const parsed = parseProposal(row)
    if (parsed) proposals.push(parsed)
  }
  return { proposals, ...(value.nextBefore !== undefined && { nextBefore: value.nextBefore }) }
}

/**
 * The reviewed digest of a proposal: the SHA-256 hex of the canonical reviewed change (id, path, layer, mode,
 * baseRevision and the exact text — `forestProposalReviewDigest` in core, shared with the daemon). Undefined when the
 * row has no full reviewable text (missing, non-text, or over the preview bound), so nothing can be approved.
 */
export function proposalReviewDigest(
  proposal: Pick<ForestProposalItem, 'id' | 'path' | 'layer' | 'mode' | 'baseRevision' | 'content'>,
): string | undefined {
  if (proposal.content === undefined || proposal.content.length > FOREST_PROPOSAL_PREVIEW_MAX_CHARS) return undefined
  return forestProposalReviewDigest({
    id: proposal.id, path: proposal.path, layer: proposal.layer, mode: proposal.mode, baseRevision: proposal.baseRevision, content: proposal.content,
  })
}

const CREDENTIAL_WORD = /(?:^|[^a-z])(?:token|secret|password|passwd|api[_-]?key|access[_-]?key|auth|authorization|bearer|credential|session)(?:[^a-z]|$)/i
const CREDENTIAL_SHAPE = /(?:ya29\.|sk-[A-Za-z0-9]{8,}|gh[pousr]_[A-Za-z0-9]{8,}|xox[abpr]-|AKIA[0-9A-Z]{12,}|eyJ[A-Za-z0-9_-]{16,}|Bearer\s)/i
const PRIVATE_HOME = /^(?:\/Users\/|\/home\/|[A-Za-z]:\\Users\\)/

/**
 * What may be shown of one supporting source: no query or fragment (a signed link carries its credential there), no
 * token-like text, no absolute home path, and bounded in length. Undefined means "do not show this reference".
 */
export function safeEvidenceRef(ref: string): string | undefined {
  if (typeof ref !== 'string') return undefined
  const trimmed = ref.normalize('NFC').trim()
  if (!trimmed || trimmed.length > 200 || CONTROL_CHARS.test(trimmed)) return undefined
  const clean = trimmed.replace(/[?#].*$/, '')
  if (!clean) return undefined
  if (CREDENTIAL_SHAPE.test(clean) || CREDENTIAL_WORD.test(clean)) return undefined
  if (PRIVATE_HOME.test(clean)) return undefined
  return clean.length > 120 ? `${clean.slice(0, 117)}…` : clean
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline justify-between gap-3 text-sm">
      <span className="muted">{label}</span>
      <span className="text-right break-all">{value}</span>
    </div>
  )
}

interface ProposalCardProps {
  proposal: ForestProposalItem
  headingId: string
  confirming?: ConfirmingState
  busy: boolean
  flagDirectives: boolean
  onAsk: (decision: ForestProposalAction) => void
  onCancel: () => void
  onConfirm: (decision: ForestProposalAction, reviewedDigest?: string) => void
}

interface ConfirmingState {
  id: string
  decision: ForestProposalAction
  /** The SHA-256 digest of the preview the owner is looking at when the confirmation opened (approve only). */
  digest?: string
}

function ProposalCard({ proposal, headingId, confirming, busy, flagDirectives, onAsk, onCancel, onConfirm }: ProposalCardProps) {
  const { t, locale } = useI18n()
  const stale = proposal.stale === true
  // Fresh is only `stale === false`: a missing stale flag means the forest could not be checked, and unknown is not fresh.
  const fresh = proposal.stale === false
  const staleUnknown = proposal.status === 'pending' && proposal.stale === undefined
  const waiting = proposal.status === 'pending'
  const agent = proposal.agentName && proposal.agentName !== proposal.agentId ? `${proposal.agentName} (${proposal.agentId})` : proposal.agentId
  const safeRefs = proposal.evidenceRefs.map(safeEvidenceRef).filter((ref): ref is string => ref !== undefined)
  const change = proposal.mode === 'replace' ? t('Replaces the page') : t('Adds to the page')
  const question = (template: string) => template.replace('{path}', proposal.path)
  const content = proposal.content
  const wholeText = content !== undefined && content.length <= FOREST_PROPOSAL_PREVIEW_MAX_CHARS
  const previewable = content !== undefined && wholeText
  const previewState = content === undefined ? 'unavailable' : wholeText ? 'ready' : 'truncated'
  const previewText = content === undefined ? '' : wholeText ? content : content.slice(0, FOREST_PROPOSAL_PREVIEW_MAX_CHARS)

  return (
    <article
      className="card space-y-2"
      aria-labelledby={headingId}
      data-proposal-id={proposal.id}
      data-stale={stale ? 'true' : fresh ? 'false' : 'unknown'}
      data-status={proposal.status}
      data-preview={previewState}
    >
      <h3 id={headingId} className="break-all font-medium">{proposal.path}</h3>
      <div className="flex flex-wrap items-center gap-2">
        <span className="chip">{proposal.layer}</span>
        <span className="chip">{change}</span>
        {stale && <StatusPill tone="warning">{t('Page changed since proposal')}</StatusPill>}
        {staleUnknown && <StatusPill tone="warning">{COPY.staleUnknown}</StatusPill>}
      </div>

      <section className="space-y-1" aria-label={COPY.previewHeading}>
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h4 className="text-sm font-medium">{COPY.previewHeading}</h4>
          {content !== undefined && <span className="muted text-sm tabular-nums">{COPY.characters.replace('{count}', formatNumber(locale, content.length))}</span>}
        </div>
        {previewState === 'unavailable' && <p className="text-warning">{COPY.previewUnavailable}</p>}
        {previewState !== 'unavailable' && (
          <>
            <pre
              tabIndex={0}
              aria-label={COPY.previewHeading}
              data-preview-text="true"
              className="bg-canvas rounded-lg p-3 whitespace-pre-wrap break-all max-h-64 overflow-auto text-xs"
            >{previewText}</pre>
            {previewState === 'ready' && <p className="muted text-sm">{COPY.previewNote}</p>}
            {previewState === 'truncated' && (
              <p className="text-warning">
                {COPY.previewTooLong
                  .replace('{limit}', formatNumber(locale, FOREST_PROPOSAL_PREVIEW_MAX_CHARS))
                  .replace('{total}', formatNumber(locale, content!.length))}
              </p>
            )}
            {flagDirectives && <DirectiveWarning text={previewText} />}
          </>
        )}
      </section>

      <Row label={COPY.agentLabel} value={agent} />
      <Row label={COPY.modelLabel} value={proposal.authorModel} />
      {proposal.session && <Row label={COPY.sessionLabel} value={proposal.session} />}
      <Row label={COPY.proposedAtLabel} value={formatMoment(locale, proposal.createdAt)} />
      <div className="space-y-1 text-sm">
        <p className="muted">{t('Evidence ({count})', { count: proposal.evidenceRefs.length })}</p>
        {proposal.evidenceRefs.length === 0 && <p>{COPY.noEvidence}</p>}
        {safeRefs.length > 0 && (
          <ul className="space-y-1">
            {safeRefs.map((ref, index) => <li key={`${index}-${ref}`} className="break-all">{ref}</li>)}
          </ul>
        )}
        {proposal.evidenceRefs.length > safeRefs.length && <p className="muted">{COPY.hiddenEvidence}</p>}
      </div>
      {stale && waiting && <p className="text-warning">{COPY.staleNote}</p>}
      {staleUnknown && <p className="text-warning">{COPY.freshnessUnknown}</p>}

      {waiting && confirming === undefined && (
        <div className="flex flex-wrap gap-2">
          <button type="button" className="btn primary" disabled={busy || !fresh || !previewable} onClick={() => onAsk('approve')}>
            <Check aria-hidden="true" />{COPY.approve}
          </button>
          <button type="button" className="btn" disabled={busy} onClick={() => onAsk('reject')}>
            <X aria-hidden="true" />{t('Reject')}
          </button>
        </div>
      )}
      {waiting && confirming !== undefined && (
        <div className="card space-y-2" role="group" aria-label={confirming.decision === 'approve' ? COPY.approve : COPY.rejectConfirm}>
          <p className="font-medium">{question(confirming.decision === 'approve' ? COPY.approveQuestion : COPY.rejectQuestion)}</p>
          {confirming.decision === 'approve' ? (
            <>
              <p className="muted">{COPY.approveExplain}</p>
              {confirming.digest && (
                <p className="muted tabular-nums" data-reviewed-ref={confirming.digest.slice(0, 16)} data-reviewed-digest={confirming.digest}>
                  {COPY.reviewRef.replace('{ref}', confirming.digest.slice(0, 16))}
                </p>
              )}
            </>
          ) : <p className="muted">{COPY.rejectExplain}</p>}
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className={confirming.decision === 'approve' ? 'btn primary' : 'btn'}
              disabled={busy}
              onClick={() => onConfirm(confirming.decision, confirming.digest)}
            >
              {confirming.decision === 'approve' ? t('Approve & Commit') : COPY.rejectConfirm}
            </button>
            <button type="button" className="btn" disabled={busy} onClick={onCancel}>{t('Cancel')}</button>
          </div>
        </div>
      )}
    </article>
  )
}

type SummaryView =
  | { state: 'loading' }
  | { state: 'ready'; data: ForestProposalSummary; refreshFailed: boolean }
  | { state: 'unavailable' }

/**
 * Shows the waiting Memory Forest proposals with their summary badge, an inert plain-text preview of each proposed
 * change, an inline two-step confirmation for approve and reject bound to the reviewed digest, and a generic
 * error with retry. See the top of this file for the wiring and approval contract.
 */
export function ForestProposalsCard({ client, workspaceKey, heading = COPY.heading, pageSize, flagDirectives = true }: ForestProposalsCardProps) {
  const { t, locale } = useI18n()
  const baseId = useId()
  const alive = useRef(false)
  const generation = useRef(0)
  const abortRef = useRef<AbortController | undefined>(undefined)
  const moreAbortRef = useRef<AbortController | undefined>(undefined)
  const actionAbortRef = useRef<AbortController | undefined>(undefined)
  const [summaryView, setSummaryView] = useState<SummaryView>({ state: 'loading' })
  const [proposals, setProposals] = useState<ForestProposalItem[] | undefined>(undefined)
  const [nextBefore, setNextBefore] = useState<number | undefined>(undefined)
  const [busy, setBusy] = useState(true)
  const [failure, setFailure] = useState<'none' | 'load' | 'refresh'>('none')
  const [loadingMore, setLoadingMore] = useState(false)
  const [moreFailed, setMoreFailed] = useState(false)
  const [confirming, setConfirming] = useState<ConfirmingState | undefined>(undefined)
  const [acting, setActing] = useState<string | undefined>(undefined)
  const [notice, setNotice] = useState<ForestProposalAction | undefined>(undefined)
  const [actionFailure, setActionFailure] = useState<ActionFailure | undefined>(undefined)

  const limit = typeof pageSize === 'number' && Number.isFinite(pageSize)
    ? Math.min(FOREST_PROPOSAL_LIST_LIMITS.max, Math.max(1, Math.floor(pageSize)))
    : FOREST_PROPOSAL_LIST_LIMITS.default

  /** Reads the summary and the waiting list. `reset` is for a new source: what the previous source showed is cleared. */
  const run = useCallback(async (source: ForestProposalsClient, reset: boolean) => {
    const mine = ++generation.current
    abortRef.current?.abort()
    moreAbortRef.current?.abort()
    actionAbortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
    if (reset) {
      setSummaryView({ state: 'loading' })
      setProposals(undefined)
      setNextBefore(undefined)
      setConfirming(undefined)
      setActing(undefined)
      setNotice(undefined)
      setActionFailure(undefined)
      setMoreFailed(false)
      setLoadingMore(false)
    }
    setBusy(true)
    setFailure('none')
    const query: ForestProposalQuery = { status: 'pending', limit }
    const [summaryResult, pageResult] = await Promise.allSettled([
      Promise.resolve().then(() => source.loadSummary(controller.signal)),
      Promise.resolve().then(() => source.loadProposals(query, controller.signal)),
    ])
    if (!alive.current || mine !== generation.current) return

    if (summaryResult.status === 'fulfilled') {
      const parsed = parseSummary(summaryResult.value)
      if (parsed) setSummaryView({ state: 'ready', data: parsed, refreshFailed: false })
      else setSummaryView(previous => (reset || previous.state !== 'ready') ? { state: 'unavailable' } : { ...previous, refreshFailed: true })
    } else {
      setSummaryView(previous => (reset || previous.state !== 'ready') ? { state: 'unavailable' } : { ...previous, refreshFailed: true })
    }

    if (pageResult.status === 'fulfilled') {
      const page = parsePage(pageResult.value)
      if (page) {
        setProposals(page.proposals)
        setNextBefore(page.nextBefore)
      } else {
        if (reset) { setProposals(undefined); setNextBefore(undefined) }
        setFailure(reset ? 'load' : 'refresh')
      }
    } else {
      if (reset) { setProposals(undefined); setNextBefore(undefined) }
      setFailure(reset ? 'load' : 'refresh')
    }
    setBusy(false)
  }, [limit])

  // A new client or workspace key is a new source: abort the old read, clear what it showed, read again. A late
  // answer of the old read fails the generation check and is ignored; a failure of the new read leaves nothing old.
  useEffect(() => {
    alive.current = true
    void run(client, true)
    return () => {
      alive.current = false
      generation.current += 1
      abortRef.current?.abort()
      moreAbortRef.current?.abort()
      actionAbortRef.current?.abort()
    }
  }, [run, client, workspaceKey])

  const loadMore = useCallback(async () => {
    if (nextBefore === undefined || loadingMore || busy) return
    const mine = generation.current
    moreAbortRef.current?.abort()
    const controller = new AbortController()
    moreAbortRef.current = controller
    setLoadingMore(true)
    setMoreFailed(false)
    try {
      const page = parsePage(await client.loadProposals({ status: 'pending', limit, before: nextBefore }, controller.signal))
      if (!alive.current || mine !== generation.current) return
      if (!page) { setMoreFailed(true); return }
      setProposals(previous => {
        const seen = new Set((previous ?? []).map(item => item.id))
        return [...(previous ?? []), ...page.proposals.filter(item => !seen.has(item.id))]
      })
      setNextBefore(page.nextBefore)
    } catch {
      // The rejection's text (SQL, path, token) is never shown: only that the older page could not be loaded.
      if (!alive.current || mine !== generation.current || controller.signal.aborted) return
      setMoreFailed(true)
    } finally {
      if (alive.current && mine === generation.current) setLoadingMore(false)
    }
  }, [busy, client, limit, loadingMore, nextBefore])

  const decide = useCallback(async (proposal: ForestProposalItem, decision: ForestProposalAction, reviewedDigest?: string) => {
    if (acting || busy) return
    const mine = generation.current
    setActing(proposal.id)
    setActionFailure(undefined)
    setNotice(undefined)
    setConfirming(undefined)
    try {
      if (decision === 'approve') {
        // Fail closed: nothing is approved without a fully previewed, fresh text bound to the confirmation the owner saw.
        if (proposal.stale !== false) {
          setActionFailure(proposal.stale === true ? 'stale' : 'unchecked')
          setActing(undefined)
          await run(client, false)
          return
        }
        if (proposalReviewDigest(proposal) === undefined || !reviewedDigest) {
          setActionFailure('unreadable')
          setActing(undefined)
          await run(client, false)
          return
        }
        // Read the waiting queue again: the proposal must still be there, waiting, verified fresh and exactly what was previewed.
        actionAbortRef.current?.abort()
        const controller = new AbortController()
        actionAbortRef.current = controller
        let currentPage: ForestProposalPage | undefined
        try { currentPage = parsePage(await client.loadProposals({ status: 'pending', limit }, controller.signal)) }
        catch { currentPage = undefined }
        if (!alive.current || mine !== generation.current) return
        if (!currentPage) {
          setActionFailure('unchecked')
          setActing(undefined)
          await run(client, false)
          return
        }
        const current = currentPage.proposals.find(item => item.id === proposal.id)
        if (!current) {
          setActionFailure('gone')
          setActing(undefined)
          await run(client, false)
          return
        }
        if (current.stale === true) {
          setActionFailure('stale')
          setActing(undefined)
          await run(client, false)
          return
        }
        // Unknown freshness (no stale flag) is not fresh: only `stale === false` counts as verified.
        if (current.stale !== false) {
          setActionFailure('unchecked')
          setActing(undefined)
          await run(client, false)
          return
        }
        const currentDigest = proposalReviewDigest(current)
        if (currentDigest === undefined) {
          setActionFailure('unreadable')
          setActing(undefined)
          await run(client, false)
          return
        }
        if (currentDigest !== reviewedDigest) {
          setActionFailure('changed')
          setActing(undefined)
          await run(client, false)
          return
        }
        // The daemon recomputes this digest over the Memory Forest's pending proposal before committing (409 on mismatch).
        await client.approve(proposal.id, reviewedDigest)
      } else {
        await client.reject(proposal.id)
      }
      if (!alive.current || mine !== generation.current) return
      setProposals(previous => (previous ? previous.filter(item => item.id !== proposal.id) : previous))
      setNotice(decision)
      setActing(undefined)
      await run(client, false)
    } catch {
      // A rejected request's message may carry SQL, a path or a token; the card says only that it did not go through.
      if (!alive.current || mine !== generation.current) return
      setActionFailure(decision)
      setActing(undefined)
      // A 409 may mean the proposal was already decided elsewhere or its page is stale: read the queue again.
      await run(client, false)
    }
  }, [acting, busy, client, limit, run])

  const working = busy && proposals === undefined && failure === 'none'
  const ask = (proposal: ForestProposalItem, decision: ForestProposalAction) => {
    setNotice(undefined)
    setActionFailure(undefined)
    if (decision === 'approve') {
      const digest = proposal.stale === false ? proposalReviewDigest(proposal) : undefined
      if (!digest) return
      setConfirming({ id: proposal.id, decision, digest })
    } else {
      setConfirming({ id: proposal.id, decision })
    }
  }

  return (
    <section role="region" aria-label={heading} aria-busy={busy} className="forest-proposals-card card space-y-3">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="font-medium">{heading}</h2>
        <button type="button" className="btn" disabled={busy || !!acting} onClick={() => void run(client, false)}>
          <RefreshCw aria-hidden="true" className={busy ? 'animate-spin' : undefined} />{t('Refresh')}
        </button>
      </header>

      <div className="flex flex-wrap items-center gap-2" data-summary={summaryView.state}>
        {summaryView.state === 'ready' && (
          <>
            <StatusPill tone={summaryView.data.pending > 0 ? 'warning' : 'neutral'}>
              {t('Pending proposals')} {formatNumber(locale, summaryView.data.pending)}
            </StatusPill>
            {summaryView.data.stale === undefined
              ? <StatusPill tone="neutral">{COPY.staleUnknown}</StatusPill>
              : summaryView.data.stale > 0
                ? <StatusPill tone="warning">{COPY.staleSome.replace('{count}', formatNumber(locale, summaryView.data.stale))}</StatusPill>
                : <StatusPill tone="neutral">{COPY.staleNone}</StatusPill>}
            <span className="chip">{COPY.approvedLabel} {formatNumber(locale, summaryView.data.approved)}</span>
            <span className="chip">{COPY.rejectedLabel} {formatNumber(locale, summaryView.data.rejected)}</span>
            {summaryView.data.lastDecidedAt && (
              <span className="chip">{COPY.lastDecidedLabel} {formatMoment(locale, summaryView.data.lastDecidedAt)}</span>
            )}
          </>
        )}
        {summaryView.state === 'unavailable' && <p className="muted">{COPY.summaryUnavailable}</p>}
        {summaryView.state === 'loading' && <p className="muted">{t('Loading…')}</p>}
        {summaryView.state === 'ready' && summaryView.refreshFailed && <p className="muted">{COPY.summaryRefreshFailed}</p>}
      </div>

      {working && <p role="status" className="muted">{t('Loading…')}</p>}

      {failure === 'load' && proposals === undefined && (
        <div role="alert" className="card space-y-2">
          <p>{COPY.loadFailed}</p>
          <button type="button" className="btn" onClick={() => void run(client, true)}>{t('Try again')}</button>
        </div>
      )}
      {failure === 'refresh' && (
        <div role="alert" className="card space-y-2">
          <p>{COPY.refreshFailed}</p>
          <button type="button" className="btn" onClick={() => void run(client, false)}>{t('Try again')}</button>
        </div>
      )}
      {actionFailure !== undefined && (
        <div role="alert" className="card">
          <p>{ACTION_FAILURE_TEXT[actionFailure]}</p>
        </div>
      )}
      {notice !== undefined && (
        <p role="status" className="muted">{notice === 'approve' ? COPY.approvedNotice : COPY.rejectedNotice}</p>
      )}
      {moreFailed && (
        <p role="alert">{COPY.loadMoreFailed}</p>
      )}

      {proposals !== undefined && proposals.length === 0 && (
        <EmptyState
          icon={<Check aria-hidden="true" />}
          title={t('All caught up')}
          description={t('New memory proposals will appear here for your approval.')}
        />
      )}

      {proposals !== undefined && proposals.length > 0 && (
        <div className="space-y-3">
          {proposals.map(proposal => (
            <ProposalCard
              key={proposal.id}
              proposal={proposal}
              headingId={`${baseId}-${proposal.id}`}
              confirming={confirming?.id === proposal.id ? confirming : undefined}
              busy={busy || !!acting}
              flagDirectives={flagDirectives}
              onAsk={decision => ask(proposal, decision)}
              onCancel={() => setConfirming(undefined)}
              onConfirm={(decision, digest) => void decide(proposal, decision, digest)}
            />
          ))}
        </div>
      )}

      {proposals !== undefined && nextBefore !== undefined && (
        <button type="button" className="btn" disabled={busy || loadingMore || !!acting} onClick={() => void loadMore()}>
          {COPY.loadMore}
        </button>
      )}
    </section>
  )
}
