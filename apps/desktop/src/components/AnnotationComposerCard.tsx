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
 * The annotation composer card (issue 520, slice FO): the standalone UI for choosing a screen region, adding a
 * short question, preparing the annotation turn against `POST /api/annotations/prepare` and — only on an explicit
 * click — recording the numbers-only summary through `POST /api/annotations/sent`.
 *
 * Standalone and network-free: no `api.ts` method and no default client, so the shared API file that other lanes
 * edit stays untouched. The integration PR wires it in one line with a stable client object (a `useMemo` or a
 * module-level object — a new identity is a new source and resets the composer):
 *
 * ```tsx
 * <AnnotationComposerCard workspaceKey={workspaceKey} client={client} />
 * ```
 *
 * What it does:
 *
 * - **Normalized region box + preview.** Left, top, width and height are fractions of the frame from 0 to 1. The
 *   preview is a schematic rectangle drawn from those numbers only — the card never reads, cuts, stores or shows
 *   the original picture or any pixel of it. A box outside the frame, or a width or height of 0, keeps Prepare
 *   disabled and says why. The optional picture size and model maximum edge (whole pixels) are passed along only
 *   so the daemon can answer the crop geometry; they are numbers, not image data.
 * - **Short question or note.** Empty means the default ask ("explain what is in the selected region"). The text
 *   is trimmed and bounded by the core annotation limit (`ANNOTATION_LIMITS.question`).
 * - **Prepare.** Calls `client.prepare(request, signal)` — the same body as `POST /api/annotations/prepare`: the
 *   version 1 annotation (anchor, region, no marks, optional question), `destination`, `modelSupportsVision`,
 *   `userConfirmedCrop` and the optional `imageSize` / `maxEdge`. The privacy and offline settings are read by the
 *   daemon from its own database and network state and are never sent from here. The answer is validated field by
 *   field before anything is shown; an answer that does not fit the contract (an unknown reason code, `allowed`
 *   that disagrees with the reason or with `sent.includesImage`, a crop on a refused picture) is shown only as
 *   "could not be read" and its raw values are never echoed.
 * - **Image send decision.** `allowed: true` (`reason: "send_crop"`) is shown as allowed next to the fixed reason
 *   code; anything else is shown as blocked with the reason code from the closed list
 *   (`ANNOTATION_IMAGE_SEND_REASONS`) and a fixed sentence saying what it means. The privacy hold
 *   (`local_only_policy`) and the offline hold (`offline`) are called out in their own words. The crop geometry
 *   (`cropRect`, optional `fitSize`) is shown only when the picture was allowed, in whole pixels.
 * - **What leaves your computer.** The numbers-only summary (`textLength`, `includesImage`, `regionAreaRatio`,
 *   `destination`, optional model/provider id) is shown as numbers. The context prompt, OCR text, window titles,
 *   coordinates of the screen and any picture bytes are never read from the answer and never rendered; extra
 *   keys in an answer (or inside its `sent`) are dropped, and only the validated summary is handed to
 *   `client.recordSent`.
 * - **Send.** Enabled only after a successful Prepare, never called on its own. One explicit click calls
 *   `client.recordSent(sent, signal)`; success shows the recorded id and disables the button so the same turn is
 *   not recorded twice. The card says plainly that no assistant or model request is sent from here — Send only
 *   records the prepared turn in the sent log ("What leaves your computer"); connecting the assistant request is
 *   a separate step. A failed Prepare or record shows only a generic message with Try again; the rejection text
 *   (which can carry a path, SQL or a token) is never shown.
 * - **Source identity.** When `client` or `workspaceKey` changes (or the card unmounts), in-flight Prepare and
 *   Send requests are aborted, late answers are ignored, and the composer resets to its initial state. Editing
 *   any field after a Prepare aborts an in-flight Prepare and clears the shown result, so Send can never record
 *   a stale turn.
 *
 * Copy for the card lives in `COPY` below and is rendered through expressions; the locale catalogs
 * (`i18n/locales/*`) are a hot file this lane does not edit (AGENTS.md §1), so the labels move into EN/KO/JA
 * when the locale lane owns them. Generic state words the catalogs know (`Loading…`, `Try again`, `Yes`, `No`)
 * use `t()`.
 */

/** What the annotation is drawn on. The card fills in the time (`at`) when it builds the request. */
export type AnnotationAnchorInput =
  | { kind: 'screen' }
  | { kind: 'frame'; recordId: string; picture?: string }
  | { kind: 'attachment'; recordId: string; attachmentId: string }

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

/** The numbers-only summary for "What leaves your computer"; never text, coordinates or picture bytes. */
export interface AnnotationSentInput {
  textLength: number
  includesImage: boolean
  regionAreaRatio: number
  destination: AnnotationImageDestination
  modelId?: string
  providerId?: string
}

