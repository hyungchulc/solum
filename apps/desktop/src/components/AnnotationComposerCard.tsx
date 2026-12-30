import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { ANNOTATION_LIMITS } from '../../../../packages/core/src/capture/annotation'
import {
  ANNOTATION_IMAGE_SEND_REASONS,
  type AnnotationImageDestination,
  type AnnotationImageSendReason,
} from '../../../../packages/core/src/capture/annotationPolicy'
import { formatNumber, useI18n } from '../i18n'
import { StatusPill } from './ui'

/**
 * The annotation composer card (issue 520, slice FO): a standalone, non-recording Prepare/Preview surface for one
 * annotation turn against `POST /api/annotations/prepare`.
 *
 * Standalone and network-free: no `api.ts` method and no default client, so the shared API file that other lanes
 * edit stays untouched. The integration PR wires it in one line with a stable client object and the real selected
 * route (a `useMemo` or a module-level object — a new identity is a new source):
 *
 * ```tsx
 * <AnnotationComposerCard workspaceKey={workspaceKey} client={client} route={route} />
 * ```
 *
 * **Nothing is sent and nothing is recorded here.** `POST /api/annotations/prepare` is a pure computation: it
 * builds the context, decides whether the crop picture may go and computes the crop geometry. This card therefore
 * has no Send button, no sent-log call and no `POST /api/annotations/sent` write: recording a turn that was never
 * dispatched in "What leaves your computer" would fabricate outbound evidence. The actual sent-log entry belongs
 * to the transport boundary that really dispatches the request and has the verified destination, text and image
 * receipt — with zero sent entries for canceled, blocked or failed-before-send attempts, and uncertain completion
 * labeled as such there. The `sent` summary in a prepare answer is ignored here and never shown as if it were a
 * record.
 *
 * What it does:
 *
 * - **Selection source carries an immutable identity, and everything binds to it.** `anchorSource` is required: a
 *   frozen screen's capture/snapshot id (`captureId`), a Timeline frame's record id (and picture attachment when
 *   it has one), or a record attachment's record id + attachment id, optionally with the capture time `at`. A
 *   source without a usable identity disables Prepare and consent with a hint. Changing the source (the same box
 *   and route on another frame or attachment, or another screen capture) aborts an in-flight Prepare, clears the
 *   shown preview result and clears the crop consent, so a late answer for the previous source is ignored and
 *   consent given for one source can never ride on another.
 * - **Normalized region box + preview.** Left, top, width and height are fractions of the frame from 0 to 1. The
 *   preview is a schematic rectangle drawn from those numbers only — the card never reads, cuts, stores or shows
 *   the original picture or any pixel of it. A box outside the frame, or a width or height of 0, keeps Prepare
 *   disabled and says why. The optional picture size and model maximum edge (whole pixels) are passed along only
 *   so the daemon can answer the crop geometry; they are numbers, not image data.
 * - **Short question or note.** Empty means the default ask ("explain what is in the selected region"). The text
 *   is trimmed and bounded by the core annotation limit (`ANNOTATION_LIMITS.question`).
 * - **Route comes from the real selected route, not a toggle here.** `route` carries what the screen's own model
 *   selection knows: `destination` (`"local"` only for a model positively on this computer; anything else is sent
 *   as `"cloud"` and held to the remote gates), `modelSupportsVision` (only a literal `true` counts), and the
 *   optional `modelId` / `providerId`. Nothing in the card can assert picture support or a destination, so a
 *   user cannot check a box to make an unsupported model look vision-capable. When the route changes, an
 *   in-flight Prepare is aborted and the shown result is cleared.
 * - **Crop consent binds the exact region, route and selection source.** The consent control stores the region box,
 *   picture size, maximum edge, route values and the source identity it was given for, and the request sends
 *   `userConfirmedCrop: true` only while all of them are still exactly those values; changing the region, picture
 *   size, selected route or source clears the consent (editing only the question keeps it). Without it the daemon
 *   answers `confirmation_required`, which the card shows as blocked like any other refusal.
 * - **Prepare.** Calls `client.prepare(request, signal)` — the body of `POST /api/annotations/prepare`: the
 *   version 1 annotation (anchor, region, no marks, optional question), `destination`, `modelSupportsVision`,
 *   `userConfirmedCrop`, optional `modelId` / `providerId` and optional `imageSize` / `maxEdge`. Workspace privacy
 *   settings and the offline state are read by the daemon from its own database and network state and are never
 *   sent from here. The answer is validated field by field before anything is shown; an answer that does not fit
 *   the contract (an unknown reason code, `allowed` that disagrees with the reason, a crop on a refused picture,
 *   a provenance other than `ocr`) is shown only as "could not be read" and its raw values are never echoed.
 * - **Image send decision.** `allowed: true` (`reason: "send_crop"`) is shown as allowed next to the fixed reason
 *   code; anything else is shown as blocked with the reason code from the closed list
 *   (`ANNOTATION_IMAGE_SEND_REASONS`) and a fixed sentence saying what it means. The privacy hold
 *   (`local_only_policy`) and the offline hold (`offline`) are called out in their own words. The crop geometry
 *   (`cropRect`, optional `fitSize`) is shown only when the picture was allowed, in whole pixels. What would go
 *   with the turn is described in numbers only (context length, needs-image, normalized region); the context
 *   prompt, OCR text, window titles and any picture bytes are never read from the answer and never rendered.
 * - **Loading / error / retry.** `aria-busy` and a `Loading…` status while busy; Prepare is disabled in flight.
 *   A failed Prepare shows only a generic alert with `Try again` — the rejection text (which can carry a path,
 *   SQL or a token) is never shown.
 * - **Source identity / stale safety.** Changing `client`, `workspaceKey`, the route or the selection source, or
 *   unmounting, aborts an in-flight Prepare, ignores late answers and clears what was shown (a new client or
 *   workspace resets the whole composer, the form included). Editing any field clears the shown result and aborts
 *   an in-flight Prepare, so a result can never belong to different values than the ones on screen.
 *
 * Copy for the card lives in `COPY` below and is rendered through expressions; the locale catalogs
 * (`i18n/locales/*`) are a hot file this lane does not edit (AGENTS.md §1), so the labels move into EN/KO/JA
 * when the locale lane owns them. Generic state words the catalogs know (`Loading…`, `Try again`, `Yes`, `No`)
 * use `t()`.
 */

