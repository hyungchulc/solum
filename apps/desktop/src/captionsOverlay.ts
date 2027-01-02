import { onWindowFocus } from './windowFocus'
/**
 * The captions above other apps (#14). The page of the main window has the microphone, the translation and the answers. It sends
 * what it shows to one small window, which draws that and sends back what is pressed there. Nothing of it is stored.
 */
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { SolumSettings } from './api'
import type { MessageKey } from './i18n'
import type { ResolvedTheme } from './theme'
import { createNativeCaptureController, createNativeCapturePreference, isNativeQuickCapture, type NativeCaptureStatus } from './nativeQuickCapture'
import type { SpeechProblem } from './speech'

/** Said under a line that stays here. */
export const LEFT_OUT = {
  excluded: 'Left out of answers and translations, because an app that you have excluded was in front',
  unknown: 'Left out of answers and translations, because Solum could not tell which app was in front',
} as const satisfies Record<string, MessageKey>
export interface OverlayLine { id: number; text: string; /** Its translation, or null when the line was not sent. */ other?: string | null; /** Neither answers nor translations get it, because of the app in front. */ apart?: keyof typeof LEFT_OUT }
export interface OverlayView {
  language: SolumSettings['general']['language']
  appearance: SolumSettings['appearance']
  step: 'off' | 'starting' | 'listening'
  /** The name of the recording that is played. */
  playing?: string
  translatedTo?: string
  translating: boolean
  lines: OverlayLine[]
  interim: string
  problem?: SpeechProblem
  /** Why nothing is translated any more. */
  translationProblem?: string
  /** The page that listens is covered or hidden, and the speech recognition of the browser engine can end with that. */
  unseen: boolean
  /** What the microphone needs: nothing more, a yes to sending the sound away, one start in Solum, or it is not known yet. Left out while nothing can be started. */
  listen?: 'here' | 'away' | 'first' | 'wait' | 'never'
  /** A meeting is being recorded, and listening opens the microphone once more beside that (#492). */
  beside?: boolean
  ready: boolean
  asking: boolean
  /** A tool waits for a yes, which only Solum itself can take. */
  deciding: boolean
  answerProblem?: string
  answer?: { id: number; about: string; text: string; model: string; withheld: number; leftOut: number }
}
export type OverlayAct = { kind: 'listen'; away: boolean } | { kind: 'ready' | 'stop' | 'stopTranslating' | 'answer' | 'stopAnswer' | 'close' | 'open' }
/** Where it stands, as parts of the room around it. The screen is known by the corner of its work area. */
export interface OverlayPlace { x: number; y: number; screen?: [number, number] }

export const isCaptionsOverlay = () => isNativeQuickCapture() && new URLSearchParams(location.search).get('captions') === 'window'
const call = async (command: string, args?: Record<string, unknown>) => (await import('@tauri-apps/api/core')).invoke(command, args)
const hear = async <T>(event: string, told: (payload: T) => void) => (await import('@tauri-apps/api/event')).listen<T>(event, ({ payload }) => told(payload))

/** What the small window itself can do. */
export const captionsWindow = {
  watch: (told: (view: OverlayView | null) => void) => hear('solum:captions-view', told),
  act: async (action: OverlayAct) => { await call('act_captions_overlay', { action }) },
  /** False while it is being dragged. */
  fit: async (height: number) => await call('fit_captions_overlay', { height }) !== false,
  drag: async () => { await call('drag_captions_overlay') },
}

const storage = { getItem: (key: string) => window.localStorage.getItem(key), setItem: (key: string, value: string) => window.localStorage.setItem(key, value) }
const PLACE = 'solum.native-captions.place'
const isPart = (value: unknown) => typeof value === 'number' && value >= 0 && value <= 1
export function readPlace(text: string | null): OverlayPlace | undefined {
  try {
    const place = JSON.parse(text ?? '') as OverlayPlace
    if (!isPart(place.x) || !isPart(place.y)) return
    const { screen } = place
    return { x: place.x, y: place.y, ...(Array.isArray(screen) && screen.length === 2 && screen.every(Number.isFinite) && { screen }) }
  } catch { return }
}
export const overlayPlace = {
  get: () => { try { return readPlace(storage.getItem(PLACE)) } catch { return } },
  set: (place: OverlayPlace) => { try { storage.setItem(PLACE, JSON.stringify(place)) } catch { /* Then it is forgotten with the next start. */ } },
}

