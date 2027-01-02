import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent } from 'react'
import { Undo2 } from 'lucide-react'
import type { AnnotationMark, AnnotationPoint, AnnotationRect } from '../../../../packages/core/src/capture/annotation'
import {
  FREEZE_MARKS, freezeEscape, freezeMark, freezeMarkFromBox, freezeRegion, isFrozenScreen, undoFreezeMark,
  type FreezeRefusal, type FrozenScreen, type FreezeStage,
} from '../../../../packages/core/src/capture/screenFreeze'
import type { PictureOutsideChoice } from '../../../../packages/core/src/types'
import { isImeEvent } from '../commandPalette'
import { pressed } from '../shortcuts'
import { useI18n, type MessageKey } from '../i18n'
import { SCREEN_SETTINGS } from '../devicePermissions'
import { freezeBoxOnScreen, placeFreezePanel } from '../freezePanelPlace'
import { nudge, pointInPicture, smoothPath, cutOut, wholePicture, type Mark } from '../timelineDraw'
import { useApi } from '../workspace'
import type { Identity } from './AssistantIdentity'
import { TimelineConversation, type TimelineDictation } from './TimelineConversation'
import type { DictateControl } from './VoiceInput'

/**
 * Freezing the screen for a moment and drawing on it (issue 954, Slice 3).
 *
 * The overlay takes one picture of the screen from solumd (`POST /api/capture/freeze`, which also works while
 * recording is off) and shows the whole picture under a free pen (owner decision 2027-01-02: the pen is the one
 * tool, with no circle, arrow or highlighter to choose). Undo (⌘Z) takes back the last mark, Clear removes the
 * whole drawing, and Escape is staged: a stroke being drawn, then the question, then the overlay itself, which
 * keeps nothing. Lifting the pen (pointerup) with a stroke on the screen opens the question at once: the field
 * takes the focus and the conversation panel sits beside the box around the mark, so the rest of the picture
 * stays in view. A box marked from the keyboard (arrow keys move it, Shift resizes it, Enter marks it) opens the
 * question the same way.
 * When the picture cannot be taken — another computer than the Mac app, macOS has not allowed screen recording, an
 * excluded app or private window is in front, a password field is active, Solum is incognito or the disk is full —
 * the answer is always one of the closed reasons and the overlay says what happened; it never fails silently.
 *
 * The box around the marks and the cut-out part of the frozen picture go to the same `home/moment` path as a mark
 * on a Timeline frame, which puts them in the shared draft: the question field and the answer are the shared
 * conversation (`TimelineConversation`, with `moment.id` being the id of the frozen screen held in memory by
 * solumd). Sending is still the user's own press; nothing goes to a model before that and the privacy rules of the
 * draft are the same as on Home or Timeline.
 */

export interface ScreenFreezeProps {
  workspaceKey: string
  identity?: Identity
  policyLocalOnly?: boolean
  modelDefault?: string
  pictureChoice?: PictureOutsideChoice
  /** The narrow voice fields of the overlay context (issue 954). Without them the frozen screen has no microphone. */
  voice?: ScreenFreezeVoice
  onExpandHome: () => void | Promise<void>
  /** Closes the overlay. Nothing of the frozen picture stays. */
  close: () => void
}
/** What the frozen screen knows of speaking into its question: the language, whether the sound may go to an engine that leaves this computer, private mode, the Mac helper and incognito. */
export interface ScreenFreezeVoice { language: import('../../../../packages/core/src/types').SolumSettings['general']['voiceLanguage']; captionSpoken: import('../../../../packages/core/src/types').SolumSettings['appearance']['captionSpoken']; elsewhere: boolean; privateMode: boolean; speaksHere: boolean; incognito: boolean }
interface Size { width: number; height: number }
interface Spot { left: number; top: number }
type FreezeView = { kind: 'freezing' } | { kind: 'frozen'; freeze: FrozenScreen } | { kind: 'refused'; reason: FreezeRefusal; permission?: 'missing' | 'unknown' }

const REFUSED: Record<FreezeRefusal, MessageKey> = {
  unsupported: 'Solum can freeze the screen only in the Mac app.',
  incognito: 'Solum is incognito, so nothing was frozen. Leave incognito and try again.',
  disk: 'The disk is almost full, so nothing was frozen. Make room and try again.',
  permission: 'Solum may not record the screen, so nothing was frozen. Allow it in the system settings, then try again.',
  secure: 'A password field is in front, so nothing was frozen. Close it or switch to another window, then try again.',
  excluded: 'An app or window that your privacy rules leave out is in front, so nothing was frozen. Switch to another window, then try again.',
  helper: 'The screen could not be frozen. Try again.',
  busy: 'The screen could not be frozen just now. Try again.',
}

