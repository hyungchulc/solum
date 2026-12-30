import { useEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent, type PointerEvent, type RefObject } from 'react'
import { Mic } from 'lucide-react'
import { SPOKEN } from '../../../../packages/core/src/captions/captions'
import type { Api, Bootstrap } from '../api'
import { isImeEvent } from '../commandPalette'
import { packagedDaemonUnavailable, watchManagedDaemon } from '../daemonConnection'
import { useI18n } from '../i18n'
import { whereNow, WHY_NOT, type Mac } from '../macSpeech'
import { microphone } from '../microphone'
import { voiceSpeech } from '../speech'
import { requestSpeechPermission, SPEECH_SETTINGS } from '../speechPermission'
import { createVoice } from '../voice'
import { insertSpoken } from '../voiceText'
import { useApi } from '../workspace'
import { errorMessage } from './ui'

/** A press that is shorter goes on listening until the next one, for whoever cannot hold a button. */
const TAP_MS = 350
/** How often solumd is asked whether it is still there while Solum listens. */
const ALIVE_MS = 3000

export const spokenLanguage = ({ general, appearance }: Bootstrap['settings'], locale: keyof typeof SPOKEN) => general.voiceLanguage || appearance.captionSpoken || SPOKEN[locale]

const macOf = (data: Bootstrap, api: Api): Mac | undefined => data.speaksHere ? { api, incognito: !!data.incognito?.session } : undefined

interface Props {
  data: Bootstrap; refresh: () => Promise<void>
  field: RefObject<HTMLTextAreaElement | null>; draft: string; setDraft: (value: string) => void
  /** Not there while nothing can be sent. */
  send?: (value: string) => unknown
  visible: boolean; disabled: boolean
  /** Nothing of this chat may leave this computer. */
  onDevice: boolean
}

/** The button that puts what is said into the message field. It is not there where no speech can be recognized; Settings says so. */
export const VoiceInput = (props: Props) => props.data.speaksHere || voiceSpeech.supported() ? <SpeakButton {...props}/> : null

