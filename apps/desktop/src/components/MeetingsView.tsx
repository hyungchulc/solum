import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { FileAudio, FileText, LoaderCircle, Mic, Pencil, Play, SquarePen, Users } from 'lucide-react'
import type { RecordingState } from '../../../../packages/core/src/meetings/recordings'
import { clockOf, MISSING_PARTS, readTranscript, renameSpeaker, TRANSCRIPT_HEADINGS, TRANSCRIPT_LIMITS, transcriptOf, withTranscript, type SpokenLine } from '../../../../packages/core/src/meetings/transcript'
import type { OneDbRecord } from '../api'
import { formatDate, formatNumber, useI18n } from '../i18n'
import { nowPlaying } from '../captions'
import { isImeEvent } from '../commandPalette'
import { recorder } from '../recorder'
import { useApi } from '../workspace'
import { useComputer } from '../computer'
import { useAddedRecordings } from './addedRecordings'
import { MeetingSpeech } from './MeetingSpeech'
import { MeetingSummary, useSummaries } from './MeetingSummary'
import { RecordForm } from './RecordForm'
import { useRecorder } from './RecordingBar'
import { dateOf, EmptyState, errorMessage, useAction, type ViewProps } from './ui'
import { ContextMenuArea, type ContextMenuItem } from '../contextMenu'
import { copyText, recordLink } from '../contextMenus'
import { RenameDialog } from './RenameDialog'
import { useUploads, type UploadItem } from './uploads'

const isMeeting = (record: OneDbRecord) => record.type === 'event' && record.properties.kind === 'meeting'
const speechGaps=new Set(Object.values(MISSING_PARTS))
const megabytes = (bytes: number) => Math.max(1, Math.round(bytes / 1024 / 1024))

