import type {Identity} from './AssistantIdentity'
import type {Bootstrap} from '../api'
import type { CaptureStatus } from '../../../../packages/core/src/capture/captureConsent'
import {TimelineConversation} from './TimelineConversation'
import { TimelineSearch } from './TimelineSearch'
import {TimelineDraw,type Drawing} from './TimelineDraw'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from 'react'
import { Bookmark, CalendarDays, ChevronLeft, ChevronRight, MessageSquareQuote, Pencil, Search, Scan, ScanText, X, ZoomIn, ZoomOut } from 'lucide-react'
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
import { noteFrameGap } from '../timelinePresentation'
import { actualSize, moveView, PICTURE_AT_REST, zoomStep, ZOOM_STEPS, type PictureView } from '../timelineView'
import type { Mark } from '../timelineDraw'
import type { Api, RecordSearchHit } from '../api'
import { useApi } from '../workspace'
import { RecordingOffer } from './ScreenRecording'
import { errorMessage } from './ui'
import { useContextMenu } from '../contextMenu'
import { copyText } from '../contextMenus'
import { createTimelinePlayback, reducedMotionPreferred, type PlaybackDirection, type TimelinePlayback } from '../timelinePlayback'
import { CopyTextButton, PlaybackButton, RecordingControls, TimelineMoreMenu } from './TimelineToolbarExtras'
import { MemoryEdgeGlow } from './MemoryEdgeGlow'
import { TimelineCalendarPopover } from './TimelineCalendarPopover'
import { TimelineRail } from './TimelineRail'
import { entryOfFrame } from '../repriseTimelineMath'
import { useRecorder } from './RecordingBar'
import { recorder } from '../recorder'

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
  return picture ? null : <span className="timeline-text">{frame.text.slice(0, 160)}</span>
}

/** The caption and available actions follow the same decoded capture as the pixels. */
function useTimelinePicture(frame?: TimelineFrame) {
  const api = useApi()
  const [state,setState]=useState<{owner:Api;snapshot:PictureSnapshot}>()
  const reader=useRef<ReturnType<typeof createTimelinePictureLoader>|undefined>(undefined)
  const selection = useMemo(() => frame?.picture ? {key: JSON.stringify([frame.id, frame.at, frame.picture]), picture: frame.picture, frame} : undefined, [frame])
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
      return {url: dataUrl, width: image.naturalWidth, height: image.naturalHeight}
    },snapshot=>setState({owner:api,snapshot}))
    reader.current=loader
    return()=>{loader.dispose();if(reader.current===loader)reader.current=undefined}
  },[api])
  useEffect(()=>{reader.current?.request(selection)},[api,selection])
  const snapshot=state?.owner===api?state.snapshot:undefined
  const loaded = selection ? snapshot?.loaded : undefined
  const shown = loaded && loaded.selection.key === selection?.key ? frame?.id : undefined
  const pending = !!selection && !shown && !(snapshot?.latest?.key === selection.key && snapshot.failed)
  const display = pending ? loaded?.selection.frame : frame
  return {display, shown, pending, loaded, reader}
}

type PictureProps = {drawing?: Drawing; view?: PictureView}
export function CurrentFramePicture({frame, ...props}: PictureProps & {frame: TimelineFrame}) {
  return <PictureCanvas preview={useTimelinePicture(frame)} {...props}/>
}

