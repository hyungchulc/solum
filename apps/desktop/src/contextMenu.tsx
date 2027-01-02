/**
 * The menus of the packaged app, where a right click on the web view would otherwise offer "Reload" and throw away what one was
 * doing (#950).
 *
 * In a build for development the web view menu stays as it is, because one needs it there. In the packaged app:
 * - in text (an editable field, or selected text) the menu of the system stays, with Cut, Copy, Paste, Look Up and spelling;
 * - on something that registers a menu (a record, a memory page, a message, a card, a picture) Solum's own menu opens;
 * - everywhere else there is no menu at all, and the web view's Reload, Back, Open frame and Download image never show.
 * The same keys do not reload either: they are Refresh, which keeps what one was writing (see `refresh` in shortcuts.ts).
 *
 * A menu is opened from the keyboard too (Shift+F10, or the Context Menu key on a focused thing) and is a real `menu` with
 * `menuitem` children, so a screen reader reads it and the arrows, Home, End, Enter, Space and Escape work.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ComponentPropsWithoutRef, type ElementType, type JSX, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { isImeEvent } from './commandPalette'
import { pressed } from './shortcuts'

export interface ContextMenuItem {
  /** Tells the items of one menu apart. */
  id: string
  /** What it says, in the language of the app. A screen reader reads this. */
  label: string
  /** Keeps the item in the menu, reachable by the arrows, and does nothing when chosen. */
  disabled?: boolean
  run?: () => void | Promise<unknown>
}
export type ContextMenuItems = readonly ContextMenuItem[]

interface OpenMenu {
  key: number
  x: number
  y: number
  items: ContextMenuItems
  /** What the menu is of, for a screen reader. */
  label: string
  /** The thing the menu was opened on. */
  returnTo: HTMLElement | null
  /** What had the focus before the menu opened. */
  previous: HTMLElement | null
  /** Opened from the keyboard, so the first item has the focus at once. */
  keyboard: boolean
}

let open: OpenMenu | undefined
let nextKey = 0
const listeners = new Set<() => void>()
const tell = () => { for (const listener of listeners) listener() }
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } }
/** What is open now, for tests and for whoever wants to know. */
export const contextMenuOpen = () => open

/** The menu of an element (or of the thing it is in), so that a keyboard press on it opens the same menu. */
const registered = new WeakMap<Element, () => ContextMenuItems>()

/** What the app does on Refresh: the same Refresh that the tray menu does. App.tsx answers it without loading the page again. */
export const REFRESH_EVENT = 'solum:tray-refresh'
const defaultRefresh = () => { window.dispatchEvent(new Event(REFRESH_EVENT)) }

interface Mode {
  /** A build for development keeps the menu of the web view. */
  development: boolean
  onRefresh: () => void
}
const defaultMode = (): Mode => ({ development: !import.meta.env.PROD, onRefresh: defaultRefresh })
let mode: Mode = defaultMode()

/** Whether this build keeps the menu of the web view (development) or replaces it (packaged). */
export const keepsWebViewMenu = () => mode.development

const TEXT_INPUT_TYPES = new Set(['text', 'search', 'url', 'tel', 'email', 'password', 'number'])

/** Whether a right click there belongs to the text of the system: an editable field, or text that is selected. */
function inEditableText(target: Element): boolean {
  const box = target.closest('textarea,input,[contenteditable]')
  if (!box) return false
  if (box instanceof HTMLTextAreaElement) return !box.disabled && !box.readOnly
  if (box instanceof HTMLInputElement) return !box.disabled && !box.readOnly && TEXT_INPUT_TYPES.has((box.type || 'text').toLowerCase())
  const value = (box.getAttribute('contenteditable') ?? '').toLowerCase()
  return value === '' || value === 'true' || value === 'plaintext-only'
}

/** Whether the click is on selected text, so that Copy, Look Up and spelling are there. */
function onSelectedText(target: Element, x?: number, y?: number): boolean {
  const selection = typeof window === 'undefined' ? null : window.getSelection?.()
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return false
  if (typeof x === 'number' && typeof y === 'number') {
    let rects = 0
    for (let index = 0; index < selection.rangeCount; index++) {
      for (const rect of Array.from(selection.getRangeAt(index).getClientRects?.() ?? [])) {
        if (!rect.width && !rect.height) continue
        rects++
        if (x >= rect.left - 2 && x <= rect.right + 2 && y >= rect.top - 2 && y <= rect.bottom + 2) return true
      }
    }
    // A layout without boxes (tests, or a hidden selection) falls back to where the selection begins.
    if (rects) return false
  }
  const node = selection.anchorNode ?? selection.getRangeAt(0).startContainer
  return node !== null && target.contains(node)
}

/** Whether the menu of the system must stay for this right click. */
export function keepsNativeMenu(event: Pick<MouseEvent, 'target' | 'clientX' | 'clientY'>): boolean {
  const target = event.target instanceof Element ? event.target : event.target instanceof Node ? event.target.parentElement : null
  if (!target) return false
  return inEditableText(target) || onSelectedText(target, event.clientX, event.clientY)
}

