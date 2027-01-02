import { onWindowFocus } from '../windowFocus'
import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent, type PointerEvent, type RefObject } from 'react'
import { Mic } from 'lucide-react'
import type { Bootstrap } from '../api'
import { isImeEvent } from '../commandPalette'
import { ANY_LANGUAGE } from '../../../../packages/core/src/captions/captions'
import { ariaShortcut, formatShortcut, matchesShortcut } from '../../../../packages/core/src/shortcuts/shortcuts'
import { isApplePlatform, letGo as endsPress, speakKeys } from '../shortcuts'
import { useI18n } from '../i18n'
import { whereNow, WHY_NOT } from '../macSpeech'
import { microphone } from '../microphone'
import { voiceSpeech } from '../speech'
import { createTalk } from '../talk'
import { createVoice } from '../voice'
import { insertSpoken } from '../voiceText'
import { useApi } from '../workspace'
import { spokenNow, TalkButton, type SpokenMessage } from './TalkButton'
import { elsewhereOf, macOf, spokenLanguage, useAlive, VoiceHelp, type ChatNow, type VoiceHost } from './voiceParts'

/** A press that is shorter goes on listening until the next one, for whoever cannot hold a button. */
const TAP_MS = 350

/** Somebody wants to speak in the chat where no microphone button heard of it: with the key, held since then, or with the command. */
let waits: { at: number; since?: number } | undefined
/** Looks whether somebody waits. Of the button that is in view. */
let inView: (() => void) | undefined
/** The button in view begins to listen, or the next one that comes into view. Nobody waits for it longer than the chat takes to open. */
export function speakSoon(held?: { shortcut: string; since: number }) {
  const mine: typeof waits = { at: Date.now(), ...(held && { since: held.since }) }
  waits = mine
  if (held) {
    const up = (event: globalThis.KeyboardEvent) => { if (!endsPress(event, held.shortcut)) return; delete mine.since; window.removeEventListener('keyup', up) }
    window.addEventListener('keyup', up)
  }
  inView?.()
}
const OPENS_MS = 2000

export interface VoiceProps {
  data: Bootstrap; refresh: () => Promise<void>
  field: RefObject<HTMLTextAreaElement | null>; draft: string; setDraft: (value: string) => void
  /** Not there while nothing can be sent. */
  send?: (value: string) => unknown
  visible: boolean; disabled: boolean
  /** Nothing of this chat may leave this computer. */
  onDevice: boolean
  chat: ChatNow
}

/** The buttons that put what is said into the message field, and that begin a conversation. They are not there where no speech can be recognized; Settings says so. */
export const VoiceInput = (props: VoiceProps) => props.data.speaksHere || voiceSpeech.supported() ? <VoiceButtons {...props}/> : null

/** One of them at a time. */
function VoiceButtons(props: VoiceProps) {
  const [voice] = useState(() => createVoice()), [talk] = useState(() => createTalk())
  const speaks = useSyncExternalStore(voice.watch, voice.get).step !== 'off', talks = useSyncExternalStore(talk.watch, talk.get).step !== 'off'
  const composing = useRef(false), awaited = useRef<SpokenMessage>(undefined), keep = useRef<(text: string) => void>(() => {})
  return <>
    <SpeakButton {...props} voice={voice} taken={talks} awaited={awaited} composing={composing} keep={keep}/>
    <TalkButton {...props} talk={talk} taken={speaks} awaited={awaited} composing={composing} keep={text => keep.current(text)}/>
  </>
}

/** What a microphone button tells its window about the microphone, so Escape can end it before anything else. `hold` and `letGo` are for a key that is held elsewhere, with the times of its events. */
export interface DictateControl { on: () => boolean; cancel: () => void; hold: (since: number) => void; letGo: (at: number) => void }