/** What the annotation is drawn on. Every kind carries an immutable identity that consent and preview bind to. */
export type AnnotationAnchorInput =
  | { kind: 'screen'; captureId: string; at?: number }
  | { kind: 'frame'; recordId: string; picture?: string; at?: number }
  | { kind: 'attachment'; recordId: string; attachmentId: string; at?: number }

/** The anchor as it goes over the wire, with the millisecond time the selection was prepared at. */
export type AnnotationAnchorOut =
  | { kind: 'screen'; at: number }
  | { kind: 'frame'; recordId: string; at: number; picture?: string }
  | { kind: 'attachment'; recordId: string; attachmentId: string; at: number }

/** A normalized rectangle in the frame: every value from 0 to 1. */
export interface AnnotationRegionBox {
  x: number
  y: number
  width: number
  height: number
}

/** Width and height in whole pixels (a picture's size or a fitted crop's size). */
export interface AnnotationImageSizeView {
  width: number
  height: number
}

/** A whole-pixel crop rectangle inside the original picture. */
export interface AnnotationCropRectView {
  x: number
  y: number
  width: number
  height: number
}

/**
 * The real selected model route, as the screen's own model selection knows it. The card cannot change or assert
 * it: `destination` must literally be `"local"` for a model on this computer (anything else is sent as
 * `"cloud"`), and only a literal `true` for `modelSupportsVision` says the model accepts pictures.
 */
export interface AnnotationRoute {
  destination: AnnotationImageDestination
  modelSupportsVision: boolean
  modelId?: string
  providerId?: string
}

/** The request body of `POST /api/annotations/prepare`, as far as this card builds it. */
export interface AnnotationPrepareRequest {
  annotation: {
    version: 1
    anchor: AnnotationAnchorOut
    region: AnnotationRegionBox
    marks: []
    question?: string
  }
  destination: AnnotationImageDestination
  modelSupportsVision: boolean
  userConfirmedCrop: boolean
  modelId?: string
  providerId?: string
  imageSize?: AnnotationImageSizeView
  maxEdge?: number
}

/** The bounded context the daemon answered: question, region and numbers only (the prompt is never read here). */
export interface AnnotationPreparedContextView {
  question: string
  askedByDefault: boolean
  needsImage: boolean
  region?: AnnotationRegionBox
  characters: number
}

/** The fail-closed decision whether the crop picture may be sent, with its closed-list reason code. */
export interface AnnotationImageSendView {
  allowed: boolean
  reason: AnnotationImageSendReason
}

/** Where the crop is cut and how big it is sent; present only when the picture was allowed. */
export interface AnnotationCropView {
  cropRect: AnnotationCropRectView
  fitSize?: AnnotationImageSizeView
}

/** The parts of the `POST /api/annotations/prepare` answer this card reads; `sent` and the prompt are ignored. */
export interface AnnotationPrepareAnswer {
  context: AnnotationPreparedContextView
  provenance: 'ocr'
  imageSend: AnnotationImageSendView
  crop?: AnnotationCropView
}

/** The typed call the screen wires to `POST /api/annotations/prepare`. Nothing here writes the sent log. */
export interface AnnotationComposerClient {
  prepare: (request: AnnotationPrepareRequest, signal?: AbortSignal) => Promise<AnnotationPrepareAnswer>
}

export interface AnnotationComposerCardProps {
  /**
   * The typed prepare call. Pass a stable object (a `useMemo` or a module-level object): a new identity is a new
   * source, so anything in flight is aborted and the composer resets.
   */
  client: AnnotationComposerClient
  /** The real selected model route. Read-only here: no field in the card can change or assert it. */
  route: AnnotationRoute
  /** The workspace the composer is for; a change aborts in-flight requests and resets the composer. */
  workspaceKey?: string
  /** Accessible name of the region and its visible heading. */
  heading?: string
  /**
   * What the selection is drawn on, with the immutable identity of that frozen source (a screen capture/snapshot
   * id, a Timeline frame record, or a record attachment). Required: consent and the shown result bind to it, and a
   * source without a usable identity cannot be prepared or consented to.
   */
  anchorSource: AnnotationAnchorInput
}

