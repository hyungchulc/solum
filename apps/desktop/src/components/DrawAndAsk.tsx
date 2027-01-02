import { memo, useEffect, useId, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent } from 'react'
import { Undo2, X } from 'lucide-react'
import type { AnnotationPoint, AnnotationRect } from '../../../../packages/core/src/capture/annotation'
import { parseDrawnAnswer } from '../../../../packages/core/src/capture/answerDrawing'
import type { FreezeRefusal, FreezeRefused, FrozenScreen } from '../../../../packages/core/src/capture/screenFreeze'
import type { Api } from '../api'
import { isImeEvent } from '../commandPalette'
import { SCREEN_SETTINGS } from '../devicePermissions'
import { besideMark } from '../drawAsk'
import { useI18n, type MessageKey } from '../i18n'
import { nativeTimelineWindow, overlayDisplay, overlayEdges } from '../nativeTimelineWindow'
import { fixedKey, pressed } from '../shortcuts'
import { cutOut, nudge, pointInPicture, regionOf, roundTheBox, smoothPath, wholePicture } from '../timelineDraw'
import { beginTimelineClose } from '../timelinePresentation'
import { useMarkQuestion } from '../useMarkQuestion'
import { useApi } from '../workspace'
import { PictureAnswerDrawing } from './AnswerDrawing'
import { DrawQuestion } from './DrawQuestion'
import type { DictateControl } from './VoiceInput'
import type { VoiceHost } from './voiceParts'

type Line = readonly AnnotationPoint[]
const START: AnnotationRect = { x: 0.35, y: 0.35, width: 0.3, height: 0.3 }
/** How far the pen may go, in pixels, and it is still a click. */
const CLICK = 4

/** An opening that takes longer says what it waits for. A window that stays empty for three seconds is closed by the app. */
const SLOW_MS = 1500

const REFUSED: Record<FreezeRefusal, MessageKey> = {
  unsupported: 'Draw and ask works only in the Mac app.',
  incognito: 'Solum is incognito, so it does not look at the screen. Leave incognito and try again.',
  disk: 'The disk is almost full, so no picture of the screen was taken. Make room and try again.',
  permission: 'Solum may not see the screen yet. Allow Screen Recording in the system settings, then try again.',
  secure: 'A password field is in front, so no picture of the screen was taken. Close it or switch to another window, then try again.',
  excluded: 'An app or window that your privacy rules leave out is in front, so no picture of the screen was taken. Switch to another window, then try again.',
  helper: 'The picture of the screen could not be taken. Try again.',
}

/** A long line has hundreds of points, and only the last one is drawn again with each move of the pen. */
const Lines = memo(function Lines({ lines, width, height }: { lines: readonly Line[]; width: number; height: number }) {
  return lines.map((line, index) => {
    const d = smoothPath(line, { width, height })
    return <g key={index}><path className="timeline-draw-edge" d={d}/><path className="timeline-draw-line" d={d}/></g>
  })
})

function useDisplay() {
  const [size, setSize] = useState(() => ({ width: window.innerWidth, height: window.innerHeight }))
  useEffect(() => {
    const change = () => setSize({ width: window.innerWidth, height: window.innerHeight })
    window.addEventListener('resize', change)
    return () => window.removeEventListener('resize', change)
  }, [])
  return size
}

interface Props {
  workspaceKey: string
  policyLocalOnly?: boolean
  modelDefault?: string
  voice: Awaited<ReturnType<Api['timelineContext']>>['voice'] & VoiceHost['settings']['appearance']
  /** The window can be seen. */
  shown: boolean
  /** There is something to see, so that the window can be. */
  onShown: () => void
  toHome: () => void | Promise<void>
  close: () => void
}
/**
 * The screen as it was at the press of the key, in its own place and size, and a pen over it (issue 954). Lifting the pen opens the question
 * beside what was drawn. Nothing of the picture is kept, unless it was asked about.
 */
