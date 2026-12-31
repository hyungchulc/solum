/** How near an edge the pointer has to be, and how fast it goes at the edge itself, in pixels per second. */
const EDGE = 48, SPEED = 900

function scrollerOf(from: Element | null) {
  for (let at = from; at; at = at.parentElement) if (at.scrollHeight > at.clientHeight && /auto|scroll/.test(getComputedStyle(at).overflowY)) return at
}

/**
 * Scrolls what `from` is in for as long as the pointer of a drag is near its upper or lower edge, or beyond it.
 * `at` is where the pointer is, or nothing while nothing is dragged yet.
 */
export function scrollAtEdges(from: () => Element | null, at: () => { x: number; y: number } | undefined, signal: AbortSignal) {
  let box: Element | undefined, last: number | undefined, frame = 0
  const step = (now: number) => {
    frame = requestAnimationFrame(step)
    // A window that was hidden for long does not jump.
    const passed = Math.min(50, now - (last ?? now)), pointer = at()
    last = now
    if (!pointer) return
    if (!box?.isConnected) box = scrollerOf(from())
    if (!box) return
    const { left, right, top, bottom } = box.getBoundingClientRect(), edge = Math.min(EDGE, (bottom - top) / 4)
    if (pointer.x < left || pointer.x > right) return
    const over = pointer.y < top + edge ? pointer.y - top - edge : pointer.y > bottom - edge ? pointer.y - bottom + edge : 0
    const way = Math.max(-1, Math.min(1, over / edge)) * SPEED * passed / 1000
    // Whole pixels, because a web view can drop the rest and would then stand still.
    if (way) box.scrollTop += Math.sign(way) * Math.ceil(Math.abs(way))
  }
  frame = requestAnimationFrame(step)
  signal.addEventListener('abort', () => cancelAnimationFrame(frame))
}