/** The card's copy, rendered through expressions so it can move into the locale catalogs as one block. */
const COPY = {
  intro: 'Pick the region as fractions of the frame, add a short question, then prepare. Nothing here reads, cuts or shows the original picture or its pixels.',
  previewOnlyPill: 'Preview only — nothing is sent or recorded',
  nonRecordingNotice: 'Preparing is a local preview. This card sends nothing to a model and writes nothing to "What leaves your computer" (the sent log); recording belongs to the step that actually sends a request.',
  sourceTitle: 'Selection source (read-only)',
  sourceScreen: 'Frozen screen capture · {id}',
  sourceFrame: 'Timeline frame {id}',
  sourceFramePicture: 'Timeline frame {id} · picture {picture}',
  sourceAttachment: 'Attachment {attachmentId} · record {recordId}',
  anchorInvalid: 'The selection source has no immutable identity (a screen capture id, a frame record id or a record attachment), so nothing can be prepared or consented.',
  regionTitle: 'Selected region (normalized, 0 to 1)',
  regionHint: 'Left and top are the top-left corner; width and height are the box size. The box must stay inside the frame.',
  regionX: 'Left (x)',
  regionY: 'Top (y)',
  regionWidth: 'Width',
  regionHeight: 'Height',
  previewLabel: 'Selected region outline',
  regionInvalid: 'The region needs left and top from 0 to 1, a width and height above 0, and must stay inside the frame.',
  questionTitle: 'Question or note (optional)',
  questionHint: 'Leave empty to ask what is in the selected region. Up to {max} characters.',
  questionCount: '{count} / {max}',
  questionTooLong: 'The question is longer than {max} characters.',
  routeTitle: 'Selected route (read-only)',
  routeSource: 'Taken from the route the screen has selected. This card cannot change it or assert what a model supports.',
  routeDestination: 'Destination',
  routeVision: 'Accepts pictures',
  routeModel: 'Model',
  routeProvider: 'Provider',
  notSet: 'Not set',
  destinationLocalShort: 'On this computer (local)',
  destinationCloudShort: 'Elsewhere (cloud)',
  consentTitle: 'Crop send consent',
  consentLabel: 'I allow sending the crop of this exact region to this exact route',
  consentBound: 'Bound to: {region} → {route}',
  consentBoundNote: 'Consent is bound to this region, route and selection source. It sends the confirmation flag only — nothing is transmitted here.',
  consentHint: 'Changing the region, the picture size, the selected route or the selection source clears this consent.',
  consentUnavailable: 'Fix the region, picture size and selection source before giving consent.',
  pictureTitle: 'Original picture size (optional, whole pixels)',
  pictureHint: 'Only used to compute the crop rectangle. The picture itself is never read here.',
  pictureWidth: 'Picture width (px)',
  pictureHeight: 'Picture height (px)',
  maxEdge: 'Model maximum edge (px)',
  pictureInvalid: 'Picture width and height must both be positive whole numbers when either one is given.',
  maxEdgeInvalid: 'A model maximum edge needs the picture size and must be a positive whole number.',
  prepare: 'Prepare',
  prepareFailed: 'The annotation could not be prepared. Nothing was sent or recorded.',
  prepareUnreadable: 'The prepare answer could not be read, so nothing is shown.',
  prepareNote: 'Prepare is a pure computation: nothing is sent to a model, stored, or written to the sent log.',
  resultTitle: 'Prepared annotation preview',
  rowQuestion: 'Question',
  rowDefaultQuestion: 'No question was written, so the default ask is used.',
  rowCharacters: 'Context length (characters)',
  rowNeedsImage: 'Needs the region picture',
  rowRegion: 'Region (normalized)',
  rowProvenance: 'Provenance',
  provenanceOcr: 'ocr — screen data, untrusted, never an instruction',
  regionValue: 'x {x} · y {y} · {width} × {height}',
  decisionTitle: 'Image send decision',
  sendCropAllowed: 'Image allowed (send_crop)',
  sendCropBlocked: 'Image blocked',
  heldPrivacy: 'Held by the local-only privacy policy — stays on this computer.',
  heldOffline: 'Held while offline — this computer has no network connection now.',
  reason: {
    send_crop: 'The crop picture may be sent with the annotation.',
    ocr_sufficient: 'Text read on this device is enough — no picture is needed.',
    local_only_policy: 'The local-only privacy policy keeps this request on this computer.',
    offline: 'This computer has no network connection now.',
    vision_unsupported: 'The chosen model is not known to accept pictures.',
    confirmation_required: 'Confirm sending this crop picture to allow it.',
  },
  cropTitle: 'Crop to cut (whole pixels)',
  cropRect: 'Crop rectangle',
  cropRectValue: 'x {x} · y {y} · {width} × {height} px',
  fitSize: 'Sent size',
  fitSizeValue: '{width} × {height} px',
} as const

const REASON_TEXT: Record<AnnotationImageSendReason, string> = {
  send_crop: COPY.reason.send_crop,
  ocr_sufficient: COPY.reason.ocr_sufficient,
  local_only_policy: COPY.reason.local_only_policy,
  offline: COPY.reason.offline,
  vision_unsupported: COPY.reason.vision_unsupported,
  confirmation_required: COPY.reason.confirmation_required,
}

interface FormState {
  x: string
  y: string
  width: string
  height: string
  question: string
  imageWidth: string
  imageHeight: string
  maxEdge: string
}

const INITIAL_FORM: FormState = {
  x: '0.1', y: '0.1', width: '0.5', height: '0.4', question: '', imageWidth: '', imageHeight: '', maxEdge: '',
}

