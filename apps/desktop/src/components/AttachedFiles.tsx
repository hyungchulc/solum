import { createContext, useContext, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from 'react'
import { AudioLines, File, FileText, Film, Folder, Image, LoaderCircle, X } from 'lucide-react'
import { annotationCropPair, annotationWholeName, annotationWholePicture } from '../../../../packages/core/src/capture/annotationCropDelivery'
import type { AnswerDrawing as Drawing } from '../../../../packages/core/src/capture/answerDrawing'
import { ANY_LANGUAGE, CAPTION_LANGUAGES } from '../../../../packages/core/src/captions/captions'
import { PART_BREAK } from '../../../../packages/core/src/files/blocks'
import { isHeard, type FileState, type FileWords, type Unseen } from '../../../../packages/core/src/files/state'
import { clockOf } from '../../../../packages/core/src/meetings/transcript'
import type { AttachmentMeta } from '../api'
import { appleConnectionClient } from '../appleConnections'
import { useI18n, type MessageKey } from '../i18n'
import { WHY_NOT, whyOf } from '../macSpeech'
import { keepChatEnd } from '../useChatScroll'
import { useApi } from '../workspace'
import { AnswerDrawing, AnswerDrawingParts, PictureAnswerDrawing } from './AnswerDrawing'
import { CopyButton } from './Markdown'
import { errorMessage, Modal } from './ui'
import { SpeechHelp } from './voiceParts'

/** A file of a message. Of one that was sent, only its name is known. */
export type Attached = Pick<AttachmentMeta, 'id' | 'name'> & Partial<Pick<AttachmentMeta, 'kind' | 'mimeType'>>
/** One that was pressed. A picture of the whole `screen` is as large as it can be, with what an answer has drawn on it. */
export type Opened = Attached & { screen?: true; drawing?: Drawing }
/** Shows what is in a file, where the window has its place for that. With `shown` it is below the field, and the same press closes it. */
const Look = createContext<{ open: (file: Opened) => void; shown?: string | null } | undefined>(undefined)
function useLook({ id }: Attached) {
  const look = useContext(Look), below = look?.shown !== undefined
  return look && { open: look.open, says: below ? { 'aria-expanded': look.shown === id } : { 'aria-haspopup': 'dialog' as const } }
}

/** Those of the files that are pictures of the screen. The text on the screen is a file beside them. A message does not say of which type its files are. */
export function screenPictures(files: readonly Attached[]): readonly Attached[] {
  const named = files.map(file => ({ kind: 'file', mimeType: file.kind === 'image' ? 'image/jpeg' : 'text/plain', ...file })), texts = named.filter(({ kind }) => kind === 'file')
  const marked = named.filter(file => annotationCropPair([file, ...texts]))
  return files.filter((_, index) => marked.includes(named[index]!) || marked.some(crop => annotationWholePicture([named[index]!], crop)))
}

/** The files of a question about a marked part of the screen, by their names: the text there, the part, and the whole screen as it was. */
function markOf(files: readonly Attached[]): { text: Attached; part: Attached; whole: Attached } | undefined {
  for (const part of files) {
    const text = files.find(({ name }) => part.name.endsWith('.jpg') && name === part.name.replace(/\.jpg$/, '.txt')), whole = text && files.find(({ name }) => name === annotationWholeName(part.name))
    if (text && whole) return { text, part, whole }
  }
}
/** A picture of the screen has most likely the form of this one. */
const screenRatio = () => (window.screen.width || 16) / (window.screen.height || 10)
/** The picture of a file, and with a `place` only once that is in sight, since a long chat can hold many large ones. `null` when there is none any more. */
function usePicture({ id }: Attached, place?: RefObject<Element | null>) {
  const api = useApi(), [near, setNear] = useState(!place || typeof IntersectionObserver === 'undefined'), [src, setSrc] = useState<string | null>()
  useEffect(() => {
    if (near || !place?.current) return
    const watch = new IntersectionObserver(seen => { if (seen.some(({ isIntersecting }) => isIntersecting)) setNear(true) })
    watch.observe(place.current)
    return () => watch.disconnect()
  }, [near, place])
  useEffect(() => {
    if (!near) return
    const stop = new AbortController(), take = (next: string | null) => { if (!stop.signal.aborted) setSrc(next) }
    void api.attachedPicture(id, stop.signal).then(({ dataUrl }) => take(dataUrl), () => take(null))
    return () => stop.abort()
  }, [api, id, near])
  return src
}
/** What an answer has drawn. What it drew on the screen is shown on the picture of that, and a press opens it large like every other file. */
export function DrawnAnswer({ drawing, files = [], live }: { drawing: Drawing; files?: readonly Attached[]; live?: boolean }) {
  const screen = drawing.place === 'picture' ? markOf(files)?.whole : undefined
  return screen ? <DrawnOnScreen key={screen.id} file={screen} drawing={drawing} live={live}/> : <AnswerDrawing drawing={drawing} live={live}/>
}
function DrawnOnScreen({ file, drawing, live }: { file: Attached; drawing: Drawing; live?: boolean }) {
  const { t } = useI18n(), look = useLook(file), place = useRef<HTMLElement>(null), src = usePicture(file, place)
  if (src === null) return <AnswerDrawing drawing={drawing} live={live}/>
  // Until the picture is there, its place is kept.
  const inside = src ? <><img src={src} alt=""/><PictureAnswerDrawing drawing={drawing} live={live}/></> : <span className="block" style={{ aspectRatio: screenRatio() }}/>
  return <figure ref={place} className="answer-drawing my-3" data-place="picture">
    {look ? <button type="button" className="drawn-picture" aria-label={t('Open {name}', { name: file.name })} title={t('Open {name}', { name: file.name })} {...look.says} onClick={() => look.open({ ...file, screen: true, drawing })}>{inside}</button> : <div className="drawn-picture">{inside}</div>}
    <AnswerDrawingParts drawing={drawing}/>
  </figure>
}

const ICON: Partial<Record<FileState['kind'], typeof File>> = { picture: Image, sound: AudioLines, film: Film, folder: Folder, pdf: FileText, office: FileText, archive: FileText, document: FileText, text: FileText }
const WHY: Partial<Record<Unseen, MessageKey>> = {
  unknown: 'Solum cannot read this kind of file.', locked: 'It is locked with a password.', damaged: 'It is damaged.', tooLarge: 'It is too large to read.', empty: 'There is no text in it.',
  elsewhere: 'Only the Solum app on a Mac can read this kind of file.', incognito: 'It can only be read from the disk, and Solum keeps nothing there while it is incognito.',
  unheard: 'What is said in it could not be written down.',
}
/** How often the window looks whether a file is read, and a long sound written down. */
const SOON_MS = 500, LATER_MS = 2000

/** How far Solum is with a file. Whoever asks for that wants it read, so a sound is written down while its message is still being written. */
function useReading(file: string, asks = true) {
  const api = useApi(), [state, setState] = useState<FileState>(), [again, setAgain] = useState<{ language?: string }>()
  useEffect(() => {
    if (!asks) return
    const stop = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    const show = (next: FileState) => {
      if (stop.signal.aborted) return
      setState(next)
      if (next.reading) timer = setTimeout(look, next.totalMs ? LATER_MS : SOON_MS)
    }
    const failed = () => show({ kind: 'other', why: 'failed' })
    const look = () => void api.fileReading(file, stop.signal).then(show, failed)
    if (again) void api.readFileAgain(file, again.language, stop.signal).then(show, failed); else look()
    return () => { stop.abort(); clearTimeout(timer) }
  }, [api, file, again, asks])
  // What was there is over, also when the next answer is the same.
  return { state, readAgain: (language?: string) => { setState(old => old && { kind: old.kind, reading: true }); setAgain({ language }) } }
}

function Reading({ state }: { state?: FileState }) {
  const { t } = useI18n()
  return <span role="status">{t(isHeard(state?.kind) ? 'Writing down what is said…' : 'Reading…')}{state?.totalMs !== undefined && <> {t('{done} of {total}', { done: clockOf(state.doneMs ?? 0), total: clockOf(state.totalMs) })}</>}</span>
}
/** Why nothing of a file can be read, and what helps. */
function WhyUnread({ state: { kind, why = 'failed', speech }, readAgain }: { state: FileState; readAgain: () => void }) {
  const { t } = useI18n(), not = why === 'unheard' && whyOf(speech), sentence = not ? WHY_NOT[not] : why === 'empty' && isHeard(kind) ? 'Nobody speaks in it.' : WHY[why] ?? 'It could not be read.'
  // Of a film it gets a few pictures, whatever is heard in it. The yes of macOS reads it again by itself.
  return <>{t(sentence)}{!(kind === 'film' && (why === 'unheard' || why === 'empty')) && <> {t('The model gets only its name.')}</>}
    {not && <SpeechHelp note={WHY_NOT[not]} tell={readAgain}/>}
    {(why === 'failed' || why === 'unheard' && (not !== 'permission' || appleConnectionClient.here())) && <> <button type="button" className="btn" onClick={readAgain}>{t('Try again')}</button></>}</>
}

/** The files of the message that is being written. What is wrong with one is said before it is sent. */
export function DraftFiles({ files, remove }: { files: readonly Attached[]; remove: (id: string) => void }) {
  // The text on the screen is there already.
  const screen = screenPictures(files)
  return files.map(file => <DraftFile key={file.id} file={file} asks={!screen.includes(file)} remove={remove}/>)
}
function DraftFile({ file, asks, remove }: { file: Attached; asks: boolean; remove: (id: string) => void }) {
  const api = useApi(), { t } = useI18n(), look = useLook(file), { state, readAgain } = useReading(file.id, asks), { id, name, kind } = file
  const Icon = ICON[state?.kind ?? (kind === 'image' ? 'picture' : kind === 'folder' ? 'folder' : 'other')] ?? File
  return <>
    <span className="chip file-chip">
      <button type="button" title={t('Open {name}', { name })} {...look?.says} onClick={() => look?.open(file)}>
        {state?.reading ? <LoaderCircle className="animate-spin" aria-hidden="true"/> : <Icon aria-hidden="true"/>}<span className="truncate" dir="auto">{name}</span></button>
      {state?.reading && <Reading state={state}/>}
      <button type="button" aria-label={t('Remove {name}', { name })} title={t('Remove {name}', { name })} onClick={() => { if (asks) void api.stopFileReading(id).catch(() => {}); remove(id) }}><X aria-hidden="true"/></button>
    </span>
    {state?.why && <div className="file-note"><bdi>{name}</bdi>: <WhyUnread state={state} readAgain={() => readAgain()}/></div>}
  </>
}

/** The files of a message that was sent. A question about the screen shows the part that it is about, and not the three files that carry it. */
export function SentFiles({ files }: { files?: readonly Attached[] }) {
  if (!files?.length) return null
  const mark = markOf(files)
  return <div className="sent-files">{mark && <SentMark key={mark.part.id} {...mark}/>}{files.map((file, at) => mark && Object.values(mark).includes(file) ? null : <SentFile key={at} file={file}/>)}</div>
}
const LEAST_MARK = 44
function SentMark({ text, part, whole }: NonNullable<ReturnType<typeof markOf>>) {
  const { t } = useI18n(), look = useLook(whole), src = usePicture(part)
  if (src === null || !look) return [text, part, whole].map(file => <SentFile key={file.id} file={file}/>)
  const grown = ({ currentTarget: { parentElement: mark } }: { currentTarget: HTMLElement }) => keepChatEnd(mark, mark!.offsetHeight - LEAST_MARK)
  return <button type="button" className="sent-mark" style={{ minHeight: LEAST_MARK }} aria-label={t('Open {name}', { name: whole.name })} title={t('Open {name}', { name: whole.name })} {...look.says} onClick={() => look.open({ ...whole, screen: true })}>{src && <img src={src} alt="" onLoad={grown}/>}</button>
}
function SentFile({ file }: { file: Attached }) {
  const { t } = useI18n(), look = useLook(file), name = <><File aria-hidden="true"/><span className="truncate" dir="auto">{file.name}</span></>
  // Of an imported chat only the names came along.
  return look && file.id ? <button type="button" className="chip" title={t('Open {name}', { name: file.name })} {...look.says} onClick={() => look.open(file)}>{name}</button> : <span className="chip">{name}</span>
}

/** What is in a file as Solum has read it: the picture, or the text. */
function FileContent({ file }: { file: Opened }) {
  const api = useApi(), { t, locale } = useI18n(), { state, readAgain } = useReading(file.id)
  const [shown, setShown] = useState<{ picture?: string; words?: FileWords; problem?: string }>()
  // A picture is there before the words in it are read.
  const kind = state?.kind, there = kind === 'picture' || !!state && !state.reading
  useEffect(() => {
    setShown(undefined)
    if (!there) return
    const stop = new AbortController(), show = (next: typeof shown) => { if (!stop.signal.aborted) setShown(next) }
    void (kind === 'picture' ? api.attachedPicture(file.id, stop.signal).then(({ dataUrl }) => show({ picture: dataUrl })) : api.fileText(file.id, stop.signal).then(words => show({ words }))).catch(problem => show({ problem: errorMessage(problem) }))
    return () => stop.abort()
  }, [api, file.id, kind, there])
  if (!shown) return <p className="muted flex gap-2 items-center"><LoaderCircle className="animate-spin" aria-hidden="true"/><Reading state={state}/></p>
  const { picture, words, problem } = shown, text = words?.text.replaceAll(PART_BREAK, '').trim(), language = words?.language ?? ANY_LANGUAGE, names = new Intl.DisplayNames([locale], { type: 'language' })
  return <>
    {picture && (file.screen ? <div className="drawn-picture"><img src={picture} alt={file.name}/>{file.drawing && <PictureAnswerDrawing drawing={file.drawing}/>}</div> : <img src={picture} alt={file.name}/>)}
    {problem && <p role="alert">{problem}</p>}
    {text ? <div className="markdown-code"><CopyButton text={text} label={t('Copy')}/><pre className="file-text" tabIndex={0} dir="auto" aria-label={file.name}>{text}</pre></div>
      : words && <p>{state?.why ? <WhyUnread state={state} readAgain={() => readAgain()}/> : t(isHeard(kind) ? 'Nobody speaks in it.' : 'There is no text in it.')}</p>}
    {words?.cut && <p className="muted">{t('It is so long that only its start was read.')}</p>}
    {words && isHeard(kind) && state?.why !== 'elsewhere' && state?.why !== 'incognito' && <label className="flex flex-wrap items-center gap-2">{t('Spoken language')}
      <select className="field !mt-0 !w-auto" value={language} onChange={event => readAgain(event.target.value)}>
        <option value={ANY_LANGUAGE}>{t('Automatic')}</option>
        {[...new Set([...CAPTION_LANGUAGES, ...(language === ANY_LANGUAGE ? [] : [language])])].map(code => <option key={code} value={code}>{names.of(code) ?? code}</option>)}</select></label>}
  </>
}

/** In the main window a file opens above the chat. */
export function FileWindows({ children }: { children: ReactNode }) {
  const [file, open] = useState<Opened>(), look = useMemo(() => ({ open }), [])
  return <Look.Provider value={look}>{children}{file && <Modal title={file.name} size={file.screen && 'picture'} close={() => open(undefined)}><div className="file-look" style={file.screen && { '--screen-ratio': screenRatio() } as CSSProperties}><FileContent file={file}/></div></Modal>}</Look.Provider>
}
/** In the small windows over the other apps it opens below the field. */
export const FilesBelow = ({ shown, open, children }: { shown?: Opened; open: (file?: Opened) => void; children: ReactNode }) =>
  <Look.Provider value={{ shown: shown?.id ?? null, open: file => open(file.id === shown?.id ? undefined : file) }}>{children}</Look.Provider>
export function FileBelow({ file, close }: { file: Opened; close: () => void }) {
  const { t } = useI18n()
  return <section className="file-look file-below" aria-label={file.name}>
    <div className="flex items-center gap-2"><b className="truncate me-auto" dir="auto">{file.name}</b><button type="button" className="icon" aria-label={t('Close {name}', { name: file.name })} title={t('Close')} onClick={close}><X aria-hidden="true"/></button></div>
    <FileContent key={file.id} file={file}/>
  </section>
}