export function DrawAndAsk({ workspaceKey, policyLocalOnly, modelDefault, voice, shown, onShown, toHome, close }: Props) {
  const api = useApi(), { t } = useI18n(), hint = useId(), display = useDisplay(), [edges] = useState(overlayEdges)
  const [screen, setScreen] = useState<FrozenScreen>(), [size, setSize] = useState<{ width: number; height: number }>(), [refused, setRefused] = useState<FreezeRefused>(), [slow, setSlow] = useState(false)
  const [lines, setLines] = useState<readonly Line[]>([]), [line, setLine] = useState<Line>(), [box, setBox] = useState<AnnotationRect>()
  const question = useMarkQuestion(workspaceKey, { shown, policyLocalOnly, modelDefault })
  const image = useRef<HTMLImageElement>(null), surface = useRef<SVGSVGElement>(null), field = useRef<HTMLTextAreaElement>(null), microphone = useRef<DictateControl>(undefined)
  const card = useRef<HTMLFormElement>(null), pill = useRef<HTMLDivElement>(null), [over] = useState([card, pill])
  const taking = useRef(0), pen = useRef<{ id: number; x: number; y: number; line: Line }>(undefined), files = useRef<{ lines: readonly Line[]; ids: string[] }>(undefined), leaving = useRef(false)

  const take = async (ask: boolean) => {
    const mine = ++taking.current, late = setTimeout(() => { if (mine === taking.current) { setSlow(true); onShown() } }, SLOW_MS)
    setRefused(undefined)
    const answer = await api.freezeScreen(ask, overlayDisplay()).then(({ freeze }) => freeze, (): FreezeRefused => ({ state: 'refused', reason: 'helper' }))
    clearTimeout(late)
    if (mine === taking.current) { setSlow(false); if (answer.state === 'frozen') setScreen(answer); else setRefused(answer) }
    else if (answer.state === 'frozen') void api.releaseFreeze(answer.id).catch(() => {})
  }
  useEffect(() => { void take(false); return () => { taking.current++ } }, [])
  useEffect(() => {
    const picture = image.current
    if (!screen || !picture) return
    let here = true
    // Only then it is drawn with the very first frame of the window.
    const ready = () => {
      if (!here) return
      const { naturalWidth: width, naturalHeight: height } = picture
      if (width && height) { setSize({ width, height }); onShown() } else { setScreen(undefined); setRefused({ state: 'refused', reason: 'helper' }) }
    }
    void Promise.resolve(picture.decode?.()).then(ready, ready)
    return () => { here = false }
  }, [screen])
  useEffect(() => { if (refused) onShown() }, [refused])
  const drawable = !!size && shown
  useEffect(() => { if (drawable) surface.current?.focus({ preventScroll: true }) }, [drawable])

  // Another line goes with the question until it was asked. After that it is about something else.
  const asked = question.busy || !!question.done
  const mark = (line: Line) => {
    if (asked) question.drop()
    setLines(asked ? [line] : [...lines, line]); setBox(undefined)
    field.current?.focus({ preventScroll: true })
  }
  const pointOf = (event: PointerEvent) => pointInPicture({ x: event.clientX, y: event.clientY }, surface.current!.getBoundingClientRect(), size!)
  const down = (event: PointerEvent) => {
    if (event.button || event.ctrlKey || pen.current) return
    surface.current!.setPointerCapture?.(event.pointerId)
    pen.current = { id: event.pointerId, x: event.clientX, y: event.clientY, line: [pointOf(event)] }
    setBox(undefined)
  }
  const move = (event: PointerEvent) => {
    const now = pen.current
    if (now?.id !== event.pointerId || now.line.length === 1 && Math.hypot(event.clientX - now.x, event.clientY - now.y) < CLICK) return
    const point = pointOf(event), last = now.line.at(-1)!
    if (Math.hypot(point.x - last.x, point.y - last.y) < 0.002) return
    now.line = [...now.line, point]
    setLine(now.line)
  }
  const lift = () => { pen.current = undefined; setLine(undefined) }
  const up = (event: PointerEvent) => {
    const now = pen.current
    if (now?.id !== event.pointerId) return
    lift()
    if (event.type === 'pointerup' && now.line.length > 1) mark(now.line)
    // A click marks nothing, and takes the focus from nobody.
    else field.current?.focus({ preventScroll: true })
  }
  const arrows = (event: ReactKeyboardEvent) => {
    if (isImeEvent(event)) return
    const resize = pressed(event, 'sizeBox')
    if (resize || pressed(event, 'moveBox')) { event.preventDefault(); setBox(now => now ? nudge(now, event.key, resize) : START) }
    else if (box && pressed(event, 'useMarked')) { event.preventDefault(); if (!event.repeat) mark(roundTheBox(box)) }
  }
  const backToPen = () => surface.current?.focus({ preventScroll: true })
  const undo = () => {
    if (box) { setBox(undefined); return }
    if (asked || !lines.length) return
    setLines(lines.slice(0, -1))
    if (lines.length === 1) backToPen()
  }

  const attach = async () => {
    if (files.current?.lines !== lines) {
      const region = regionOf(lines)!, picture = cutOut(image.current!, region), whole = picture && wholePicture(image.current!, lines)
      const made = await api.homeMoment(screen!.id, { region, ...(picture && { picture }), ...(whole && { whole }) })
      files.current = { lines, ids: [made.attachment, made.picture, made.whole].flatMap(file => file ? [file.id] : []) }
    }
    return files.current.ids
  }
  /** Lets go of everything before the window goes, which ends all that it still asks for. */
  const leave = async () => {
    leaving.current = true
    const saved = await question.leave()
    if (screen) await api.releaseFreeze(screen.id).catch(() => {})
    return saved
  }
  const shut = async () => { if (!leaving.current) { await leave(); close() } }
  const goHome = async () => { if (!leaving.current) { await leave(); await Promise.resolve(toHome()).catch(close) } }
  /** One step back: what the pen is doing, then the question with its mark, then everything. The microphone comes before them and listens itself. */
  /** Step by step, until something was asked. After that whoever presses Escape has read the answer and is done. */
  const back = () => {
    if (pen.current) lift()
    else if (box) setBox(undefined)
    else if (lines.length && !asked) { question.drop(); question.setText(''); setLines([]); backToPen() }
    else void shut()
  }
  const now = useRef({ back, undo, goHome, leave, text: '' }); now.current = { back, undo, goHome, leave, text: question.text }
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.defaultPrevented || isImeEvent(event)) return
      const { back, undo, goHome, text } = now.current
      // What is written has an undo of its own.
      const run = event.key === 'Escape' ? back : pressed(event, 'undoMark') && !text ? undo : pressed(event, 'timelineHome') ? goHome : undefined
      if (!run) return
      event.preventDefault()
      if (!event.repeat) void run()
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [])
  useEffect(() => {
    let here = true
    const listening = import('@tauri-apps/api/event').then(({ listen }) => listen<number>('solum:timeline-before-close', ({ payload: ticket }) => {
      if (here && Number.isSafeInteger(ticket) && ticket > 0 && beginTimelineClose(ticket)) void now.current.leave().then(saved => nativeTimelineWindow.finishClose(ticket, saved)).catch(() => {})
    })).catch(() => undefined)
    return () => { here = false; void listening.then(stop => stop?.()) }
  }, [])

  const drawing = !!line, drawn = useMemo(() => parseDrawnAnswer(question.answer), [question.answer]), marked = useMemo(() => regionOf(lines), [lines]), region = box ?? marked
  const percent = (value: number) => Math.round(value * 100), about = !(asked && drawing)
  const host: VoiceHost = {
    workspaceKey, speaksHere: voice.speaksHere, incognito: voice.incognito ? { session: true } : undefined,
    settings: { general: { voiceLanguage: voice.language, voiceElsewhere: voice.elsewhere, voiceSendOnRelease: voice.sendOnRelease }, appearance: { captionSpoken: voice.captionSpoken }, privacy: { privateMode: voice.privateMode } },
  }
  const shutButton = <button type="button" className="icon" aria-label={t('Close')} title={t('Close') + ' (' + fixedKey('close') + ')'} onClick={() => void shut()}><X aria-hidden="true"/></button>

  return <section className="draw-ask" role="dialog" aria-modal="true" aria-label={t('Draw and ask')} data-shown={shown || undefined} data-drawing={drawing || undefined}
    style={Object.fromEntries(Object.entries(edges).map(([side, width]) => ['--edge-' + side, width + 'px'])) as CSSProperties}>
    {screen && <div className="draw-ask-picture" style={size && { aspectRatio: `${size.width} / ${size.height}` }}>
      <img ref={image} src={'data:image/jpeg;base64,' + screen.picture} alt="" draggable={false}/>
      {size && <svg ref={surface} className="timeline-draw" viewBox={`0 0 ${size.width} ${size.height}`} tabIndex={0} role="application" aria-label={t('Picture of the screen to draw on')} aria-describedby={hint}
        onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onKeyDown={arrows}>
        {about && <Lines lines={lines} {...size}/>}
        {line && <Lines lines={[line]} {...size}/>}
        {box && <rect x={box.x * size.width} y={box.y * size.height} width={box.width * size.width} height={box.height * size.height}/>}
      </svg>}
      {about && drawn.drawing?.place === 'picture' && <PictureAnswerDrawing drawing={drawn.drawing} live over={over}/>}
    </div>}
    {size && <>
      <div className="draw-ask-line" aria-hidden="true"/>
      <p id={hint} className="sr-only">{t('Draw around what you want to ask about. By keyboard: the arrow keys move a box, with Shift they change its size, and Enter uses it.')}</p>
      <p role="status" className="sr-only">{region && !drawing ? t('Marked: {left}% to {right}% from the left, {top}% to {bottom}% from the top.', {
        left: percent(region.x), right: percent(region.x + region.width), top: percent(region.y), bottom: percent(region.y + region.height) }) : ''}</p>
      {drawable && marked && <DrawQuestion question={question} drawn={drawn} place={besideMark(marked, size, display, edges)} away={drawing} card={card} field={field} microphone={microphone} voice={host}
        ask={text => void question.ask(text, attach)} toHome={() => void goHome()}/>}
      <div ref={pill} className="draw-ask-pill">
        <p aria-hidden="true">{t('Draw around what you want to ask about')}</p>
        <button type="button" className="icon" disabled={!box && (asked || !lines.length)} aria-label={t('Undo')} title={t('Undo') + ' (' + fixedKey('undoMark') + ')'} onClick={undo}><Undo2 aria-hidden="true"/></button>
        {shutButton}
      </div>
    </>}
    {slow && <div className="draw-ask-pill"><p role="status">{t('Taking a picture of the screen…')}</p>{shutButton}</div>}
    {refused && <div className="draw-ask-pill draw-ask-refused">
      <p role="alert">{t(REFUSED[refused.reason])}</p>
      {refused.reason === 'permission' && <p className="muted">{t('Switch Solum on in System Settings, under Screen Recording. If it is on there already, as after an update, switch it off and on again. If macOS wants to open Solum again, let it.')}</p>}
      <div className="actions">
        {refused.reason === 'permission' && <><button type="button" className="btn" onClick={() => void take(true)}>{t('Ask macOS')}</button><a className="btn" href={SCREEN_SETTINGS}>{t('Open System Settings')}</a></>}
        {refused.reason !== 'unsupported' && <button type="button" className="btn" onClick={() => void take(false)}>{t('Retry')}</button>}
        <button type="button" className="btn primary" autoFocus onClick={() => void shut()}>{t('Close')}</button>
      </div>
    </div>}
  </section>
}