function SpeakButton(props: Props) {
  const { data, field, draft, visible, disabled } = props
  const { t, locale } = useI18n()
  const api = useApi()
  const [voice] = useState(() => createVoice())
  const { step, onMac, settled, text, note, asks, why } = useSyncExternalStore(voice.watch, voice.get)
  const beside = useSyncExternalStore(microphone.watch, voiceSpeech.beside)
  const [failure, setFailure] = useState('')
  const now = useRef(props); now.current = props
  const held = useRef<{ by: 'pointer' | 'key'; at: number }>(undefined), pointed = useRef(false), clicks = useRef(false)
  const composing = useRef(false), touched = useRef(false), caret = useRef<{ value: string; at: number; focus: boolean }>(undefined)
  /** The message when it was let go of. */
  const letGoWith = useRef('')
  const waiting = useRef<{ text: string; released: boolean; workspace: string }>(undefined)
  const on = step !== 'off', listens = step === 'starting' || step === 'listening'

  /** Not into a syllable of Korean or Japanese that is only half written, and not while the field cannot be changed. */
  const write = () => {
    const words = waiting.current, { draft, setDraft, send, disabled } = now.current, box = field.current
    if (!words || composing.current || disabled) return
    waiting.current = undefined
    if (words.workspace !== now.current.data.workspaceKey) return
    // One that nobody has been in has its cursor anywhere.
    const { value, caret: at } = insertSpoken(draft, box && touched.current ? box.selectionEnd : draft.length, words.text)
    caret.current = { value, at, focus: pointed.current && words.released }
    setDraft(value)
    // It can take a while, and what was written meanwhile is not finished yet.
    if (!words.released || !send || draft !== letGoWith.current || !now.current.data.settings.general.voiceSendOnRelease) return
    voice.forget()
    void send(value)
  }
  const latest = useRef(write); latest.current = write

  useEffect(() => { latest.current() })
  useEffect(() => {
    const to = caret.current, box = field.current
    if (!to || !box || box.value !== to.value) return
    caret.current = undefined
    // A press with the mouse leaves the cursor where the words are. Whoever holds a key stays at the button.
    if (to.focus) box.focus()
    box.setSelectionRange(to.at, to.at)
  }, [draft, field])
  useEffect(() => {
    const box = field.current
    if (!box) return
    const begin = () => { composing.current = true }, touch = () => { touched.current = true }
    // After what the end of it changes in the field.
    const end = () => { composing.current = false; setTimeout(() => latest.current()) }
    box.addEventListener('compositionstart', begin); box.addEventListener('compositionend', end); box.addEventListener('focus', touch)
    if (box === document.activeElement) touch()
    return () => { box.removeEventListener('compositionstart', begin); box.removeEventListener('compositionend', end); box.removeEventListener('focus', touch) }
  }, [field])
  // Another workspace, or incognito that begins or ends, is another message field.
  useEffect(() => () => voice.cancel(), [voice])
  useEffect(() => { if (!visible) { held.current = undefined; voice.end('away'); voice.forget() } }, [visible, voice])
  // Once the message is gone, so is what was said about it.
  useEffect(() => { if (!draft) voice.forget() }, [!draft, voice])

  useEffect(() => {
    if (!on) return
    const lose = () => { if (held.current) { held.current = undefined; voice.end('away') } }
    const hide = () => { if (document.visibilityState === 'hidden') { held.current = undefined; voice.end('away') } }
    // First of all, because Escape also closes things.
    const key = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape' || isImeEvent(event)) return
      event.preventDefault(); event.stopPropagation(); held.current = undefined; voice.cancel()
    }
    let asking = false
    const timer = setInterval(() => {
      if (asking) return
      asking = true
      api.incognito().catch(() => voice.end('solumd')).finally(() => { asking = false })
    }, ALIVE_MS)
    const unwatch = watchManagedDaemon(() => { if (packagedDaemonUnavailable()) voice.end('solumd') })
    // Whoever holds the button in another window lets go of it there, and nobody here would hear of that.
    window.addEventListener('blur', lose); document.addEventListener('visibilitychange', hide); document.addEventListener('keydown', key, true)
    return () => { clearInterval(timer); unwatch(); window.removeEventListener('blur', lose); document.removeEventListener('visibilitychange', hide); document.removeEventListener('keydown', key, true) }
  }, [on, voice, api])

  const start = () => {
    // Private mode cannot take a name out of a sound.
    const elsewhere = props.onDevice || data.settings.privacy.privateMode ? 'never' : data.settings.general.voiceElsewhere ? 'allowed' : 'ask'
    setFailure('')
    // Ends a syllable that is only half written, and the cursor stays.
    if (document.activeElement === field.current) field.current?.blur()
    const workspace = data.workspaceKey
    void voice.start(workspace, spokenLanguage(data.settings, locale), elsewhere, (text, released) => { waiting.current = { text, released, workspace }; latest.current() }, macOf(data, api))
  }
  const release = () => { if (voice.get().step === 'ending') return; letGoWith.current = draft; voice.release() }
  /** The first press begins, and the next one ends what a short press has begun. */
  const press = (by?: 'pointer' | 'key') => {
    pointed.current = by === 'pointer'
    if (voice.get().step !== 'off') { held.current = undefined; release(); return }
    if (by) held.current = { by, at: Date.now() }
    start()
  }
  const letGo = (by: 'pointer' | 'key') => {
    const mine = held.current
    if (mine?.by !== by) return
    held.current = undefined
    if (Date.now() - mine.at >= TAP_MS) release()
  }
  const down = (event: PointerEvent<HTMLButtonElement>) => {
    if (event.button || event.ctrlKey) return
    // So that letting go counts wherever the pointer is by then.
    event.currentTarget.setPointerCapture?.(event.pointerId)
    clicks.current = true
    press('pointer')
  }
  const keyDown = (event: KeyboardEvent) => {
    if (event.key === 'Enter' && event.repeat) event.preventDefault()
    if (event.key !== ' ') return
    event.preventDefault()
    if (!event.repeat) press('key')
  }
  const keyUp = (event: KeyboardEvent) => { if (event.key === ' ') { event.preventDefault(); letGo('key') } }
  /** A pointer or the space bar has done it already. This is for Enter, and for the press of a screen reader. */
  const click = (detail: number) => { if (detail === 0 || !clicks.current) press(); clicks.current = false }
  const lose = (by: 'pointer' | 'key') => { if (held.current?.by === by) { held.current = undefined; voice.end('away') } }
  const allow = async () => {
    try { await api.updateSettings({ general: { voiceElsewhere: true } }); await props.refresh(); voice.forget() } catch (problem) { setFailure(errorMessage(problem)) }
  }

  /** macOS shows its question only after this press, and takes the window away for that. */
  const permit = async () => {
    setFailure('')
    try {
      const answer = await requestSpeechPermission()
      if (answer === 'prompt') setFailure(t('macOS has no answer yet. Try again.'))
      else voice.tell(answer === 'granted' ? 'Solum may recognize speech on this Mac now. Hold the button and speak.' : WHY_NOT[answer])
    } catch (problem) { setFailure(errorMessage(problem)) }
  }

  const how = t('Hold it and speak, or press it once to start and once more to stop. Escape cancels.')
  // The helper of the Mac app gets the sound of the one microphone, so it opens none.
  const warning = beside && !(on ? onMac : data.speaksHere && !data.incognito?.session) && t('A meeting is being recorded. The speech recognition of this computer opens the microphone once more beside that. When the recording then says that it hears nothing, stop listening.')
  return <>
    <button type="button" className="btn !px-2" style={{ touchAction: 'none' }} aria-label={t('Speak')} title={warning ? how + ' ' + warning : how} aria-pressed={listens} disabled={disabled && !on}
      onPointerDown={down} onPointerUp={() => letGo('pointer')} onPointerCancel={() => lose('pointer')} onContextMenu={event => { if (held.current) event.preventDefault() }}
      onKeyDown={keyDown} onKeyUp={keyUp} onBlur={() => lose('key')} onClick={event => click(event.detail)}><Mic/></button>
    {/* In a row of its own below the buttons, so that none of them moves. */}
    <div className={on || note || failure ? 'order-last w-full min-w-0 muted' : 'sr-only'}>
      {/* A screen reader gets what is settled, once. What can still change is only to be seen. */}
      <span role="status" aria-atomic="false">{step === 'starting' ? t('Starting…') : step === 'listening' ? t('Listening') : step === 'ending' ? t(onMac ? 'Turning it into text…' : 'Writing the last words…') : note && [why && t(why), t(note)].filter(Boolean).join(' ')}
        {on && why && ' ' + t(why) + ' ' + t('The speech recognition of this app listens instead. It may send the sound to its maker, such as Apple or Google, as you have allowed.')}
        {on && settled && <span className="sr-only"> {settled}</span>}</span>
      {asks && <> <button type="button" className="btn" onClick={() => void allow()}>{t('Allow it for voice input')}</button></>}
      {note === WHY_NOT.permission && <> <button type="button" className="btn" onClick={() => void permit()}>{t('Allow speech recognition')}</button></>}
      {note === WHY_NOT.denied && <> <a className="btn" href={SPEECH_SETTINGS}>{t('Open System Settings')}</a></>}
      {on && text && <p aria-hidden="true" className="break-words">{text}</p>}
      {on && warning && <p>{warning}</p>}
      {failure && <p role="alert">{failure}</p>}
    </div>
  </>
}