/** Home's pair of buttons shares one voice with the conversation beside it; a question about the screen creates its own. */
export interface DictateButtonProps {
  host: VoiceHost
  /** After a change of the settings, such as allowing voice input: Home reads the workspace again. */
  refresh?: () => Promise<void>
  field: RefObject<HTMLTextAreaElement | null>
  draft: string
  setDraft: (value: string) => void
  /** Sends what was let go of, when the user allowed that. Left out, the words wait in the field. */
  send?: (value: string) => unknown
  visible: boolean
  disabled: boolean
  /** Nothing of this chat may leave this computer. */
  onDevice: boolean
  /** Another button of the same chat has the microphone. */
  taken?: boolean
  /** What was said, for the answer that is read aloud. */
  heard?: (words: string) => void
  /** A small window cannot allow voice input in the settings, so it shows no button that would. */
  allowVoiceElsewhere?: boolean
  /** Solum is incognito: no sound is heard, and the button says why. */
  refuseIncognito?: boolean
  /** A small window has its own check of the connection; it does not ask solumd whether it is still there. */
  alive?: boolean
  /** Lets the window around the button end the microphone with Escape first. */
  control?: RefObject<DictateControl | undefined>
  /** The one of Home, shared with the conversation button beside it. */
  voice?: ReturnType<typeof createVoice>
  composing?: RefObject<boolean>
  /** Where a conversation beside this button keeps what could not be sent. */
  keep?: RefObject<(text: string) => void>
}

/** The microphone button that puts what is said into the message field. It is not there where no speech can be recognized. */
export const DictateButton = (props: DictateButtonProps) => props.host.speaksHere || voiceSpeech.supported() ? <Dictate {...props}/> : null

/** With the pointer on the button, with the space bar there, or with the key that works everywhere in Solum. */
type Press = 'pointer' | 'key' | 'shortcut'