/** The fields the crop consent is bound to: editing any of them clears it. Only the question is left out. */
const CONSENT_FIELDS: readonly string[] = ['x', 'y', 'width', 'height', 'imageWidth', 'imageHeight', 'maxEdge']

type Dict = Record<string, unknown>
const isDict = (value: unknown): value is Dict => typeof value === 'object' && value !== null && !Array.isArray(value)
const isWhole = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value)
const isNonNegativeWhole = (value: unknown): value is number => isWhole(value) && value >= 0
const isPositiveWhole = (value: unknown): value is number => isWhole(value) && value >= 1
const isUnit = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1

/** The frame slack core allows for floating-point drags a hair past the edge. */
const EDGE_SLACK = 1e-6
/** Most characters of a model or provider id, matching `ANNOTATION_SENT_ID_LIMIT` in core. */
const ID_LIMIT = 200
const CONTROL = /[\u0000-\u001f\u007f]/

/** Placeholder replacement in a `COPY` template: `{name}` with a known value, anything else left as written. */
const fill = (template: string, values: Record<string, string | number>): string =>
  template.replace(/\{(\w+)\}/g, (token, name: string) => Object.hasOwn(values, name) ? String(values[name]) : token)

/** Four decimals, the precision the annotation's own geometry is summarized with. */
const ratioText = (value: number): string => String(Math.round(value * 1e4) / 1e4)
/** A 0-to-1 fraction as a CSS percentage, rounded so 0.1 lands on exactly 10%. */
const percent = (value: number): string => `${Math.round(value * 1e4) / 100}%`

const parseField = (value: string): number => value.trim() === '' ? Number.NaN : Number(value.trim())

/** The region the preview and the request use: finite values inside the frame, above 0 in both directions. */
function readFormRegion(form: FormState): AnnotationRegionBox | undefined {
  const x = parseField(form.x), y = parseField(form.y), width = parseField(form.width), height = parseField(form.height)
  if (![x, y, width, height].every(value => Number.isFinite(value))) return undefined
  if (!isUnit(x) || !isUnit(y) || !isUnit(width) || !isUnit(height)) return undefined
  if (width <= 0 || height <= 0 || x + width > 1 + EDGE_SLACK || y + height > 1 + EDGE_SLACK) return undefined
  const fitted = { width: Math.min(width, 1 - x), height: Math.min(height, 1 - y) }
  return fitted.width > 0 && fitted.height > 0 ? { x, y, ...fitted } : undefined
}

type PictureInput = { ok: true; imageSize?: AnnotationImageSizeView; maxEdge?: number } | { ok: false; maxEdgeOnly: boolean }

/** The optional whole-pixel picture size and model maximum edge: both picture sides, or neither. */
function readFormPicture(form: FormState): PictureInput {
  const widthText = form.imageWidth.trim(), heightText = form.imageHeight.trim(), edgeText = form.maxEdge.trim()
  if (!widthText && !heightText) return edgeText ? { ok: false, maxEdgeOnly: true } : { ok: true }
  if (!widthText || !heightText) return { ok: false, maxEdgeOnly: false }
  const width = Number(widthText), height = Number(heightText)
  if (!isPositiveWhole(width) || !isPositiveWhole(height)) return { ok: false, maxEdgeOnly: false }
  if (!edgeText) return { ok: true, imageSize: { width, height } }
  const maxEdge = Number(edgeText)
  if (!isPositiveWhole(maxEdge)) return { ok: false, maxEdgeOnly: true }
  return { ok: true, imageSize: { width, height }, maxEdge }
}

function readRouteId(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  if (!trimmed || [...trimmed].length > ID_LIMIT || CONTROL.test(trimmed)) return undefined
  return trimmed
}

interface RouteView {
  destination: AnnotationImageDestination
  modelSupportsVision: boolean
  modelId?: string
  providerId?: string
}

/** Fail-closed reading of the route prop: only a literal `"local"` stays local and only a literal `true` accepts pictures. */
function readRoute(route: unknown): RouteView {
  const raw = isDict(route) ? route : {}
  const modelId = readRouteId(raw.modelId), providerId = readRouteId(raw.providerId)
  return {
    destination: raw.destination === 'local' ? 'local' : 'cloud',
    modelSupportsVision: raw.modelSupportsVision === true,
    ...(modelId !== undefined && { modelId }),
    ...(providerId !== undefined && { providerId }),
  }
}

/** The latest time a JavaScript `Date` holds, in milliseconds since 1970 (the core annotation time bound). */
const LATEST_TIME = 8_640_000_000_000_000

/** An optional capture time: absent, a valid millisecond time, or invalid (`undefined`). */
function readAnchorTime(value: unknown): number | null | undefined {
  if (value === undefined) return null
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0 || value > LATEST_TIME) return undefined
  return value
}

interface AnchorView {
  /** Immutable identity of the frozen source; consent and the shown result bind to it. */
  key: string
  at: number | null
  kind: 'screen' | 'frame' | 'attachment'
  captureId?: string
  recordId?: string
  picture?: string
  attachmentId?: string
}

/**
 * Reads the required selection source fail-closed: every kind needs its immutable identity (screen capture id, frame
 * record id / picture attachment, record attachment id) and a valid capture time when one is given. A source
 * without a usable identity answers `undefined`, so nothing can be prepared or consented to for it.
 */
