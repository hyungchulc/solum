import { onWindowFocus } from '../windowFocus'
import { useEffect, useMemo, useReducer, useRef, useState, useSyncExternalStore, type KeyboardEvent, type PointerEvent } from 'react'
import { CircleStop, GripVertical, Languages, LoaderCircle, Mic, SlidersHorizontal, X } from 'lucide-react'
import { CAPTION_LANGUAGES, SPOKEN } from '../../../../packages/core/src/captions/captions'
import type { Bootstrap, SolumSettings } from '../api'
import { LEFT_OUT, listened, useCaptionsOverlay } from '../captionsOverlay'
import { createTranslator, nowPlaying, type SaidLine, type Translator } from '../captions'
import { formatNumber, useI18n, type MessageKey } from '../i18n'
import { isChoosing, workModel } from '../../../../packages/core/src/settings/settings'
import { useComputer } from '../computer'
import { useSaidBesideExcluded } from '../appsInFront'
import { macEngine } from '../macCaptions'
import { whereNow, WHY_NOT } from '../macSpeech'
import { microphone } from '../microphone'
import { MICROPHONE_SETTINGS } from '../microphonePermission'
import { MICROPHONE_DENIED } from '../recorder'
import { everyModel } from '../modelChoice'
import { pressed } from '../shortcuts'
import { speech } from '../speech'
import { useApi } from '../workspace'
import { ModelPicker, OnDeviceSwitch } from './ModelPicker'
import { useLearnChoice } from './LearnConsent'
import { AnswerButton, TurnAnswers, useTurnHelp } from './TurnHelp'
import { SpeechHelp } from './voiceParts'
import { errorMessage } from './ui'

type Look = SolumSettings['appearance']
const SIZES = [16, 20, 24, 28, 34, 42, 52, 64], BACKDROPS = [0, 25, 50, 75, 100], COLORS = [['white', 'White'], ['yellow', 'Yellow'], ['black', 'Black']] as const
/** How many lines behind the one that is played are translated before they are needed. */
const AHEAD = 6
const clamp = (value: number) => Math.round(Math.max(0, Math.min(100, value)))

/**
 * What is said, over the page. It listens and translates only after a press here, and only for as long as it is open: neither is
 * saved, so opening it again starts nothing. Only how it looks and the languages are settings.
 */