function Dictate(props: DictateButtonProps) {
  const { host, field, draft, visible, disabled, taken, control } = props
  const [own] = useState(() => props.voice ?? createVoice()), voice = own
  const { t, locale } = useI18n()
  const api = useApi()
  const { step, onMac, settled, text, note, asks, why } = useSyncExternalStore(voice.watch, voice.get)
  const beside = useSyncExternalStore(microphone.watch, voiceSpeech.beside)
  const now = useRef(props); now.current = props
  const ownComposing = useRef(false), composing = props.composing ?? ownComposing
  const held = useRef<{ by: Press; at: number }>(undefined), pointed = useRef(false), clicks = useRef(false)
  const button = useRef<HTMLButtonElement>(null)
  const touched = useRef(false), caret = useRef<{ value: string; at: number; focus: boolean }>(undefined)
  /** The message when it was let go of. */
  const letGoWith = useRef('')
  const waiting = useRef<{ text: string; released: boolean; workspace: string }>(undefined)
  const on = step !== 'off', listens = step === 'starting' || step === 'listening'

  /** Not into a syllable of Korean or Japanese that is only half written, and not while the field cannot be changed. */
  const write = () => {
    const words = waiting.current, { draft, setDraft, send, disabled } = now.current, box = field.current
    if (!words || composing.current || disabled) return
    waiting.current = undefined
    if (words.workspace !== now.current.host.workspaceKey) return
    // One that nobody has been in has its cursor anywhere. A selection is replaced, as typing would.
    const hasBox = !!box && touched.current
    const start = hasBox && box!.selectionStart !== box!.selectionEnd ? box!.selectionStart ?? draft.length : undefined
    const base = start !== undefined ? draft.slice(0, start) + draft.slice(box!.selectionEnd ?? start) : draft
    const at = start ?? (hasBox ? box!.selectionEnd ?? draft.length : draft.length)
    const { value, caret: next } = insertSpoken(base, at, words.text)
    caret.current = { value, at: next, focus: pointed.current && words.released }
    setDraft(value)
    now.current.heard?.(words.text)
    // It can take a while, and what was written meanwhile is not finished yet.
    if (!words.released || !send || draft !== letGoWith.current || !now.current.host.settings.general.voiceSendOnRelease) return
    voice.forget()
    void send(value)
  }
  const latest = useRef(write); latest.current = write
  useEffect(() => {
    if (!props.keep) return
    const keep = props.keep
    keep.current = text => { waiting.current = { text, released: false, workspace: now.current.host.workspaceKey }; latest.current() }
  })
  useEffect(() => {
    if (!control) return
    control.current = { on: () => voice.get().step !== 'off', cancel: () => { held.current = undefined; voice.cancel() }, hold: since => press('pointer', since), letGo: at => letGo('pointer', at) }
    return () => { control.current = undefined }
  })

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
  }, [field, composing])
  // Another workspace, or incognito that begins or ends, is another message field.
  useEffect(() => () => voice.cancel(), [voice])
  useEffect(() => { if (!visible) { held.current = undefined; voice.end('away'); voice.forget() } }, [visible, voice])
  // Once the message is gone, so is what was said about it.
  useEffect(() => { if (!draft) voice.forget() }, [!draft, voice])
  // An incognito screen hears nothing: what was being said ends, and the button says why.
  useEffect(() => {
    if (!props.refuseIncognito || !host.incognito?.session || voice.get().step === 'off') return
    held.current = undefined
    voice.cancel('Solum is incognito, so it does not listen. Leave incognito and try again.')
  }, [props.refuseIncognito, host.incognito?.session, voice])

  useEffect(() => {
    if (!on) return
    const lose = () => { if (held.current) { held.current = undefined; voice.end('away') } }
    const hide = () => { if (document.visibilityState === 'hidden') { held.current = undefined; voice.end('away') } }
    // First of all, because Escape also closes things.
    const key = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape' || isImeEvent(event)) return
      event.preventDefault(); event.stopPropagation(); held.current = undefined; voice.cancel()
    }
    // Whoever holds the button in another window lets go of it there, and nobody here would hear of that.
    window.addEventListener('blur', lose); document.addEventListener('visibilitychange', hide); document.addEventListener('keydown', key, true)
    return () => { window.removeEventListener('blur', lose); document.removeEventListener('visibilitychange', hide); document.removeEventListener('keydown', key, true) }
  }, [on, voice])
  useAlive(on && props.alive !== false, useCallback(() => voice.end('solumd'), [voice]))

  const start = () => {
    // Ends a syllable that is only half written, and the cursor stays.
    if (document.activeElement === field.current) field.current?.blur()
    if (now.current.refuseIncognito && now.current.host.incognito?.session) { voice.tell('Solum is incognito, so it does not listen. Leave incognito and try again.'); return }
    const workspace = now.current.host.workspaceKey
    void voice.start(workspace, spokenLanguage(now.current.host.settings, locale), elsewhereOf(now.current.host, now.current.onDevice), (text, released) => { waiting.current = { text, released, workspace }; latest.current() }, macOf(now.current.host, api))
  }
  const release = () => { if (voice.get().step === 'ending') return; letGoWith.current = draft; voice.release() }
  /** The first press begins, and the next one ends what a short press has begun. */
  const press = (by?: Press, at = 0) => {
    pointed.current = by === 'pointer' || by === 'shortcut'
    if (voice.get().step !== 'off') { held.current = undefined; release(); return }
    if (by) held.current = { by, at }
    start()
  }
  // By the time of the events themselves. A window that is busy hears of both late, and a short press would look like a long one.
  const letGo = (by: Press, at: number) => {
    const mine = held.current
    if (mine?.by !== by) return
    held.current = undefined
    if (at - mine.at >= TAP_MS) release()
  }
  const down = (event: PointerEvent<HTMLButtonElement>) => {
    if (event.button || event.ctrlKey) return
    // So that letting go counts wherever the pointer is by then.
    event.currentTarget.setPointerCapture?.(event.pointerId)
    clicks.current = true
    press('pointer', event.timeStamp)
  }
  const keyDown = (event: KeyboardEvent) => {
    if (event.key === 'Enter' && event.repeat) event.preventDefault()
    if (event.key !== ' ') return
    event.preventDefault()
    if (!event.repeat) press('key', event.timeStamp)
  }
  const keyUp = (event: KeyboardEvent) => { if (event.key === ' ') { event.preventDefault(); letGo('key', event.timeStamp) } }
  /** A pointer or the space bar has done it already. This is for Enter, and for the press of a screen reader. */
  const click = (detail: number) => { if (detail === 0 || !clicks.current) press(); clicks.current = false }
  const lose = (by: Press) => { if (held.current?.by === by) { held.current = undefined; voice.end('away') } }
  const shortcut = speakKeys(host.settings.general), keys = useRef({ press, letGo }); keys.current = { press, letGo }
  useEffect(() => {
    if (!visible) return
    const can = () => voice.get().step !== 'off' || !now.current.disabled && !now.current.taken
    // A window in front of this one has the keys.
    const inFront = () => { const top = [...document.querySelectorAll('dialog[open]')].at(-1); return !top || top.contains(button.current) }
    const down = (event: globalThis.KeyboardEvent) => {
      if (event.defaultPrevented || isImeEvent(event) || !shortcut || !matchesShortcut(event, shortcut, isApplePlatform()) || !inFront()) return
      event.preventDefault()
      if (!event.repeat && can()) keys.current.press('shortcut', event.timeStamp)
    }
    const up = (event: globalThis.KeyboardEvent) => { if (shortcut && endsPress(event, shortcut)) keys.current.letGo('shortcut', event.timeStamp) }
    document.addEventListener('keydown', down); document.addEventListener('keyup', up)
    const look = () => {
      const asked = waits; waits = undefined
      if (!asked || Date.now() - asked.at >= OPENS_MS || !can()) return
      if (asked.since === undefined) keys.current.press(); else keys.current.press('shortcut', asked.since)
    }
    inView = look; look()
    return () => {
      if (inView === look) inView = undefined
      document.removeEventListener('keydown', down); document.removeEventListener('keyup', up)
    }
  }, [visible, shortcut, voice])
  // The field lost the cursor for what was said, and gets it back also when nothing was.
  const spokeByKey = useRef(false)
  useEffect(() => {
    if (step !== 'off') { spokeByKey.current ||= held.current?.by === 'shortcut'; return }
    if (spokeByKey.current) field.current?.focus()
    spokeByKey.current = false
  }, [step, field])
  const how = t('Hold it and speak, or press it once to start and once more to stop. Escape cancels.') + (shortcut ? ` (${formatShortcut(shortcut, isApplePlatform())})` : '')
  // The helper of the Mac app gets the sound of the one microphone, so it opens none.
  const warning = beside && !(on ? onMac : host.speaksHere && !host.incognito?.session) && t('A meeting is being recorded. The speech recognition of this computer opens the microphone once more beside that. When the recording then says that it hears nothing, stop listening.')
  return <>
    <button ref={button} type="button" className="btn !px-2" style={{ touchAction: 'none' }} aria-label={t('Speak')} aria-keyshortcuts={shortcut && ariaShortcut(shortcut, isApplePlatform())} title={warning ? how + ' ' + warning : how} aria-pressed={listens} disabled={(disabled || !!taken) && !on}
      onPointerDown={down} onPointerUp={event => letGo('pointer', event.timeStamp)} onPointerCancel={() => lose('pointer')} onContextMenu={event => { if (held.current) event.preventDefault() }}
      onKeyDown={keyDown} onKeyUp={keyUp} onBlur={() => lose('key')} onClick={event => click(event.detail)}><Mic/></button>
    {/* In a row of its own below the buttons, so that none of them moves. */}
    <div className={on || note ? 'order-last w-full min-w-0 muted' : 'sr-only'}>
      {/* A screen reader gets what is settled, once. What can still change is only to be seen. */}
      <span role="status" aria-atomic="false">{step === 'starting' ? t('Starting…') : step === 'listening' ? t('Listening') : step === 'ending' ? t(onMac ? 'Turning it into text…' : 'Writing the last words…') : note && [why && t(why), t(note)].filter(Boolean).join(' ')}
        {on && why && ' ' + t(why) + ' ' + t('The speech recognition of this app listens instead. It may send the sound to its maker, such as Apple or Google, as you have allowed.')}
        {on && settled && <span className="sr-only"> {settled}</span>}</span>
      <VoiceHelp note={note} asks={asks} refresh={props.refresh ?? (async () => {})} forget={voice.forget} tell={voice.tell} canAllow={props.allowVoiceElsewhere !== false}/>
      {on && text && <p aria-hidden="true" className="break-words">{text}</p>}
      {on && warning && <p>{warning}</p>}
    </div>
  </>
}