/** One mark drawn over the frozen screen, in the picture's own pixels. */
function MarkShape({ mark, size }: { mark: AnnotationMark; size: Size }) {
  if (mark.kind === 'pen') {
    const d = smoothPath(mark.points, size)
    return <g><path className="screen-freeze-edge" d={d}/><path className="screen-freeze-line" d={d}/></g>
  }
  if (mark.kind === 'arrow') {
    const from = { x: mark.from.x * size.width, y: mark.from.y * size.height }, to = { x: mark.to.x * size.width, y: mark.to.y * size.height }
    const angle = Math.atan2(to.y - from.y, to.x - from.x), head = 16
    const wing = (side: number) => `${Math.round(to.x - head * Math.cos(angle + side))} ${Math.round(to.y - head * Math.sin(angle + side))}`
    return <g>
      <line className="screen-freeze-edge" x1={from.x} y1={from.y} x2={to.x} y2={to.y}/>
      <line className="screen-freeze-line" x1={from.x} y1={from.y} x2={to.x} y2={to.y}/>
      <line className="screen-freeze-edge" x1={to.x} y1={to.y} x2={wing(0.45)} y2={wing(0.45)}/>
      <line className="screen-freeze-edge" x1={to.x} y1={to.y} x2={wing(-0.45)} y2={wing(-0.45)}/>
      <line className="screen-freeze-line" x1={to.x} y1={to.y} x2={wing(0.45)} y2={wing(0.45)}/>
      <line className="screen-freeze-line" x1={to.x} y1={to.y} x2={wing(-0.45)} y2={wing(-0.45)}/>
    </g>
  }
  const { x, y, width, height } = mark.rect
  if (mark.kind === 'circle') {
    const cx = (x + width / 2) * size.width, cy = (y + height / 2) * size.height, rx = (width / 2) * size.width, ry = (height / 2) * size.height
    return <g><ellipse className="screen-freeze-edge" cx={cx} cy={cy} rx={rx} ry={ry}/><ellipse className="screen-freeze-line" cx={cx} cy={cy} rx={rx} ry={ry}/></g>
  }
  return <rect className="screen-freeze-highlight" x={x * size.width} y={y * size.height} width={width * size.width} height={height * size.height}/>
}

