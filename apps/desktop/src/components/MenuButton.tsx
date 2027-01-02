import { createContext, useContext, useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { Check, ChevronDown } from 'lucide-react'
import { scoreText } from '../commandPalette'
import { menuHost } from '../contextMenu'
import './menuButton.css'

export interface MenuEntry {
  id: string
  label: string
  /** A quiet line below the name. */
  line?: string
  /** Quietly at the end of the row, such as what is left. */
  hint?: string
  icon?: ReactNode
  /** Whether it is the one that is chosen or, for a switch, on. Missing for an entry that leads somewhere else. */
  checked?: boolean
  /** It is on or off beside the one that is chosen. */
  isSwitch?: boolean
  disabled?: boolean
  /** With a line above it. */
  apart?: boolean
}

/** Draws the menus in the row below their button. For a window that is only as high as what is in it, where nothing could open over it. */
export const MenusInFlow = createContext(false)

const TYPING_MS = 1000
const GAP = 4, MARGIN = 8, MOST = 440

/** A key of a Korean keyboard has a letter of its own, and the Latin one that the names of models are written in. */
const readings = ({ key, code }: { key: string; code: string }): string[] => [...(key.length === 1 ? [key] : []), ...(/^Key[A-Z]$/.test(code) ? [code.slice(3).toLowerCase()] : [])]

/** The entry that somebody means who types these letters. */
export function bestMatch(labels: readonly string[], typed: readonly string[]): number | undefined {
  const scores = labels.map(label => Math.max(...typed.map(text => scoreText(text, label) ?? 0))), best = Math.max(...scores)
  return best > 0 ? scores.indexOf(best) : undefined
}

/**
 * A button that shows what is chosen and opens the choices right there. The list is a real `menu`: letters go to the best match, the
 * arrows, Home, End, Return, Space and Escape work, and the button has the focus again afterwards.
 */
export function MenuButton({ id, label, value, entries, onChoose, icon, mark, disabled, className = '', children }: {
  id?: string
  /** What is chosen here. A screen reader says it before the value. */
  label: string
  /** Missing where nothing is chosen, and the button only opens what can be done. Then it shows its children alone. */
  value?: string
  entries: readonly MenuEntry[]
  onChoose: (id: string) => void
  icon?: ReactNode
  /** A small sign after the value, which `value` names too. */
  mark?: ReactNode
  disabled?: boolean
  className?: string
  /** What the button shows in place of the value. */
  children?: ReactNode
}) {
  const [open, setOpen] = useState(false), button = useRef<HTMLButtonElement>(null), menuId = useId()
  useEffect(() => { if (disabled) setOpen(false) }, [disabled])
  const close = (focus = true) => { setOpen(false); if (focus) button.current?.focus({ preventScroll: true }) }
  const chooses = value !== undefined, name = chooses ? `${label}: ${value}` : label
  return <>
    <button ref={button} id={id} type="button" className={chooses ? `menu-button ${className}` : className} aria-label={name} title={name} aria-haspopup="menu" aria-expanded={open} aria-controls={open ? menuId : undefined} disabled={disabled}
      onClick={() => setOpen(was => !was)} onKeyDown={event => {
        if ((event.key !== 'ArrowDown' && event.key !== 'ArrowUp') || event.metaKey || event.ctrlKey || event.altKey) return
        event.preventDefault(); event.stopPropagation(); setOpen(true)
      }}>
      {chooses ? <>{icon}<span className="menu-button-value">{children ?? value}</span>{mark}<ChevronDown className="menu-button-arrow" aria-hidden="true"/></> : children}
    </button>
    {open && <Menu id={menuId} label={label} entries={entries} button={button} close={close} choose={chosen => { close(); onChoose(chosen) }}/>}
  </>
}

function Menu({ id, label, entries, button, close, choose }: {
  id: string; label: string; entries: readonly MenuEntry[]; button: RefObject<HTMLButtonElement | null>; close: (focus?: boolean) => void; choose: (id: string) => void
}) {
  const inFlow = useContext(MenusInFlow), menu = useRef<HTMLDivElement>(null), rows = useRef<(HTMLButtonElement | null)[]>([])
  const first = entries.findIndex(({ checked, isSwitch }) => checked && !isSwitch)
  const [active, setActive] = useState(Math.max(first, 0))
  const [place, setPlace] = useState<CSSProperties>()
  const typed = useRef({ text: [] as string[], at: 0 })

  // Below the button, or above it where there is more room, and always inside of the window.
  useLayoutEffect(() => {
    const at = button.current?.getBoundingClientRect(), own = menu.current
    if (inFlow || !at || !own) return
    const { innerWidth: width, innerHeight: height } = window, below = height - at.bottom - GAP - MARGIN, above = at.top - GAP - MARGIN
    const up = below < own.scrollHeight && above > below
    setPlace({ left: Math.max(MARGIN, Math.min(at.left, width - own.offsetWidth - MARGIN)), maxBlockSize: Math.min(up ? above : below, MOST), ...(up ? { bottom: height - at.top + GAP } : { top: at.bottom + GAP }) })
  }, [button, inFlow, entries.length])

  useEffect(() => { rows.current[active]?.focus({ preventScroll: true }); rows.current[active]?.scrollIntoView?.({ block: 'nearest' }) }, [active])

  const closeNow = useRef(close)
  closeNow.current = close
  useEffect(() => {
    const away = () => closeNow.current(false)
    const press = ({ target }: Event) => { if (!(target instanceof Node && (menu.current?.contains(target) || button.current?.contains(target)))) away() }
    // An answer that is being written scrolls its own list, which moves nothing here.
    const scroll = ({ target }: Event) => { if (target instanceof Node && target.contains(button.current)) away() }
    document.addEventListener('pointerdown', press, true)
    window.addEventListener('blur', away)
    // In the flow, it is the menu itself that makes its window higher.
    if (!inFlow) { window.addEventListener('resize', away); window.addEventListener('scroll', scroll, true) }
    return () => {
      document.removeEventListener('pointerdown', press, true)
      window.removeEventListener('blur', away)
      window.removeEventListener('resize', away)
      window.removeEventListener('scroll', scroll, true)
    }
  }, [button, inFlow])

  const take = (entry: MenuEntry | undefined) => { if (entry && !entry.disabled) choose(entry.id) }
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.metaKey || event.ctrlKey || event.altKey) return
    // No key that is meant for the menu reaches what is around it.
    event.stopPropagation()
    if (event.key === 'Tab') return close()
    const last = entries.length - 1, typing = Date.now() - typed.current.at < TYPING_MS
    const to = event.key === 'ArrowDown' ? (active === last ? 0 : active + 1) : event.key === 'ArrowUp' ? (active === 0 ? last : active - 1) : event.key === 'Home' ? 0 : event.key === 'End' ? last : undefined
    if (to !== undefined) { event.preventDefault(); typed.current.at = 0; setActive(to) }
    else if (event.key === 'Escape') { event.preventDefault(); close() }
    // Within a name that is being typed, a space is one of its letters.
    else if (event.key === 'Enter' || event.key === ' ' && !typing) { event.preventDefault(); if (!event.repeat) take(entries[active]) }
    else if (readings(event).length) {
      event.preventDefault()
      const text = readings(event).map((letter, index) => (typing && typed.current.text[index] || '') + letter)
      typed.current = { text, at: Date.now() }
      setActive(now => bestMatch(entries.map(entry => entry.label), text) ?? now)
    }
  }

  const list = <div ref={menu} id={id} role="menu" aria-label={label} className="menu-list" data-in-flow={inFlow || undefined} style={inFlow ? undefined : place} onKeyDown={onKeyDown}>
    {entries.map((entry, index) => <button key={entry.id} ref={element => { rows.current[index] = element }} type="button" tabIndex={-1} className="menu-row" data-active={index === active || undefined} data-apart={entry.apart || undefined}
      role={entry.checked === undefined ? 'menuitem' : entry.isSwitch ? 'menuitemcheckbox' : 'menuitemradio'} aria-checked={entry.checked} aria-disabled={entry.disabled || undefined}
      onPointerMove={() => setActive(index)} onClick={() => take(entry)}>
      {entry.icon}<span className="menu-row-name">{entry.label}{entry.line && <small>{entry.line}</small>}</span>
      {entry.hint && <span className="menu-row-hint">{entry.hint}</span>}
      <Check className="menu-row-check" data-on={entry.checked || undefined} aria-hidden="true"/>
    </button>)}
  </div>
  return inFlow ? list : createPortal(list, menuHost())
}
