import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent, type RefObject } from 'react'
import { useApi } from '../workspace'
import { scrollAtEdges } from './edgeScroll'

/** A pointer that travels less than this has only pressed. The board of One DB has the same. */
const HOLD = 5

/** The row that the pointer is at, and whether it is in its lower half. */
export interface RowPlace { id: string; after: boolean }

interface Drag { id: string; pointer: number; x: number; y: number; moved: boolean; of: string; api: object; stop: AbortController }

/**
 * Drags the rows of a list with the pointer, because the packaged macOS window takes HTML5 drags for itself.
 * The rows are the children of `list`, each with its `data-id`. `drop` is called once, at the end, and never when the drag was
 * cancelled or ended elsewhere. `of` says which list it is, because the same rows can be in the list of another job or role, or of
 * another workspace: a drag that began in one never ends in another. Text in a row has to be `select-none`, and what a finger can drag by `touch-none`.
 */
export function useRowDrag(list: RefObject<HTMLElement | null>, of: string, drop: (id: string, at: RowPlace) => void) {
  const [held, setHeld] = useState<string>()
  const [over, setOver] = useState<RowPlace>()
  const drag = useRef<Drag>(undefined)
  // The list can be read again during a drag, so the drop goes by what is there then.
  const api = useApi(), now = useRef({ drop, of, api })
  now.current = { drop, of, api }
  const isOther = (drag: Drag) => drag.of !== now.current.of || drag.api !== now.current.api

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
    const mine: Drag = { id, pointer: event.pointerId, x: event.clientX, y: event.clientY, moved: false, of, api, stop }
    drag.current = mine
    // On the window, so that it goes on outside of the row.
    window.addEventListener('pointermove', move => {
      if (move.pointerId !== mine.pointer) return
      // It was let go where this window did not hear of it.
      if (!move.buttons) { release(); return }
      if (!mine.moved && Math.hypot(move.clientX - mine.x, move.clientY - mine.y) < HOLD) return
      if (!mine.moved) { mine.moved = true; setHeld(id) }
      mine.x = move.clientX; mine.y = move.clientY
      move.preventDefault()
      look()
    }, { signal })
    window.addEventListener('pointerup', up => {
      if (up.pointerId !== mine.pointer) return
      const at = mine.moved && !isOther(mine) ? place(up.clientX, up.clientY) : undefined
      release()
      if (at) now.current.drop(id, at)
    }, { signal })
    window.addEventListener('pointercancel', gone => { if (gone.pointerId === mine.pointer) release() }, { signal })
    window.addEventListener('blur', release, { signal })
    // The rows move below a pointer that stands still.
    window.addEventListener('scroll', look, { signal, capture: true })
    scrollAtEdges(() => list.current, () => mine.moved ? mine : undefined, signal)
    // First of all, because Escape would also close the window that the list is in.
    window.addEventListener('keydown', key => {
      if (key.key !== 'Escape' || !mine.moved) return
      key.preventDefault(); key.stopImmediatePropagation()
      release()
    }, { signal, capture: true })
  }

  // After each change: it can be another list, the row can be gone, or another one below the pointer.
  useLayoutEffect(() => {
    if (!drag.current) return
    if (!isOther(drag.current) && rows().some(({ dataset }) => dataset.id === drag.current!.id)) look()
    else release()
  })
  useEffect(() => () => drag.current?.stop.abort(), [])
  return { held, over, hold }
}
