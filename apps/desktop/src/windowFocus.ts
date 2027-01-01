// Permission reads must run on return from System Settings. Other, more
// expensive snapshots can specify how long the initial read stays fresh.
const resumed = new EventTarget()
const notify = () => resumed.dispatchEvent(new Event('resume'))
let subscriptions = 0

export function onWindowFocus(read: () => void, minimumAge = 0) {
  let last = Date.now()
  const listener = () => {
    const now = Date.now()
    if (now >= last && now - last < minimumAge) return
    last = now
    read()
  }
  if (subscriptions++ === 0) window.addEventListener('focus', notify)
  const controller = new AbortController()
  resumed.addEventListener('resume', listener, { signal: controller.signal })
  return () => {
    if (controller.signal.aborted) return
    controller.abort()
    if (--subscriptions === 0) window.removeEventListener('focus', notify)
  }
}