/** The answer of `POST /api/annotations/prepare`, as `AnnotationPrepareAnswer` in the daemon. */
export interface AnnotationPrepareAnswer {
  context: AnnotationPreparedContextView
  provenance: 'ocr'
  imageSend: AnnotationImageSendView
  crop?: AnnotationCropView
  sent: AnnotationSentInput
}

/** The answer of `POST /api/annotations/sent`. */
export interface AnnotationSentResult {
  ok: true
  id: string
}

/** The typed calls the screen wires to the daemon routes; no default client lives in this component. */
export interface AnnotationComposerClient {
  prepare: (request: AnnotationPrepareRequest, signal?: AbortSignal) => Promise<AnnotationPrepareAnswer>
  recordSent: (sent: AnnotationSentInput, signal?: AbortSignal) => Promise<AnnotationSentResult>
}

export interface AnnotationComposerCardProps {
  /**
   * The typed daemon calls. Pass a stable object (a `useMemo` or a module-level object): a new identity is a new
   * source, so anything in flight is aborted and the composer resets.
   */
  client: AnnotationComposerClient
  /** The workspace the composer is for; a change aborts in-flight requests and resets the composer. */
  workspaceKey?: string
  /** Accessible name of the region and its visible heading. */
  heading?: string
  /** What the selection is drawn on (screen, Timeline frame or attachment). Defaults to the current screen. */
  anchorSource?: AnnotationAnchorInput
}

/** The card's copy, rendered through expressions so it can move into the locale catalogs as one block. */
const COPY = {
  intro: 'Pick the region as fractions of the frame, add a short question, then prepare. Nothing here reads, cuts or shows the original picture or its pixels.',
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
  routeTitle: 'Where the answer would run',
  destinationLabel: 'Model destination',
  destinationLocal: 'On this computer (local model)',
  destinationCloud: 'Elsewhere (cloud or unknown — held to the privacy and offline gates)',
  visionLabel: 'The chosen model accepts pictures',
  confirmLabel: 'I confirm sending this crop picture if the policy allows it',
  pictureTitle: 'Original picture size (optional, whole pixels)',
  pictureHint: 'Only used to compute the crop rectangle. The picture itself is never read here.',
  pictureWidth: 'Picture width (px)',
  pictureHeight: 'Picture height (px)',
  maxEdge: 'Model maximum edge (px)',
  pictureInvalid: 'Picture width and height must both be positive whole numbers when either one is given.',
  maxEdgeInvalid: 'A model maximum edge needs the picture size and must be a positive whole number.',
  prepare: 'Prepare',
  prepareFailed: 'The annotation could not be prepared. Nothing was sent or recorded.',
  prepareUnreadable: 'The prepare answer could not be read, so nothing will be sent or recorded.',
  resultTitle: 'Prepared annotation',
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
  sentTitle: 'What leaves your computer (numbers only)',
  sentTextLength: 'Text length',
  sentIncludesImage: 'Includes the crop picture',
  sentAreaRatio: 'Region area of the frame',
  sentDestination: 'Destination',
  destinationLocalShort: 'On this computer (local)',
  destinationCloudShort: 'Elsewhere (cloud)',
  send: 'Send',
  notConnectedNotice: 'No assistant or model request is sent from this card yet. Send only records this prepared turn in "What leaves your computer" (the sent log); connecting the assistant request is a separate step.',
  recorded: 'Recorded in the sent log (entry {id}).',
  recordFailed: 'The sent log entry could not be recorded. Nothing else was sent.',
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
  destination: AnnotationImageDestination
  vision: boolean
  confirmed: boolean
  imageWidth: string
  imageHeight: string
  maxEdge: string
}

const INITIAL_FORM: FormState = {
  x: '0.1', y: '0.1', width: '0.5', height: '0.4', question: '', destination: 'cloud', vision: false, confirmed: false,
  imageWidth: '', imageHeight: '', maxEdge: '',
}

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

