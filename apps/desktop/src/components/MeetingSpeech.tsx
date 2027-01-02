import { appleConnectionClient } from '../appleConnections'
import { DevicePermissionLink } from './DevicePermissions'
import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { AudioLines, LoaderCircle, Square } from 'lucide-react'
import { ANY_LANGUAGE, CAPTION_LANGUAGES } from '../../../../packages/core/src/captions/captions'
import { clockOf } from '../../../../packages/core/src/meetings/transcript'
import type { SpeechFailure } from '../../../../packages/core/src/meetings/meetingCompletion'
import type { MeetingSpeechState, OneDbRecord } from '../api'
import { useI18n, type MessageKey } from '../i18n'
import { requestSpeechPermission, SPEECH_SETTINGS } from '../speechPermission'
import { useApi } from '../workspace'
import { SpeechSetup } from './SpeechSetup'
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
export function MeetingSpeech({ meeting, hasTranscript, visible, refresh }: { meeting: OneDbRecord; hasTranscript: boolean; visible: boolean; refresh: () => Promise<unknown> }) {
  const { t, locale } = useI18n(), api = useApi()
  const wanted = !!meeting.endAt && visible
  // The same record ID can reappear after restoring/switching workspaces.
  // Keep the rendered state and every asynchronous permission action scoped to the current view.
  const attachmentKey = meeting.attachments?.map(a => `${a.id}:${a.sizeBytes}:${a.relativePath}`).join('|') ?? ''
  const scope = useMemo(() => ({ api, id:meeting.id, wanted, hasTranscript }), [api, meeting.id, meeting.endAt, wanted, hasTranscript, attachmentKey])
  type Scope=typeof scope
  type Flight={scope:Scope; controller:AbortController; action:boolean}
  const current = useRef<Scope|undefined>(undefined), flight = useRef<Flight|undefined>(undefined)
  const [view, setView] = useState<{scope:Scope;state:MeetingSpeechState}>()
  const [language, setLanguage] = useState('')
  const [busy, setBusy] = useState(false), [stale, setStale] = useState(false), [refused, setRefused] = useState<'denied' | 'restricted'>(), [problem, setProblem] = useState('')
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined), told = useRef(false), looks = useRef(0)
  const refreshLatest=useRef(refresh)
  refreshLatest.current=refresh
  const names = useMemo(() => new Intl.DisplayNames([locale], { type: 'language' }), [locale])
  const alive = (mine:Flight) => current.current===scope && mine.scope===scope && flight.current===mine && !mine.controller.signal.aborted
  const begin = (action:boolean) => {
    if(current.current!==scope || !wanted || flight.current?.action) return
    clearTimeout(timer.current); flight.current?.controller.abort()
    const mine={scope,controller:new AbortController(),action}
    flight.current=mine
    return mine
  }
  const later = (mine:Flight,ms:number) => {
    clearTimeout(timer.current)
    if(alive(mine))timer.current=setTimeout(()=>{if(alive(mine))void look()},ms)
  }
  const show = (mine:Flight,next:MeetingSpeechState) => {
    if(!alive(mine))return
    setView({scope,state:next})
    const at=next.completion?.state
    if((at==='done'||at==='no_summary')&&!told.current&&!hasTranscript){
      told.current=true
      void refreshLatest.current().catch(()=>{if(alive(mine)){told.current=false;later(mine,LOOK_MS)}})
    }
    const lively=at==='transcribing'||!!next.speech.progress
    looks.current=lively?0:looks.current+1
    setStale(looks.current>=LOOKS)
    if(!hasTranscript&&at&&at!=='done'&&at!=='no_summary'&&next.speech.here&&!next.speech.canAsk&&looks.current<LOOKS)
      later(mine,LOOK_MS)
  }
  const look = async () => {
    const mine=begin(false)
    if(!mine)return
    try {
      const next=await api.autoSummary(meeting.id,mine.controller.signal)
      if(alive(mine))show(mine,next)
    } catch(failure) {
      if(!alive(mine))return
      looks.current++
      if(looks.current>=LOOKS){setStale(true);setProblem(errorMessage(failure))}
      else later(mine,LOOK_MS*2)
    }
  }
  useLayoutEffect(()=>{
    current.current=scope
    flight.current=undefined
    setView(undefined);setLanguage('');setBusy(false);setStale(false);setRefused(undefined);setProblem('')
    told.current=false;looks.current=0
    if(wanted)void look()
    return ()=>{
      current.current=undefined
      clearTimeout(timer.current);flight.current?.controller.abort();flight.current=undefined
    }
  },[scope])
  const run = async (work:(mine:Flight)=>Promise<MeetingSpeechState|void>) => {
    const mine=begin(true)
    if(!mine)return
    looks.current=0;setBusy(true);setProblem('')
    try {
      const next=await work(mine)
      if(alive(mine)&&next)show(mine,next)
    } catch(failure) {
      if(alive(mine)){setProblem(errorMessage(failure));later(mine,LOOK_MS)}
    } finally {
      if(alive(mine)){mine.action=false;setBusy(false)}
    }
  }
  const state=view?.scope===scope?view.state:undefined
  const { completion,speech }=state??{}
  const why=completion?.state==='failed'?refused??KIND[completion.reason!]??'failed':undefined
  const chosen=language||completion?.language||ANY_LANGUAGE
  const start=()=>run(async mine=>{
    if(alive(mine)&&!hasTranscript&&speech?.canAsk)return api.retryAutoSummary(meeting.id,chosen)
  })
  const allow=()=>run(async mine=>{
    const answer=await requestSpeechPermission()
    if(!alive(mine))return
    if(answer==='granted'){
      // TCC is device-level, but it never authorizes an old record or a changed source.
      const next=await api.autoSummary(meeting.id,mine.controller.signal)
      if(!alive(mine))return
      if(!next.completion||!next.speech.canAsk||hasTranscript)return next
      setRefused(undefined)
      return api.retryAutoSummary(meeting.id,chosen)
    }
    if(answer==='prompt')setProblem(t('macOS has no answer yet. Try again.'))
    else setRefused(answer)
  })
  if(!wanted)return null
  if(!speech||!completion)return problem?<div role="alert">{problem} <button type="button" className="btn" onClick={()=>{looks.current=0;setProblem('');void look()}}>{t('Check again')}</button></div>:null
  if(completion.state==='done'||completion.state==='no_summary')return <p className="muted">{t(completion.state==='done'?'A local automatic summary was saved.':'The transcript was saved, but nothing stood out for a summary.')}</p>
  if(hasTranscript)return null
  if(!speech.here)return completion.state!=='cancelled'?<><p className="muted">{t('This Solum cannot transcribe a recording by itself. Add a transcript from elsewhere.')}</p>
    <SpeechSetup ready={async()=>{looks.current=0;await Promise.allSettled([refreshLatest.current(),look()])}}/></>:null
  const working=!!speech.progress&&!stale
  const waiting=(completion.state==='transcribing'||completion.state==='waiting_transcript'&&!speech.canAsk)&&!stale&&!working
  const asks = why === 'permission' || why === 'denied' || why === 'restricted'
  const picker = <label className="flex items-center gap-2">{t('Spoken language')}
    <select className="field !w-auto" value={chosen} disabled={busy} onChange={event => setLanguage(event.target.value)}>
      <option value={ANY_LANGUAGE}>{t('Automatic')}</option>
      {([...CAPTION_LANGUAGES,...(!CAPTION_LANGUAGES.some(code=>code===chosen)&&/^[a-z]{2,3}-[A-Z]{2}$/.test(chosen)?[chosen]:[])]).map(code => <option key={code} value={code}>{names.of(code) ?? code}</option>)}</select></label>
  return <section className="space-y-2" aria-label={t('Transcribe the recording')}>
    {working || waiting ? <div className="flex flex-wrap items-center gap-2">
        <p role="status" className="flex items-center gap-2"><LoaderCircle className="animate-spin"/>{t(working?'Writing down what was said, on this computer…':completion.state==='transcribing'?'Waiting for the local transcription result.':'Waiting for local transcription to start.')}</p>
        {speech.progress && <span className="muted">{t('{done} of {total}', { done: clockOf(speech.progress.doneMs), total: clockOf(speech.progress.totalMs) })}</span>}
        <button type="button" className="btn" disabled={busy} onClick={() => void run(() => api.cancelAutoSummary(meeting.id))}><Square/>{t('Stop')}</button>
      </div>
      : why ? <>
        <p role={why === 'permission' ? undefined : 'alert'}>{t(WHY[why])}</p>
        <div className="flex flex-wrap items-center gap-2">
          {speech.canAsk && (why === 'language' || why === 'silent') && picker}
          {asks && appleConnectionClient.here() ? <DevicePermissionLink/> : speech.canAsk && why !== 'long' && <button type="button" className="btn primary" disabled={busy} onClick={() => void (asks ? allow() : start())}>{t(why === 'permission' ? 'Allow speech recognition' : 'Try again')}</button>}
          {!appleConnectionClient.here() && why === 'denied' && <a className="btn" href={SPEECH_SETTINGS}>{t('Open System Settings')}</a>}
        </div>
      </>
      : speech.canAsk && <div className="flex flex-wrap items-center gap-2">{picker}
        <button type="button" className="btn primary" disabled={busy} onClick={() => void start()}><AudioLines/>{t('Transcribe the recording')}</button></div>}
    {stale && !speech.canAsk && <div><p className="muted">{t('The current transcription status could not be confirmed.')}</p><button type="button" className="btn" disabled={busy} onClick={()=>{looks.current=0;setStale(false);setProblem('');void look()}}>{t('Check again')}</button></div>}
    {problem && <p role="alert">{problem}</p>}
  </section>
}
