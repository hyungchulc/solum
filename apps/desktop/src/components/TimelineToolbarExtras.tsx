import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Check, Circle, CirclePause, CirclePlay, CircleStop, Copy, Download, Ellipsis, ImageDown, Mic, Pause, Play, Settings, Trash2 } from 'lucide-react'
import type { CaptureStatus } from '../../../../packages/core/src/capture/captureConsent'
import { copyText, type Translate } from '../contextMenus'
import { useI18n } from '../i18n'
import { NEEDS_PERMISSION, PREPARING } from './ScreenRecording'

/**
 * The Timeline controls that Reprise keeps beside its picture: the auto-play button, the Copy button of the
 * screen text, the recording chip and toggle, and the More menu (Reprise `ExplorerComponents.swift:11-30`,
 * `MemoryExplorerView.swift:71-79, 233-248, 475-483, 512-531`). They are standalone, take their actions as
 * callbacks, and every text comes from the existing catalogs, so they can be tested and moved without the
 * Timeline around them.
 */

/** How long "Copied" stays on the Copy button, as the other Copy buttons of the app do. */
export const COPY_FEEDBACK_MS = 2000

/** The words of the state of the recording of the screen, as the Timeline header says it. */
const CAPTURE_WORDS = { off: 'Off', paused: 'Capture paused', waiting: 'Waiting', recording: 'Recording the screen' } as const

export function captureWords(status: Pick<CaptureStatus, 'state' | 'why'>, t: Translate): string {
  return t(status.why === 'permission' ? NEEDS_PERMISSION : status.why === 'preparing' ? PREPARING : CAPTURE_WORDS[status.state])
}

type CaptureChange = { on: boolean } | { paused: boolean }

/** What the record button of the chip does next, or nothing while the recorder cannot be changed from here. */
function captureAction(capture: CaptureStatus): CaptureChange | undefined {
  if (capture.state === 'recording') return { paused: true }
  if (capture.state === 'paused') return { paused: false }
  if (capture.state === 'off' || capture.why === 'scope') return { on: true }
  return undefined
}

/** Copies the text of the screen, and says whether it went to the clipboard. */
export async function copyScreenText(text: string, write: (text: string) => Promise<boolean> = copyText): Promise<boolean> {
  if (!text.trim()) return false
  try { return await write(text) } catch { return false }
}

/** Reprise's "Copy Text" of the screen text panel: copies the text and shows "Copied" for a moment. */
export function CopyTextButton({ text, copy = copyText, className = 'btn' }: {
  text: string
  /** How the text is put on the clipboard. Tests give their own. */
  copy?: (text: string) => Promise<boolean>
  className?: string
}) {
  const { t } = useI18n()
  const [result, setResult] = useState<'copied' | 'failed'>()
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => { setResult(undefined) }, [text])
  useEffect(() => () => clearTimeout(timer.current), [])
  const empty = !text.trim()
  const label = result === 'copied' ? t('Copied') : result === 'failed' ? t('Select and copy manually') : t('Copy text')
  return <button type="button" className={className} disabled={empty} onClick={() => {
    void copyScreenText(text, copy).then(ok => {
      setResult(ok ? 'copied' : 'failed')
      clearTimeout(timer.current)
      timer.current = setTimeout(() => setResult(undefined), COPY_FEEDBACK_MS)
    })
  }}>
    {result === 'copied' ? <Check aria-hidden="true"/> : <Copy aria-hidden="true"/>}
    <span aria-live="polite">{label}</span>
  </button>
}

/** Reprise's play button of the memories: the Timeline moves on by itself while it is pressed. */
export function PlaybackButton({ playing, disabled = false, onToggle }: { playing: boolean; disabled?: boolean; onToggle: () => void }) {
  const { t } = useI18n()
  const label = playing ? t('Pause') : t('Play the captures')
  return <button type="button" className="icon" aria-label={label} title={label} disabled={disabled} onClick={onToggle}>
    {playing ? <Pause aria-hidden="true"/> : <Play aria-hidden="true"/>}
  </button>
}

/** What the microphone recording is doing (`recorder.get().step`). */
export type MeetingStep = 'off' | 'starting' | 'recording' | 'paused' | 'ending'

export interface RecordingControlsProps {
  /** How the recording of the screen stands. Nothing is shown on a computer that cannot record it. */
  capture?: CaptureStatus
  /** A change is on its way to the recorder; the buttons wait. */
  busy?: boolean
  /** Applies a change the way `api.changeCapture` takes it. Without it the chip shows the state alone. */
  onChangeCapture?: (change: CaptureChange) => void
  /** How the microphone recording stands. */
  meeting?: MeetingStep
  /** Starts or ends the meeting recording. Left out where there is nowhere to start one. */
  onToggleMeeting?: () => void
}

