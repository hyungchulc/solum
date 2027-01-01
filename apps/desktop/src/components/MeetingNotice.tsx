import { useEffect, useRef, useState } from 'react'
import type { MeetingWatchStatus } from '../../../../packages/core/src/meetings/meetingWatch'
import { useI18n } from '../i18n'
import { nativeNotices } from '../nativeNotices'
import { microphone } from '../microphone'
import { recorder } from '../recorder'
import { useApi } from '../workspace'
import { useRecorder } from './RecordingBar'

/** While Solum looks for calls or records, and else, so that a change in another window is seen too. */
const EVERY = 3000, RARELY = 15_000

/**
 * What solumd says of a call: offers to record it, begins by itself where the user has said so, and ends that or offers the end. The
 * recording is the same as any other one of this window, with the same bar and the same Stop.
 */
export function MeetingNotice({ begin }: { /** `own` is the call for a recording that nobody has pressed for. */ begin: (app: string, own?: string) => void }) {
  const { t, locale } = useI18n(), api = useApi(), { step, own } = useRecorder()
  const [status, setStatus] = useState<MeetingWatchStatus>(), [left, setLeft] = useState('')
  /** The call that was there while this recording was made. Only its end says something about the recording. */
  const [during, setDuring] = useState('')
  const wake = useRef<() => void>(undefined), told = useRef(''), beginNow = useRef(begin)
  const press = useRef<(id: string, app?: string) => void>(undefined)
  beginNow.current = begin
  useEffect(() => {
    let gone = false, wait: ReturnType<typeof setTimeout> | undefined, asked = 0
    /** Of the newest question only. An older answer can still have a call that was decided meanwhile. */
    const take = (next: MeetingWatchStatus, mine: number) => { if (!gone && mine === asked) { setStatus(next); follow(next) } }
    const decide = (id: string, what: 'record' | 'own' | 'no') => { const mine = ++asked; return api.decideMeeting(id, what).then(next => { take(next, mine); return !gone }, () => false) }
    const follow = ({ call }: MeetingWatchStatus) => {
      const { step: now, own } = recorder.get()
      if (own && (call?.id !== own || call.state === 'over') && now !== 'off' && now !== 'ending') recorder.stop()
      if (call && (call.state === 'ask' || call.state === 'own') && now === 'off' && told.current !== call.id) {
        told.current = call.id
        // Says nothing of the call, and only where the user has allowed notifications.
        if (!document.hasFocus()) void nativeNotices.observe(true, locale, () => !gone)
      }
      // Beside captions or a spoken message it could open the microphone once more or end them, so there it asks.
      if (call?.state === 'own' && now === 'off' && !microphone.used()) void decide(call.id, 'own').then(mine => { if (mine) beginNow.current(call.app, call.id) })
    }
    const look = async () => {
      clearTimeout(wait)
      const mine = ++asked, next = await api.meetingWatch().catch(() => undefined)
      if (next) take(next, mine)
      // Another look can have come between, and there is only one next one.
      clearTimeout(wait)
      if (!gone && next?.supported !== false) wait = setTimeout(() => void look(), next && !next.notice ? RARELY : EVERY)
    }
    wake.current = () => void look()
    press.current = (id, app) => void decide(id, app ? 'record' : 'no').then(mine => { if (mine && app) beginNow.current(app); else if (!mine) void look() })
    return () => { gone = true; clearTimeout(wait) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api])
  // At once when a recording begins or ends, too.
  useEffect(() => { wake.current?.() }, [api, step === 'off'])
  const call = status?.call, recording = step === 'recording' || step === 'paused'
  useEffect(() => { if (!recording) setDuring(''); else if (call && call.state !== 'over') setDuring(call.id) }, [recording, call?.id, call?.state])
  if (!call) return null
  if ((call.state === 'ask' || call.state === 'own' && microphone.used()) && step === 'off') return <div className="refresh-notice" role="status">
    <span>{t('{app} is using the microphone. That may be a meeting. Do you want to record it? Tell the others if you do.', { app: call.app })}</span>
    <button className="btn primary" onClick={() => press.current?.(call.id, call.app)}>{t('Record it')}</button><button className="btn" onClick={() => press.current?.(call.id)}>{t('Not now')}</button></div>
  if (call.state === 'over' && recording && !own && during === call.id && left !== call.id) return <div className="refresh-notice" role="status">
    <span>{t('{app} no longer uses the microphone, so the meeting is probably over. Solum is still recording.', { app: call.app })}</span>
    <button className="btn primary" onClick={recorder.stop}>{t('End the recording')}</button><button className="btn" onClick={() => setLeft(call.id)}>{t('Keep recording')}</button></div>
  return null
}
