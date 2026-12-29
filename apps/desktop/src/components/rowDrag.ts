import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent, type RefObject } from 'react'

/** A pointer that travels less than this has only pressed. The board of One DB has the same. */
const HOLD = 5

/** The row that the pointer is at, and whether it is in its lower half. */
export interface RowPlace { id: string; after: boolean }

interface Drag { id: string; pointer: number; x: number; y: number; moved: boolean; stop: AbortController }

/**
 * Drags the rows of a list with the pointer, because the packaged macOS window takes HTML5 drags for itself.
 * The rows are the children of `list`, each with its `data-id`. `drop` is called once, at the end, and never when the drag was
 * cancelled or ended elsewhere. Text in a row has to be `select-none`, and what a finger can drag by `touch-none`.
 */
export function useRowDrag(list: RefObject<HTMLElement | null>, drop: (id: string, at: RowPlace) => void) {
  const [held, setHeld] = useState<string>()
  const [over, setOver] = useState<RowPlace>()
  const drag = useRef<Drag>(undefined)
  // The list can be read again during a drag, so the drop goes by what is there then.
  const dropNow = useRef(drop)
  dropNow.current = drop

  const rows = () => [...list.current?.children ?? []] as HTMLElement[]
  const place = (x: number, y: number): RowPlace | undefined => {
    if (!list.current?.contains(document.elementFromPoint?.(x, y) ?? null)) return
    // In the gap between two rows it is the lower one.
    const row = rows().find(item => y < item.getBoundingClientRect().bottom) ?? rows().at(-1), box = row?.getBoundingClientRect()
    return row?.dataset.id && box ? { id: row.dataset.id, after: y >= box.top + box.height / 2 } : undefined
  }
  const look = () => {
    const at = drag.current?.moved ? place(drag.current.x, drag.current.y) : undefined
    setOver(last => last?.id === at?.id && last?.after === at?.after ? last : at)
  }
  const release = () => { drag.current?.stop.abort(); drag.current = undefined; setHeld(undefined); setOver(undefined) }

  function hold(event: PointerEvent<HTMLElement>, id: string) {
    const from = event.target as HTMLElement
    // A second pointer neither takes the drag over nor starts another.
    if (drag.current || event.button || from.closest('button, a, input, select, textarea, label, summary, fieldset:disabled')) return
    // Everywhere else a finger scrolls the page.
    if ((event.pointerType === 'touch' || event.pointerType === 'pen') && !from.closest('.touch-none')) return
    const stop = new AbortController(), { signal } = stop
    const now: Drag = { id, pointer: event.pointerId, x: event.clientX, y: event.clientY, moved: false, stop }
    drag.current = now
    // On the window, so that it goes on outside of the row.
    window.addEventListener('pointermove', move => {
      if (move.pointerId !== now.pointer) return
      // It was let go where this window did not hear of it.
      if (!move.buttons) { release(); return }
      if (!now.moved && Math.hypot(move.clientX - now.x, move.clientY - now.y) < HOLD) return
      if (!now.moved) { now.moved = true; setHeld(id) }
      now.x = move.clientX; now.y = move.clientY
      move.preventDefault()
      look()
    }, { signal })
    window.addEventListener('pointerup', up => {
      if (up.pointerId !== now.pointer) return
      const at = now.moved ? place(up.clientX, up.clientY) : undefined
      release()
      if (at) dropNow.current(id, at)
    }, { signal })
    window.addEventListener('pointercancel', gone => { if (gone.pointerId === now.pointer) release() }, { signal })
    window.addEventListener('blur', release, { signal })
    // The rows move below a pointer that stands still.
    window.addEventListener('scroll', look, { signal, capture: true })
    // First of all, because Escape would also close the window that the list is in.
    window.addEventListener('keydown', key => {
      if (key.key !== 'Escape' || !now.moved) return
      key.preventDefault(); key.stopImmediatePropagation()
      release()
    }, { signal, capture: true })
  }

  // After each change of the list: the row can be gone, or another one below the pointer.
  useLayoutEffect(() => {
    if (!drag.current) return
    if (rows().some(({ dataset }) => dataset.id === drag.current!.id)) look()
    else release()
  })
  useEffect(() => () => drag.current?.stop.abort(), [])
  return { held, over, hold }
}