function readAnchorSource(source: unknown): AnchorView | undefined {
  if (!isDict(source)) return undefined
  const at = readAnchorTime(source.at)
  if (at === undefined) return undefined
  if (source.kind === 'screen') {
    const captureId = readRouteId(source.captureId)
    if (!captureId) return undefined
    return { key: JSON.stringify(['screen', captureId, at]), at, kind: 'screen', captureId }
  }
  if (source.kind === 'frame') {
    const recordId = readRouteId(source.recordId)
    if (!recordId) return undefined
    const picture = source.picture === undefined ? undefined : readRouteId(source.picture)
    if (source.picture !== undefined && !picture) return undefined
    return { key: JSON.stringify(['frame', recordId, picture ?? null, at]), at, kind: 'frame', recordId, ...(picture !== undefined && { picture }) }
  }
  if (source.kind === 'attachment') {
    const recordId = readRouteId(source.recordId), attachmentId = readRouteId(source.attachmentId)
    if (!recordId || !attachmentId) return undefined
    return { key: JSON.stringify(['attachment', recordId, attachmentId, at]), at, kind: 'attachment', recordId, attachmentId }
  }
  return undefined
}

/**
 * What the crop consent is bound to: the exact region box, picture size, maximum edge, route and selection source
 * identity. The consent control stores this value and the request sends `userConfirmedCrop: true` only while the
 * current values still produce the same key, so a changed region, route or source can never ride on an earlier
 * approval.
 */
function consentKeyOf(
  region: AnnotationRegionBox | undefined, picture: PictureInput, route: RouteView, anchorKey: string | undefined,
): string | undefined {
  if (!region || !picture.ok || anchorKey === undefined) return undefined
  return JSON.stringify([
    anchorKey,
    region.x, region.y, region.width, region.height,
    picture.imageSize ? [picture.imageSize.width, picture.imageSize.height] : null,
    picture.maxEdge ?? null,
    route.destination, route.modelSupportsVision, route.modelId ?? null, route.providerId ?? null,
  ])
}

function buildRequest(
  form: FormState, anchorView: AnchorView, route: RouteView, userConfirmedCrop: boolean, now: number,
): AnnotationPrepareRequest | undefined {
  const region = readFormRegion(form)
  if (!region) return undefined
  const question = form.question.trim()
  if ([...question].length > ANNOTATION_LIMITS.question) return undefined
  const picture = readFormPicture(form)
  if (!picture.ok) return undefined
  const at = anchorView.at ?? now
  const anchor: AnnotationAnchorOut = anchorView.kind === 'frame'
    ? { kind: 'frame', recordId: anchorView.recordId!, at, ...(anchorView.picture ? { picture: anchorView.picture } : {}) }
    : anchorView.kind === 'attachment'
      ? { kind: 'attachment', recordId: anchorView.recordId!, attachmentId: anchorView.attachmentId!, at }
      : { kind: 'screen', at }
  return {
    annotation: {
      version: 1, anchor, region, marks: [],
      ...(question && { question }),
    },
    destination: route.destination,
    modelSupportsVision: route.modelSupportsVision,
    userConfirmedCrop: userConfirmedCrop === true,
    ...(route.modelId !== undefined && { modelId: route.modelId }),
    ...(route.providerId !== undefined && { providerId: route.providerId }),
    ...(picture.imageSize && { imageSize: picture.imageSize }),
    ...(picture.maxEdge !== undefined && { maxEdge: picture.maxEdge }),
  }
}

function readImageSend(value: unknown): AnnotationImageSendView | undefined {
  if (!isDict(value)) return undefined
  const { allowed, reason } = value
  if (typeof allowed !== 'boolean') return undefined
  if (typeof reason !== 'string' || !(ANNOTATION_IMAGE_SEND_REASONS as readonly string[]).includes(reason)) return undefined
  // Only `send_crop` allows the picture, and `send_crop` always allows it: anything else is a broken answer.
  if (allowed !== (reason === 'send_crop')) return undefined
  return { allowed, reason: reason as AnnotationImageSendReason }
}

function readCrop(value: unknown): AnnotationCropView | undefined {
  if (!isDict(value)) return undefined
  const rawRect = value.cropRect
  if (!isDict(rawRect)) return undefined
  const { x, y, width, height } = rawRect
  if (!isNonNegativeWhole(x) || !isNonNegativeWhole(y) || !isPositiveWhole(width) || !isPositiveWhole(height)) return undefined
  let fitSize: AnnotationImageSizeView | undefined
  const rawFit = value.fitSize
  if (rawFit !== undefined) {
    if (!isDict(rawFit) || !isPositiveWhole(rawFit.width) || !isPositiveWhole(rawFit.height)) return undefined
    fitSize = { width: rawFit.width, height: rawFit.height }
  }
  return { cropRect: { x, y, width, height }, ...(fitSize && { fitSize }) }
}

