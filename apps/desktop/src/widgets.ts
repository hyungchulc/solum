import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { Api, SavedWidget } from './api'
import { useApi } from './workspace'

/** What a widget leaves for the chat: which one the next message changes, or a question of its button. `of` is the workspace that it is about. */
export interface ForChat { of: Api; change?: { id: string; title: string }; question?: string }
let forChat: ForChat | undefined
const listeners = new Set<() => void>()
const tell = () => { for (const listener of listeners) listener() }
const watch = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } }
/** The first screen and the chat can be on the screen together, and a change in one is a change in the other. */
let changes = 0, edits = 0
const restored = new Set<(owner: Api) => void>()
export const useWidgetRevision = () => useSyncExternalStore(watch, () => changes + edits)

export const widgetsForChat = {
  get: () => forChat,
  set(next: ForChat | undefined) { forChat = next; tell() },
  changed() { changes++; tell() },
  editedOnDashboard() { edits++; tell() },
  onRestore(listener: (owner: Api) => void) { restored.add(listener); return () => { restored.delete(listener) } },
  restored(owner: Api) { for (const listener of restored) listener(owner) },
}
export const toChat = () => requestAnimationFrame(() => document.querySelector<HTMLTextAreaElement>('[data-home-composer]')?.focus())

/** For the field of the chat. A question goes behind what is in it, and is sent only by the user. */
export function useForChat(ready: boolean, put: (question: string) => void) {
  const api = useApi(), now = useSyncExternalStore(watch, widgetsForChat.get), here = now?.of === api ? now : undefined
  const latest = useRef(put); latest.current = put
  const question = ready ? here?.question : undefined
  useEffect(() => {
    if (!question) return
    widgetsForChat.set(undefined); latest.current(question)
  }, [question])
  const sent = useRef<ForChat>(undefined)
  return {
    changing: here?.change,
    stop: () => widgetsForChat.set(undefined),
    /** It belongs to the one message that goes out, and comes back when that was not taken. */
    goes: () => { sent.current = here?.change && here; if (here?.change) widgetsForChat.set(undefined) },
    failed: () => { if (sent.current && !forChat) widgetsForChat.set(sent.current); sent.current = undefined },
  }
}

/** The widgets of the user's own with what they show, read again with each new `data`. `hidden` are not looked up. Undefined until it is known which those are. */
export function useWidgets(data: unknown, hidden: string[] | undefined) {
  const api = useApi(), [widgets, setWidgets] = useState<SavedWidget[]>(), [failed, setFailed] = useState(false), asked = useRef(0)
  const count = useSyncExternalStore(watch, () => changes), which = hidden?.join(',')
  const look = useCallback(async () => {
    if (which === undefined) return
    const mine = ++asked.current
    try { const found = await api.widgets(which ? which.split(',') : []); if (mine === asked.current) { setWidgets(found); setFailed(false) } }
    catch { if (mine === asked.current) setFailed(true) }
  }, [api, which])
  useEffect(() => { void look(); return () => { ++asked.current } }, [look, data, count])
  return { widgets, failed, look }
}
