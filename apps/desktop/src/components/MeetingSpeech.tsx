import { useEffect, useMemo, useRef, useState } from 'react'
import { AudioLines, LoaderCircle, Square } from 'lucide-react'
import { CAPTION_LANGUAGES } from '../../../../packages/core/src/captions/captions'
import { clockOf } from '../../../../packages/core/src/meetings/transcript'
import type { MeetingSpeechState, OneDbRecord } from '../api'
import { useI18n, type MessageKey } from '../i18n'
import { requestSpeechPermission, SPEECH_SETTINGS } from '../speechPermission'
import { useApi } from '../workspace'
import { errorMessage } from './ui'

const LOOK_MS = 2000

const WHY = {
  permission: 'macOS asks once whether Solum may recognize speech. It happens on this Mac, and the sound is sent nowhere.',
  denied: 'Speech recognition is switched off for Solum. Switch it on in System Settings, and try again.',
  restricted: 'This Mac does not allow speech recognition, such as because of a rule of your company.',
  language: 'This Mac cannot recognize this language by itself yet. Choose another one, or add it in System Settings under Keyboard, Dictation.',
  silent: 'No speech was found in this recording. If there is some, another language may help.',
  failed: 'The recording could not be transcribed. It is kept, so you can try again.',
} as const satisfies Record<string, MessageKey>

/** Makes the transcript of a recording by itself, and says how far it is or what is missing. Shows nothing once there is a transcript. */
export function MeetingSpeech({ meeting, hasTranscript, spoken, visible, refresh }: { meeting: OneDbRecord; hasTranscript: boolean; spoken: string; visible: boolean; refresh: () => Promise<unknown> }) {
  const { t, locale } = useI18n(), api = useApi()
  const [state, setState] = useState<MeetingSpeechState>()
  const [language, setLanguage] = useState('')
  const [busy, setBusy] = useState(false), [problem, setProblem] = useState('')
  const asked = useRef(0), timer = useRef<ReturnType<typeof setTimeout>>(undefined), told = useRef(false)
  const names = useMemo(() => new Intl.DisplayNames([locale], { type: 'language' }), [locale])
  const wanted = !!meeting.endAt && !hasTranscript && visible

  const show = (next: MeetingSpeechState) => {
    setState(next)
    const at = next.completion?.state
    // The transcript is in the record now, which this page has from before.
    if ((at === 'done' || at === 'no_summary') && !told.current) { told.current = true; void refresh() }
    clearTimeout(timer.current)
    if (at === 'transcribing' || at === 'waiting_transcript' && next.speech.here && !next.completion!.problem) timer.current = setTimeout(() => void look(), LOOK_MS)
  }
  const look = async () => {
    const mine = ++asked.current
    try { const next = await api.autoSummary(meeting.id); if (mine === asked.current) show(next) }
    // It goes on in solumd. The next look tells more.
    catch { if (mine === asked.current) timer.current = setTimeout(() => void look(), LOOK_MS * 2) }
  }
  useEffect(() => {
    if (!wanted) return
    told.current = false
    void look()
    return () => { ++asked.current; clearTimeout(timer.current) }
  }, [api, meeting.id, meeting.updatedAt, wanted])

  const run = async (work: () => Promise<MeetingSpeechState | void>) => {
    if (busy) return
    const mine = ++asked.current
    clearTimeout(timer.current); setBusy(true); setProblem('')
    try { const next = await work(); if (mine === asked.current && next) show(next) }
    catch (failure) { if (mine === asked.current) setProblem(errorMessage(failure)) }
    finally { setBusy(false) }
  }
  const { completion, speech } = state ?? {}, why = completion?.problem
  const chosen = language || completion?.language || spoken
  const start = () => run(() => api.transcribe(meeting.id, chosen))
  const allow = () => run(async () => {
    const answer = await requestSpeechPermission()
    if (answer === 'granted') return api.transcribe(meeting.id, chosen)
    if (answer === 'prompt') { setProblem(t('macOS has no answer yet. Try again.')); return }
    return { ...state!, completion: { ...completion!, problem: answer } }
  })

  if (!wanted || !speech) return null
  if (!speech.here) return speech.canAsk ? <p className="muted">{t('This Solum cannot transcribe a recording by itself. Add a transcript from elsewhere.')}</p> : null
  const working = completion?.state === 'transcribing' || completion?.state === 'waiting_transcript' && !why
  const picker = <label className="flex items-center gap-2">{t('Spoken language')}
    <select className="field !w-auto" value={chosen} disabled={busy} onChange={event => setLanguage(event.target.value)}>
      {CAPTION_LANGUAGES.map(code => <option key={code} value={code}>{names.of(code) ?? code}</option>)}</select></label>
  return <section className="space-y-2" aria-label={t('Transcribe the recording')}>
    {working ? <div className="flex flex-wrap items-center gap-2">
        <p role="status" className="flex items-center gap-2"><LoaderCircle className="animate-spin"/>{t('Writing down what was said, on this computer…')}</p>
        {speech.progress && <span className="muted">{t('{done} of {total}', { done: clockOf(speech.progress.doneMs), total: clockOf(speech.progress.totalMs) })}</span>}
        <button type="button" className="btn" disabled={busy} onClick={() => void run(() => api.cancelAutoSummary(meeting.id))}><Square/>{t('Stop')}</button>
      </div>
      : why ? <>
        <p role={why === 'permission' ? undefined : 'alert'}>{t(WHY[why])}</p>
        <div className="flex flex-wrap items-center gap-2">
          {(why === 'language' || why === 'silent') && picker}
          {why === 'permission' ? <button type="button" className="btn primary" disabled={busy} onClick={() => void allow()}>{t('Allow speech recognition')}</button>
            : why !== 'restricted' && <button type="button" className="btn primary" disabled={busy} onClick={() => void start()}>{t('Try again')}</button>}
          {why === 'denied' && <a className="btn" href={SPEECH_SETTINGS}>{t('Open System Settings')}</a>}
        </div>
      </>
      : speech.canAsk && <div className="flex flex-wrap items-center gap-2">{picker}
        <button type="button" className="btn primary" disabled={busy} onClick={() => void start()}><AudioLines/>{t('Transcribe the recording')}</button></div>}
    {problem && <p role="alert">{problem}</p>}
  </section>
}