interface Props extends VoiceProps {
  voice: ReturnType<typeof createVoice>
  /** A conversation has the microphone. */
  taken: boolean
  /** The answer to a spoken message can be read aloud. */
  awaited: RefObject<SpokenMessage | undefined>
  composing: RefObject<boolean>
  /** For what a conversation could not send. */
  keep: RefObject<(text: string) => void>
}
function SpeakButton(props: Props) {
  const { data, field, draft, visible, disabled, voice, taken, awaited, composing, keep, refresh, onDevice, setDraft, send } = props
  const now = useRef(props); now.current = props
  return <DictateButton host={data} refresh={refresh} field={field} draft={draft} setDraft={setDraft} send={send} visible={visible} disabled={disabled} onDevice={onDevice} taken={taken} voice={voice} composing={composing} keep={keep}
    heard={words => { awaited.current = spokenNow(words, now.current.chat) }}/>
}


/** For Settings: who would recognize the next message in this language, and not who usually does. */
export function WhereVoiceRuns({ data, language }: { data: Bootstrap; language: string }) {
  const { t, locale } = useI18n(), api = useApi()
  const mac = macOf(data, api), key = [language, mac?.language, mac?.incognito].join()
  const [found, setFound] = useState<Awaited<ReturnType<typeof whereNow>> & { key: string }>()
  useEffect(() => {
    let live = true
    const look = () => void whereNow(language, mac, voiceSpeech).then(place => { if (live) setFound({ ...place, key }) })
    look()
    // Whoever comes back from the settings of the computer may have changed it there.
    const stopFocus = onWindowFocus(look)
    return () => { live = false; stopFocus() }
  }, [api, key])
  const names = new Intl.DisplayNames([locale], { type: 'language' }), languages = mac?.language === ANY_LANGUAGE ? found?.languages?.filter(tag => tag !== ANY_LANGUAGE).map(tag => names.of(tag) ?? tag) : undefined
  const where = !mac && !voiceSpeech.supported() ? [t('This app cannot recognize speech here.')] : !found || found.key !== key ? [t('Checking…')] : found.by === 'mac' ? [t('The speech is recognized on this Mac once you let go. The sound is sent nowhere, and is removed right after.'), !!languages?.length && t('It listens for {languages}.', { languages: new Intl.ListFormat(locale).format(languages) })]
    : [found.why && t(WHY_NOT[found.why]), found.by === 'here' ? t('The speech is recognized on this computer.') : found.by === 'away' ? t('The speech recognition of this app cannot promise that the sound stays on this computer in this language. It may send it to its maker, such as Apple or Google.')
      : (!found.why || !voiceSpeech.supported()) && t('This app cannot recognize speech here.')]
  return <p className="settings-hint" role="status">{where.filter(Boolean).join(' ')}</p>
}