/** Opens a menu at a point of the window. */
export function openContextMenu({ x, y, items, label = '', returnTo = null, keyboard = false }: { x: number; y: number; items: ContextMenuItems; label?: string; returnTo?: HTMLElement | null; keyboard?: boolean }) {
  if (!items.length || mode.development) return
  const previous = typeof document !== 'undefined' && document.activeElement instanceof HTMLElement ? document.activeElement : null
  open = { key: ++nextKey, x, y, items, label, returnTo: returnTo ?? previous, previous, keyboard }
  tell()
}

/** Closes the menu. The focus goes back to where it was, unless whoever chose an item is about to move it. */
export function closeContextMenu(restoreFocus = true) {
  const was = open
  if (!was) return
  open = undefined
  tell()
  if (!restoreFocus) return
  const to = was.previous && was.previous !== document.body ? was.previous : was.returnTo ?? was.previous
  if (to instanceof HTMLElement && to.isConnected) to.focus?.({ preventScroll: true })
}

let installed: (() => void) | undefined

/**
 * Puts the guard of the packaged build in place. Returns the way to take it out again (tests, and a window that goes away).
 * In a development build nothing is listened to: the old menu stays.
 */
export function installContextMenu(options: { development?: boolean; onRefresh?: () => void } = {}): () => void {
  installed?.()
  const development = options.development ?? !import.meta.env.PROD
  mode = { development, onRefresh: options.onRefresh ?? defaultRefresh }
  // Everywhere but text and selected text, the menu of the web view is refused. A menu of Solum's own already handled the press.
  const onContext = (event: MouseEvent) => {
    if (event.defaultPrevented) return
    if (keepsNativeMenu(event)) return
    event.preventDefault()
  }
  // The keys of the web view are not its own any more: the same keys are Refresh, which keeps what one was doing.
  const onKey = (event: KeyboardEvent) => {
    if (isImeEvent(event)) return
    if (!pressed(event, 'refresh')) return
    event.preventDefault()
    mode.onRefresh()
  }
  // A menu opens from the keyboard on whatever has the focus, if it (or what it is in) has one.
  const onKeyMenu = (event: KeyboardEvent) => {
    if (event.defaultPrevented || isImeEvent(event)) return
    if (!(event.key === 'ContextMenu' || event.shiftKey && event.key === 'F10')) return
    const focused = document.activeElement
    if (!(focused instanceof Element)) return
    let element: Element | null = focused
    while (element && !registered.has(element)) element = element.parentElement
    if (!element) return
    const items = registered.get(element)!()
    if (!items.length) return
    event.preventDefault()
    const box = element.getBoundingClientRect?.()
    openContextMenu({ x: box ? box.left + 12 : 0, y: box ? box.bottom : 0, items, returnTo: focused instanceof HTMLElement ? focused : null, keyboard: true })
  }
  const stop = () => {
    document.removeEventListener('contextmenu', onContext)
    window.removeEventListener('keydown', onKey)
    window.removeEventListener('keydown', onKeyMenu)
    closeContextMenu(false)
    if (installed === stop) installed = undefined
    mode = defaultMode()
  }
  if (development) { installed = stop; return stop }
  document.addEventListener('contextmenu', onContext)
  window.addEventListener('keydown', onKey)
  window.addEventListener('keydown', onKeyMenu)
  installed = stop
  return stop
}

/**
 * A thing that has a menu of its own. `items` is asked when the menu opens, so it says what is true then (what is disabled, what
 * is there). The returned ref and handler go on the element of the thing: `useContextMenu(factory)`.
 */
export function useContextMenu(items: () => ContextMenuItems) {
  const latest = useRef(items)
  latest.current = items
  const element = useRef<Element | null>(null)
  const register = useCallback((next: HTMLElement | null) => {
    if (element.current && element.current !== next) registered.delete(element.current)
    element.current = next
    if (next) registered.set(next, () => latest.current())
  }, [])
  useEffect(() => () => { if (element.current) registered.delete(element.current) }, [])
  const onContextMenu = useCallback((event: ReactMouseEvent) => {
    const native = event.nativeEvent
    if (mode.development || keepsNativeMenu(native)) return
    const list = latest.current()
    if (!list.length) return
    event.preventDefault()
    event.stopPropagation()
    const current = event.currentTarget
    const anchor = current instanceof HTMLElement ? current : element.current instanceof HTMLElement ? element.current : null
    openContextMenu({ x: native.clientX, y: native.clientY, items: list, returnTo: anchor, keyboard: false })
  }, [])
  return { ref: register, onContextMenu }
}

type AreaProps<T extends keyof JSX.IntrinsicElements> = { as?: T; items: () => ContextMenuItems } & Omit<ComponentPropsWithoutRef<T>, 'ref'>

/** The same for elements that are drawn in a list, where a hook cannot be called: `<ContextMenuArea as="li" items={...}>`. */
export function ContextMenuArea<T extends keyof JSX.IntrinsicElements = 'div'>({ as, items, ...rest }: AreaProps<T>) {
  const menu = useContextMenu(items)
  const Tag = (as ?? 'div') as ElementType
  const props = { ...rest, ref: menu.ref, onContextMenu: menu.onContextMenu } as unknown as ComponentPropsWithoutRef<T>
  return <Tag {...props}/>
}

