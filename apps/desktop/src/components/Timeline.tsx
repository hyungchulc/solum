import type {Identity} from './AssistantIdentity'
import type {Bootstrap} from '../api'
import {TimelineConversation} from './TimelineConversation'
import { TimelineSearch } from './TimelineSearch'
import {TimelineDraw,type Drawing} from './TimelineDraw'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from 'react'
import { Bookmark, ChevronLeft, ChevronRight, X } from 'lucide-react'
import {
  appLook, frameOfDay, moveStrip, nearestFrame, stripAround, type SpacePause, type StripSizes, type TimelineFrame, type TimelineLines, type TimelineWindow,
} from '../../../../packages/core/src/timeline/timeline'
import { formatShortcut, matchesShortcut } from '../../../../packages/core/src/shortcuts/shortcuts'
import { isImeEvent } from '../commandPalette'
import { fixedKey, isApplePlatform, pressed } from '../shortcuts'
import { useComputer } from '../computer'
import { useI18n } from '../i18n'
import { createThumbnails } from '../thumbnails'
import type { AnswerPlace } from '../answerSources'
import type { SourceDoor } from './ContextSources'
import { noteTimelineMoment, timelineMoment } from '../overlayPlace'
import { createTimelinePictureLoader, type PictureSnapshot } from '../timelinePicture'
import type { Mark } from '../timelineDraw'
import type { Api, RecordSearchHit } from '../api'
import { useApi } from '../workspace'
import { RecordingOffer } from './ScreenRecording'
import { errorMessage } from './ui'
import { useContextMenu } from '../contextMenu'
import { copyText } from '../contextMenus'

const SIZES: StripSizes = { step: 136, gap: 116, gapMs: 5 * 60_000 }
/** More is loaded when the frame in the middle is this near to an end. And this many are held at most. */
const MARGIN = 60, KEPT = 1500
const JUMP_MS = 30_000

/** The part of the history that is loaded, the frame in the middle and how far the strip is moved away from it. */
interface Place { history: TimelineWindow; index: number; shift: number }

/** Adds a part at one end, and lets go of what is far away at the other. The same frame stays in the middle. */
export function joinHistory({ history, index, shift }: Place, part: TimelineWindow, side: 'older' | 'newer', kept = KEPT): Place {
  const older = side === 'older'
  let frames = older ? [...part.frames, ...history.frames] : [...history.frames, ...part.frames]
  const known = new Map([...history.pauses ?? [], ...part.pauses ?? []].map(pause => [pause.from, pause]))
  const next = { older: older ? part.older : history.older, newer: older ? history.newer : part.newer, ...(known.size && { pauses: [...known.values()].sort((a, b) => a.from - b.from) }) }
  if (older) index += part.frames.length
  if (frames.length > kept) {
    if (older) { frames = frames.slice(0, kept); next.newer = true }
    else { index -= frames.length - kept; frames = frames.slice(-kept); next.older = true }
  }
  return { history: { frames, ...next }, index: Math.max(0, index), shift }
}

const localDay = (time: number) => {
  const date = new Date(time)
  return [String(date.getFullYear()).padStart(4, '0'), date.getMonth() + 1, date.getDate()].map(part => String(part).padStart(2, '0')).join('-')
}

function AppMark({ frame }: { frame: Pick<TimelineFrame, 'app' | 'bundleId'> }) {
  const { letters, color } = appLook(frame.app, frame.bundleId)
  return <span className="timeline-app" style={{ '--app': color } as CSSProperties} aria-hidden="true">{letters}</span>
}

type Thumbnail = ReturnType<typeof createThumbnails>
/** The kept picture of a frame, or what was read on the screen. A small copy comes first. */
function FramePicture({ frame, thumbnail }: { frame: TimelineFrame; thumbnail: Thumbnail }) {
  const [url, setUrl] = useState('')
  const { picture } = frame
  useEffect(() => {
    if (!picture) return
    const stop = new AbortController()
    // One that is only passed by is not loaded. Without a picture the text stays.
    const wait = setTimeout(() => {
      thumbnail(picture, stop.signal).then(next => {if(!stop.signal.aborted)setUrl(next)}).catch(() => undefined)
    }, 120)
    return () => { clearTimeout(wait); stop.abort() }
  }, [picture, thumbnail])
  if (url) return <img src={url} alt="" draggable={false} onError={() => setUrl('')}/>
  return <span className="timeline-text">{frame.text.slice(0, 160)}</span>
}