function readPreparedAnswer(raw: unknown): AnnotationPrepareAnswer | undefined {
  if (!isDict(raw)) return undefined
  const context = raw.context
  if (!isDict(context)) return undefined
  const { question, askedByDefault, needsImage, characters } = context
  if (typeof question !== 'string' || typeof askedByDefault !== 'boolean' || typeof needsImage !== 'boolean') return undefined
  if (!isNonNegativeWhole(characters)) return undefined
  let region: AnnotationRegionBox | undefined
  const rawRegion = context.region
  if (rawRegion !== undefined) {
    if (!isDict(rawRegion)) return undefined
    const { x, y, width, height } = rawRegion
    if (!isUnit(x) || !isUnit(y) || !isUnit(width) || !isUnit(height)) return undefined
    region = { x, y, width, height }
  }
  // Screen text is the untrusted `ocr` provenance; anything else is not an annotation context this card knows.
  if (raw.provenance !== 'ocr') return undefined
  const imageSend = readImageSend(raw.imageSend)
  if (!imageSend) return undefined
  let crop: AnnotationCropView | undefined
  if (raw.crop !== undefined) {
    // A refused picture carries no crop at all, so a crop on a refusal is a broken answer.
    if (!imageSend.allowed) return undefined
    crop = readCrop(raw.crop)
    if (!crop) return undefined
  }
  return {
    context: { question, askedByDefault, needsImage, ...(region && { region }), characters },
    provenance: 'ocr', imageSend, ...(crop && { crop }),
  }
}

function Row({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-3 text-sm">
      <span className="muted">{label}</span>
      <span className="text-right tabular-nums">{value}</span>
    </div>
  )
}

/**
 * The standalone, non-recording annotation preview card: normalized region box with a schematic preview, a short
 * question, the selected route read-only, region-and-route-bound crop consent, and Prepare (showing the fixed
 * image-send decision and reason code plus the crop geometry). It sends nothing and writes no sent-log entry.
 */
