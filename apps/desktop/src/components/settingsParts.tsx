import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { isImeEvent } from '../commandPalette'

/** Puts the focus on something as soon as it can have it. While a change is saved, all of the settings are switched off. */
export function useFocusOn() {
  const wanted = useRef<() => HTMLElement | null | undefined>(undefined)
  useEffect(() => {
    const element = wanted.current?.()
    if (!element || element.closest('fieldset:disabled')) return
    wanted.current = undefined
    element.focus()
  })
  return (find: () => HTMLElement | null | undefined) => { wanted.current = find }
}

export function Group({ title, children, hint }: { title: string; children: ReactNode; hint?: string }) {
  return <section className="settings-group"><h3>{title}</h3><div className="settings-group-body">{children}</div>{hint && <p className="settings-hint">{hint}</p>}</section>
}
export function Row({ label, children, hint, id }: { label: string; children: ReactNode; hint?: string; id?: string }) {
  return <div className="settings-row"><div className="settings-label"><label htmlFor={id}>{label}</label>{hint && <p>{hint}</p>}</div><div className="settings-control">{children}</div></div>
}
export function ValueInput({ value, label, id, onChange, min, max, disabled, placeholder }: { value: string | number; label: string; id: string; onChange: (value: string | number) => Promise<boolean>; min?: number; max?: number; disabled?: boolean; placeholder?: string }) {
  const [draft, setDraft] = useState(String(value))
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => setDraft(String(value)), [value])
  function commit() {
    if (!input.current!.checkValidity() || (typeof value === 'number' && !draft.trim())) { setDraft(String(value)); return }
    const next = typeof value === 'number' ? Number(draft) : draft
    if (next !== value) void onChange(next).then(saved => { if (!saved) setDraft(String(value)) })
  }
  // A field that goes away with its window, such as by Escape, is never told that it loses the focus.
  const leave = useRef(commit)
  useLayoutEffect(() => { leave.current = commit })
  useLayoutEffect(() => () => leave.current(), [])
  return <input ref={input} id={id} aria-label={label} type={typeof value === 'number' ? 'number' : 'text'} value={draft} placeholder={placeholder} disabled={disabled} min={min} max={max} step={id.endsWith('monthlyBudgetUsd') ? '0.01' : 1}
    onChange={event => setDraft(event.target.value)} onBlur={commit} onKeyDown={event => { if (event.key === 'Enter' && !isImeEvent(event)) event.currentTarget.blur() }}/>
}