/** Meetings are records in One DB. This page plays their recording beside their transcript. It stays mounted, so a summary is still there after a look at another page. */
export function MeetingsView({ data, refresh, visible, defaultModel, opened, open, start, place, openMoment }: ViewProps & { visible: boolean; defaultModel: string; /** A second of a meeting to go to. */ place?: { id: string; ms: number }; opened?: string; open: (id: string) => void; start: (title: string) => void; /** Opens the Timeline at a moment that a record is linked to (issue 957). */ openMoment?: (moment: OneDbRecord) => void }) {
  const { t, locale } = useI18n(), here = useComputer()
  const api = useApi()
  const { step, record: recorded } = useRecorder()
  const { run, busy, error } = useAction(refresh)
  const summaries = useSummaries()
  const [title, setTitle] = useState('')
  const [editing, setEditing] = useState<OneDbRecord>()
  /** A moment a record is linked to opens in the Timeline, not as a form of One DB (issue 957). */
  const openEditing = (next: OneDbRecord) => {
    if (next.type !== 'capture') { setEditing(next); return }
    if (openMoment) { setEditing(undefined); openMoment(next) }
  }
  const [renaming, setRenaming] = useState<OneDbRecord>()
  /** The menu of a meeting on a right click: Open, Copy link, Rename, Move to trash. */
  const meetingMenu = (meeting: OneDbRecord) => () => [
    { id: 'open', label: t('Open'), run: () => open(meeting.id) },
    { id: 'copy-link', label: t('Copy link'), run: () => { void copyText(recordLink(meeting)) } },
    { id: 'rename', label: t('Rename'), run: () => setRenaming(meeting) },
    { id: 'trash', label: t('Move to trash'), run: () => { void run(meeting.id, () => api.remove(meeting.id)) } },
  ] satisfies ContextMenuItem[]
  const renameMeeting = async (name: string) => { const meeting = renaming; if (!meeting) return; if (await run(meeting.id, () => api.update(meeting.id, { title: name }, { title: meeting.title }))) setRenaming(undefined) }
  const [elsewhere, setElsewhere] = useState<RecordingState | null>(null)
  const { general, appearance } = data.settings, chooser = useRef<HTMLInputElement>(null), { dropProps } = useUploads()
  const files = useAddedRecordings({ incognito: !!data.incognito?.session, language: appearance.captionSpoken || general.voiceLanguage || undefined, added: async record => { open(record.id); await refresh() } })
  const addFiles = (items: readonly UploadItem[]) => { if (files.add(items, title.trim())) setTitle('') }
  const meetings = useMemo(() => data.records.filter(isMeeting).sort((a, b) => (b.startAt ?? '').localeCompare(a.startAt ?? '')), [data.records])
  const chosen = meetings.find(({ id }) => id === opened) ?? meetings[0]

  useEffect(() => {
    // Another window may be recording, or may have been. This one knows of its own.
    if (step !== 'off' || !visible) { setElsewhere(null); return }
    let live = true
    api.recording().then(({ recording }) => { if (live) setElsewhere(recording) }).catch(() => undefined)
    return () => { live = false }
  }, [api, step, visible, data])

  return <div className="page" hidden={!visible} {...dropProps('meeting', addFiles)}>
    <form className="card space-y-3" onSubmit={event => { event.preventDefault(); start(title.trim()); setTitle('') }}>
      <div className="flex flex-wrap gap-2">
        <input className="field flex-1 min-w-52" aria-label={t('Name of the meeting')} placeholder={t('Name of the meeting')} maxLength={200} value={title} onChange={event => setTitle(event.target.value)}/>
        <button className="btn primary" disabled={step !== 'off' || !!elsewhere?.alive}><Mic/>{t('Record a meeting')}</button>
        <button type="button" className="btn" disabled={!!files.adding} title={t('Choose a sound or film file that was recorded elsewhere, or drop it on this page.')} onClick={() => chooser.current?.click()}><FileAudio/>{t('Add a recording')}</button>
        <input ref={chooser} hidden multiple type="file" accept="audio/*,video/*" onChange={event => { addFiles([...event.target.files ?? []]); event.target.value = '' }}/>
      </div>
      {files.adding && <div className="flex flex-wrap items-center gap-2" role="status"><LoaderCircle className="animate-spin" aria-hidden="true"/><span className="break-words min-w-0">{t('Adding “{name}”…', { name: files.adding })}</span>
        <button type="button" className="btn" onClick={files.cancel}>{t('Cancel')}</button></div>}
      {files.problem && <p role="alert" className="whitespace-pre-line">{files.problem}</p>}
      <p className="muted">{t(here.capture?'The microphone is recorded, and the sound of the call app only if you have switched that on. Both stay on this computer. Tell the others that you are recording them.':'Only the microphone is recorded, and it stays on this computer. Tell the others that you are recording them.')}</p>
      {here.speech&&data.settings.privacy.meetingAutoSummary==='solum-local'&&<p className="muted">{t('After a normal Stop, Solum tries to transcribe and summarize on this computer only, if local speech recognition is allowed. You can turn this off in Settings.')}</p>}
      {here.capture&&<p className="muted">{t('Solum can notice calls and offer to record them. You switch that on in Settings, under Privacy & Security.')}</p>}
      {elsewhere && <div className="flex flex-wrap items-center gap-2" role="status">
        <span>{t(elsewhere.alive ? 'Another window is recording “{title}”.' : 'The recording of “{title}” was interrupted. What was recorded until then is kept.', { title: elsewhere.title })} {clockOf(elsewhere.ms)}</span>
        <button type="button" className="btn" disabled={!!busy} onClick={() => void run('end', async () => { const { record } = await api.endRecording({ recordId: elsewhere.recordId }); if (record) open(record.id) })}>{t(elsewhere.alive ? 'End it here' : 'Finish it')}</button>
      </div>}
    </form>
    {error && <p role="alert">{error}</p>}
    {!meetings.length ? <EmptyState level={2} icon={<Users/>} title={t('No meetings yet')} description={t('A recorded meeting becomes a record in One DB, with its sound and its transcript.')}/>
      : <div className="grid gap-4 lg:grid-cols-[260px_minmax(0,1fr)]">
        <ul className="card !p-2 self-start" aria-label={t('Meetings')}>{meetings.map(meeting => <ContextMenuArea as="li" key={meeting.id} items={meetingMenu(meeting)}>
          <button className="meeting-row" aria-current={meeting.id === chosen?.id || undefined} onClick={() => open(meeting.id)}>
            <span className="break-words">{meeting.title}</span><span className="muted">{meeting.id === recorded?.id ? t('Recording') : meeting.startAt && formatDate(locale, dateOf(meeting.startAt))}</span></button></ContextMenuArea>)}</ul>
        {chosen && <Meeting key={chosen.id} meeting={chosen} visible={visible} data={data} defaultModel={defaultModel} summaries={summaries} busy={!!busy} run={run} refresh={refresh} edit={() => setEditing(chosen)} place={place?.id === chosen.id ? place : undefined}/>}
      </div>}
    {editing && <RecordForm key={editing.id} record={editing} records={data.records} flagDirectives={data.settings.privacy.flagSuspiciousDirectives} open={openEditing} refresh={refresh} close={() => setEditing(undefined)}/>}
    {renaming && <RenameDialog heading={t('Rename')} label={t('Title')} initial={renaming.title} busy={!!busy} error={error} close={() => setRenaming(undefined)} save={name => void renameMeeting(name)}/>}
  </div>
}