/** Persistent large preview: unlike rail thumbnails, seeks queue immediately.
 * Completed older pictures can remain only with their real capture time clearly shown. */
export function CurrentFramePicture({frame,drawing,onShown}:{frame:TimelineFrame;drawing?:Drawing;/** Whose picture can be seen now, when it is the one that is wanted. */onShown?:(frame:string|undefined)=>void}){
  const api=useApi(),{t,locale}=useI18n()
  const [state,setState]=useState<{owner:Api;snapshot:PictureSnapshot}>()
  const reader=useRef<ReturnType<typeof createTimelinePictureLoader>|undefined>(undefined)
  const selection=useMemo(()=>frame.picture?{key:JSON.stringify([frame.id,frame.at,frame.picture]),picture:frame.picture,at:frame.at}:undefined,[frame.id,frame.at,frame.picture])
  useEffect(()=>{
    const loader=createTimelinePictureLoader(async(picture,signal)=>{
      const {dataUrl}=await api.picture(picture,signal)
      signal.throwIfAborted()
      // The daemon returns only recognized picture data URLs; do not let a malformed reply initiate a URL load.
      if(typeof dataUrl!=='string'||!/^data:image\/(?:png|jpeg|gif|webp|heic);base64,/i.test(dataUrl))throw new Error('Invalid picture')
      // Resolve a decode before moving to the newest pending seek when WebKit supports it.
      const image=new Image()
      if(typeof image.decode==='function'){image.src=dataUrl;await image.decode()}
      signal.throwIfAborted()
      return dataUrl
    },snapshot=>setState({owner:api,snapshot}))
    reader.current=loader
    return()=>{loader.dispose();if(reader.current===loader)reader.current=undefined}
  },[api])
  useEffect(()=>{reader.current?.request(selection)},[api,selection])
  const snapshot=state?.owner===api?state.snapshot:undefined
  const loaded=selection?snapshot?.loaded:undefined,image=useRef<HTMLImageElement>(null)
  const shown=loaded&&loaded.selection.key===selection?.key?frame.id:undefined
  useEffect(()=>{onShown?.(shown)},[shown,onShown])
  if(!loaded)return <span className="timeline-text">{frame.text}</span>
  const previous=loaded.selection.key!==selection?.key
  const time=new Intl.DateTimeFormat(locale,{dateStyle:'medium',timeStyle:'medium'}).format(loaded.selection.at)
  return <div className="timeline-preview">
    {previous&&<p role="status" className="timeline-preview-label">{t('Previous capture at {time}; loading selected capture.',{time})}</p>}
    <TimelineDraw image={image} drawing={shown?drawing:undefined}><img ref={image} src={loaded.url} alt="" draggable={false} onError={()=>reader.current?.invalid(loaded)}/></TimelineDraw>
  </div>
}

/** What was said around a moment, or from one line on. From there one can go on to what was said before and after, also where nothing was captured. */
function Said({ at: moment, line, back }: { at: number; line?: string; /** From that line to the capture, when there is one. */ back?: () => void }) {
  const { t, locale } = useI18n()
  const api = useApi()
  /** Where one has gone on to. */
  const [place, setPlace] = useState<Parameters<typeof api.timelineLines>[0] | undefined>(line === undefined ? undefined : { from: { at: moment, id: line } })
  const [said, setSaid] = useState<TimelineLines>()
  const [problem, setProblem] = useState<unknown>()
  const [tries, setTries] = useState(0)
  useEffect(() => {
    let live = true
    setSaid(undefined); setProblem(undefined)
    // Not for one that is only passed by.
    const wait = setTimeout(() => void api.timelineLines(place ?? { at: moment }).then(found => { if (live) setSaid(found) }).catch(error => { if (live) setProblem(error) }), 120)
    return () => { live = false; clearTimeout(wait) }
  }, [api, moment, place, tries])
  const time = new Intl.DateTimeFormat(locale, { hour: 'numeric', minute: '2-digit', second: '2-digit' })
  const full = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' })
  const when = (at: number) => (localDay(at) === localDay(moment) ? time : full).format(at)
  if (problem) return <p role="alert">{t('What was said could not be loaded.')} {errorMessage(problem)} <button type="button" className="btn" onClick={() => setTries(tries + 1)}>{t('Retry')}</button></p>
  if (!said) return <p className="muted" role="status">{t('Loading what was said…')}</p>
  return <>
    {said.earlier && <button type="button" className="btn" onClick={() => setPlace({ until: said.earlier! })}><ChevronLeft/>{t('Said before, at {time}', { time: when(said.earlier.at) })}</button>}
    {place && (line === undefined || back) && <button type="button" className="btn" onClick={back ?? (() => setPlace(undefined))}>{t('Back to this capture')}</button>}
    {said.lines.length ? <ol>{said.lines.map(line => <li key={line.id}><time>{when(line.at)}</time>{line.app && <strong>{line.app}</strong>}<p>{line.text}</p></li>)}</ol>
      : <p className="muted">{t('There is no transcript of this moment.')}</p>}
    {said.later && <button type="button" className="btn" onClick={() => setPlace({ from: said.later! })}>{t('Said after, at {time}', { time: when(said.later.at) })}<ChevronRight/></button>}
  </>
}

