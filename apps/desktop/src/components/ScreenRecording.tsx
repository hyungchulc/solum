import { onWindowFocus } from '../windowFocus'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { CaptureStatus, CaptureWait } from '../../../../packages/core/src/capture/captureConsent'
import { SCREEN_SETTINGS } from '../devicePermissions'
import { useI18n, type MessageKey } from '../i18n'
import { useApi } from '../workspace'
import { Row } from './settingsParts'
import { StatusPill, useAction, type ViewProps } from './ui'

const EVERY = 3000
/** Beside every switch, so that nobody says yes without it. */
export const RECORDING: MessageKey = 'Every few seconds, Solum keeps a picture of the whole screen that you are using and the text in it, in your workspace on this computer, until you delete it or for the days that you set under Advanced. Never kept: sound, excluded apps and, unless you change that, anything while an app reports a password field. Keys and passwords that it recognizes are taken out of the text, but not out of the picture. The recording sends nothing by itself. An AI that you ask later can get what fits, as from your other records.'
/** Asked once of a workspace that recorded the window in front before the whole screen was recorded (issue 955). */
export const SCOPE_WAIT: MessageKey = 'So far Solum kept a picture of one window. To go on, it needs your yes once to recording the whole screen that you are using.'
export const ALLOW_SCREEN: MessageKey = 'Record the whole screen'
export const NEEDS_PERMISSION: MessageKey = 'Recording needs your permission'
export const FIRST_CAPTURE: MessageKey = 'Solum does not record itself. Switch to another app for the first capture.'
export const PREPARING: MessageKey = 'Getting text recognition ready. This can take a minute or two the first time.'
const WHY: Record<CaptureWait, MessageKey> = {
  starting: 'It is starting.',
  preparing: PREPARING,
  permission: 'macOS does not allow it yet.',
  incognito: 'Solum is incognito. It goes on when you leave that.',
  disk: 'The disk is almost full. It goes on when there is room.',
  helper: 'The part of the app that looks at the screen does not answer. Solum tries it again by itself.',
  scope: SCOPE_WAIT,
}
export const SCREEN_HOW: MessageKey = 'Switch Solum on in System Settings, under Screen Recording. If it is on there already, as after an update, switch it off and on again. If macOS wants to open Solum again, let it.'

/** How it stands, looked at again while it is on the screen, and the switch. Only solumd knows whether it records. */
function useRecording(first?: CaptureStatus, refresh?: ViewProps['refresh'], shell = false) {
  const api = useApi(), [status, setStatus] = useState(first), { busy, error, run } = useAction(refresh)
  /** An answer from before the last change says nothing any more. */
  const change = useRef(0), latest = useRef(first)
  const take = async (look: Promise<CaptureStatus>) => {
    const mine = change.current, next = await look
    if (mine === change.current) { latest.current = next; setStatus(next) }
    return next
  }
  const act = (key: string, step: () => Promise<CaptureStatus>) => run(key, () => { change.current++; return take(step()) })
  useEffect(() => {
    let gone = false, turn = 0, wait: ReturnType<typeof setTimeout> | undefined
    const look = (probe = false, initial = false) => {
      const mine = ++turn
      clearTimeout(wait)
      void take(probe ? api.capturePermission(false) : api.capture()).catch(() => undefined).then(next => {
        if (gone || mine !== turn || next?.supported === false) return
        if (initial && !shell && next && next.permission !== 'allowed') look(true)
        else wait = setTimeout(() => look(), shell ? 10_000 : EVERY)
      })
    }
    // A fresh process sees changes that the running helper may not see. A permission dialog does its own check.
    const back = () => {
      const seen = latest.current
      if (!seen?.supported || shell && (seen.why !== 'permission' || document.querySelector('dialog[open]'))) return
      change.current++
      look(true)
    }
    look(false, true)
    const stopFocus = onWindowFocus(back)
    return () => { gone = true; change.current++; clearTimeout(wait); stopFocus() }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, shell])
  return {
    status, busy: !!busy, error,
    turn: (on: boolean) => act('turn', async () => {
      const next = await api.changeCapture({ on })
      return on && next.permission !== 'allowed' ? api.capturePermission(true) : next
    }),
    pause: (paused: boolean) => act('pause', () => api.changeCapture({ paused })),
    ask: () => act('ask', () => api.capturePermission(true)),
  }
}

export function RecordingState({ status: { state, why } }: { status: CaptureStatus }) {
  const { t } = useI18n()
  return <StatusPill tone={state === 'recording' ? 'success' : state === 'waiting' && why !== 'starting' ? 'warning' : 'neutral'}>{t(why === 'permission' ? NEEDS_PERMISSION : ({ off: 'Off', paused: 'Capture paused', waiting: 'Waiting', recording: 'Recording the screen' } as const)[state])}</StatusPill>
}