function Meeting({ meeting, visible, data, defaultModel, summaries, busy, run, refresh, edit, place }: { meeting: OneDbRecord; visible: boolean; data: ViewProps['data']; defaultModel: string; summaries: ReturnType<typeof useSummaries>; busy: boolean; run: ReturnType<typeof useAction>['run']; refresh:ViewProps['refresh']; edit: () => void; place?: { ms: number } }) {
  const { t, locale } = useI18n()
  const api = useApi()
  const lines = useMemo(() => transcriptOf(meeting.body), [meeting.body])
  const speakers = useMemo(() => [...new Set(lines.map(({ speaker }) => speaker).filter(Boolean))], [lines])
  const sound = meeting.attachments.find(({ mimeType }) => mimeType.startsWith('audio/'))
  const missingMs = meeting.properties.missingRecordingMs, removedAt = meeting.properties.soundRemovedAt
  const [url, setUrl] = useState('')
  const [loading, setLoading] = useState(false)
  const [problem, setProblem] = useState('')
  const [now, setNow] = useState(-1)
  const [adding, setAdding] = useState(false)
  const [renaming, setRenaming] = useState<{ from: string; to: string }>()
  const player = useRef<HTMLAudioElement>(null), wanted = useRef(0), stop = useRef<AbortController>(undefined)
  useEffect(() => () => { stop.current?.abort() }, [])
  // Nobody could stop it from another page.
  useEffect(() => { if (!visible) player.current?.pause() }, [visible])
  // The address is of one workspace, also when a restored one has the same meeting.
  useEffect(() => () => { setUrl('') }, [api])

  /** Asks for the recording when that is needed, and plays it from there. Only the parts that are played are loaded. */
  const play = async (ms: number) => {
    if (!sound) return
    // Also while it loads: then it begins where the last press was.
    wanted.current = ms / 1000
    if (loading) return
    if (player.current) { player.current.currentTime = wanted.current; void player.current.play().catch(() => undefined); return }
    const mine = stop.current = new AbortController()
    setLoading(true); setProblem('')
    try {
      const address = await api.audio(sound.id, mine.signal)
      if (!mine.signal.aborted) setUrl(address)
    } catch (failure) { if (!mine.signal.aborted) setProblem(errorMessage(failure)) } finally { if (!mine.signal.aborted) setLoading(false) }
  }
  // It shows what was said then. The sound waits until somebody plays it, and begins there too.
  const list = useRef<HTMLOListElement>(null)
  const show = (index: number) => {
    const line = list.current?.children[index] as HTMLElement | undefined
    line?.scrollIntoView?.({ block: 'center' }); line?.focus()
  }
  useEffect(() => {
    if (!place || !visible) return
    if (player.current) player.current.currentTime = place.ms / 1000
    setNow(place.ms)
    show(lines.findLastIndex(({ ms }) => ms !== undefined && ms <= place.ms))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [place, visible])
  // For what the summary points to. A press there wants to hear it too.
  const jumped = useRef<(line: number) => void>(undefined)
  jumped.current = index => { const { ms } = lines[index]!; show(index); if (ms !== undefined) { setNow(ms); void play(ms) } }
  const jump = useCallback((line: number) => jumped.current?.(line), [])
  const at = now < 0 ? -1 : lines.reduce((found, { ms }, index) => (ms !== undefined && ms <= now ? index : found), -1)
  // The captions follow it, also with the translation of what comes next.
  const spoken = useMemo(() => lines.map(({ speaker, text }) => (speaker && speaker + ': ') + text), [lines])
  const [plays, setPlays] = useState(false)
  useEffect(() => { nowPlaying.set(plays && at >= 0 ? { key: meeting.id, title: meeting.title, lines: spoken, index: at } : undefined) }, [plays, at, spoken, meeting.id, meeting.title])
  useEffect(() => () => nowPlaying.set(undefined), [])
  /** Only over the text that this was made from. What somebody else wrote meanwhile stays, and solumd says so. */
  const save = (next: readonly SpokenLine[]) => run('transcript', () => api.update(meeting.id, { body: withTranscript(meeting.body, next, TRANSCRIPT_HEADINGS[locale]) }, { body: meeting.body }))
  const rename = () => {
    const next = renameSpeaker(lines, renaming!.from, renaming!.to)
    if (!next) { setProblem(t('A name can have letters, numbers and spaces, up to 40 of them.')); return }
    setProblem('')
    void save(next).then(done => { if (done) setRenaming(undefined) })
  }

  return <section className="card space-y-4 min-w-0" aria-label={meeting.title}>
    <div className="flex flex-wrap items-start gap-2"><h2 className="flex-1 break-words">{meeting.title}</h2><button className="btn" onClick={edit}><SquarePen/>{t('Open the record')}</button></div>
    {sound ? url ? <audio ref={player} className="w-full" controls preload="metadata" crossOrigin="anonymous" src={url} aria-label={t('Recording of {title}', { title: meeting.title })}
        onLoadedMetadata={() => { player.current!.currentTime = wanted.current; void player.current!.play().catch(() => undefined) }} onTimeUpdate={() => setNow(player.current!.currentTime * 1000)}
        onPlay={() => setPlays(true)} onPause={() => setPlays(false)}
        onError={() => { setPlays(false); setUrl(''); setNow(-1); setProblem(t('The recording could not be played.')) }}/>
      : <button className="btn" disabled={loading} onClick={() => void play(Math.max(0, now))}><Play/>{t(loading ? 'Loading the recording…' : 'Play the recording ({size} MB)', { size: formatNumber(locale, megabytes(sound.sizeBytes)) })}</button>
      : <p className="muted">{typeof removedAt === 'string' && removedAt ? t('The recording was deleted on {date}, because your settings keep sound only for a time.', { date: formatDate(locale, dateOf(removedAt)) }) : t('This meeting has no recording.')}</p>}
    {typeof missingMs === 'number' && <p role="note">{t('{time} of this recording is missing.', { time: clockOf(missingMs) })}</p>}
    {problem && <p role="alert">{problem}</p>}
    {!!speakers.length && <div className="flex flex-wrap items-center gap-2" role="group" aria-label={t('Speakers')}>{speakers.map(name => renaming?.from === name
      ? <form key={name} className="flex gap-1" onSubmit={event => { event.preventDefault(); rename() }}>
          <input className="field !w-40" autoFocus aria-label={t('New name for {name}', { name })} maxLength={40} value={renaming.to} onChange={event => setRenaming({ from: name, to: event.target.value })}
            onKeyDown={event => { if(event.key==='Enter'&&isImeEvent(event))event.preventDefault();if (event.key === 'Escape' && !isImeEvent(event)) setRenaming(undefined) }}/>
          <button className="btn" disabled={busy || !renaming.to.trim()}>{t('Save')}</button></form>
      : <button key={name} className="chip" aria-label={t('Rename {name}', { name })} onClick={() => setRenaming({ from: name, to: name })}>{name}<Pencil/></button>)}</div>}
    <MeetingSummary meeting={meeting} lines={lines} jump={jump} data={data} defaultModel={defaultModel} summaries={summaries} busy={busy} run={run}/>
    <MeetingSpeech meeting={meeting} hasTranscript={!!lines.length} visible={visible} refresh={refresh}/>
    {lines.some(line=>speechGaps.has(line.text))&&<p role="note">{t('Some parts could not be transcribed. The recording is kept.')}</p>}
    {lines.length ? <ol ref={list} className="transcript" aria-label={t('Transcript')}>{lines.map((line, index) => <li key={index} tabIndex={-1} aria-current={index === at || undefined}>
        {line.ms === undefined ? <span/> : <button className="transcript-time" disabled={!sound} aria-label={t('Play from {time}', { time: clockOf(line.ms) })} onClick={() => void play(line.ms!)}>{clockOf(line.ms)}</button>}
        <p>{line.speaker && <strong>{line.speaker} </strong>}{line.text}</p></li>)}</ol>
      : <p className="muted">{t('There is no transcript yet.')}</p>}
    {adding ? <AddTranscript replaces={!!lines.length} busy={busy} cancel={() => setAdding(false)} save={next => void save(next).then(done => { if (done) setAdding(false) })}/>
      : <button className="btn" onClick={() => setAdding(true)}><FileText/>{t(lines.length ? 'Replace the transcript' : 'Add a transcript')}</button>}
  </section>
}

/** From the clipboard or a file, with a look at what was understood before anything is saved. */
function AddTranscript({ replaces, busy, cancel, save }: { replaces: boolean; busy: boolean; cancel: () => void; save: (lines: SpokenLine[]) => void }) {
  const { t, locale } = useI18n()
  const [text, setText] = useState('')
  const [problem, setProblem] = useState('')
  const tooLong = text.length > TRANSCRIPT_LIMITS.characters
  const lines = useMemo(() => tooLong ? [] : readTranscript(text), [text, tooLong])
  const names = [...new Set(lines.map(({ speaker }) => speaker).filter(Boolean))]
  const over = tooLong || lines.length > TRANSCRIPT_LIMITS.lines
  const read = async (file?: File) => {
    setProblem('')
    if (!file) return
    if (file.size > TRANSCRIPT_LIMITS.characters * 4) { setProblem(t('This transcript is too long.')); return }
    try { setText(await file.text()) } catch { setProblem(t('This file could not be read.')) }
  }
  return <div className="space-y-2" role="group" aria-label={t('Add a transcript')}>
    <textarea className="field" rows={8} aria-label={t('Transcript')} placeholder={t('Paste it here, such as “[00:12] Ana: Hello”. Subtitle files work too.')} value={text} onChange={event => setText(event.target.value)}/>
    <label className="btn">{t('Choose a file')}<input className="sr-only" type="file" accept=".txt,.md,.vtt,.srt,text/*" aria-label={t('Choose a file')} onChange={event => { void read(event.target.files?.[0]); event.target.value = '' }}/></label>
    {(problem || over) && <p role="alert">{problem || t('This transcript is too long.')}</p>}
    {!!lines.length && !over && <p role="status">{t('Lines: {count}.', { count: formatNumber(locale, lines.length) })} {names.length ? t('Speakers: {names}.', { names: names.slice(0, 12).join(', ') + (names.length > 12 ? '…' : '') }) : t('No speakers were found.')}</p>}
    {replaces && <p className="muted">{t('It takes the place of the transcript that is there. The changes of the record keep the old one.')}</p>}
    <div className="actions"><button className="btn" onClick={cancel}>{t('Cancel')}</button><button className="btn primary" disabled={busy || over || !lines.length} onClick={() => save(lines)}>{t('Save the transcript')}</button></div>
  </div>
}