/** For Settings: who would recognize the next message in this language, and not who usually does. */
export function WhereVoiceRuns({ data, language }: { data: Bootstrap; language: string }) {
  const { t } = useI18n(), api = useApi()
  const here = !!data.speaksHere, incognito = !!data.incognito?.session, key = [language, here, incognito].join()
  const [found, setFound] = useState<Awaited<ReturnType<typeof whereNow>> & { key: string }>()
  useEffect(() => {
    let live = true
    const look = () => void whereNow(language, here ? { api, incognito } : undefined, voiceSpeech).then(place => { if (live) setFound({ ...place, key }) })
    look()
    // Whoever comes back from the settings of the computer may have changed it there.
    window.addEventListener('focus', look)
    return () => { live = false; window.removeEventListener('focus', look) }
  }, [api, language, here, incognito, key])
  const where = !here && !voiceSpeech.supported() ? [t('This app cannot recognize speech here.')] : !found || found.key !== key ? [t('Checking…')] : found.by === 'mac' ? [t('The speech is recognized on this Mac once you let go. The sound is sent nowhere, and is removed right after.')]
    : [found.why && t(WHY_NOT[found.why]), found.by === 'here' ? t('The speech is recognized on this computer.') : found.by === 'away' ? t('The speech recognition of this app cannot promise that the sound stays on this computer in this language. It may send it to its maker, such as Apple or Google.')
      : (!found.why || !voiceSpeech.supported()) && t('This app cannot recognize speech here.')]
  return <p className="settings-hint" role="status">{where.filter(Boolean).join(' ')}</p>
}
