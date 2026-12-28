import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Mic, Square, Trash2, Upload } from 'lucide-react'
import { api, type Meeting, type MeetingPrefs } from '../api'
import { formatDate, useI18n, type MessageKey } from '../i18n'
import { Disclosure, EmptyState, StatusDot, errorMessage, type ViewProps } from './ui'

export const clock = (ms:number) => {
  const total = Math.max(0, Math.floor(ms/1000))
  const two = (n:number) => String(n).padStart(2,'0')
  const hours = Math.floor(total/3600)
  return (hours ? hours+':'+two(Math.floor(total%3600/60)) : two(Math.floor(total/60)))+':'+two(total%60)
}

const isMac = typeof navigator !== 'undefined' && /Mac/.test(navigator.platform)

/** "Mod+Shift+M" as the keys a person sees. */
export function shortcutLabel(shortcut:string) {
  return shortcut.split('+').map(part => part==='Mod' ? (isMac?'⌘':'Ctrl') : part==='Cmd' ? '⌘' : part==='Alt' ? (isMac?'⌥':'Alt') : part==='Shift' ? (isMac?'⇧':'Shift') : part).join(isMac?'':'+')
}

/** Whether a key press is this shortcut. Mod is Cmd on a Mac and Ctrl elsewhere. */
export function matchesShortcut(event:KeyboardEvent, shortcut:string) {
  if (!shortcut || event.repeat || event.isComposing) return false
  const parts = shortcut.split('+')
  const key = parts.pop()!
  const want = new Set(parts)
  const mod = want.has('Mod')
  const meta = want.has('Cmd') || (mod && isMac)
  const ctrl = want.has('Ctrl') || (mod && !isMac)
  if (event.metaKey !== meta || event.ctrlKey !== ctrl || event.altKey !== want.has('Alt') || event.shiftKey !== want.has('Shift')) return false
  const pressed = key==='Space' ? event.code==='Space' : event.code==='Key'+key || event.code==='Digit'+key || event.key.toUpperCase()===key
  return pressed
}

/** Keys pressed while recording a shortcut, as "Mod+Shift+M". Null while only modifiers are down. */
export function shortcutFromEvent(event:KeyboardEvent):string|null {
  const code = event.code
  const key = /^Key[A-Z]$/.test(code) ? code.slice(3) : /^Digit\d$/.test(code) ? code.slice(5) : /^F([1-9]|1[0-2])$/.test(code) ? code : code==='Space' ? 'Space' : ''
  if (!key) return null
  const parts:string[] = []
  if (isMac ? event.metaKey : event.ctrlKey) parts.push('Mod')
  if (isMac ? event.ctrlKey : event.metaKey) parts.push(isMac?'Ctrl':'Cmd')
  if (event.altKey) parts.push('Alt')
  if (event.shiftKey) parts.push('Shift')
  return [...parts, key].join('+')
}

const toBase64 = (blob:Blob) => new Promise<string>((resolve,reject)=>{
  const reader = new FileReader()
  reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '')
  reader.onerror = () => reject(reader.error)
  reader.readAsDataURL(blob)
})

type Recorder = { recorder: MediaRecorder; stream: MediaStream; chunks: Blob[] }