/** The switch and all that belongs to it. `children` is what else can be set for it. */
export function ScreenRecording({ first, children, refresh }: { first: CaptureStatus; children: ReactNode; refresh?: ViewProps['refresh'] }) {
  const { t, locale } = useI18n(), { status = first, busy, error, turn, pause, ask } = useRecording(first, refresh)
  if (!status.supported) return <Row label={t('Record the screen')} hint={t('Only the Mac app can record the screen.')}><span className="muted">{t('Not on this computer')}</span></Row>
  const on = status.state !== 'off'
  const last = status.last && t('Last capture: {time}', { time: new Intl.DateTimeFormat(locale, { hour: 'numeric', minute: '2-digit', second: '2-digit' }).format(new Date(status.last)) })
  return <>
    <Row label={t('Record the screen')} id="capture-switch" hint={[status.why && t(WHY[status.why]), last || status.state === 'recording' && t(FIRST_CAPTURE)].filter(Boolean).join(' ') || t('Off until you switch it on. After that it also goes on when Solum starts again.')}>
      <RecordingState status={status}/>
      <button id="capture-switch" type="button" role="switch" className="mac-switch" aria-label={t('Record the screen')} aria-checked={on} disabled={busy} onClick={() => void turn(!on)}><span/></button>
    </Row>
    {on && status.why !== 'scope' && status.why !== 'permission' && <Row label={t('Pause')} hint={t('It stays so until you go on, also after Solum starts again. The menu bar has the same button.')}>
      <button type="button" className="btn" disabled={busy} onClick={() => void pause(status.state !== 'paused')}>{t(status.state === 'paused' ? 'Resume capture' : 'Pause capture')}</button>
    </Row>}
    {status.why === 'scope' && <Row label={t(ALLOW_SCREEN)}>
      <button type="button" className="btn primary" disabled={busy} onClick={() => void turn(true)}>{t(ALLOW_SCREEN)}</button>
    </Row>}
    <Row label={t('Permission of macOS')} hint={t(status.permission === 'missing' ? SCREEN_HOW : 'macOS gives it to Solum together with the programs that Solum starts, such as AI programs and your tools. After an update it can ask again.')}>
      <StatusPill tone={status.permission === 'allowed' ? 'success' : on && status.permission === 'missing' ? 'warning' : 'neutral'}>{t(({ allowed: 'Allowed', missing: 'Not allowed', unknown: 'Unknown' } as const)[status.permission])}</StatusPill>
      {status.permission !== 'allowed' && <><button type="button" className="btn" disabled={busy} onClick={() => void ask()}>{t('Ask macOS')}</button>
        <a className="btn" href={SCREEN_SETTINGS}>{t('Open System Settings')}</a></>}
    </Row>
    {children}
    {error && <p role="alert" className="settings-hint">{error}</p>}
  </>
}

/** Where the captures would be: the same switch, as long as there are none. */
export function RecordingOffer({ settingsLink, stored }: { /** Only the main window can open the System Settings. */ settingsLink: boolean; stored: () => void }) {
  const { t } = useI18n(), { status, busy, error, turn, ask } = useRecording(), last = status?.last
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { if (last) stored() }, [last])
  if (!status?.supported) return status ? <p>{t('Only the Mac app can record the screen.')}</p> : null
  if (status.state === 'off') return <RecordingSetup busy={busy} start={() => void turn(true)} error={error}/>
  const missing = status.why === 'permission'
  return <>
    {missing && <strong>{t(NEEDS_PERMISSION)}</strong>}
    <p role="status">{t(status.state === 'recording' ? FIRST_CAPTURE : status.state === 'paused' ? 'Capture paused' : missing ? SCREEN_HOW : WHY[status.why!])}</p>
    {status.why === 'scope' && <button type="button" className="btn primary" disabled={busy} onClick={() => void turn(true)}>{t(ALLOW_SCREEN)}</button>}
    {missing && <><button type="button" className="btn" disabled={busy} onClick={() => void ask()}>{t('Ask macOS')}</button>{settingsLink && <> <a className="btn" href={SCREEN_SETTINGS}>{t('Open System Settings')}</a></>}</>}
    {error && <p role="alert">{error}</p>}
  </>
}

function RecordingSetup({ busy, start, error }: { busy: boolean; start: () => void; error?: string }) {
  const { t } = useI18n(), [open, setOpen] = useState(false)
  return <>
    <button type="button" className="btn" aria-expanded={open} onClick={() => setOpen(value => !value)}>{t('Set up screen recording')}</button>
    {open && <>
      <p className="recording-disclosure">{t(RECORDING)}</p>
      <button type="button" className="btn primary" disabled={busy} onClick={start}>{t('Record the screen')}</button>
    </>}
    {error && <p role="alert">{error}</p>}
  </>
}

/** The shell reads the small status route only. A blocked recorder must stay visible outside Settings. */
export function CaptureNotice({ first, openSettings }: { first: CaptureStatus; openSettings: () => void }) {
  const { t } = useI18n(), { status = first } = useRecording(first, undefined, true)
  const { state, why } = status
  if (!status.supported || state !== 'waiting' || !why || why === 'starting' || why === 'incognito' || why === 'disk') return null
  return <div className="refresh-notice" role="status">
    <span>{t(why === 'permission' ? NEEDS_PERMISSION : WHY[why])}</span>
    {why !== 'preparing' && <button type="button" className="btn" onClick={openSettings}>{t('Open the settings for it')}</button>}
  </div>
}