/** A capture to go to. One of what was said has no picture. */
export interface Moment { id: string; at: number; spoken?: true }
export const momentOf = ({ recordId: id, at, spoken }: RecordSearchHit): Moment => ({ id, at: Date.parse(at), ...(spoken && { spoken }) })

/** Everything that was captured, over the whole window. It is loaded in parts, and only while this is open. */
export function Timeline({ shortcut, close, openRecord, localShortcut=false, nativeOverlay=false, workspaceKey, onExpandHome, identity, policyLocalOnly,modelChoices,modelDefault,start,openSource,pictureChoice }: { shortcut: string; close: () => void; openRecord?: (id: string) => void; localShortcut?: boolean; nativeOverlay?:boolean; workspaceKey?:string;onExpandHome?:()=>void|Promise<void>;identity?:Identity;policyLocalOnly?:boolean;modelChoices?:Bootstrap["models"];modelDefault?:string;/** What the user chose about a picture of the screen going to a model outside this computer. */pictureChoice?:import('../../../../packages/core/src/types').PictureOutsideChoice;
  /** A capture to begin at, instead of the newest. */
  start?:Moment;openSource?:(place:AnswerPlace)=>void|Promise<unknown> }) {
  const { t, locale } = useI18n()
  const api = useApi()
  const { capture } = useComputer()
  const [thumbnail] = useState(() => createThumbnails(api))
  const [place, setPlace] = useState<Place>()
  const [problem, setProblem] = useState<{ error: unknown; again: () => void }>()
  const [note, setNote] = useState('')
  /** What was said, when somebody went to that. The capture in the middle is only the nearest one then. */
  const [heard, setHeard] = useState<Moment>()
  /** A date that is being typed. */
  const [day, setDay] = useState<string>()
  const [moving, setMoving] = useState(false)
  const [width, setWidth] = useState(1400)
  const dialog = useRef<HTMLDialogElement>(null), strip = useRef<HTMLDivElement>(null)
  /** `adding` is the part that is being loaded at an end. Going somewhere else forgets it. */
  const asked = useRef(0), adding = useRef<object>(undefined), open = useRef(true)
  const drag = useRef<{ x: number; far: number } | undefined>(undefined)
  const beforeClose=useRef<(()=>Promise<boolean>)|undefined>(undefined)
  /** The conversation takes what was marked, because the draft is there. */
  const takeMark=useRef<((mark?:Mark)=>Promise<boolean>)|undefined>(undefined)
  const [drawing,setDrawing]=useState(false),[shown,setShown]=useState<string>()
  const tryClose=()=>{const guard=beforeClose.current;if(!guard)close();else void guard().then(ok=>{if(ok)close()})}

  useLayoutEffect(() => {
    const element = dialog.current!
    const measure = () => setWidth(strip.current?.clientWidth || 1400)
    open.current = true
    element.showModal()
    // The empty/loading rail has no value to adjust; return focus to the close control instead.
    element.querySelector<HTMLButtonElement>('button[data-timeline-close]')?.focus()
    measure()
    window.addEventListener('resize', measure)
    return () => { open.current = false; element.close(); window.removeEventListener('resize', measure) }
  }, [])

  /** Goes to another part of the history. Only the last one that was asked for counts. */
  const goTo = useCallback((around: number | undefined, pick: (frames: TimelineFrame[]) => { index: number; note?: string }) => {
    const request = ++asked.current
    adding.current = undefined
    setProblem(undefined)
    setHeard(undefined)
    api.timeline(around === undefined ? {} : { around }).then(history => {
      if (!open.current || request !== asked.current) return
      const { index, note = '' } = pick(history.frames)
      setPlace({ history, index: Math.max(0, index), shift: 0 })
      setNote(note)
    }).catch(error => { if (open.current && request === asked.current) setProblem({ error, again: () => goTo(around, pick) }) })
  }, [api])
  const goToNewest = useCallback(() => goTo(undefined, frames => ({ index: frames.length - 1 })), [goTo])
  useEffect(() => {
    const left = workspaceKey ? timelineMoment(workspaceKey) : undefined
    if (!left) { goToNewest(); return }
    goTo(left.time, frames => {
      const index = frames.findIndex(frame => frame.id === left.id)
      return { index: index < 0 ? nearestFrame(frames, left.time) : index, note: frames.length ? t('This is the moment you were at. “Newest” goes to the latest capture.') : '' }
    })
    // Only when it opens. Another language must not move it.
  }, [goTo, goToNewest, workspaceKey])

  const { frames = [], older = false, newer = false } = place?.history ?? {}
  const index = place?.index ?? 0
  const current: TimelineFrame | undefined = frames[index]
  /** The picture that is on the screen: its text can be copied or asked about, and the capture can be deleted. */
  const pictureMenu = useContextMenu(() => {
    const frame = current
    if (!frame) return []
    const again = () => goTo(frame.at, found => ({ index: nearestFrame(found, frame.at) }))
    return [
      { id: 'copy-text', label: t('Copy text'), disabled: !frame.text.trim(), run: () => { void copyText(frame.text) } },
      { id: 'ask', label: t('Ask about this'), disabled: !frame.text.trim() || !takeMark.current, run: () => { void takeMark.current?.().then(taken => { if (taken) document.querySelector<HTMLTextAreaElement>('[data-timeline-conversation] textarea')?.focus() }) } },
      { id: 'delete', label: t('Delete'), run: () => { void api.remove(frame.id).then(again, error => setProblem({ error, again })) } },
    ]
  })
  // What was drawn belongs to the picture under it.
  useEffect(()=>setDrawing(false),[current?.id,shown])
  const atNewest = !newer && index === frames.length - 1
  useEffect(() => { if (workspaceKey && current) noteTimelineMoment(workspaceKey, atNewest ? undefined : { id: current.id, time: current.at }) }, [workspaceKey, current?.id, current?.at, atNewest])
  useEffect(()=>{if(current && document.activeElement===dialog.current?.querySelector('[data-timeline-close]'))strip.current?.focus()},[!!current])

  const goToCapture = useCallback(({ id, at, spoken }: Moment) => goTo(at, found => {
    if (spoken) { setHeard({ id, at, spoken }); return { index: nearestFrame(found, at), note: found.length ? t('This was said then. The picture is the nearest one.') : '' } }
    const exact = found.findIndex(frame => frame.id === id)
    return { index: exact < 0 ? nearestFrame(found, at) : exact, note: exact < 0 ? t('That capture is not here any more. This is the nearest moment.') : '' }
  }), [goTo, t])
  // After the effect that goes to the newest one, so that this is the one that counts.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { if (start) goToCapture(start) }, [start])
  const door: SourceDoor = { open: place => place.kind === 'capture' ? goToCapture(place) : openSource ? openSource(place) : onExpandHome?.(), here: place => place.kind === 'capture' || !!openSource }

  // The next part comes before its end is reached. After one that failed, the next one is only tried when somebody asks for it.
  useEffect(() => {
    const side = older && index < MARGIN ? 'older' : newer && index >= frames.length - MARGIN ? 'newer' : undefined
    if (!side || adding.current || problem) return
    const mine = adding.current = {}
    api.timeline(side === 'older' ? { before: frames[0]! } : { after: frames.at(-1)! }).then(part => {
      // Neither this nor a problem with it counts when another part of the history is wanted by now.
      if (!open.current || adding.current !== mine) return
      adding.current = undefined
      setPlace(now => now && joinHistory(now, part, side))
    }).catch(error => {
      if (!open.current || adding.current !== mine) return
      adding.current = undefined
      setProblem({ error, again: () => setProblem(undefined) })
    })
  }, [api, frames, index, newer, older, place, problem])

  const select = (find: (index: number, frames: TimelineFrame[]) => number) => {
    setNote('');setHeard(undefined)
    setPlace(now => {
      const all = now?.history.frames
      return all?.length ? { ...now!, shift: 0, index: Math.min(Math.max(find(now!.index, all), 0), all.length - 1) } : now
    })
  }
  /** At least one frame further, also when nothing was captured in between. */
  const jump = (ms: number) => select((from, all) => {
    const found = nearestFrame(all, all[from]!.at + ms)
    return ms < 0 ? Math.min(found, from - 1) : Math.max(found, from + 1)
  })
  const move = (pixels: number) => {
    setNote('');setHeard(undefined)
    setPlace(now => now && { ...now, ...moveStrip(now.history.frames, now.index, now.shift + pixels, { ...SIZES, pauses: now.history.pauses }) })
  }
  const settle = () => { setMoving(false); setPlace(now => now && { ...now, shift: 0 }) }
  const goToDay = (value: string) => {
    setDay(value)
    const start = new Date(value + 'T00:00'), end = new Date(start)
    // Also while a year is being typed, which goes through the years 2 and 20.
    if (!(start.getFullYear() >= 1970)) return
    end.setDate(end.getDate() + 1)
    goTo(start.getTime(), found => {
      const { index, found: any } = frameOfDay(found, start.getTime(), end.getTime())
      return { index, note: any ? '' : t('Nothing was captured on that day. This is the nearest moment.') }
    })
  }

  useEffect(() => {
    const element = strip.current!
    const surface:HTMLElement=nativeOverlay?dialog.current!:element
    let wait: ReturnType<typeof setTimeout>
    const wheel = (event: WheelEvent) => {
      // Reprise's local MemoryTimelineScrollInput covers the explorer except
      // independently scrollable/interactive regions. Never intercept zoom.
      const target=event.target
      if(event.ctrlKey||event.metaKey)return
      if(nativeOverlay && target instanceof Element && !element.contains(target)
        && target.closest('[data-timeline-conversation],.timeline-draw,.timeline-draw-tools,.timeline-tools,.timeline-said,.timeline-lookup,.timeline-screen .timeline-text,[role="alert"],button,input,textarea,select,[contenteditable]'))return
      event.preventDefault()
      const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY
      setMoving(true)
      move(delta * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? element.clientWidth : 1))
      clearTimeout(wait)
      wait = setTimeout(settle, 160)
    }
    // React would add one that cannot keep the page from scrolling.
    surface.addEventListener('wheel', wheel, { passive: false })
    return () => { clearTimeout(wait); surface.removeEventListener('wheel', wheel) }
  }, [nativeOverlay])

  const items = useMemo(() => place ? stripAround(place.history.frames, place.index, place.shift, width / 2, { ...SIZES, pauses: place.history.pauses }) : [], [place, width])
  const onPointerDown = (event: PointerEvent) => {
    if (event.button) return
    drag.current = { x: event.clientX, far: 0 }
    strip.current!.setPointerCapture?.(event.pointerId)
  }
  const onPointerMove = (event: PointerEvent) => {
    const from = drag.current
    if (!from) return
    const by = from.x - event.clientX
    drag.current = { x: event.clientX, far: from.far + Math.abs(by) }
    if (drag.current.far < 4) return
    setMoving(true)
    move(by)
  }
  const onPointerUp = (event: PointerEvent) => {
    const from = drag.current
    drag.current = undefined
    if (!from) return
    if (from.far >= 4) { settle(); return }
    // A click, not a move: the frame that is there.
    const box = strip.current!.getBoundingClientRect(), x = event.clientX - box.left - box.width / 2
    const near = items.filter(item => item.kind === 'frame').sort((a, b) => Math.abs(a.x - x) - Math.abs(b.x - x))[0]
    if (near && Math.abs(near.x - x) <= SIZES.step / 2) select(() => near.index)
  }
  const onKeyDown = (event: KeyboardEvent) => {
    if (isImeEvent(event)) return
    // Not for Settings or anything else behind this.
    if (drawing && pressed(event, 'close')) { event.preventDefault(); event.stopPropagation(); setDrawing(false); return }
    if (pressed(event, 'close') || (localShortcut && matchesShortcut(event.nativeEvent,shortcut,isApplePlatform()))) { event.preventDefault(); event.stopPropagation(); if(!event.repeat)tryClose(); return }
    if (event.metaKey || event.ctrlKey || event.altKey || (event.target as HTMLElement).closest('input,[data-timeline-conversation]') || !current) return
    const acts = {
      older: () => select(at => at - 1), newer: () => select(at => at + 1), jumpBack: () => jump(-JUMP_MS), jumpOn: () => jump(JUMP_MS),
      oldest: () => goTo(0, () => ({ index: 0 })), newest: goToNewest,
    }
    const act = (Object.keys(acts) as (keyof typeof acts)[]).find(id => pressed(event, id))
    if (act) { event.preventDefault(); acts[act]() }
  }

  const time = new Intl.DateTimeFormat(locale, { hour: 'numeric', minute: '2-digit' })
  const full = new Intl.DateTimeFormat(locale, { weekday: 'short', year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit' })
  const span = (ms: number) => {
    const [amount, unit] = ms < 3_600_000 ? [ms / 60_000, 'minute'] : ms < 86_400_000 ? [ms / 3_600_000, 'hour'] : [ms / 86_400_000, 'day']
    return new Intl.NumberFormat(locale, { style: 'unit', unit: unit as string, unitDisplay: 'long', maximumFractionDigits: 0 }).format(amount as number)
  }
  const moment = new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
  const pausedText = ({ from, until }: SpacePause) => until === undefined ? t('The disk has been almost full since {from}, so Solum captures nothing until there is room.', { from: moment.format(from) })
    : t('The disk was almost full from {from} until {until}, so Solum captured nothing then.', { from: moment.format(from), until: moment.format(until) })
  /** After the newest capture there is no gap to name yet, so it is said above. */
  const pausedNow = atNewest ? place?.history.pauses?.find(({ until = Infinity }) => current && until > current.at) : undefined
  const appName = (frame: Pick<TimelineFrame, 'app'>) => frame.app || t('Unknown app')

  return <dialog ref={dialog} className="timeline" aria-label={t('Timeline')} onKeyDown={onKeyDown} onCancel={event => { event.preventDefault(); if (drawing) setDrawing(false); else tryClose() }}>
    <div className="timeline-header">
      <h2>{t('Timeline')}</h2>
      {current && <time dateTime={new Date(current.at).toISOString()}>{full.format(current.at)}</time>}
      <span className="timeline-tools">
        <input className="field" type="date" aria-label={t('Go to a day')} value={day ?? (current ? localDay(current.at) : '')} onChange={event => goToDay(event.target.value)} onBlur={() => setDay(undefined)}/>
        <button type="button" className="btn" onClick={() => jump(-JUMP_MS)} aria-disabled={!current} title={t('30 seconds back') + ' (' + fixedKey('jumpBack') + ')'}><ChevronLeft/>{t('30 s')}</button>
        <button type="button" className="btn" onClick={() => jump(JUMP_MS)} aria-disabled={!current} title={t('30 seconds on') + ' (' + fixedKey('jumpOn') + ')'}>{t('30 s')}<ChevronRight/></button>
        <button type="button" className="btn" onClick={goToNewest}>{t('Newest')}</button>
        <button type="button" className="icon" data-timeline-close aria-label={t('Close')} title={t('Close') + ' (Esc)'} onClick={tryClose}><X/></button>
      </span>
    </div>
    <p className="timeline-note" role="status">{[note, pausedNow && pausedText(pausedNow)].filter(Boolean).join(' ')}</p>
    {!!problem && <div className="refresh-error" role="alert"><span>{t('The timeline could not be loaded.')} {errorMessage(problem.error)}</span><button type="button" className="btn" onClick={problem.again}>{t('Retry')}</button></div>}
    <div className="timeline-stage">

      <div className="timeline-image-stage">
      <TimelineSearch go={hit => goToCapture(momentOf(hit))}/>
      {current ? <figure>
          <div ref={pictureMenu.ref} onContextMenu={pictureMenu.onContextMenu} className="timeline-screen"><CurrentFramePicture frame={current} onShown={setShown} drawing={drawing?{leave:()=>setDrawing(false),use:async mark=>{const taken=await takeMark.current?.(mark)??false;if(taken)setDrawing(false);return taken}}:undefined}/></div>
          <figcaption><AppMark frame={current}/><strong>{appName(current)}</strong><span className="timeline-title">{current.title}</span>
            {current.bookmarked && <Bookmark role="img" aria-label={t('Bookmarked')}/>}
            {openRecord&&<button type="button" className="btn" onClick={() => openRecord(current.id)}>{t('Open the record')}</button>}</figcaption>
        </figure>
        : place ? <div className="timeline-empty"><h3>{t(capture ? 'Nothing is captured yet' : 'No captures')}</h3><p>{t(capture ? 'What Solum captures from the screen appears here in the order of its time.' : 'Solum cannot capture the screen of this computer. Captures from an import or a backup appear here.')}</p>{capture && <RecordingOffer settingsLink={!nativeOverlay} stored={goToNewest}/>}</div>
        : !problem && <p role="status">{t('Loading the timeline…')}</p>}
      </div>
      {workspaceKey&&onExpandHome&&<TimelineConversation workspaceKey={workspaceKey} onExpandHome={onExpandHome} nativeOverlay={nativeOverlay} beforeClose={beforeClose} identity={identity} policyLocalOnly={policyLocalOnly} modelChoices={modelChoices} modelDefault={modelDefault} pictureChoice={pictureChoice}
        takeMark={takeMark} drawing={drawing} onDraw={setDrawing}
        moment={current&&{id:current.id,text:!!current.text.trim(),picture:shown===current.id,name:[time.format(current.at),current.app].filter(Boolean).join(' · ')}}/>}
    </div>
    <div ref={strip} className="timeline-strip" data-moving={moving || undefined} role="slider" tabIndex={frames.length?0:-1} aria-disabled={!frames.length} aria-label={t('Captured moments')} aria-valuemin={0} aria-valuemax={Math.max(0, frames.length - 1)} aria-valuenow={index}
      aria-valuetext={current ? full.format(current.at) + ', ' + appName(current) + ', ' + current.title : ''}
      onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={() => { drag.current = undefined; settle() }}>
      {items.map(item => {
        if (item.kind === 'gap') return <span key={'gap ' + frames[item.after]!.id} className="timeline-gap" style={{ '--x': item.x + 'px' } as CSSProperties} title={item.pause ? pausedText(item.pause) : t('Nothing was captured here: Solum or its screen capture was off, nothing changed on the screen, or it was left out by your privacy rules.')}>{[item.pause && t('Disk almost full'), (!item.pause || item.ms > SIZES.gapMs) && t('{time} without captures', { time: span(item.ms) })].filter(Boolean).join(': ')}</span>
        const frame = frames[item.index]!
        return <div key={frame.id} className="timeline-frame" data-current={item.index === index || undefined} style={{ '--x': item.x + 'px', '--app': appLook(frame.app, frame.bundleId).color } as CSSProperties} title={appName(frame)}>
          <div className="timeline-small"><FramePicture frame={frame} thumbnail={thumbnail}/></div>
          <span><AppMark frame={frame}/><time>{time.format(frame.at)}</time></span>
        </div>
      })}
    </div>
    <section className="timeline-said" aria-label={t('What was said')}>
      {(heard || current) && <Said key={(heard ?? current)!.id} at={(heard ?? current)!.at} line={heard?.id} back={heard && current && (() => { setHeard(undefined); setNote('') })}/>}
    </section>
    <footer className="muted"><span><kbd>←</kbd> <kbd>→</kbd> {t('one capture')}</span><span><kbd>{fixedKey('jumpBack')}</kbd> <kbd>{fixedKey('jumpOn')}</kbd> {t('30 seconds')}</span><span><kbd>{formatShortcut(shortcut, isApplePlatform())}</kbd> {t('Close')}</span></footer>
  </dialog>
}