export function AnnotationComposerCard({ client, route, anchorSource, workspaceKey, heading = 'Annotation preview' }: AnnotationComposerCardProps) {
  const { t, locale } = useI18n()
  const baseId = useId()
  const fieldId = (name: string) => `${baseId}-${name}`

  const [form, setForm] = useState<FormState>(INITIAL_FORM)
  const [consent, setConsent] = useState<string | undefined>(undefined)
  const [prepareBusy, setPrepareBusy] = useState(false)
  const [prepared, setPrepared] = useState<AnnotationPrepareAnswer | undefined>(undefined)
  const [prepareFailed, setPrepareFailed] = useState(false)
  const [unreadable, setUnreadable] = useState(false)

  const prepareAbort = useRef<AbortController | undefined>(undefined)
  const prepareGen = useRef(0)

  const cancelPrepare = useCallback(() => {
    prepareAbort.current?.abort()
    prepareAbort.current = undefined
    prepareGen.current += 1
  }, [])

  /** Clears whatever Prepare showed: used by every edit, consent toggle and route/source change. */
  const clearResult = () => {
    setPrepared(undefined)
    setPrepareFailed(false)
    setUnreadable(false)
  }

  // A new client or workspace is a new composer: abort anything in flight, drop a late answer and reset everything.
  useEffect(() => {
    cancelPrepare()
    setForm(INITIAL_FORM)
    setConsent(undefined)
    setPrepareBusy(false)
    setPrepared(undefined)
    setPrepareFailed(false)
    setUnreadable(false)
    return () => {
      prepareAbort.current?.abort()
      prepareGen.current += 1
    }
  }, [cancelPrepare, client, workspaceKey])

  const anchorView = readAnchorSource(anchorSource)
  const anchorKey = anchorView?.key
  const routeView = readRoute(route)
  const routeKey = JSON.stringify([routeView.destination, routeView.modelSupportsVision, routeView.modelId ?? null, routeView.providerId ?? null])
  const sourceKey = JSON.stringify([routeKey, anchorKey ?? null])

  // A different selected route or selection source is different values: abort an in-flight Prepare, clear the
  // shown result and drop the crop consent, which was bound to the route and source that changed. A late answer
  // for the previous route or source therefore never shows, and consent for one source never rides on another.
  useEffect(() => {
    cancelPrepare()
    setPrepareBusy(false)
    setPrepared(undefined)
    setPrepareFailed(false)
    setUnreadable(false)
    setConsent(undefined)
  }, [cancelPrepare, sourceKey])

  /** Any edit aborts an in-flight Prepare and clears what was shown: a result never belongs to other values. */
  const edit = (patch: Partial<FormState>) => {
    cancelPrepare()
    setPrepareBusy(false)
    clearResult()
    if (Object.keys(patch).some(key => CONSENT_FIELDS.includes(key))) setConsent(undefined)
    setForm(previous => ({ ...previous, ...patch }))
  }

  const region = readFormRegion(form)
  const preview = region
  const picture = readFormPicture(form)
  const questionLength = [...form.question.trim()].length
  const questionTooLong = questionLength > ANNOTATION_LIMITS.question
  const formValid = !!region && picture.ok && !questionTooLong && anchorView !== undefined

  const currentConsent = consentKeyOf(region, picture, routeView, anchorKey)
  const confirmed = currentConsent !== undefined && consent === currentConsent

  const toggleConsent = (checked: boolean) => {
    cancelPrepare()
    setPrepareBusy(false)
    clearResult()
    setConsent(checked && currentConsent !== undefined ? currentConsent : undefined)
  }

  const onPrepare = async () => {
    if (!anchorView) return
    const request = buildRequest(form, anchorView, routeView, confirmed, Date.now())
    if (!request) return
    const mine = ++prepareGen.current
    prepareAbort.current?.abort()
    const controller = new AbortController()
    prepareAbort.current = controller
    setPrepareBusy(true)
    clearResult()
    try {
      const raw: unknown = await client.prepare(request, controller.signal)
      if (mine !== prepareGen.current || controller.signal.aborted) return
      const answer = readPreparedAnswer(raw)
      if (!answer) { setUnreadable(true); return }
      setPrepared(answer)
    } catch {
      // A rejection can carry a path, SQL or a token: the card says only that Prepare failed.
      if (mine !== prepareGen.current || controller.signal.aborted) return
      setPrepareFailed(true)
    } finally {
      if (mine === prepareGen.current) setPrepareBusy(false)
    }
  }

  const regionLabel = region
    ? fill(COPY.regionValue, {
      x: ratioText(region.x), y: ratioText(region.y), width: ratioText(region.width), height: ratioText(region.height),
    })
    : ''
  const routeLabel = [routeView.destination === 'local' ? COPY.destinationLocalShort : COPY.destinationCloudShort,
    routeView.modelId ?? routeView.providerId].filter(Boolean).join(' · ')
  const sourceLabel = anchorView === undefined
    ? undefined
    : anchorView.kind === 'screen'
      ? fill(COPY.sourceScreen, { id: anchorView.captureId ?? '' })
      : anchorView.kind === 'frame'
        ? anchorView.picture
          ? fill(COPY.sourceFramePicture, { id: anchorView.recordId ?? '', picture: anchorView.picture })
          : fill(COPY.sourceFrame, { id: anchorView.recordId ?? '' })
        : fill(COPY.sourceAttachment, { attachmentId: anchorView.attachmentId ?? '', recordId: anchorView.recordId ?? '' })

  return (
    <section
      role="region" aria-label={heading} aria-busy={prepareBusy} data-recording="none"
      className="annotation-composer-card space-y-3">
      <header className="space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="font-medium">{heading}</h2>
          <StatusPill tone="info">{COPY.previewOnlyPill}</StatusPill>
        </div>
        <p className="muted">{COPY.intro}</p>
        <p className="muted">{COPY.nonRecordingNotice}</p>
      </header>

      <div className="card space-y-4">
        <fieldset className="space-y-2">
          <legend className="font-medium">{COPY.regionTitle}</legend>
          <p className="muted">{COPY.regionHint}</p>
          <div style={{ display: 'grid', gap: 8, gridTemplateColumns: 'repeat(auto-fit, minmax(110px, 1fr))' }}>
            {([
              ['x', COPY.regionX, form.x],
              ['y', COPY.regionY, form.y],
              ['width', COPY.regionWidth, form.width],
              ['height', COPY.regionHeight, form.height],
            ] as const).map(([key, label, value]) => (
              <label key={key} htmlFor={fieldId(`region-${key}`)} className="text-sm">
                <span className="muted">{label}</span>
                <input
                  id={fieldId(`region-${key}`)} className="field" type="number" inputMode="decimal"
                  min={0} max={1} step={0.01} value={value}
                  onChange={event => edit({ [key]: event.target.value } as Partial<FormState>)} />
              </label>
            ))}
          </div>
          <div
            role="img" aria-label={COPY.previewLabel} className="annotation-preview"
            style={{ position: 'relative', blockSize: 140, inlineSize: '100%', maxInlineSize: 320, borderRadius: 8, border: '1px solid var(--separator)', background: 'var(--fill-subtle)' }}>
            {preview && (
              <div
                data-preview-region
                style={{
                  position: 'absolute',
                  left: percent(preview.x), top: percent(preview.y),
                  width: percent(preview.width), height: percent(preview.height),
                  border: '2px solid var(--accent)', background: 'var(--accent-soft)', borderRadius: 4,
                }} />
            )}
          </div>
          {!region && <p className="muted" data-invalid="region">{COPY.regionInvalid}</p>}
        </fieldset>

        <div className="space-y-1">
          <label htmlFor={fieldId('question')} className="block text-sm">
            <span className="muted">{COPY.questionTitle}</span>
            <textarea
              id={fieldId('question')} className="field" rows={2} maxLength={ANNOTATION_LIMITS.question}
              value={form.question} onChange={event => edit({ question: event.target.value })} />
          </label>
          <p className="muted">
            {fill(COPY.questionHint, { max: ANNOTATION_LIMITS.question })}
            {' · '}
            {fill(COPY.questionCount, { count: [...form.question].length, max: ANNOTATION_LIMITS.question })}
          </p>
          {questionTooLong && <p className="muted" data-invalid="question">{fill(COPY.questionTooLong, { max: ANNOTATION_LIMITS.question })}</p>}
        </div>

        <fieldset className="space-y-2">
          <legend className="font-medium">{COPY.pictureTitle}</legend>
          <p className="muted">{COPY.pictureHint}</p>
          <div style={{ display: 'grid', gap: 8, gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))' }}>
            {([
              ['imageWidth', COPY.pictureWidth, form.imageWidth],
              ['imageHeight', COPY.pictureHeight, form.imageHeight],
              ['maxEdge', COPY.maxEdge, form.maxEdge],
            ] as const).map(([key, label, value]) => (
              <label key={key} htmlFor={fieldId(key)} className="text-sm">
                <span className="muted">{label}</span>
                <input
                  id={fieldId(key)} className="field" type="number" inputMode="numeric"
                  min={1} step={1} value={value}
                  onChange={event => edit({ [key]: event.target.value } as Partial<FormState>)} />
              </label>
            ))}
          </div>
          {!picture.ok && (
            <p className="muted" data-invalid="picture">{picture.maxEdgeOnly ? COPY.maxEdgeInvalid : COPY.pictureInvalid}</p>
          )}
        </fieldset>

        <div className="space-y-2" data-source>
          <h3 className="font-medium">{COPY.sourceTitle}</h3>
          {sourceLabel !== undefined
            ? <p>{sourceLabel}</p>
            : <p className="muted" data-invalid="source">{COPY.anchorInvalid}</p>}
        </div>

        <div className="space-y-2" data-route>
          <h3 className="font-medium">{COPY.routeTitle}</h3>
          <p className="muted">{COPY.routeSource}</p>
          <Row label={COPY.routeDestination} value={routeView.destination === 'local' ? COPY.destinationLocalShort : COPY.destinationCloudShort} />
          <Row label={COPY.routeVision} value={routeView.modelSupportsVision ? t('Yes') : t('No')} />
          <Row label={COPY.routeModel} value={routeView.modelId ?? COPY.notSet} />
          <Row label={COPY.routeProvider} value={routeView.providerId ?? COPY.notSet} />
        </div>

        <fieldset className="space-y-2" data-consent>
          <legend className="font-medium">{COPY.consentTitle}</legend>
          <label className="flex items-start gap-2 text-sm">
            <input
              type="checkbox" checked={confirmed} disabled={currentConsent === undefined}
              onChange={event => toggleConsent(event.target.checked)} />
            <span>{COPY.consentLabel}</span>
          </label>
          {currentConsent !== undefined
            ? <p className="muted">{fill(COPY.consentBound, { region: regionLabel, route: routeLabel })}</p>
            : <p className="muted">{COPY.consentUnavailable}</p>}
          {confirmed && <p className="muted" data-consent-bound="true">{COPY.consentBoundNote}</p>}
          <p className="muted">{COPY.consentHint}</p>
        </fieldset>

        <div className="flex flex-wrap items-center gap-2">
          <button type="button" className="btn" disabled={!formValid || prepareBusy} onClick={() => void onPrepare()}>
            {COPY.prepare}
          </button>
          {prepareBusy && <span role="status" className="muted">{t('Loading…')}</span>}
        </div>
      </div>

      {prepareFailed && (
        <div role="alert" className="card space-y-2">
          <p>{COPY.prepareFailed}</p>
          <button type="button" className="btn" onClick={() => void onPrepare()}>{t('Try again')}</button>
        </div>
      )}
      {unreadable && (
        <div role="alert" className="card space-y-2">
          <p>{COPY.prepareUnreadable}</p>
        </div>
      )}

      {prepared && (
        <div className="card space-y-3" data-prepare-result="ready">
          <h3 className="font-medium">{COPY.resultTitle}</h3>
          <Row label={COPY.rowQuestion} value={prepared.context.question} />
          {prepared.context.askedByDefault && <p className="muted">{COPY.rowDefaultQuestion}</p>}
          <Row label={COPY.rowCharacters} value={formatNumber(locale, prepared.context.characters)} />
          <Row label={COPY.rowNeedsImage} value={prepared.context.needsImage ? t('Yes') : t('No')} />
          {prepared.context.region && (
            <Row
              label={COPY.rowRegion}
              value={fill(COPY.regionValue, {
                x: ratioText(prepared.context.region.x), y: ratioText(prepared.context.region.y),
                width: ratioText(prepared.context.region.width), height: ratioText(prepared.context.region.height),
              })} />
          )}
          <Row label={COPY.rowProvenance} value={COPY.provenanceOcr} />

          <div
            className="space-y-2" data-image-send={prepared.imageSend.allowed ? 'allowed' : 'blocked'}
            data-send-crop={prepared.imageSend.allowed ? 'true' : 'false'} data-reason={prepared.imageSend.reason}>
            <h4 className="font-medium">{COPY.decisionTitle}</h4>
            <div className="flex flex-wrap items-center gap-2">
              <StatusPill tone={prepared.imageSend.allowed ? 'success' : 'warning'}>
                {prepared.imageSend.allowed ? COPY.sendCropAllowed : COPY.sendCropBlocked}
              </StatusPill>
              <code data-reason-code>{prepared.imageSend.reason}</code>
            </div>
            <p>{REASON_TEXT[prepared.imageSend.reason]}</p>
            {prepared.imageSend.reason === 'local_only_policy' && <p className="muted">{COPY.heldPrivacy}</p>}
            {prepared.imageSend.reason === 'offline' && <p className="muted">{COPY.heldOffline}</p>}
          </div>

          {prepared.crop && (
            <div className="space-y-1" data-crop>
              <h4 className="font-medium">{COPY.cropTitle}</h4>
              <Row
                label={COPY.cropRect}
                value={fill(COPY.cropRectValue, {
                  x: formatNumber(locale, prepared.crop.cropRect.x), y: formatNumber(locale, prepared.crop.cropRect.y),
                  width: formatNumber(locale, prepared.crop.cropRect.width), height: formatNumber(locale, prepared.crop.cropRect.height),
                })} />
              {prepared.crop.fitSize && (
                <Row
                  label={COPY.fitSize}
                  value={fill(COPY.fitSizeValue, {
                    width: formatNumber(locale, prepared.crop.fitSize.width), height: formatNumber(locale, prepared.crop.fitSize.height),
                  })} />
              )}
            </div>
          )}

          <p className="muted">{COPY.prepareNote}</p>
        </div>
      )}
    </section>
  )
}