/** One change after the other, and only the newest one of what came meanwhile. */
export function createOverlaySender(send: (view: OverlayView | null, place: OverlayPlace) => Promise<unknown>) {
  let wanted: { view: OverlayView | null; place: OverlayPlace } | undefined, sent = 'null', busy = false
  const next = async () => {
    if (busy) return
    busy = true
    while (wanted) {
      const { view, place } = wanted
      wanted = undefined
      try { await send(view, place) } catch { sent = '' /* No window. The next change tries again. */ }
    }
    busy = false
  }
  return {
    show(view: OverlayView | null, place: OverlayPlace, again = false) {
      const text = JSON.stringify(view)
      if (text === sent && !again) return
      sent = text; wanted = { view, place }
      void next()
    },
  }
}
const sender = createOverlaySender((view, place) => call('update_captions_overlay', { view, place }))

/** By the events, because a page can still be told that it has the focus while it loses it. */
let front: boolean | undefined
const watchFront = (changed: () => void) => {
  const on = () => { front = true; changed() }, off = () => { front = false; changed() }
  const stopFocus = onWindowFocus(on); window.addEventListener('blur', off)
  return () => { stopFocus(); window.removeEventListener('blur', off); front = undefined }
}
const isFront = () => front ??= document.hasFocus()

/**
 * Shows `view` above other apps while `on`, and while Solum is not in front, because then its own captions are there. `act` gets
 * what is pressed in that window, and only while it is shown.
 */
export function useCaptionsOverlay(on: boolean, view: OverlayView, act: (action: OverlayAct) => void) {
  const shown = !useSyncExternalStore(watchFront, isFront) && on
  const now = useRef({ shown, view, act })
  now.current = { shown, view, act }
  // The place of the captions in the app is where it begins, before somebody has moved it.
  const send = (again = false) => sender.show(now.current.shown ? now.current.view : null,
    overlayPlace.get() ?? { x: now.current.view.appearance.captionX / 100, y: now.current.view.appearance.captionY / 100 }, again)
  useEffect(() => { send() })
  useEffect(() => () => { now.current = { ...now.current, shown: false }; send() }, [])
  useEffect(() => {
    if (!on) return
    let live = true
    const stops: (() => void)[] = []
    const keep = (stop: () => void) => { if (live) stops.push(stop); else stop() }
    // It can have asked before this page could hear it, so what is shown is sent once more.
    void hear<OverlayAct>('solum:captions-act', action => { if (!now.current.shown) return; if (action.kind === 'ready') send(true); else now.current.act(action) }).then(stop => { keep(stop); if (live && now.current.shown) send(true) }).catch(() => {})
    void hear<OverlayPlace>('solum:captions-moved', place => overlayPlace.set(place)).then(keep).catch(() => {})
    return () => { live = false; stops.forEach(stop => stop()) }
  }, [on])
}

/** The browser engine asks for the microphone only from the window in front, so the first time is there. True for as long as this page lives. */
export const listened = { before: false }

export const captionsDevice = { preference: createNativeCapturePreference(storage, isNativeQuickCapture, 'solum.native-captions.enabled'), register: createNativeCaptureController(call, 'set_captions_shortcut').register }
export const answerDevice = { preference: createNativeCapturePreference(storage, isNativeQuickCapture, 'solum.native-answer.enabled'), register: createNativeCaptureController(call, 'set_answer_shortcut').register }

/** A shortcut that works in every app for as long as there are keys for it. */
export function useGlobalShortcut(register: typeof captionsDevice.register, keys: string | undefined) {
  const [status, setStatus] = useState<NativeCaptureStatus>('inactive'), active = useRef(false)
  useEffect(() => {
    if (!isNativeQuickCapture()) return
    active.current = false
    void register(keys || null, next => { active.current = next === 'active' && !!keys; setStatus(next) })
  }, [keys])
  return { status, active }
}

/** One that needs a yes on this device before. Off until then. */
export interface DeviceShortcut { enabled: boolean; status: NativeCaptureStatus; failed: boolean; toggle: (on: boolean) => void }
export function useDeviceShortcut({ preference, register }: typeof captionsDevice, shortcut: string | undefined, allowed: boolean): DeviceShortcut & { active: { readonly current: boolean } } {
  const [enabled, setEnabled] = useState(() => preference.enabled()), [failed, setFailed] = useState(false)
  const { status, active } = useGlobalShortcut(register, allowed && enabled ? shortcut : undefined)
  return useMemo(() => ({ enabled, status, failed, active, toggle(on: boolean) {
    const saved = preference.setEnabled(on)
    // What is on its way already does nothing any more.
    if (!on || !saved) active.current = false
    setEnabled(saved && on); setFailed(!saved)
  } }), [enabled, status, failed])
}