/** Where the menu goes: inside the dialog that is in front, so that a menu in a dialog can be used and read; otherwise the page. */
export function menuHost(): HTMLElement {
  const dialogs = document.querySelectorAll<HTMLElement>('dialog[open]')
  return dialogs.length ? dialogs[dialogs.length - 1]! : document.body
}

/** Draws the open menu of this window. It sits once, at the top of the app. */
export function ContextMenuLayer() {
  const menu = useSyncExternalStore(subscribe, contextMenuOpen)
  return menu ? <ContextMenuView key={menu.key} menu={menu}/> : null
}

function ContextMenuView({ menu }: { menu: OpenMenu }) {
  const ref = useRef<HTMLDivElement>(null)
  const itemRefs = useRef<(HTMLButtonElement | null)[]>([])
  const { items } = menu
  const firstEnabled = Math.max(0, items.findIndex(item => !item.disabled))
  const [active, setActive] = useState(firstEnabled)
  const [place, setPlace] = useState({ left: menu.x, top: menu.y })

  // In the window, and when it would run out of it, above or beside the pointer.
  useLayoutEffect(() => {
    const box = ref.current?.getBoundingClientRect()
    if (!box) return
    const margin = 4
    const width = window.innerWidth || 0, height = window.innerHeight || 0
    let left = menu.x, top = menu.y
    if (width && left + box.width > width - margin) left = Math.max(margin, width - box.width - margin)
    if (height && top + box.height > height - margin) top = Math.max(margin, menu.y - box.height)
    setPlace({ left, top })
  }, [menu.x, menu.y])

  // The focus is in the menu at once, on the first item that does something (or the first one when none does), and follows the
  // item that the arrows and the pointer choose.
  useEffect(() => {
    (itemRefs.current[active] ?? ref.current)?.focus({ preventScroll: true })
  }, [active])

  // Anything outside closes it: a press elsewhere, another window, the window changing size or scrolling.
  useEffect(() => {
    const down = (event: PointerEvent) => {
      if (event.target instanceof Node && ref.current?.contains(event.target)) return
      closeContextMenu(false)
    }
    const away = () => closeContextMenu(false)
    document.addEventListener('pointerdown', down, true)
    window.addEventListener('blur', away)
    window.addEventListener('resize', away)
    window.addEventListener('scroll', away, true)
    return () => {
      document.removeEventListener('pointerdown', down, true)
      window.removeEventListener('blur', away)
      window.removeEventListener('resize', away)
      window.removeEventListener('scroll', away, true)
    }
  }, [])

  const choose = (item: ContextMenuItem) => {
    if (item.disabled) return
    closeContextMenu()
    try { void Promise.resolve(item.run?.()).catch(() => undefined) } catch { /* its own thing says what went wrong */ }
  }

  const key = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const last = items.length - 1
    if (last < 0) return
    const move = (to: number) => { event.preventDefault(); event.stopPropagation(); setActive(Math.min(Math.max(to, 0), last)) }
    if (event.key === 'ArrowDown') return move(active >= last ? 0 : active + 1)
    if (event.key === 'ArrowUp') return move(active <= 0 ? last : active - 1)
    if (event.key === 'Home') return move(0)
    if (event.key === 'End') return move(last)
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault(); event.stopPropagation()
      if (!event.repeat) choose(items[active]!)
      return
    }
    if (event.key === 'Escape') {
      event.preventDefault(); event.stopPropagation()
      closeContextMenu()
      return
    }
    if (event.key === 'Tab') {
      event.preventDefault(); event.stopPropagation()
      closeContextMenu()
      return
    }
    if (event.key === 'ContextMenu') { event.preventDefault(); event.stopPropagation(); closeContextMenu(); return }
    // A letter (or a Hangul syllable) goes to the next item that starts with it.
    if (event.key.length === 1 && !isImeEvent(event.nativeEvent)) {
      const letter = event.key.toLocaleLowerCase()
      const order = [...items.keys()].map(step => (active + 1 + step) % items.length)
      const found = order.find(index => items[index]!.label.toLocaleLowerCase().startsWith(letter))
      if (found !== undefined) { event.preventDefault(); event.stopPropagation(); setActive(found) }
    }
  }

  const label = menu.label || undefined
  const node: ReactNode = <div ref={ref} role="menu" aria-label={label} className="context-menu" style={{ left: place.left, top: place.top }} tabIndex={-1} onKeyDown={key}>
    {items.map((item, index) => <button key={item.id} type="button" role="menuitem" tabIndex={-1} ref={element => { itemRefs.current[index] = element }}
      className="context-menu-item" data-active={index === active || undefined} aria-disabled={item.disabled || undefined}
      onPointerMove={() => { if (index !== active) setActive(index) }} onClick={() => choose(item)}>{item.label}</button>)}
  </div>
  return createPortal(node, menuHost())
}
