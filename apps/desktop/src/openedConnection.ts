import { useEffect, useRef, useSyncExternalStore } from 'react'

/** The connection whose notice the user has opened, until its card under Connections has led there. */
type Opened = { source: string; account: string }
let opened: Opened | undefined, at = 0
const listeners = new Set<() => void>()
/** A card that is not there by then is gone. Whoever comes to Connections later has not come from the notice. */
const FOR_MS = 30_000

export const openedConnection = {
  get: () => opened,
  current: () => Date.now()-at <= FOR_MS ? opened : undefined,
  set(next: Opened | undefined) { opened = next; at = Date.now(); for (const listener of listeners) listener() },
  watch(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener) } },
}

/** For a card: goes to it when it is the one. Without an `account`, the card stands for all of them. */
export function useLedHere(source: string, account?: string, then?: (account: string) => void) {
  const card = useRef<HTMLElement>(null), wanted = useSyncExternalStore(openedConnection.watch, openedConnection.get)
  useEffect(() => {
    if (wanted?.source !== source || (account !== undefined && wanted.account !== account)) return
    const late = Date.now() - at > FOR_MS
    openedConnection.set(undefined)
    if (late) return
    then?.(wanted.account)
    card.current?.scrollIntoView?.({ block: 'center' })
    card.current?.focus({ preventScroll: true })
    // `then` is another function on every render, and does the same.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wanted, source, account])
  return card
}