/** Reprise's recording controls at the top of the Timeline: the state and the toggle of the screen recording, and the microphone. */
export function RecordingControls({ capture, busy = false, onChangeCapture, meeting, onToggleMeeting }: RecordingControlsProps) {
  const { t } = useI18n()
  const shown = capture?.supported ? capture : undefined
  const action = shown ? captureAction(shown) : undefined
  const chip = shown ? captureWords(shown, t) : ''
  const captureLabel = !shown ? ''
    : shown.state === 'recording' ? t('Pause capture')
    : shown.state === 'paused' ? t('Resume capture')
    : shown.why === 'scope' ? t('Record the whole screen')
    : action ? t('Record the screen')
    : chip
  const CaptureIcon = shown?.state === 'recording' ? CirclePause : shown?.state === 'paused' ? CirclePlay : Circle
  const step = meeting ?? 'off'
  const meetingOn = step === 'recording' || step === 'paused'
  const meetingBusy = step === 'starting' || step === 'ending'
  const meetingLabel = meetingBusy ? t(step === 'ending' ? 'Keeping the recording…' : 'Starting the recording…') : meetingOn ? t('End the recording') : t('Record a meeting')
  const MeetingIcon = meetingOn ? CircleStop : Mic
  if (!shown && !onToggleMeeting) return null
  // While it records as it should, one red sign says so. Anything else is said in words.
  const quiet = shown?.state === 'recording'
  return <>
    {shown && <span className="timeline-capture" data-state={shown.state} title={chip}>{!(quiet && onChangeCapture) && <span className="recording-dot" aria-hidden="true"/>}<span className={quiet ? 'sr-only' : undefined}>{chip}</span></span>}
    {shown && onChangeCapture && <button type="button" className="icon timeline-recording" data-active={shown.state === 'recording' ? '' : undefined} aria-label={captureLabel} title={captureLabel} disabled={busy || !action} onClick={() => { if (action) onChangeCapture(action) }}><CaptureIcon aria-hidden="true"/></button>}
    {onToggleMeeting && <button type="button" className="icon timeline-recording" data-active={meetingOn ? '' : undefined} aria-label={meetingLabel} title={meetingLabel} disabled={busy || meetingBusy} onClick={onToggleMeeting}><MeetingIcon aria-hidden="true"/></button>}
  </>
}

export interface TimelineMoreActions {
  /** Import pictures into the Timeline, as Reprise's "Import Images…". */
  onImport?: () => void
  /** Export the captures, as Reprise's "Export All Memories…". */
  onExport?: () => void
  /** Delete the capture that is shown. */
  onDelete?: () => void
  deleteDisabled?: boolean
  onSettings?: () => void
}

interface MenuItem { id: string; label: string; icon: ReactNode; run: () => void; disabled?: boolean }

/** Reprise's More menu at the top of the Timeline: import, export, delete and settings, each as a callback slot. */
export function TimelineMoreMenu({ onImport, onExport, onDelete, deleteDisabled = false, onSettings }: TimelineMoreActions) {
  const { t } = useI18n()
  const [open, setOpen] = useState(false)
  const root = useRef<HTMLDivElement>(null), trigger = useRef<HTMLButtonElement>(null), menu = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const away = (event: Event) => { if (root.current && event.target instanceof Node && !root.current.contains(event.target)) setOpen(false) }
    document.addEventListener('pointerdown', away)
    return () => document.removeEventListener('pointerdown', away)
  }, [open])
  useEffect(() => {
    if (open) menu.current?.querySelector<HTMLButtonElement>('[role="menuitem"]:not(:disabled)')?.focus()
  }, [open])
  const items: MenuItem[] = []
  if (onImport) items.push({ id: 'import', label: t('Import'), icon: <ImageDown aria-hidden="true"/>, run: onImport })
  if (onExport) items.push({ id: 'export', label: t('Export everything'), icon: <Download aria-hidden="true"/>, run: onExport })
  if (onDelete) items.push({ id: 'delete', label: t('Delete'), icon: <Trash2 aria-hidden="true"/>, run: onDelete, disabled: deleteDisabled })
  if (onSettings) items.push({ id: 'settings', label: t('Settings'), icon: <Settings aria-hidden="true"/>, run: onSettings })
  if (!items.length) return null
  return <div className="timeline-more" ref={root} onKeyDown={event => {
    // Esc closes the menu first, and only then what lies under it.
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); setOpen(false); trigger.current?.focus() }
  }}>
    <button ref={trigger} type="button" className="icon" aria-haspopup="menu" aria-expanded={open} aria-label={t('More')} title={t('More')} onClick={() => setOpen(value => !value)}><Ellipsis aria-hidden="true"/></button>
    {open && <div ref={menu} className="timeline-more-menu" role="menu" aria-label={t('More')}>
      {items.map(item => <button key={item.id} type="button" role="menuitem" className="btn" disabled={item.disabled} onClick={() => { setOpen(false); item.run() }}>
        {item.icon}<span>{item.label}</span>
      </button>)}
    </div>}
  </div>
}
