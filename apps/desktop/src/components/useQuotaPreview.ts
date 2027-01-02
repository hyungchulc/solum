import { useLayoutEffect, useRef, useState } from 'react'

/**
 * The sidebar can be shorter than even one program. This says how many groups of limits have room above Settings, each one whole and
 * in their order, with the line below them that counts the others. A group without room is out of the flow and keeps its height, so a
 * larger window brings it back. `others` is whether that line is there in any case.
 */
export function useQuotaPreview(others: boolean) {
  const slot = useRef<HTMLDivElement>(null), [fit, setFit] = useState(Infinity)
  useLayoutEffect(() => {
    const dock = slot.current
    if (!dock?.closest('.sidebar-footer') || typeof ResizeObserver === 'undefined') return
    const heading = dock.querySelector<HTMLElement>('.compact-usage-heading')
    const list = dock.querySelector<HTMLElement>('.compact-quota-list')
    if (!heading || !list) return
    const rows = Array.from(list.querySelectorAll<HTMLElement>('.compact-quota-provider'))
    const size = (value: string) => parseFloat(value) || 0
    const measure = () => {
      const { rowGap, paddingBlockEnd, lineHeight } = getComputedStyle(list), gap = size(rowGap)
      const room = dock.clientHeight - heading.offsetHeight - size(paddingBlockEnd), ends: number[] = []
      let height = 0
      for (const row of rows) {
        const css = getComputedStyle(row), parts = Array.from(row.children).filter(part => part.getClientRects().length)
        height += (height && gap) + size(css.borderBlockStartWidth) + size(css.paddingBlockStart)
        parts.forEach((part, index) => {
          height += (index && size(css.rowGap)) + part.getBoundingClientRect().height
          if (index === parts.length - 1 || part.matches('.compact-quota-group')) ends.push(height)
        })
      }
      const fits = (below: number) => ends.filter(end => end + below <= room).length
      setFit(!others && fits(0) === ends.length ? Infinity : fits(gap + size(lineHeight)))
    }
    const observer = new ResizeObserver(measure)
    for (const node of [dock, heading, ...rows]) observer.observe(node)
    measure()
    return () => observer.disconnect()
  })
  return [slot, fit] as const
}
