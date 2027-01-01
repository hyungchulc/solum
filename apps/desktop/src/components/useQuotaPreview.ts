import { useLayoutEffect, useRef } from 'react'

// The sidebar can be shorter than even one provider. Keep whole providers in the spare
// space between navigation and Settings. Hidden rows keep their intrinsic height so
// a font or window change can bring them back without a second render.
export function useQuotaPreview() {
  const slot = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const dock = slot.current
    if (!dock?.closest('.sidebar-footer') || typeof ResizeObserver === 'undefined') return
    const heading = dock.querySelector<HTMLElement>('.compact-usage-heading')
    const list = dock.querySelector<HTMLElement>('.compact-quota-list')
    if (!heading || !list) return
    const rows = Array.from(list.children) as HTMLElement[]
    const measure = () => {
      const gap = parseFloat(getComputedStyle(list).rowGap) || 0
      const room = dock.clientHeight - heading.offsetHeight - (parseFloat(getComputedStyle(list).marginBlockStart) || 0)
      let height = 0, full = false
      for (const row of rows) {
        const next = height + (height ? gap : 0) + row.getBoundingClientRect().height
        full ||= next > room
        row.style.visibility = full ? 'hidden' : ''
        if (!full) height = next
      }
      list.style.maxBlockSize = Math.ceil(height) + 'px'
    }
    const observer = new ResizeObserver(measure)
    for (const node of [dock, heading, ...rows]) observer.observe(node)
    measure()
    return () => observer.disconnect()
  })
  return slot
}