function buildRequest(form: FormState, anchorSource: AnnotationAnchorInput, at: number): AnnotationPrepareRequest | undefined {
  const region = readFormRegion(form)
  if (!region) return undefined
  const question = form.question.trim()
  if ([...question].length > ANNOTATION_LIMITS.question) return undefined
  const picture = readFormPicture(form)
  if (!picture.ok) return undefined
  const anchor: AnnotationAnchorOut = anchorSource.kind === 'frame'
    ? { kind: 'frame', recordId: anchorSource.recordId, at, ...(anchorSource.picture ? { picture: anchorSource.picture } : {}) }
    : anchorSource.kind === 'attachment'
      ? { kind: 'attachment', recordId: anchorSource.recordId, attachmentId: anchorSource.attachmentId, at }
      : { kind: 'screen', at }
  return {
    annotation: {
      version: 1, anchor, region, marks: [],
      ...(question && { question }),
    },
    destination: form.destination,
    modelSupportsVision: form.vision,
    userConfirmedCrop: form.confirmed,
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

function readOptionalId(value: unknown): string | undefined | null {
  if (value === undefined) return undefined
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (!trimmed || [...trimmed].length > ID_LIMIT || CONTROL.test(trimmed)) return null
  return trimmed
}

function readSent(value: unknown): AnnotationSentInput | undefined {
  if (!isDict(value)) return undefined
  const { textLength, includesImage, regionAreaRatio, destination } = value
  if (!isNonNegativeWhole(textLength)) return undefined
  if (typeof includesImage !== 'boolean') return undefined
  if (typeof regionAreaRatio !== 'number' || !Number.isFinite(regionAreaRatio) || regionAreaRatio < 0 || regionAreaRatio > 1) return undefined
  if (destination !== 'local' && destination !== 'cloud') return undefined
  const modelId = readOptionalId(value.modelId), providerId = readOptionalId(value.providerId)
  if (modelId === null || providerId === null) return undefined
  // Only the validated fields are kept: any other key in the answer (text, image bytes, coordinates) is dropped.
  return {
    textLength, includesImage, regionAreaRatio, destination,
    ...(modelId !== undefined && { modelId }), ...(providerId !== undefined && { providerId }),
  }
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
  const sent = readSent(raw.sent)
  if (!sent) return undefined
  // The picture is included in what leaves the computer exactly when the policy allowed it: no other pairing is valid.
  if (sent.includesImage !== imageSend.allowed) return undefined
  let crop: AnnotationCropView | undefined
  if (raw.crop !== undefined) {
    // A refused picture carries no crop at all, so a crop on a refusal is a broken answer.
    if (!imageSend.allowed) return undefined
    crop = readCrop(raw.crop)
    if (!crop) return undefined
  }
  return {
    context: { question, askedByDefault, needsImage, ...(region && { region }), characters },
    provenance: 'ocr', imageSend, ...(crop && { crop }), sent,
  }
}

function readSentResult(raw: unknown): { id: string } | undefined {
  if (!isDict(raw) || raw.ok !== true) return undefined
  const id = readOptionalId(raw.id)
  return id ? { id } : undefined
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
 * The standalone annotation composer card: normalized region box with a schematic preview, a short question, Prepare
 * (showing the fixed image-send decision and reason code, the crop geometry and the numbers-only summary) and an
 * explicit Send approval that records the summary in the sent log. See the module comment for the full contract.
 */
export function AnnotationComposerCard({ client, workspaceKey, heading = 'Annotation composer', anchorSource = { kind: 'screen' } }: AnnotationComposerCardProps) {
  const { t, locale } = useI18n()
  const baseId = useId()
  const fieldId = (name: string) => `${baseId}-${name}`

  const [form, setForm] = useState<FormState>(INITIAL_FORM)
  const [prepareBusy, setPrepareBusy] = useState(false)
  const [prepared, setPrepared] = useState<AnnotationPrepareAnswer | undefined>(undefined)
  const [prepareFailed, setPrepareFailed] = useState(false)
  const [unreadable, setUnreadable] = useState(false)
  const [sendBusy, setSendBusy] = useState(false)
  const [sendFailed, setSendFailed] = useState(false)
  const [recorded, setRecorded] = useState<string | undefined>(undefined)

  const prepareAbort = useRef<AbortController | undefined>(undefined)
  const sendAbort = useRef<AbortController | undefined>(undefined)
  const prepareGen = useRef(0)
  const sendGen = useRef(0)

  const cancelPrepare = useCallback(() => {
    prepareAbort.current?.abort()
    prepareAbort.current = undefined
    prepareGen.current += 1
  }, [])
  const cancelSend = useCallback(() => {
    sendAbort.current?.abort()
    sendAbort.current = undefined
    sendGen.current += 1
  }, [])

  // A new client or workspace is a new composer: abort anything in flight, drop a late answer and reset everything.
  useEffect(() => {
    cancelPrepare()
    cancelSend()
    setForm(INITIAL_FORM)
    setPrepareBusy(false)
    setPrepared(undefined)
    setPrepareFailed(false)
    setUnreadable(false)
    setSendBusy(false)
    setSendFailed(false)
    setRecorded(undefined)
    return () => {
      prepareAbort.current?.abort()
      prepareGen.current += 1
      sendAbort.current?.abort()
      sendGen.current += 1
    }
  }, [cancelPrepare, cancelSend, client, workspaceKey])

  /** Any edit aborts an in-flight Prepare and a pending Send and clears what was shown: Send must never be stale. */
  const edit = (patch: Partial<FormState>) => {
    cancelPrepare()
    cancelSend()
    setPrepareBusy(false)
    setPrepared(undefined)
    setPrepareFailed(false)
    setUnreadable(false)
    setSendBusy(false)
    setSendFailed(false)
    setRecorded(undefined)
    setForm(previous => ({ ...previous, ...patch }))
  }

  const region = readFormRegion(form)
  const preview = region
  const picture = readFormPicture(form)
  const questionLength = [...form.question.trim()].length
  const questionTooLong = questionLength > ANNOTATION_LIMITS.question
  const formValid = !!region && picture.ok && !questionTooLong

  const onPrepare = async () => {
    const request = buildRequest(form, anchorSource, Date.now())
    if (!request) return
    const mine = ++prepareGen.current
    prepareAbort.current?.abort()
    const controller = new AbortController()
    prepareAbort.current = controller
    cancelSend()
    setPrepareBusy(true)
    setPrepared(undefined)
    setPrepareFailed(false)
    setUnreadable(false)
    setSendBusy(false)
    setSendFailed(false)
    setRecorded(undefined)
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

  const onSend = async () => {
    if (!prepared || sendBusy || recorded) return
    const mine = ++sendGen.current
    sendAbort.current?.abort()
    const controller = new AbortController()
    sendAbort.current = controller
    setSendBusy(true)
    setSendFailed(false)
    try {
      const raw: unknown = await client.recordSent(prepared.sent, controller.signal)
      if (mine !== sendGen.current || controller.signal.aborted) return
      const result = readSentResult(raw)
      if (!result) { setSendFailed(true); return }
      setRecorded(result.id)
    } catch {
      if (mine !== sendGen.current || controller.signal.aborted) return
      setSendFailed(true)
    } finally {
      if (mine === sendGen.current) setSendBusy(false)
    }
  }

  return (
    <section role="region" aria-label={heading} aria-busy={prepareBusy || sendBusy} className="annotation-composer-card space-y-3">
      <header className="space-y-1">
        <h2 className="font-medium">{heading}</h2>
        <p className="muted">{COPY.intro}</p>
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
          <legend className="font-medium">{COPY.routeTitle}</legend>
          <label htmlFor={fieldId('destination')} className="block text-sm">
            <span className="muted">{COPY.destinationLabel}</span>
            <select
              id={fieldId('destination')} className="field" value={form.destination}
              onChange={event => edit({ destination: event.target.value === 'local' ? 'local' : 'cloud' })}>
              <option value="local">{COPY.destinationLocal}</option>
              <option value="cloud">{COPY.destinationCloud}</option>
            </select>
          </label>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={form.vision} onChange={event => edit({ vision: event.target.checked })} />
            <span>{COPY.visionLabel}</span>
          </label>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={form.confirmed} onChange={event => edit({ confirmed: event.target.checked })} />
            <span>{COPY.confirmLabel}</span>
          </label>
        </fieldset>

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

        <div className="flex flex-wrap items-center gap-2">
          <button type="button" className="btn" disabled={!formValid || prepareBusy || sendBusy} onClick={() => void onPrepare()}>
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

          <div className="space-y-1" data-sent-summary>
            <h4 className="font-medium">{COPY.sentTitle}</h4>
            <Row label={COPY.sentTextLength} value={formatNumber(locale, prepared.sent.textLength)} />
            <Row label={COPY.sentIncludesImage} value={prepared.sent.includesImage ? t('Yes') : t('No')} />
            <Row label={COPY.sentAreaRatio} value={ratioText(prepared.sent.regionAreaRatio)} />
            <Row
              label={COPY.sentDestination}
              value={prepared.sent.destination === 'local' ? COPY.destinationLocalShort : COPY.destinationCloudShort} />
          </div>

          <div className="space-y-2 border-t pt-3">
            <button type="button" className="btn" disabled={sendBusy || !!recorded} onClick={() => void onSend()}>
              {COPY.send}
            </button>
            <p className="muted">{COPY.notConnectedNotice}</p>
            {sendBusy && <span role="status" className="muted">{t('Loading…')}</span>}
            {recorded && <p role="status" data-recorded="true">{fill(COPY.recorded, { id: recorded })}</p>}
            {sendFailed && (
              <div role="alert" className="space-y-2">
                <p>{COPY.recordFailed}</p>
                <button type="button" className="btn" onClick={() => void onSend()}>{t('Try again')}</button>
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  )
}