function PictureCanvas({preview, drawing, view = PICTURE_AT_REST}: PictureProps & {preview: ReturnType<typeof useTimelinePicture>}) {
  const {loaded, reader, shown, display} = preview
  const image = useRef<HTMLImageElement>(null)
  const [size, setSize] = useState<{key: string; width: number; height: number}>()
  if (!loaded) return display ? <span className="timeline-text">{display.text}</span> : null
  const natural = loaded.width && loaded.height ? loaded : size?.key === loaded.selection.key ? size : undefined
  // One picture pixel on one screen pixel: a picture of the display fills it, and one of a window stands in the middle, on black.
  const ratio=typeof window==='undefined'?1:window.devicePixelRatio||1
  const real=natural?actualSize(natural,ratio):undefined
  const style={'--picture-width':real?real.width+'px':'100%','--picture-aspect':real?real.width+' / '+real.height:'auto','--view-x':view.x+'px','--view-y':view.y+'px','--view-zoom':String(view.zoom)} as CSSProperties
  return <div className="timeline-preview" data-sized={real?'':undefined} style={style}>
    <TimelineDraw image={image} drawing={shown?drawing:undefined}><img ref={image} src={loaded.url} alt="" draggable={false} onLoad={event=>{const {naturalWidth:width,naturalHeight:height}=event.currentTarget;if(width>0&&height>0)setSize({key:loaded.selection.key,width,height})}} onError={()=>reader.current?.invalid(loaded)}/></TimelineDraw>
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
  if (!said) return <p role="status" aria-busy="true"/>
  return <>
    {said.earlier && <button type="button" className="btn" onClick={() => setPlace({ until: said.earlier! })}><ChevronLeft/>{t('Said before, at {time}', { time: when(said.earlier.at) })}</button>}
    {place && (line === undefined || back) && <button type="button" className="btn" onClick={back ?? (() => setPlace(undefined))}>{t('Back to this capture')}</button>}
    {said.lines.length ? <ol>{said.lines.map(line => <li key={line.id}><time>{when(line.at)}</time>{line.app && <strong>{line.app}</strong>}<p>{line.text}</p></li>)}</ol>
      : <p className="muted">{t('There is no transcript of this moment.')}</p>}
    {said.later && <button type="button" className="btn" onClick={() => setPlace({ from: said.later! })}>{t('Said after, at {time}', { time: when(said.later.at) })}<ChevronRight/></button>}
  </>
}

/** A panel that lies over the picture and opens when it is wanted. */
export type TimelinePanel = 'conversation' | 'said' | 'text'

/** A capture to go to. One of what was said has no picture. */
export interface Moment { id: string; at: number; spoken?: true }
export const momentOf = ({ recordId: id, at, spoken }: RecordSearchHit): Moment => ({ id, at: Date.parse(at), ...(spoken && { spoken }) })

