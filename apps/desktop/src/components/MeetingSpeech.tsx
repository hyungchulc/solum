import { useEffect, useMemo, useRef, useState } from 'react'
import { AudioLines, LoaderCircle, Square } from 'lucide-react'
import { CAPTION_LANGUAGES } from '../../../../packages/core/src/captions/captions'
import { clockOf } from '../../../../packages/core/src/meetings/transcript'
import type { SpeechFailure } from '../../../../packages/core/src/meetings/meetingCompletion'
import type { MeetingSpeechState, OneDbRecord } from '../api'
import { useI18n, type MessageKey } from '../i18n'
import { requestSpeechPermission, SPEECH_SETTINGS } from '../speechPermission'
import { useApi } from '../workspace'
import { errorMessage } from './ui'

const LOOK_MS = 2000, LOOKS = 15

/** In a sentence each, and what helps. The rest is `failed`. */
const KIND: Partial<Record<SpeechFailure, keyof typeof WHY>> = {
  authorizationNotDetermined: 'permission', authorizationUnknown: 'permission', authorizationDenied: 'denied', authorizationRestricted: 'restricted',
  invalidLocale: 'language', onDeviceUnsupported: 'language', emptyTranscript: 'silent', busy: 'busy', fileTooLarge: 'long', transcriptTooLarge: 'long',
}
const WHY = {
  permission: 'macOS asks once whether Solum may recognize speech. It happens on this Mac, and the sound is sent nowhere.',
  denied: 'Speech recognition is switched off for Solum. Switch it on in System Settings, and try again.',
  restricted: 'This Mac does not allow speech recognition, such as because of a rule of your company.',
  language: 'This Mac cannot recognize this language by itself yet. Choose another one, or add it in System Settings under Keyboard, Dictation.',
  silent: 'No speech was found in this recording. If there is some, another language may help.',
  busy: 'Another recording is being transcribed. This one can be next.',
  long: 'This recording is too long to be transcribed here. It is kept, and you can add a transcript from elsewhere.',
  failed: 'The recording could not be transcribed. It is kept, so you can try again.',
} as const satisfies Record<string, MessageKey>

/** Makes the transcript of a recording by itself, and says how far it is or what is missing. Shows nothing once there is a transcript. */
export function MeetingSpeech({ meeting, hasTranscript, spoken, visible, refresh }: { meeting: OneDbRecord; hasTranscript: boolean; spoken: string; visible: boolean; refresh: () => Promise<unknown> }) {
  const { t, locale } = useI18n(), api = useApi()
  const [state, setState] = useState<MeetingSpeechState>()
  const [language, setLanguage] = useState('')
  const [busy, setBusy] = useState(false), [stale, setStale] = useState(false), [refused, setRefused] = useState<'denied' | 'restricted'>(), [problem, setProblem] = useState('')
  const asked = useRef(0), timer = useRef<ReturnType<typeof setTimeout>>(undefined), told = useRef(false), looks = useRef(0)
  const names = useMemo(() => new Intl.DisplayNames([locale], { type: 'language' }), [locale])
  const wanted = !!meeting.endAt && !hasTranscript && visible

  const show = (next: MeetingSpeechState) => {
    setState(next)
    const at = next.completion?.state
    // The transcript is in the record now, which this page has from before.
    if ((at === 'done' || at === 'no_summary') && !told.current) { told.current = true; void refresh() }
    clearTimeout(timer.current)
    // Also right after a stop, and while another one is under way. One that stays unavailable, such as after a change of the setting, is left alone.
    const lively = at === 'transcribing' || !!next.speech.progress || next.completion?.reason === 'busy'
    looks.current = lively ? 0 : looks.current + 1
    setStale(looks.current >= LOOKS)
    if (at && at !== 'done' && at !== 'no_summary' && next.speech.here && !next.speech.canAsk && looks.current < LOOKS) timer.current = setTimeout(() => void look(), LOOK_MS)
  }
  const look = async () => {
    const mine = ++asked.current
    try { const next = await api.autoSummary(meeting.id); if (mine === asked.current) show(next) }
    // It goes on in solumd. The next look tells more.
    catch { if (mine === asked.current) timer.current = setTimeout(() => void look(), LOOK_MS * 2) }
  }
  useEffect(() => {
    if (!wanted) return
    told.current = false; looks.current = 0
    void look()
    return () => { ++asked.current; clearTimeout(timer.current) }
  }, [api, meeting.id, meeting.updatedAt, wanted])

  const run = async (work: () => Promise<MeetingSpeechState | void>) => {
    if (busy) return
    const mine = ++asked.current
    clearTimeout(timer.current); looks.current = 0; setBusy(true); setProblem('')
    try { const next = await work(); if (mine === asked.current && next) show(next) }
    catch (failure) { if (mine === asked.current) setProblem(errorMessage(failure)) }
    finally { setBusy(false) }
  }
  const { completion, speech } = state ?? {}, why = completion?.state === 'failed' ? refused ?? KIND[completion.reason!] ?? 'failed' : undefined
  const chosen = language || completion?.language || spoken
  const start = () => run(() => api.retryAutoSummary(meeting.id, chosen))
  const allow = () => run(async () => {
    const answer = await requestSpeechPermission()
    if (answer === 'granted') return api.retryAutoSummary(meeting.id, chosen)
    if (answer === 'prompt') setProblem(t('macOS has no answer yet. Try again.')); else setRefused(answer)
  })

  // One from before, or a part of a recording that broke off, is not transcribed by itself. The transcript is added by hand then.
  if (!wanted || !speech || !completion || completion.state === 'done' || completion.state === 'no_summary') return null
  if (!speech.here) return completion.state !== 'cancelled' ? <p className="muted">{t('This Solum cannot transcribe a recording by itself. Add a transcript from elsewhere.')}</p> : null
  const working = completion.state === 'transcribing' || completion.state === 'waiting_transcript' && !speech.canAsk && !stale
  const asks = why === 'permission' || why === 'denied' || why === 'restricted'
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
          {speech.canAsk && (why === 'language' || why === 'silent') && picker}
          {speech.canAsk && why !== 'long' && <button type="button" className="btn primary" disabled={busy} onClick={() => void (asks ? allow() : start())}>{t(why === 'permission' ? 'Allow speech recognition' : 'Try again')}</button>}
          {why === 'denied' && <a className="btn" href={SPEECH_SETTINGS}>{t('Open System Settings')}</a>}
        </div>
      </>
      : speech.canAsk && <div className="flex flex-wrap items-center gap-2">{picker}
        <button type="button" className="btn primary" disabled={busy} onClick={() => void start()}><AudioLines/>{t('Transcribe the recording')}</button></div>}
    {problem && <p role="alert">{problem}</p>}
  </section>
}