export function Captions({ data, defaultModel, asked, overApps = false, save, savePause, close, openRecord }: {
  data: Bootstrap; defaultModel: string
  /** Goes up when the user asks for an answer with the shortcut. */
  asked: number
  /** The user wants them above other apps too, while Solum is not in front. */
  overApps?: boolean
  openRecord: (id: string) => void
  save: (patch: Partial<Look>) => Promise<void>; savePause: (ms: number) => void; close: () => void
}) {
  const { t, locale } = useI18n()
  const { system } = useComputer()
  const api = useApi()
  const learn = useLearnChoice(data)
  const heard = useSyncExternalStore(speech.watch, speech.get), playing = useSyncExternalStore(nowPlaying.watch, nowPlaying.get)
  const recorded = useSyncExternalStore(microphone.watch, speech.beside)
  const [look, setLook] = useState(data.settings.appearance), saving = useRef(0)
  const [options, setOptions] = useState(true)
  const [able, setAble] = useState<Awaited<ReturnType<typeof whereNow>> & { key: string }>(), [elsewhere, setElsewhere] = useState(false)
  const [picked, setPicked] = useState(''), [onDevice, setOnDevice] = useState(true)
  const [session, setSession] = useState<{ translator: Translator; source: string; terms: string }>()
  const [, redraw] = useReducer((count: number) => count + 1, 0)
  const box = useRef<HTMLElement>(null), grabbed = useRef<{ x: number; y: number }>(undefined)
  const spoken = look.captionSpoken || SPOKEN[locale], to = look.captionTarget
  const names = useMemo(() => { const names = new Intl.DisplayNames([locale], { type: 'language' }); return (code: string) => names.of(code) ?? code }, [locale])

  useEffect(() => () => speech.clear(), [])
  const standard = defaultModel === 'solum-local' ? 'auto' : workModel(defaultModel), modelId = picked || standard
  const model = everyModel(data).find(({ id }) => id === modelId), stays = onDevice || model?.kind === 'local'
  /** What the page says about a translation. When any of it changes, also from another window, it is not what the user allowed. */
  const terms = JSON.stringify([to, modelId, stays])
  const text = useMemo(() => JSON.stringify(playing?.lines), [playing?.lines])
  // What the user allowed is over with the end of what it was for, and when somebody edits it. A recording can pause.
  const source = playing ? 'recording ' + playing.key + ' ' + text : heard.step !== 'off' ? 'microphone ' + heard.session : ''
  const translator = session && session.terms === terms && (session.source === source || !source && session.source.startsWith('recording ')) ? session.translator : undefined
  useEffect(() => { if (!translator) setSession(undefined) }, [translator])
  useEffect(() => () => translator?.close(), [translator])
  // It can be edited during the pause, so nothing of it that waits is sent before it is played again.
  useEffect(() => { if (!playing && session?.source.startsWith('recording ')) translator?.rest() }, [playing, session, translator])
  // It would go on in the language from before.
  useEffect(() => { if (heard.step !== 'off' && heard.language !== spoken) speech.stop() }, [heard.step, heard.language, spoken])
  // The next time is another question, also after a failure or in another language.
  useEffect(() => setElsewhere(false), [heard.session, heard.step, spoken])
  // Another window, or an agent, may have changed it. Not over a change of here that is on its way.
  useEffect(() => { if (!saving.current) setLook(data.settings.appearance) }, [data.settings.appearance])
  // The helper of the Mac app first, because it takes the sound of the one microphone and sends it nowhere.
  const hasMac = !!data.speaksHere, incognito = !!data.incognito?.session, placeKey = JSON.stringify([spoken, hasMac, incognito]), idle = heard.step === 'off', [looks, lookAgain] = useReducer((count: number) => count + 1, 0)
  const ownEngine = useMemo(() => macEngine(api), [api])
  useEffect(() => {
    if (!idle) return
    let live = true
    const look = () => void whereNow(spoken, hasMac ? { api, incognito, language: spoken } : undefined, speech).then(place => { if (live) setAble({ ...place, ...(place.why === 'busy' && { by: 'mac' as const }), key: placeKey }) })
    look()
    // Whoever comes back from the settings of the computer may have changed it there.
    const stopFocus = hasMac ? onWindowFocus(look) : undefined
    return () => { live = false; stopFocus?.() }
  }, [api, spoken, hasMac, incognito, placeKey, idle, looks])
  const change = (patch: Partial<Look>) => {
    setLook(now => ({ ...now, ...patch }))
    saving.current++
    void save(patch).finally(() => { saving.current-- })
  }

  // What is played goes first, because the user has just started it.
  const said = useMemo((): readonly SaidLine[] => playing ? playing.lines.map((text, id) => ({ id, text })) : heard.lines, [playing?.lines, heard.lines])
  const end = playing ? playing.index + 1 : said.length, start = Math.max(0, end - look.captionLines), lines = said.slice(start, end)
  const ahead = playing ? end + AHEAD : end
  const place = able?.key === placeKey ? able : undefined, local = place && place.by !== 'away', cannot = place?.by === 'none', onMac = place?.by === 'mac'
  const beside = recorded && !onMac
  const listen = () => speech.start(data.workspaceKey, spoken, local === true, ...(onMac ? [ownEngine] as const : []))
  const { watches, apart } = useSaidBesideExcluded(heard, data.settings.privacy.excludeApps)
  /** Nothing is said of one that is only known in a moment. */
  const leftOut = (line: SaidLine) => { const why = playing ? undefined : apart.get(line.id); return why === 'waiting' ? undefined : why }
  useEffect(() => { translator?.want(said.slice(start, ahead).filter(line => playing || !apart.has(line.id)), said, playing ? undefined : apart) }, [translator, said, start, ahead, apart, playing])
  const interim = playing ? '' : heard.interim, listening = heard.step !== 'off'

  const stopTranslating = () => setSession(undefined)
  const help = useTurnHelp({ heard, modelId, onDevice: stays, pauseMs: data.settings.general.answerPauseMs, looking: options, session: data.incognito?.session, apart })
  const answered = useRef(asked)
  useEffect(() => { if (answered.current !== asked) { answered.current = asked; help.ask() } })
  const translate = () => setSession({ source, terms, translator: createTranslator((ask, signal) => api.translateCaptions({ ...ask, to, modelId, onDevice: stays }, signal), redraw) })
  const problem = translator?.problem()

  useEffect(() => { if (heard.step === 'listening') listened.before = true }, [heard.step])
  const { given: [newest] } = help
  // Not while Solum is incognito, because the other window stands above everything.
  useCaptionsOverlay(overApps && !data.incognito?.session, {
    language: data.settings.general.language, appearance: look, step: heard.step, playing: playing?.title, translatedTo: translator && names(to), translating: !!translator?.busy(),
    lines: lines.map(line => ({ ...line, other: translator?.of(line), apart: leftOut(line) })), interim, problem: heard.problem, translationProblem: problem === undefined ? undefined : errorMessage(problem),
    unseen: document.visibilityState === 'hidden',
    listen: listening || playing ? undefined : !hasMac && !speech.supported() ? 'never' : cannot ? 'first' : local === undefined ? 'wait' : !listened.before ? 'first' : local ? 'here' : 'away',
    beside,
    ready: help.ready, asking: help.asking, deciding: !!help.deciding, answerProblem: help.problem === undefined ? undefined : errorMessage(help.problem),
    answer: newest && { id: newest.id, about: newest.about.slice(0, 80) + (newest.about.length > 80 ? '…' : ''), text: newest.answer, model: data.models.find(({ id }) => id === newest.modelUsed)?.name ?? newest.modelUsed, withheld: newest.withheld, leftOut: newest.leftOut },
  }, action => {
    // The same questions as for the buttons here, looked at again with what is known now.
    if (action.kind === 'listen') { if (!listening && !playing && listened.before && local !== undefined && !cannot && (local || action.away)) listen() }
    else if (action.kind === 'stop') speech.stop()
    else if (action.kind === 'stopTranslating') stopTranslating()
    else if (action.kind === 'answer') help.ask()
    else if (action.kind === 'stopAnswer') help.stop()
    else if (action.kind === 'open') setOptions(true)
    else if (action.kind === 'close') close()
  })

  /** The box is always inside of the window, because its place is a part of the room that is left around it. */
  const move = (event: PointerEvent) => {
    const from = grabbed.current, rect = box.current?.getBoundingClientRect()
    if (!from || !rect) return
    const part = (at: number, room: number) => room > 0 ? clamp(at / room * 100) : 50
    setLook(now => ({ ...now, captionX: part(event.clientX - from.x, window.innerWidth - rect.width), captionY: part(event.clientY - from.y, window.innerHeight - rect.height) }))
  }
  const drop = () => { if (grabbed.current) { grabbed.current = undefined; change({ captionX: look.captionX, captionY: look.captionY }) } }
  const nudge = (event: KeyboardEvent) => {
    if (!pressed(event, 'moveCaptions')) return
    const [x, y] = ({ ArrowLeft: [-5, 0], ArrowRight: [5, 0], ArrowUp: [0, -5], ArrowDown: [0, 5] } as Record<string, [number, number]>)[event.key]!
    event.preventDefault()
    change({ captionX: clamp(look.captionX + x), captionY: clamp(look.captionY + y) })
  }

  const choice = <K extends keyof Look>(name: K, label: MessageKey, values: readonly (readonly [Look[K], string])[]) => <label className="captions-choice">{t(label)}
    <select className="field" value={String(look[name])} onChange={event => change({ [name]: values.find(([value]) => String(value) === event.target.value)![0] } as Partial<Look>)}>
      {values.map(([value, text]) => <option key={String(value)} value={String(value)}>{text}</option>)}</select></label>
  const languages = CAPTION_LANGUAGES.map(code => [code, names(code)] as const)

  return <section ref={box} className="captions" aria-label={t('Live captions')} style={{ left: `${look.captionX}%`, top: `${look.captionY}%`, transform: `translate(-${look.captionX}%, -${look.captionY}%)` }}>
    <div className="captions-bar">
      <button className="icon captions-grip" aria-label={t('Move the captions')} title={t('Drag, or use the arrow keys.')} onKeyDown={nudge}
        onPointerDown={event => { const rect = box.current!.getBoundingClientRect(); grabbed.current = { x: event.clientX - rect.left, y: event.clientY - rect.top }; event.currentTarget.setPointerCapture?.(event.pointerId) }}
        onPointerMove={move} onPointerUp={drop} onPointerCancel={drop}><GripVertical/></button>
      <span role="status" className="muted">{playing ? playing.title : heard.step === 'listening' ? t('Listening') : heard.step === 'starting' ? t('Starting…') : t('Nobody listens.')}
        {!playing && listening && heard.moved !== undefined && <> · {heard.moved ? t('the microphone is now {name}', { name: heard.moved }) : t('another microphone is used now')}</>}
        {translator && <> · {t('Translated to {language}', { language: names(to) })}{translator.busy() && <LoaderCircle className="animate-spin inline-block" size={12}/>}</>}</span>
      {listening && <button className="btn" onClick={speech.stop}><CircleStop/>{t('Stop listening')}</button>}
      {translator && <button className="btn" onClick={stopTranslating}><CircleStop/>{t('Stop translating')}</button>}
      <AnswerButton help={help}/>
      <button className="icon" aria-label={t('Options')} title={t('Options')} aria-expanded={options} onClick={() => setOptions(value => !value)}><SlidersHorizontal/></button>
      <button className="icon" aria-label={t('Close')} title={t('Close')} onClick={close}><X/></button>
    </div>
    <div className="captions-lines" data-color={look.captionColor} style={{ fontSize: look.captionSize, ['--captions-backdrop' as string]: `${look.captionBackdrop}%` }}>
      {!lines.length && !interim && <p>{t(listening ? 'Say something.' : 'What is said appears here.')}</p>}
      {lines.map(line => { const other = translator?.of(line), why = leftOut(line); return <p key={line.id}>{other ?? line.text}{other ? other !== line.text && <small>{line.text}</small> : other === null && <small>{t('Not sent, because of your excluded words')}</small>}{why && <small>{t(LEFT_OUT[why])}</small>}</p> })}
      {interim && <p className="captions-interim">{interim}</p>}
    </div>
    <TurnAnswers help={help} models={data.models} openRecord={openRecord}/>
    {heard.problem && <p role="alert">{t(heard.problem)}{heard.problem === MICROPHONE_DENIED && system === 'mac' && <> <a className="btn" href={MICROPHONE_SETTINGS}>{t('Open System Settings')}</a></>}</p>}
    {problem !== undefined && <p role="alert">{errorMessage(problem)} <button className="btn" onClick={() => translator!.again()}>{t('Try again')}</button></p>}
    {options && <div className="captions-options">
      {!listening && !playing && (hasMac || speech.supported() ? <fieldset><legend>{t('Microphone')}</legend>
          {choice('captionSpoken', 'Spoken language', [['', t('Same as the app')], ...languages])}
          {place?.why && <p className="muted">{t(WHY_NOT[place.why])}<SpeechHelp note={WHY_NOT[place.why]} tell={lookAgain}/></p>}
          {onMac ? <p className="muted">{t('The speech is recognized on this Mac, and the words come after each short pause. The sound is sent nowhere, and is removed right after.')}</p>
            : cannot ? !place?.why && <p className="muted">{t('This app cannot recognize speech here.')}</p> : local ? <p className="muted">{t('The speech is recognized on this computer.')}</p>
            : local === false && <label className="flex items-start gap-2"><input type="checkbox" checked={elsewhere} onChange={event => setElsewhere(event.target.checked)}/>
              {t('Send the sound away for this. The speech recognition of this app may send it to its maker, such as Apple or Google.')}</label>}
          {beside && <p className="muted">{t('A meeting is being recorded. The speech recognition of this computer opens the microphone once more beside that. When the recording then says that it hears nothing, stop listening.')}</p>}
          <button className="btn primary" disabled={local === undefined || cannot || !local && !elsewhere} onClick={() => { setElsewhere(false); listen() }}><Mic/>{t('Listen')}</button>
        </fieldset> : <p className="muted">{t('This app cannot recognize speech here.')} {t('Captions also follow the recording of a meeting that has a transcript.')}</p>)}
      <fieldset><legend>{t('Model')}</legend>
        <ModelPicker models={data.models} every={everyModel(data)} label={t('Model for translations and answers')} picked={picked} defaultModel={standard} disabled={false} onChange={setPicked} learn={learn}/>
        <OnDeviceSwitch checked={onDevice} disabled={false} onChange={setOnDevice}/>
        <p className="muted">{stays ? t('Only a model on this computer gets what is said.')
          : isChoosing(modelId) ? t('Solum gives every caption while it translates, and what was said last for every answer, to the models that it picks. That can be many requests, and more than one model can get them.')
          : t('{model} gets every caption while it translates, and what was said last for every answer. That can be many requests.', { model: model?.name ?? modelId })}</p>
        {!stays && <p className="muted">{t('Lines with words that you have excluded in the privacy settings are not sent, and neither is the line after them. A word that was misheard is not found.')}</p>}
      </fieldset>
      <fieldset><legend>{t('Translation')}</legend>
        {choice('captionTarget', 'Translate to', [['', t('Off')], ...languages])}
        {to && !source && <p className="muted">{t('Listen, or play the recording of a meeting. Then it can be translated.')}</p>}
        {to && !translator && <button className="btn" disabled={!source} onClick={translate}><Languages/>{t('Translate')}</button>}
      </fieldset>
      <fieldset><legend>{t('Answers')}</legend>
        <label className="flex items-start gap-2"><input type="checkbox" checked={help.byItself} disabled={!listening} onChange={event => help.setByItself(event.target.checked)}/>{t('Look for an answer after every pause')}</label>
        <label className="captions-choice">{t('Length of a pause')}
          <select className="field" value={data.settings.general.answerPauseMs} onChange={event => savePause(Number(event.target.value))}>
            {[...new Set([1000, 2500, 4000, 6000, 10_000, data.settings.general.answerPauseMs])].sort((a, b) => a - b).map(ms => <option key={ms} value={ms}>{t('{count} seconds', { count: formatNumber(locale, ms / 1000) })}</option>)}</select></label>
        <label className="flex items-start gap-2"><input type="checkbox" checked={help.records} disabled={!listening || !help.canRead} onChange={event => help.setRecords(event.target.checked)}/>{t('Use my records and memory')}</label>
        <p className="muted">{t('What fits what is said goes to {model} with it, until the listening ends or you change the model.', { model: model?.name ?? modelId })}</p>
        <label className="flex items-start gap-2"><input type="checkbox" checked={help.web} disabled={!listening || !help.canSearch} onChange={event => help.setWeb(event.target.checked)}/>{t('Look it up on the web')}</label>
        <p className="muted">{help.canSearch ? t('{model} searches the web for what was said. The words of the search leave this computer. Your records and memory are never in that request.', { model: model?.name ?? modelId }) : t('Only Claude and Codex can search the web here.')}</p>
        <label className="flex items-start gap-2"><input type="checkbox" checked={help.tools} disabled={!listening || !help.canUseTools} onChange={event => help.setTools(event.target.checked)}/>{t('Use my tools')}</label>
        <p className="muted">{help.toolNames.length ? <>{t('{model} chooses tools from what was said, only ones that change nothing by the word of their server. A tool that you allowed without a question gets what it needs of it at once. Your records and memory are never part of that.', { model: model?.name ?? modelId })} <span className="break-words">{help.toolNames.join(' · ')}</span></> : t('Switch a tool that changes nothing on under Connections first.')}</p>
        <p className="muted">{t('It gets only what was said since the last answer. Answers go away when nobody listens any more.')}{watches && ' ' + t('What is said while an app that you have excluded is in front is left out, and so is what is said while Solum cannot tell which app is in front.')}</p>
      </fieldset>
      <fieldset><legend>{t('Look')}</legend>
        {choice('captionSize', 'Text size', SIZES.map(size => [size, String(size)] as const))}
        {choice('captionColor', 'Text color', COLORS.map(([value, text]) => [value, t(text)] as const))}
        {choice('captionBackdrop', 'Background', BACKDROPS.map(part => [part, part + '%'] as const))}
        {choice('captionLines', 'Lines', [1, 2, 3, 4, 5, 6].map(count => [count, String(count)] as const))}
      </fieldset>
    </div>}
  </section>
}