export function ScreenFreeze({ workspaceKey, identity, policyLocalOnly, modelDefault, pictureChoice, voice, onExpandHome, close }: ScreenFreezeProps) {
  const api = useApi(), { t } = useI18n(), hint = useId()
  /** Lets Escape end the microphone of the question before it ends the question. */
  const dictate = useRef<DictateControl | undefined>(undefined)
  // Speaking into the question uses the same voice path as Home, and only the fields that the overlay context gave it.
  // Letting go never sends: the words wait for the user's own press of Ask.
  const dictation: TimelineDictation | undefined = voice && {
    host: {
      workspaceKey, speaksHere: voice.speaksHere, incognito: voice.incognito ? { session: true } : undefined,
      settings: {
        general: { voiceLanguage: voice.language, voiceElsewhere: voice.elsewhere, voiceSendOnRelease: false },
        appearance: { captionSpoken: voice.captionSpoken }, privacy: { privateMode: voice.privateMode },
      },
    },
    control: dictate, allowVoiceElsewhere: false, refuseIncognito: true, alive: false,
  }
  const [view, setView] = useState<FreezeView>({ kind: 'freezing' })
  const [marks, setMarks] = useState<AnnotationMark[]>([])
  const [stage, setStage] = useState<FreezeStage>('draw')
  const [busy, setBusy] = useState(false)
  const [box, setBox] = useState<AnnotationRect>()
  const [size, setSize] = useState<Size>({ width: 1600, height: 1000 })
  /** Where the question sits beside the drawn box, in pixels from the overlay's own top-left corner. */
  const [spot, setSpot] = useState<Spot>()
  const image = useRef<HTMLImageElement>(null), surface = useRef<SVGSVGElement>(null), pointer = useRef<number>(undefined)
  const root = useRef<HTMLElement>(null), stageBox = useRef<HTMLDivElement>(null), questionPanel = useRef<HTMLDivElement>(null)
  /** The stroke being drawn, in the same place as its state, so the end of a stroke never reads an old one. */
  const stroke = useRef<AnnotationPoint[] | undefined>(undefined)
  const [drawn, setDrawn] = useState<AnnotationPoint[] | undefined>(undefined)
  /** The question field and the answer of the shared conversation; the mark goes in through it. */
  const takeMark = useRef<((mark?: Mark) => Promise<boolean>) | undefined>(undefined), beforeClose = useRef<(() => Promise<boolean>) | undefined>(undefined)
  const closing = useRef(false), requesting = useRef(0), frozenId = useRef<string | undefined>(undefined)
  const changeStroke = (next?: AnnotationPoint[]) => { stroke.current = next; setDrawn(next) }

  const capture = useCallback(async (ask: boolean) => {
    const mine = ++requesting.current
    setView({ kind: 'freezing' }); setMarks([]); setBox(undefined); setStage('draw'); setSpot(undefined); changeStroke(undefined)
    try {
      const { freeze } = await api.freezeScreen(ask)
      if (mine !== requesting.current) return
      if (isFrozenScreen(freeze)) {
        frozenId.current = freeze.id
        setView({ kind: 'frozen', freeze })
      } else {
        setView({ kind: 'refused', reason: freeze.state === 'refused' ? freeze.reason : 'helper', ...(freeze.state === 'refused' && freeze.permission && { permission: freeze.permission }) })
      }
    } catch {
      if (mine === requesting.current) setView({ kind: 'refused', reason: 'helper' })
    }
  }, [api])

  // One picture when the overlay opens; when it closes, whatever was frozen goes with it.
  useEffect(() => {
    void capture(false)
    return () => {
      requesting.current++
      const id = frozenId.current
      frozenId.current = undefined
      if (id) void api.releaseFreeze(id).catch(() => undefined)
    }
  }, [api, capture])

  useEffect(() => { if (view.kind === 'frozen') surface.current?.focus() }, [view.kind])

  const closeNow = async () => {
    if (closing.current) return
    closing.current = true
    try {
      const flushed = !beforeClose.current || await beforeClose.current()
      if (!flushed) return
      const id = frozenId.current
      frozenId.current = undefined
      if (id) void api.releaseFreeze(id).catch(() => undefined)
      close()
    } finally { closing.current = false }
  }

  const frozen = view.kind === 'frozen' ? view.freeze : undefined
  const region = freezeRegion(marks)
  const pointOf = (event: PointerEvent) => pointInPicture({ x: event.clientX, y: event.clientY }, surface.current!.getBoundingClientRect(), size)
  const drawnMark: AnnotationMark | undefined = drawn && drawn.length ? { kind: 'pen', points: drawn } : undefined

  /**
   * Hands the box around these marks and the cut-out part to the shared draft and moves on to the question.
   * Lifting the pen calls this with the stroke just finished, so the question field has the focus at once.
   */
  const ask = async (chosen: readonly AnnotationMark[] = marks) => {
    if (!frozen || busy || !chosen.length) return
    const area = freezeRegion(chosen)
    if (!area) return
    const picture = image.current ? cutOut(image.current, area) : undefined
    // The whole frozen screen goes beside the marked part, only together with it (issue 954).
    const whole = picture && image.current ? wholePicture(image.current) : undefined
    setBusy(true)
    try {
      const taken = await takeMark.current?.({ region: area, ...(picture && { picture }), ...(whole && { whole }) })
      if (taken) { setStage('ask'); setBox(undefined); changeStroke(undefined) }
    } finally { setBusy(false) }
  }

  /** Adds a mark and, when the drawing is still far from full, keeps it with the ones before. */
  const addMark = (mark: AnnotationMark, before = marks) => before.length >= FREEZE_MARKS ? before : [...before, mark]

  const down = (event: PointerEvent) => {
    if (event.button || busy || !frozen || pointer.current !== undefined) return
    pointer.current = event.pointerId
    surface.current!.setPointerCapture?.(event.pointerId)
    changeStroke([pointOf(event)]); setBox(undefined)
  }
  const move = (event: PointerEvent) => {
    if (pointer.current === undefined || pointer.current !== event.pointerId) return
    const point = pointOf(event), current = stroke.current
    if (!current?.length) return
    const last = current.at(-1)!
    if (Math.hypot(point.x - last.x, point.y - last.y) >= 0.002) changeStroke([...current, point])
  }
  const up = (event: PointerEvent) => {
    if (pointer.current === undefined || pointer.current !== event.pointerId) return
    pointer.current = undefined
    const points = stroke.current
    changeStroke(undefined)
    if (event.type === 'pointercancel' || !points) return
    const mark = freezeMark('pen', points)
    if (!mark) return
    const next = addMark(mark)
    setMarks(next)
    // Lifting the pen opens the question beside the box and puts the focus in the field (owner decision 2027-01-02).
    void ask(next)
  }
  const undo = () => {
    if (stroke.current) { changeStroke(undefined); setBox(undefined); return }
    setMarks(undoFreezeMark)
  }
  const clear = () => { changeStroke(undefined); setBox(undefined); setMarks([]) }
  const key = (event: ReactKeyboardEvent<SVGSVGElement>) => {
    if (isImeEvent(event) || event.target !== surface.current) return
    if (event.key === 'Enter' && box) {
      event.preventDefault(); event.stopPropagation()
      if (!event.repeat) {
        // A box marked from the keyboard keeps the whole box as the marked part, like a circle around it.
        const next = addMark(freezeMarkFromBox('circle', box))
        setMarks(next); setBox(undefined)
        void ask(next)
      }
      return
    }
    if (!event.key.startsWith('Arrow')) return
    event.preventDefault(); event.stopPropagation()
    setBox(now => nudge(now ?? { x: 0.35, y: 0.35, width: 0.3, height: 0.3 }, event.key, event.shiftKey))
  }

  // Where the question panel sits beside the box around the marks, in pixels of the overlay. It stays inside the
  // picture's stage (not over the tools) and follows the picture and the panel while either changes size.
  useLayoutEffect(() => {
    const rootNow = root.current, panelNow = questionPanel.current, areaNow = surface.current, stageNow = stageBox.current
    if (stage !== 'ask' || !region || !rootNow || !panelNow || !areaNow || !stageNow) { setSpot(undefined); return }
    const place = () => {
      const outer = rootNow.getBoundingClientRect(), area = areaNow.getBoundingClientRect(), found = stageNow.getBoundingClientRect(), measured = panelNow.getBoundingClientRect()
      if (!(outer.width > 0 && outer.height > 0 && found.height > 0 && measured.width > 0 && measured.height > 0)) { setSpot(undefined); return }
      const frame = { left: outer.left, top: outer.top, width: outer.width, height: found.height }
      const box = freezeBoxOnScreen(region, frame, area, size)
      const next = placeFreezePanel({ box, panel: { width: measured.width, height: measured.height }, frame: { width: frame.width, height: frame.height } })
      setSpot(now => now && now.left === next.left && now.top === next.top ? now : { left: next.left, top: next.top })
    }
    place()
    window.addEventListener('resize', place)
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(place)
    observer?.observe(panelNow); observer?.observe(areaNow); observer?.observe(stageNow)
    return () => { window.removeEventListener('resize', place); observer?.disconnect() }
  }, [stage, region?.x, region?.y, region?.width, region?.height, size.width, size.height])

  // Undo (⌘Z) and the staged Escape work wherever the overlay has the focus, also over the picture.
  const esc = useRef<() => void>(() => undefined)
  esc.current = () => {
    if (dictate.current?.on()) { dictate.current.cancel(); return }
    const step = freezeEscape({ drawing: !!stroke.current, stage })
    if (step === 'stroke') { changeStroke(undefined); setBox(undefined) }
    else if (step === 'question') { setStage('draw'); surface.current?.focus() }
    else void closeNow()
  }
  const undoNow = useRef(undo); undoNow.current = undo
  useEffect(() => {
    const listener = (event: KeyboardEvent) => {
      if (event.defaultPrevented || isImeEvent(event)) return
      const target = event.target instanceof Element ? event.target : undefined
      const typing = !!target?.closest('input,textarea,select,[contenteditable]')
      if (pressed(event, 'undoMark')) {
        if (typing) return
        event.preventDefault(); event.stopPropagation()
        if (!event.repeat) undoNow.current()
        return
      }
      // An open menu closes itself first.
      if (event.key !== 'Escape' || target?.closest('[role="menu"]')) return
      event.preventDefault(); event.stopPropagation()
      if (!event.repeat) esc.current()
    }
    window.addEventListener('keydown', listener, true)
    return () => window.removeEventListener('keydown', listener, true)
  }, [])

  const natural = size, ratio = size
  const style = { '--picture-width': natural.width + 'px', '--picture-aspect': natural.width + ' / ' + natural.height } as CSSProperties
  const percent = (value: number) => Math.round(value * 100)
  const outline = box ?? (!drawn ? region : undefined)

  if (view.kind === 'refused') {
    const permission = view.reason === 'permission'
    return <section className="screen-freeze" role="dialog" aria-modal="true" aria-label={t('Freeze screen')}>
      <div className="card screen-freeze-card">
        <p role="alert">{t(REFUSED[view.reason])}</p>
        {permission && <p className="muted">{t('Switch Solum on in System Settings, under Screen Recording. If it is on there already, as after an update, switch it off and on again. If macOS wants to open Solum again, let it.')}</p>}
        <div className="actions">
          {permission && <button type="button" className="btn" onClick={() => void capture(true)}>{t('Ask macOS')}</button>}
          {permission && <a className="btn" href={SCREEN_SETTINGS}>{t('Open System Settings')}</a>}
          <button type="button" className="btn" onClick={() => void capture(false)}>{t('Retry')}</button>
          <button type="button" className="btn primary" onClick={() => void closeNow()}>{t('Close')}</button>
        </div>
      </div>
    </section>
  }

  return <section ref={root} className="screen-freeze" role="dialog" aria-modal="true" aria-label={t('Freeze screen')} data-stage={stage}>
    {view.kind === 'freezing' && <p className="screen-freeze-card card" role="status" aria-busy="true">{t('Freezing the screen…')}</p>}
    {frozen && <>
      <div ref={stageBox} className="screen-freeze-stage">
        <div className="timeline-preview" data-sized="">
          <div className="timeline-picture" style={style}>
            <img ref={image} src={`data:image/jpeg;base64,${frozen.picture}`} alt="" draggable={false}
              onLoad={event => { const { naturalWidth: width, naturalHeight: naturalHeight } = event.currentTarget; if (width > 0 && naturalHeight > 0) setSize({ width, height: naturalHeight }) }}/>
            <svg ref={surface} className="timeline-draw screen-freeze-draw" viewBox={`0 0 ${ratio.width} ${ratio.height}`} tabIndex={0} role="application"
              aria-label={t('Frozen screen to draw on')} aria-describedby={hint}
              onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onKeyDown={key}>
              {marks.map((mark, index) => <MarkShape key={index} mark={mark} size={ratio}/>)}
              {drawnMark && <MarkShape mark={drawnMark} size={ratio}/>}
              {outline && <rect className="screen-freeze-box" x={outline.x * ratio.width} y={outline.y * ratio.height} width={outline.width * ratio.width} height={outline.height * ratio.height}/>}
            </svg>
          </div>
        </div>
      </div>
      <div className="screen-freeze-tools">
        <p id={hint} className="muted">{t('Draw around what you want to ask about. By keyboard: the arrow keys move a box, with Shift they change its size, and Enter marks it.')}</p>
        <p role="status" className="sr-only">{region && !drawn ? t('Marked: {left}% to {right}% from the left, {top}% to {bottom}% from the top.', {
          left: percent(region.x), right: percent(region.x + region.width), top: percent(region.y), bottom: percent(region.y + region.height) }) : ''}</p>
        <div className="actions">
          <button type="button" className="btn" disabled={!marks.length && !drawn} aria-label={t('Undo')} title={t('Undo') + ' (⌘Z)'} onClick={undo}><Undo2 aria-hidden="true"/>{t('Undo')}</button>
          <button type="button" className="btn" disabled={!marks.length && !drawn && !box} aria-label={t('Clear the drawing')} title={t('Clear the drawing')} onClick={clear}>{t('Clear the drawing')}</button>
          <button type="button" className="btn" title={t('Close') + ' (Esc)'} onClick={() => void closeNow()}>{t('Close')}</button>
          <button type="button" className="btn primary" disabled={!region || busy} onClick={() => void ask()}>{busy ? t('Loading…') : t('Ask about this part')}</button>
        </div>
      </div>
      <div ref={questionPanel} className="timeline-conversation-panel screen-freeze-ask" hidden={stage !== 'ask'}
        style={spot ? { left: spot.left, top: spot.top, transform: 'none' } : undefined}>
        <TimelineConversation workspaceKey={workspaceKey} identity={identity} policyLocalOnly={policyLocalOnly} modelDefault={modelDefault} pictureChoice={pictureChoice}
          nativeOverlay beforeClose={beforeClose} onExpandHome={onExpandHome} takeMark={takeMark} visible={stage === 'ask'} dictation={dictation}
          moment={{ id: frozen.id, name: [frozen.app, frozen.title].filter(Boolean).join(' · '), text: !!frozen.text.trim(), picture: true }}/>
      </div>
    </>}
  </section>
}