/** Everything that was captured, over the whole window. It is loaded in parts, and only while this is open. */
export function Timeline({ shortcut, close, onFirstFrame, onFreeze, openRecord, localShortcut=false, nativeOverlay=false, workspaceKey, onExpandHome, identity, policyLocalOnly,modelChoices,modelDefault,start,openSource,pictureChoice }: { shortcut: string; close: () => void; onFirstFrame?: (ready: boolean) => void; /** Opens the screen frozen for a mark, from the same overlay (issue 954). */ onFreeze?: () => void; openRecord?: (id: string) => void; localShortcut?: boolean; nativeOverlay?:boolean; workspaceKey?:string;onExpandHome?:()=>void|Promise<void>;identity?:Identity;policyLocalOnly?:boolean;modelChoices?:Bootstrap["models"];modelDefault?:string;/** What the user chose about a picture of the screen going to a model outside this computer. */pictureChoice?:import('../../../../packages/core/src/types').PictureOutsideChoice;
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
  /** Whether the calendar over the day button is open. */
  const [calendarOpen, setCalendarOpen] = useState(false)
  /** The edge glows for the first 1.8 s after the Timeline opens, as Reprise's explorer does. */
  const [openingGlow, setOpeningGlow] = useState(true)
  /** An answer is on its way in the conversation, and the edge keeps glowing while it waits. */
  const [answering, setAnswering] = useState(false)
  const [moving, setMoving] = useState(false)
  const [width, setWidth] = useState(1400)
  const dialog = useRef<HTMLDialogElement>(null), strip = useRef<HTMLDivElement>(null)
  const calendarAnchor = useRef<HTMLSpanElement>(null), dayButton = useRef<HTMLButtonElement>(null)
  /** `adding` is the part that is being loaded at an end. Going somewhere else forgets it. */
  const asked = useRef(0), adding = useRef<object>(undefined), open = useRef(true)
  const drag = useRef<{ x: number; far: number } | undefined>(undefined)
  const beforeClose=useRef<(()=>Promise<boolean>)|undefined>(undefined)
  /** The conversation takes what was marked, because the draft is there. */
  const takeMark=useRef<((mark?:Mark)=>Promise<boolean>)|undefined>(undefined)
  const [drawing,setDrawing]=useState(false)
  /** What lies over the picture and opens when it is wanted: the conversation, what was said, and the text of the screen. */
  const [panels,setPanels]=useState<TimelinePanel[]>([])
  /** How the picture is shown: at its real size in the place the screen had, or made larger and moved. */
  const [view,setView]=useState<PictureView>(PICTURE_AT_REST)
  /** How the recording of the screen stands, when this computer can record it. */
  const [captureStatus,setCaptureStatus]=useState<CaptureStatus>()
  /** A change of the recording of the screen is on its way to solumd. */
  const [captureBusy,setCaptureBusy]=useState(false)
  /** Whether the Timeline moves on by itself, one capture every 0.65 s, as Reprise does. */
  const [playing,setPlaying]=useState(false)
  const playback=useRef<TimelinePlayback|undefined>(undefined)
  const playStep=useRef<(direction:PlaybackDirection)=>boolean>(()=>false), playCanStep=useRef<(direction:PlaybackDirection)=>boolean>(()=>false)
  /** What the microphone recording is doing, where this window can record a meeting. */
  const {step:meetingStep}=useRecorder()
  const stage=useRef<HTMLDivElement>(null)
  const dragging=useRef<{x:number;y:number;view:PictureView}|undefined>(undefined)
  const tryClose=()=>{const guard=beforeClose.current;if(!guard)close();else void guard().then(ok=>{if(ok)close()})}
  useEffect(() => { const timer = setTimeout(() => setOpeningGlow(false), 1800); return () => clearTimeout(timer) }, [])
  // A press outside the calendar closes it and leaves the Timeline open; the same for Escape in the key handler.
  useEffect(() => {
    if (!calendarOpen) return
    const outside = (event: Event) => {
      if (event.target instanceof Node && calendarAnchor.current?.contains(event.target)) return
      setCalendarOpen(false)
    }
    document.addEventListener('pointerdown', outside)
    document.addEventListener('mousedown', outside)
    return () => { document.removeEventListener('pointerdown', outside); document.removeEventListener('mousedown', outside) }
  }, [calendarOpen])
  useEffect(()=>{
    if(!capture||typeof api.capture!=='function')return
    let live=true,wait:ReturnType<typeof setTimeout>|undefined
    const look=()=>api.capture().then(next=>{if(live)setCaptureStatus(next)}).catch(()=>{if(live)setCaptureStatus(undefined)}).finally(()=>{if(live)wait=setTimeout(look,5000)})
    void look()
    return()=>{live=false;clearTimeout(wait)}
  },[api,capture])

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
  const preview = useTimelinePicture(current)
  const {display, shown} = preview
  const firstFrame = !!display || !!problem || !!place && !current
  useLayoutEffect(() => { onFirstFrame?.(firstFrame) }, [firstFrame, onFirstFrame])
  // Measure only while waiting for a different picture. Idle reading time is not a frame gap.
  const waitingSince = useRef<number>(undefined)
  useLayoutEffect(() => {
    if (!nativeOverlay || !display) return
    const now = performance.now()
    if (waitingSince.current !== undefined) noteFrameGap(now - waitingSince.current)
    waitingSince.current = preview.pending ? now : undefined
  }, [nativeOverlay, display, preview.pending])
  // What was drawn and how the picture was made larger belong to the capture under them.
  useEffect(()=>{setDrawing(false);setView(PICTURE_AT_REST)},[current?.id])
  /** Only a capture with a picture can be made larger: one with only its text has nothing to look at. */
  const canZoom = !!current?.picture && shown === current.id
  const beforeSearch=useRef<Moment>(undefined)
  const showSearch=()=>{
    playback.current?.interrupt('modal')
    setPanels(all=>[...all.filter(one=>one!=='conversation'),'conversation'])
    dialog.current?.querySelector<HTMLElement>('.timeline-conversation-panel textarea,.timeline-conversation-panel input')?.focus()
  }
  const togglePanel=(name:TimelinePanel)=>{
    // A panel over the picture takes it over; the Timeline stays where it is.
    if(!panels.includes(name))playback.current?.interrupt('modal')
    setPanels(all=>all.includes(name)?all.filter(one=>one!==name):name==='conversation'?[...all,name]:[...all.filter(one=>one==='conversation'),name])
  }
  /** Where the picture lies and how large it is at its actual size, as the screen shows it now. */
  const viewBounds=(zoom:number)=>{
    const picture=dialog.current?.querySelector<HTMLElement>('.timeline-picture')?.getBoundingClientRect()
    const area=stage.current?.getBoundingClientRect()
    if(!picture||!area||!(picture.width>0&&picture.height>0&&area.width>0&&area.height>0))return undefined
    return {picture:{width:picture.width/zoom,height:picture.height/zoom},stage:{width:area.width,height:area.height}}
  }
  const changeZoom=(direction:1|-1)=>setView(now=>zoomStep(now,direction,viewBounds(now.zoom)))
  const moveBy=(dx:number,dy:number)=>setView(now=>moveView(now,dx,dy,viewBounds(now.zoom)))
  const onStagePointerDown=(event:PointerEvent<HTMLDivElement>)=>{
    if(event.button||drawing||view.zoom<=1)return
    // Only the picture itself moves. The panels and the controls over it do their own work.
    if(event.target instanceof Element&&event.target.closest('button,input,textarea,select,a,[contenteditable],[data-timeline-panel],.timeline-dock,.timeline-header,.timeline-draw'))return
    dragging.current={x:event.clientX,y:event.clientY,view}
    event.currentTarget.setPointerCapture?.(event.pointerId)
  }
  const onStagePointerMove=(event:PointerEvent<HTMLDivElement>)=>{
    const from=dragging.current
    if(!from)return
    setView(moveView(from.view,event.clientX-from.x,event.clientY-from.y,viewBounds(from.view.zoom)))
  }
  const onStagePointerUp=()=>{dragging.current=undefined}
  /** Deletes a capture and goes to the nearest one that is left. */
  const deleteFrame = (frame: TimelineFrame) => {
    const again = () => goTo(frame.at, found => ({ index: nearestFrame(found, frame.at) }))
    return api.remove(frame.id).then(again, error => setProblem({ error, again }))
  }
  const pictureMenu = useContextMenu(() => {
    const frame = display
    if (!frame) return []
    return [
      { id: 'copy-text', label: t('Copy text'), disabled: !frame.text.trim(), run: () => { void copyText(frame.text) } },
      { id: 'ask', label: t('Ask about this'), disabled: !frame.text.trim() || !takeMark.current, run: () => { void takeMark.current?.().then(taken => { if (taken) showSearch() }) } },
      { id: 'delete', label: t('Delete'), run: () => { void deleteFrame(frame) } },
    ]
  })
  // What was drawn belongs to the picture under it.
  useEffect(()=>setDrawing(false),[current?.id,shown])
  const atNewest = !newer && index === frames.length - 1
  useEffect(() => { if (workspaceKey && current) noteTimelineMoment(workspaceKey, atNewest ? undefined : { id: current.id, time: current.at }) }, [workspaceKey, current?.id, current?.at, atNewest])
  const hasFrame = !!current
  useLayoutEffect(() => {
    if (hasFrame && strip.current?.clientWidth) setWidth(strip.current.clientWidth)
  }, [hasFrame])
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
  /** A moment chosen on the rail: the nearest capture that is loaded. */
  const scrubRail = (at: number) => { playback.current?.interrupt('drag'); select((_, all) => nearestFrame(all, at)) }
  /** One capture further for the playback; false at the end of the loaded window, which stops it. */
  playStep.current = direction => {
    const by = direction === 'older' ? -1 : 1
    if (!place) return false
    const next = place.index + by
    if (next < 0 || next >= place.history.frames.length) return false
    select(at => at + by)
    return true
  }
  playCanStep.current = direction => {
    const by = direction === 'older' ? -1 : 1
    const next = (place?.index ?? 0) + by
    return !!place && next >= 0 && next < place.history.frames.length
  }
  useEffect(() => {
    const controller = createTimelinePlayback({
      step: direction => playStep.current(direction),
      canStep: direction => playCanStep.current(direction),
      reducedMotion: () => reducedMotionPreferred(),
      onChange: status => setPlaying(status.state === 'playing'),
    })
    playback.current = controller
    // Hidden or minimized, the Timeline does not move on by itself.
    const hidden = () => { if (document.visibilityState === 'hidden') controller.interrupt('hidden') }
    document.addEventListener('visibilitychange', hidden)
    return () => { document.removeEventListener('visibilitychange', hidden); controller.dispose(); playback.current = undefined }
  }, [])
  /** Applies a change of the screen recording, as Reprise's record button does in its top bar. */
  const changeCapture = (change: { on: boolean } | { paused: boolean }) => {
    if (typeof api.changeCapture !== 'function' || captureBusy) return
    setCaptureBusy(true)
    api.changeCapture(change).then(next => { if (open.current) setCaptureStatus(next) }).catch(() => undefined).finally(() => { if (open.current) setCaptureBusy(false) })
  }
  // The native overlay may only switch the recording on (the switch of an empty Timeline); pausing is in the app.
  const canChangeCapture = typeof api.changeCapture === 'function' && !!captureStatus?.supported && (!nativeOverlay || captureStatus.state === 'off' || captureStatus.why === 'scope')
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
  /** Goes to the moment the calendar chose, and says when nothing was captured on that day. */
  const goToMoment = (at: number) => {
    const date = new Date(at)
    const start = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()
    const end = new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1).getTime()
    goTo(at, found => {
      const { found: any } = frameOfDay(found, start, end)
      return { index: nearestFrame(found, at), note: any ? '' : t('Nothing was captured on that day. This is the nearest moment.') }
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
        && target.closest('[data-timeline-conversation],.timeline-draw,.timeline-draw-tools,.timeline-tools,.timeline-said,.timeline-text-panel,.timeline-empty,.timeline-lookup,.timeline-screen .timeline-text,[role="alert"],button,input,textarea,select,[contenteditable]'))return
      event.preventDefault()
      playback.current?.interrupt('scroll')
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
  /** The loaded captures on the continuous axis of the rail, and the moments the calendar marks. */
  const railEntries = useMemo(() => frames.map(entryOfFrame), [frames])
  const recorded = useMemo(() => frames.map(frame => frame.at), [frames])
  const onPointerDown = (event: PointerEvent) => {
    if (event.button) return
    playback.current?.interrupt('drag')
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
  const foundMoment=(hit:RecordSearchHit)=>{
    if(current)beforeSearch.current=heard??{id:current.id,at:current.at}
    setPanels(all=>all.filter(one=>one!=='conversation'))
    focusTimeline()
    goToCapture(momentOf(hit))
  }
  const focusTimeline = () => {
    const control = current ? strip.current : dialog.current?.querySelector<HTMLButtonElement>('[data-timeline-close]')
    control?.focus()
  }
  const back=()=>{
    if(drawing){setDrawing(false);return}
    const previous=beforeSearch.current
    if(previous&&!panels.includes('conversation')){
      beforeSearch.current=undefined
      goToCapture(previous)
    }else if(panels.length){
      if(panels.at(-1)==='conversation')focusTimeline()
      setPanels(all=>all.slice(0,-1))
    }else tryClose()
  }
  const onKeyDown = (event: KeyboardEvent) => {
    if (isImeEvent(event)) return
    // The calendar keeps the keys that move around it, and Escape closes it before the Timeline.
    if (calendarOpen) {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); setCalendarOpen(false); dayButton.current?.focus(); return }
      if (event.target instanceof Element && event.target.closest('[data-timeline-calendar-anchor]')) return
    }
    // Not for Settings or anything else behind this.
    if (pressed(event,'timelineSearch')) {
      event.preventDefault();event.stopPropagation()
      if(!event.repeat)showSearch()
      return
    }
    if (pressed(event, 'close')) {
      event.preventDefault(); event.stopPropagation()
      // A panel over the picture closes first, and the Timeline last.
      if (!event.repeat) back()
      return
    }
    if (localShortcut && matchesShortcut(event.nativeEvent,shortcut,isApplePlatform())) { event.preventDefault(); event.stopPropagation(); if(!event.repeat)tryClose(); return }
    if (event.metaKey || event.ctrlKey || event.altKey || (event.target as HTMLElement).closest('input,[data-timeline-conversation],[data-timeline-rail]') || !current) return
    // A picture made larger is moved with the arrow keys, while the picture itself has the focus.
    if (!drawing && view.zoom > 1 && event.target instanceof Element && event.target.closest('[data-timeline-pan]')) {
      const by: Record<string, readonly [number, number]> = { ArrowLeft: [-60, 0], ArrowRight: [60, 0], ArrowUp: [0, -60], ArrowDown: [0, 60] }
      const step = by[event.key]
      if (step) { event.preventDefault(); event.stopPropagation(); moveBy(step[0], step[1]); return }
    }
    // The picture itself: larger, smaller, and back to its actual size. The same buttons are over the picture.
    if (!drawing && canZoom && (event.key === '+' || event.key === '=')) { event.preventDefault(); changeZoom(1); return }
    if (!drawing && canZoom && (event.key === '-' || event.key === '_')) { event.preventDefault(); changeZoom(-1); return }
    if (!drawing && canZoom && event.key === '0') { event.preventDefault(); setView(PICTURE_AT_REST); return }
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
  const pauseLabel = ({ reason }: SpacePause) => t(reason === 'permission' ? 'No screen recording permission' : reason === 'paused' ? 'Capture paused' : reason === 'incognito' ? 'Incognito' : 'Disk almost full')
  const pausedText = ({ from, until, reason }: SpacePause) => reason
    ? until === undefined ? t('No captures since {from} ({reason}).', { from: moment.format(from), reason: pauseLabel({ from, reason }) })
      : t('No captures from {from} to {until} ({reason}).', { from: moment.format(from), until: moment.format(until), reason: pauseLabel({ from, reason }) })
    : until === undefined ? t('The disk has been almost full since {from}, so Solum captures nothing until there is room.', { from: moment.format(from) })
    : t('The disk was almost full from {from} until {until}, so Solum captured nothing then.', { from: moment.format(from), until: moment.format(until) })
  /** After the newest capture there is no gap to name yet, so it is said above. */
  const edge = place?.history.pauses?.findLast(({ until = Infinity }) => !current || atNewest && until > current.at || !older && index === 0 && until <= current.at)
  const appName = (frame: Pick<TimelineFrame, 'app'>) => frame.app || t('Unknown app')

  const zoomed = view.zoom > 1 && canZoom
  const atRest = view.zoom === 1
  const hasChat = panels.includes('conversation'), hasSaid = panels.includes('said'), hasText = panels.includes('text')
  const chatHere = !!(workspaceKey && onExpandHome)
  const spokenControl = <button type="button" className="btn" aria-pressed={hasSaid} onClick={() => togglePanel('said')}><MessageSquareQuote aria-hidden="true"/>{t('What was said')}</button>
  const findMoment = <button type="button" className="btn" aria-pressed={hasChat} aria-label={t('Find a moment')} title={t('Find a moment')+' ('+fixedKey('timelineSearch')+')'} onClick={() => togglePanel('conversation')}><Search aria-hidden="true"/></button>

  return <dialog ref={dialog} className="timeline" aria-label={t('Timeline')} onKeyDown={onKeyDown} onCancel={event => { event.preventDefault(); if (calendarOpen) { setCalendarOpen(false); dayButton.current?.focus(); return } back() }}>
    {/* The picture lies over the whole window, in the place and the size the screen had. Everything else lies over it and takes no room from it. */}
    <div ref={stage} className="timeline-stage" data-has-picture={current ? '' : undefined} data-timeline-pan={zoomed ? '' : undefined}
      role={zoomed ? 'group' : undefined} tabIndex={zoomed ? 0 : undefined} aria-label={zoomed ? t('Move the picture while zoomed') : undefined}
      onPointerDown={onStagePointerDown} onPointerMove={onStagePointerMove} onPointerUp={onStagePointerUp} onPointerCancel={onStagePointerUp}>
      <div className="timeline-image-stage" aria-busy={!place && !problem}>
        {current ? <figure className="timeline-figure" aria-busy={preview.pending}>
            <div ref={pictureMenu.ref} onContextMenu={pictureMenu.onContextMenu} className="timeline-screen"><PictureCanvas preview={preview} view={view} drawing={drawing?{leave:()=>setDrawing(false),use:async mark=>{const taken=await takeMark.current?.(mark)??false;if(taken)setDrawing(false);return taken}}:undefined}/></div>
            {display && <figcaption className="timeline-caption"><time dateTime={new Date(display.at).toISOString()}>{full.format(display.at)}</time><AppMark frame={display}/><strong>{appName(display)}</strong><span className="timeline-title">{display.title}</span>
              {display.bookmarked && <Bookmark role="img" aria-label={t('Bookmarked')}/>}
              {openRecord&&<button type="button" className="btn" onClick={() => openRecord(display.id)}>{t('Open the record')}</button>}</figcaption>}
          </figure>
          : place ? <div className="timeline-empty">
              <h3>{t(capture ? 'No captures yet' : 'No captures')}</h3>
              {capture
                ? <RecordingOffer settingsLink={!nativeOverlay} stored={goToNewest}/>
                : <p>{t('Solum cannot capture the screen of this computer. Captures from an import or a backup appear here.')}</p>}
            </div>
          : null}
      </div>
    </div>
    <div className="timeline-header">
      <h2 className="sr-only">{t('Timeline')}</h2>
      {current && captureStatus?.supported && <RecordingControls capture={captureStatus} busy={captureBusy} onChangeCapture={canChangeCapture ? changeCapture : undefined} meeting={meetingStep} onToggleMeeting={meetingStep !== 'off' ? () => recorder.stop() : undefined}/>}
      <span className="timeline-tools">
        {onFreeze && <button type="button" className="btn" title={t('Freeze the screen now, draw on it, and ask about a part of it.')} onClick={onFreeze}><Pencil aria-hidden="true"/>{t('Freeze screen')}</button>}
        {!current && heard && spokenControl}
        {!current && place && findMoment}
        {current && <>
          <button type="button" className="icon" aria-label={t('Zoom out')} title={t('Zoom out')} disabled={!canZoom || atRest} onClick={() => changeZoom(-1)}><ZoomOut/></button>
          <span className="timeline-zoom-level" aria-hidden="true">{Math.round(view.zoom * 100)}%</span>
          <button type="button" className="icon" aria-label={t('Zoom in')} title={t('Zoom in')} disabled={!canZoom || view.zoom >= ZOOM_STEPS[ZOOM_STEPS.length - 1]} onClick={() => changeZoom(1)}><ZoomIn/></button>
          <button type="button" className="icon" aria-label={t('Actual size')} title={t('Actual size')} disabled={!canZoom || atRest} onClick={() => setView(PICTURE_AT_REST)}><Scan/></button>
        </>}
        <button type="button" className="icon" data-timeline-close aria-label={t('Close')} title={t('Close') + ' (Esc)'} onClick={tryClose}><X/></button>
        {display && <TimelineMoreMenu onDelete={() => { void deleteFrame(display) }}/>}
      </span>
    </div>
    <p className="timeline-note" role="status">{[note, edge && pausedText(edge)].filter(Boolean).join(' ')}</p>
    {!!problem && <div className="refresh-error" role="alert"><span>{t('The timeline could not be loaded.')} {errorMessage(problem.error)}</span><button type="button" className="btn" onClick={problem.again}>{t('Retry')}</button></div>}
    {hasSaid && <section className="timeline-said" data-timeline-panel aria-label={t('What was said')}>
      <h3>{t('What was said')}</h3>
      {(heard || display) && <Said key={(heard ?? display)!.id} at={(heard ?? display)!.at} line={heard?.id} back={heard && display && (() => { setHeard(undefined); setNote('') })}/>}
    </section>}
    {hasText && <section className="timeline-text-panel" data-timeline-panel aria-label={t('Text on this screen')}>
      <h3>{t('Text on this screen')}</h3>
      {display?.text.trim() ? <><div className="timeline-text">{display.text}</div><CopyTextButton text={display.text}/></> : <p className="muted">{t('No text')}</p>}
    </section>}
    <div className="timeline-conversation-panel" data-timeline-panel hidden={!hasChat}>
      {chatHere?<TimelineConversation workspaceKey={workspaceKey!} onExpandHome={onExpandHome!} nativeOverlay={nativeOverlay} beforeClose={beforeClose} identity={identity} policyLocalOnly={policyLocalOnly} modelChoices={modelChoices} modelDefault={modelDefault} pictureChoice={pictureChoice}
        visible={hasChat} go={foundMoment} openRecord={nativeOverlay?undefined:openRecord} openSource={door}
        takeMark={takeMark} drawing={drawing} onDraw={setDrawing}
        moment={display&&{id:display.id,text:!!display.text.trim(),picture:shown===display.id,name:[time.format(display.at),display.app].filter(Boolean).join(' · ')}} onAsking={setAnswering}/>:hasChat&&<TimelineSearch go={foundMoment}/>}
    </div>
    <div className="timeline-dock" hidden={!current}>
      <div className="timeline-dock-bar">
        <span className="timeline-panels">
          {findMoment}
          {spokenControl}
          <button type="button" className="btn" aria-pressed={hasText} onClick={() => togglePanel('text')}><ScanText aria-hidden="true"/>{t('Text on this screen')}</button>
        </span>
        <span className="timeline-tools">
          <span ref={calendarAnchor} className="timeline-day-anchor" data-timeline-calendar-anchor="">
            <button ref={dayButton} type="button" className="btn" aria-label={t('Go to a day')} aria-haspopup="dialog" aria-expanded={calendarOpen} onClick={() => setCalendarOpen(open => !open)}>
              <CalendarDays aria-hidden="true"/>{current ? localDay(current.at) : ''}
            </button>
            {calendarOpen && <TimelineCalendarPopover value={current?.at ?? Date.now()} recorded={recorded} onJump={at => { setCalendarOpen(false); goToMoment(at) }}/>}
          </span>
          <button type="button" className="btn" onClick={() => jump(-JUMP_MS)} aria-disabled={!current} title={t('30 seconds back') + ' (' + fixedKey('jumpBack') + ')'}><ChevronLeft/>{t('30 s')}</button>
          <PlaybackButton playing={playing} disabled={!current} onToggle={() => { playback.current?.toggle() }}/>
          <button type="button" className="btn" onClick={() => jump(JUMP_MS)} aria-disabled={!current} title={t('30 seconds on') + ' (' + fixedKey('jumpOn') + ')'}>{t('30 s')}<ChevronRight/></button>
          <button type="button" className="btn" onClick={() => { playback.current?.pause('user'); goToNewest() }}>{t('Newest')}</button>
        </span>
      </div>
    {current && <TimelineRail entries={railEntries} current={current.at} width={width} locale={locale} railRole="group" label={t('Timeline')} onScrub={scrubRail} onStep={direction => select(at => at + direction)}/>}
    <div ref={strip} className="timeline-strip" data-moving={moving || undefined} role="slider" tabIndex={frames.length?0:-1} aria-disabled={!frames.length} aria-label={t('Captured moments')} aria-valuemin={0} aria-valuemax={Math.max(0, frames.length - 1)} aria-valuenow={index}
      aria-valuetext={current ? full.format(current.at) + ', ' + appName(current) + ', ' + current.title : ''}
      onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={() => { drag.current = undefined; settle() }}>
      {items.map(item => {
        if (item.kind === 'gap') return <span key={'gap ' + frames[item.after]!.id} className="timeline-gap" style={{ '--x': item.x + 'px' } as CSSProperties} title={item.pause ? pausedText(item.pause) : t('Nothing was captured here: Solum or its screen capture was off, nothing changed on the screen, or it was left out by your privacy rules.')}>{[item.pause && pauseLabel(item.pause), (!item.pause || item.ms > SIZES.gapMs) && t('{time} without captures', { time: span(item.ms) })].filter(Boolean).join(': ')}</span>
        const frame = frames[item.index]!
        return <div key={frame.id} className="timeline-frame" data-current={item.index === index || undefined} style={{ '--x': item.x + 'px', '--app': appLook(frame.app, frame.bundleId).color } as CSSProperties} title={appName(frame)}>
          <div className="timeline-small"><FramePicture frame={frame} thumbnail={thumbnail}/></div>
          <span><AppMark frame={frame}/><time>{time.format(frame.at)}</time></span>
        </div>
      })}
    </div>
    <footer className="muted"><span><kbd>←</kbd> <kbd>→</kbd> {t('one capture')}</span><span><kbd>{fixedKey('jumpBack')}</kbd> <kbd>{fixedKey('jumpOn')}</kbd> {t('30 seconds')}</span><span><kbd>{formatShortcut(shortcut, isApplePlatform())}</kbd> {t('Close')}</span></footer>
    </div>
    <MemoryEdgeGlow active={openingGlow || answering} className="timeline-edge-glow"/>
  </dialog>
}