export function MeetingsView({refresh,visible}:{refresh:ViewProps['refresh']; visible:boolean}) {
  const {t,locale} = useI18n()
  const [meetings,setMeetings] = useState<Meeting[]>([])
  const [prefs,setPrefs] = useState<MeetingPrefs>({shortcut:'Mod+Shift+M',detectApps:true})
  const [selectedId,setSelectedId] = useState<string>()
  const [loaded,setLoaded] = useState(false)
  const [error,setError] = useState('')
  const [note,setNote] = useState('')
  const [busy,setBusy] = useState('')
  const [title,setTitle] = useState('')
  const [detected,setDetected] = useState<string[]>([])
  const [dismissed,setDismissed] = useState('')
  const [whisper,setWhisper] = useState<string|null>(null)
  const [micState,setMicState] = useState<'idle'|'recording'|'denied'|'missing'|'unsupported'>('idle')
  const [elapsed,setElapsed] = useState(0)
  const [recording,setRecording] = useState(false)
  const [shortcutDraft,setShortcutDraft] = useState<string>()
  const recorder = useRef<Recorder|undefined>(undefined)
  const composing = useRef(false)
  const [audioUrl,setAudioUrl] = useState('')
  const audio = useRef<HTMLAudioElement>(null)
  const [transcript,setTranscript] = useState('')
  const [speakerDrafts,setSpeakerDrafts] = useState<Record<string,string>>({})

  const selected = meetings.find(meeting=>meeting.id===selectedId) ?? meetings.find(meeting=>meeting.status==='recording') ?? meetings[0]
  const active = meetings.find(meeting=>meeting.status==='recording')

  const load = useCallback(async()=>{
    try {
      const state = await api.meetings()
      setMeetings(state.meetings); setPrefs(state.prefs); setLoaded(true)
    } catch (e) { setError(errorMessage(e)); setLoaded(true) }
  },[])
  useEffect(()=>{ void load(); api.meetingTranscription().then(({whisper})=>setWhisper(whisper)).catch(()=>setWhisper(null)) },[load])

  useEffect(()=>{
    if (!prefs.detectApps) { setDetected([]); return }
    let stopped = false
    const check = () => api.meetingDetection().then(({apps})=>{ if (!stopped) setDetected(apps) }).catch(()=>{})
    void check()
    const timer = window.setInterval(check, 15000)
    return () => { stopped = true; window.clearInterval(timer) }
  },[prefs.detectApps])

  useEffect(()=>{
    if (!active) { setElapsed(0); return }
    const tick = () => setElapsed(Date.now()-new Date(active.startedAt).getTime())
    tick()
    const timer = window.setInterval(tick, 1000)
    return () => window.clearInterval(timer)
  },[active?.id, active?.startedAt])

  // The recording of the open meeting, as a blob so that seeking works without range requests.
  useEffect(()=>{
    let url = ''
    let cancelled = false
    setAudioUrl('')
    if (selected?.audioAttachmentId) api.meetingAudio(selected.id).then(({mimeType,contentBase64})=>{
      if (cancelled) return
      const bytes = Uint8Array.from(atob(contentBase64), c=>c.charCodeAt(0))
      url = URL.createObjectURL(new Blob([bytes],{type:mimeType}))
      setAudioUrl(url)
    }).catch(e=>{ if (!cancelled) setError(errorMessage(e)) })
    return () => { cancelled = true; if (url) URL.revokeObjectURL(url) }
  },[selected?.id, selected?.audioAttachmentId])

  useEffect(()=>{ setTranscript(''); setSpeakerDrafts({}); setNote('') },[selected?.id])

  const replace = (meeting:Meeting) => setMeetings(list => list.some(item=>item.id===meeting.id) ? list.map(item=>item.id===meeting.id?meeting:item) : [meeting,...list])

  const run = async (name:string, action:()=>Promise<void>) => {
    setBusy(name); setError(''); setNote('')
    try { await action() } catch (e) { setError(errorMessage(e)) } finally { setBusy('') }
  }

  const beginRecording = async (meetingId:string) => {
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') { setMicState('unsupported'); return }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({audio:true})
      const media = new MediaRecorder(stream)
      const chunks:Blob[] = []
      media.ondataavailable = event => { if (event.data.size) chunks.push(event.data) }
      media.start(1000)
      recorder.current = {recorder:media, stream, chunks}
      setRecording(true); setMicState('recording')
    } catch (e) {
      const name = (e as DOMException)?.name
      setMicState(name==='NotFoundError' || name==='OverconstrainedError' ? 'missing' : 'denied')
    }
    void meetingId
  }

  const finishRecording = async (meetingId:string) => {
    const current = recorder.current
    recorder.current = undefined
    setRecording(false)
    if (!current) return
    const blob = await new Promise<Blob>(resolve=>{
      current.recorder.onstop = () => resolve(new Blob(current.chunks,{type:current.recorder.mimeType || 'audio/webm'}))
      if (current.recorder.state !== 'inactive') current.recorder.stop(); else resolve(new Blob(current.chunks,{type:current.recorder.mimeType || 'audio/webm'}))
    })
    current.stream.getTracks().forEach(track=>track.stop())
    setMicState('idle')
    if (!blob.size) return
    const {meeting} = await api.saveMeetingAudio(meetingId, await toBase64(blob))
    replace(meeting)
  }

  const start = (name?:string) => run('start', async()=>{
    const {meeting} = await api.startMeeting(name ?? title)
    replace(meeting); setSelectedId(meeting.id); setTitle(''); setDismissed(detected.join(','))
    await beginRecording(meeting.id)
  })

  const stop = () => active && run('stop', async()=>{
    await finishRecording(active.id)
    const {meeting} = await api.stopMeeting(active.id)
    replace(meeting); setSelectedId(meeting.id)
  })

  const toggle = () => { if (busy) return; if (active) stop(); else void start('') }
  const toggleRef = useRef(toggle)
  toggleRef.current = toggle
  useEffect(()=>{
    const onKey = (event:KeyboardEvent) => {
      if (shortcutDraft !== undefined) return
      if (matchesShortcut(event, prefs.shortcut)) { event.preventDefault(); toggleRef.current() }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  },[prefs.shortcut, shortcutDraft])

  // Leaving the view while recording keeps the recording going only while the window is open; stop tracks on unmount.
  useEffect(()=>()=>{ recorder.current?.stream.getTracks().forEach(track=>track.stop()) },[])

  const speakers = useMemo(()=> selected ? [...new Set(selected.segments.map(segment=>segment.speaker).filter(Boolean))] : [], [selected])

  const seek = (ms:number|null) => {
    if (ms===null || !audio.current) return
    audio.current.currentTime = ms/1000
    void audio.current.play().catch(()=>{})
  }

  const savePrefs = (patch:Partial<MeetingPrefs>) => run('prefs', async()=>{ setPrefs((await api.updateMeetingPrefs(patch)).prefs) })

  const micMessage: Record<typeof micState, MessageKey | ''> = {
    idle:'', recording:'Recording from the microphone.',
    denied:'The microphone was not allowed. The meeting is kept, and you can add a recording file or a transcript.',
    missing:'No microphone was found. The meeting is kept, and you can add a recording file or a transcript.',
    unsupported:'This window cannot record audio. The meeting is kept, and you can add a recording file or a transcript.',
  }

  const showDetection = !active && detected.length>0 && dismissed !== detected.join(',')

  return <div className="meetings-view" hidden={!visible}>
    {error && <p role="alert" className="meetings-alert">{error}</p>}
    {showDetection && <div className="meetings-detected" role="status">
      <StatusDot tone="info"/>
      <span className="flex-1">{t('{apps} seems to be running. Start a meeting?',{apps:detected.join(', ')})}</span>
      <button className="btn primary" disabled={!!busy} onClick={()=>void start(detected[0]+' '+new Date().toLocaleDateString(locale==='ko'?'ko-KR':'en-US'))}>{t('Start meeting')}</button>
      <button className="btn" onClick={()=>setDismissed(detected.join(','))}>{t('Not now')}</button>
    </div>}

    <section className="card meetings-controls" aria-label={t('Meeting controls')}>
      {active ? <div className="flex flex-wrap items-center gap-3">
        <StatusDot tone="destructive" label={t('Meeting running')}/>
        <strong className="min-w-0 break-words">{active.title}</strong>
        <span className="muted tabular-nums" aria-label={t('Elapsed time')}>{clock(elapsed)}</span>
        <span className="flex-1"/>
        <button className="btn primary" disabled={!!busy} onClick={stop}><Square/>{t('Stop meeting')}</button>
      </div> : <form className="flex flex-wrap items-center gap-2" onSubmit={event=>{event.preventDefault(); if (!composing.current) void start()}}>
        <input className="field meetings-title" aria-label={t('Meeting title')} placeholder={t('Meeting title (optional)')} maxLength={200} value={title}
          onChange={event=>setTitle(event.target.value)} onCompositionStart={()=>{composing.current=true}} onCompositionEnd={()=>{composing.current=false}} onKeyDown={event=>{ if (event.key==='Enter' && (event.nativeEvent.isComposing || composing.current)) event.preventDefault() }}/>
        <button className="btn primary" type="submit" disabled={!!busy}><Mic/>{t('Start meeting')}</button>
      </form>}
      {micMessage[micState] && (micState!=='recording' || recording) && <p className="muted mt-2" role="status">{t(micMessage[micState] as MessageKey)}</p>}
      <div className="meetings-prefs">
        <label className="flex items-center gap-2">{t('Start or stop shortcut')}
          <button type="button" className="btn meetings-shortcut" aria-label={t('Start or stop shortcut')} onClick={()=>setShortcutDraft('')} onKeyDown={event=>{
            if (shortcutDraft===undefined) return
            event.preventDefault()
            if (event.key==='Escape') { setShortcutDraft(undefined); return }
            if ((event.key==='Backspace' || event.key==='Delete') && !event.metaKey && !event.ctrlKey) { setShortcutDraft(undefined); void savePrefs({shortcut:''}); return }
            const next = shortcutFromEvent(event.nativeEvent)
            if (next) { setShortcutDraft(undefined); void savePrefs({shortcut:next}) }
          }}>{shortcutDraft!==undefined ? t('Press keys…') : prefs.shortcut ? shortcutLabel(prefs.shortcut) : t('None')}</button>
        </label>
        <label className="flex items-center gap-2"><input type="checkbox" checked={prefs.detectApps} onChange={event=>void savePrefs({detectApps:event.target.checked})}/>{t('Offer to start when a meeting app is running')}</label>
      </div>
    </section>

    <div className="meetings-layout">
      <section className="meetings-list" aria-label={t('Meetings')}>
        {!loaded ? <p role="status" className="muted">{t('Loading…')}</p> : !meetings.length ? <p className="muted">{t('No meetings yet.')}</p> :
        <ul>{meetings.map(meeting=><li key={meeting.id}>
          <button className="meetings-row" aria-current={selected?.id===meeting.id?'true':undefined} onClick={()=>setSelectedId(meeting.id)}>
            <span className="truncate">{meeting.title}</span>
            <small className="muted">{formatDate(locale, meeting.startedAt)} · {t(meeting.status==='recording'?'Running':'Ended')}{meeting.summary ? ' · '+t('Summarized') : ''}</small>
          </button>
        </li>)}</ul>}
      </section>

      <section className="meetings-detail" aria-label={t('Meeting details')}>
        {!selected ? <EmptyState icon={<Mic/>} title={t('No meeting selected')} description={t('Start a meeting to record it, or add a transcript afterwards.')}/> : <>
          <header className="flex flex-wrap items-center gap-2">
            <input className="field meetings-rename" aria-label={t('Meeting title')} defaultValue={selected.title} key={selected.id+selected.title} maxLength={200}
              onKeyDown={event=>{ if (event.key==='Enter' && !event.nativeEvent.isComposing) event.currentTarget.blur() }}
              onBlur={event=>{ const value = event.currentTarget.value.trim(); if (value && value!==selected.title) void run('title', async()=>replace((await api.updateMeeting(selected.id,{title:value})).meeting)) }}/>
            <span className="flex-1"/>
            <button className="icon" aria-label={t('Remove meeting')} title={t('Remove meeting')} disabled={selected.status==='recording'||!!busy} onClick={()=>void run('delete', async()=>{ await api.deleteMeeting(selected.id); setSelectedId(undefined); await load() })}><Trash2/></button>
          </header>

          <div className="meetings-block">
            <h3>{t('Recording')}</h3>
            {audioUrl ? <audio ref={audio} controls src={audioUrl} className="meetings-audio" aria-label={t('Recording')}/> : <p className="muted">{t(selected.status==='recording' ? 'The recording is saved when the meeting stops.' : 'No recording for this meeting.')}</p>}
            {selected.status!=='recording' && <label className="btn meetings-upload"><Upload/>{t(selected.audioAttachmentId?'Replace recording file':'Add recording file')}
              <input type="file" accept="audio/*,.webm,.ogg,.wav,.m4a,.mp3,.flac" hidden onChange={event=>{ const file = event.target.files?.[0]; event.target.value=''; if (file) void run('audio', async()=>replace((await api.saveMeetingAudio(selected.id, await toBase64(file))).meeting)) }}/>
            </label>}
          </div>

          <div className="meetings-block">
            <h3>{t('Transcript')}</h3>
            {selected.segments.length ? <ol className="meetings-transcript">{selected.segments.map(segment=><li key={segment.id}>
              {segment.startMs!==null && <button className="meetings-time tabular-nums" disabled={!audioUrl} onClick={()=>seek(segment.startMs)} aria-label={t('Play from {time}',{time:clock(segment.startMs)})}>{clock(segment.startMs)}</button>}
              {segment.speaker && <strong className="meetings-speaker">{selected.speakers[segment.speaker] || segment.speaker}</strong>}
              <span>{segment.text}</span>
            </li>)}</ol> : <p className="muted">{t('No transcript yet.')}</p>}
            {selected.status!=='recording' && <div className="flex flex-wrap items-center gap-2 mt-2">
              {whisper && selected.audioAttachmentId && <button className="btn" disabled={!!busy} onClick={()=>void run('transcribe', async()=>replace((await api.transcribeMeeting(selected.id)).meeting))}>{busy==='transcribe'?t('Transcribing…'):t('Transcribe with local Whisper')}</button>}
              {!whisper && <span className="muted">{t('No local Whisper found. Paste a transcript or add a transcript file.')}</span>}
            </div>}
            {selected.status!=='recording' && <Disclosure title={t(selected.segments.length?'Replace transcript':'Add transcript')}>
              <textarea className="field meetings-textarea" aria-label={t('Transcript text')} rows={6} value={transcript} placeholder={t('Paste text, or lines like [00:01:02] Name: what was said. WebVTT and SRT also work.')} onChange={event=>setTranscript(event.target.value)}/>
              <div className="flex flex-wrap items-center gap-2 mt-2">
                <button className="btn" disabled={!transcript.trim()||!!busy} onClick={()=>void run('transcript', async()=>{ replace((await api.updateMeeting(selected.id,{transcript})).meeting); setTranscript('') })}>{t('Save transcript')}</button>
                <label className="btn">{t('Add transcript file')}<input type="file" accept=".txt,.vtt,.srt,text/*" hidden onChange={event=>{ const file = event.target.files?.[0]; event.target.value=''; if (file) void file.text().then(setTranscript) }}/></label>
              </div>
            </Disclosure>}
          </div>

          {!!speakers.length && <div className="meetings-block">
            <h3>{t('Speakers')}</h3>
            <div className="meetings-speakers">{speakers.map(speaker=><label key={speaker} className="flex items-center gap-2">
              <span className="muted meetings-speaker-original">{speaker}</span>
              <input className="field" aria-label={t('Name for {speaker}',{speaker})} placeholder={t('Name')} maxLength={80}
                value={speakerDrafts[speaker] ?? selected.speakers[speaker] ?? ''} onChange={event=>setSpeakerDrafts(drafts=>({...drafts,[speaker]:event.target.value}))}
                onKeyDown={event=>{ if (event.key==='Enter' && !event.nativeEvent.isComposing) event.currentTarget.blur() }}
                onBlur={event=>{ const value = event.currentTarget.value; if (value !== (selected.speakers[speaker] ?? '')) void run('speaker', async()=>replace((await api.renameMeetingSpeaker(selected.id, speaker, value)).meeting)) }}/>
            </label>)}</div>
          </div>}

          <div className="meetings-block">
            <h3>{t('Summary')}</h3>
            {selected.summary ? <div className="meetings-summary">
              {([['Decisions',selected.summary.decisions],['Action items',selected.summary.actionItems],['Key points',selected.summary.keyPoints]] as [MessageKey,string[]][]).map(([label,items])=><div key={label}>
                <h4>{t(label)}</h4>
                {items.length ? <ul>{items.map((item,index)=><li key={index}>{item}</li>)}</ul> : <p className="muted">{t('None')}</p>}
              </div>)}
              <p className="muted">{selected.summary.method==='model' ? t('Written by {model}.',{model:selected.summary.modelUsed ?? ''}) : t('Made from the transcript without a model.')}</p>
            </div> : <p className="muted">{t('No summary yet.')}</p>}
            {selected.status!=='recording' && <div className="flex flex-wrap items-center gap-2 mt-2">
              <button className="btn" disabled={!selected.segments.length||!!busy} onClick={()=>void run('summary', async()=>{ const result = await api.summarizeMeeting(selected.id, locale); replace(result.meeting); if (result.note) setNote(result.note); await refresh() })}>{busy==='summary'?t('Summarizing…'):t(selected.summary?'Summarize again':'Summarize')}</button>
              {selected.summary && <button className="btn" disabled={!!busy} onClick={()=>void run('memory', async()=>{ const result = await api.proposeMeetingMemory(selected.id, locale); replace(result.meeting); setNote(t(result.proposal.status==='committed'?'Saved as a memory page.':'Proposed as a memory page. Approve it in Memory.')); await refresh() })}>{t('Propose for Memory')}</button>}
              {selected.recordId && <span className="muted">{t('Saved as a note in One DB.')}</span>}
            </div>}
            {note && <p role="status" className="mt-2">{note}</p>}
          </div>
        </>}
      </section>
    </div>
  </div>
}
