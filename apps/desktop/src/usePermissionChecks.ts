import { onWindowFocus } from './windowFocus'
import { useCallback, useEffect, useRef, useState } from 'react'
import { askPermission, canRequest, opensSettings, readMacPermissions, type MacPermission, type PermissionId } from './macPermissions'
import { useApi } from './workspace'

/** Only the current page owns a sequence. Stop also cancels a continuation waiting for focus. */
export function usePermissionChecks(disabled: boolean) {
  const api = useApi()
  const [rows, setRows] = useState<MacPermission[]>([])
  const [asked, setAsked] = useState(false)
  const [active, setActive] = useState<PermissionId>()
  const [error, setError] = useState<PermissionId>()
  const [external, setExternal] = useState(false)
  const [restart, setRestart] = useState(false)
  const run = useRef<AbortController | undefined>(undefined)
  const proceed = useRef(false)
  const alive = useRef(false)
  const looking = useRef<Promise<MacPermission[]> | undefined>(undefined)
  const generation = useRef(0)
  const screen = useRef<MacPermission['state']>('unknown')
  const newer = useRef<'granted' | 'missing' | undefined>(undefined)
  const focused = useRef(true)

  const checkScreen = useCallback(() => {
    const mine = ++generation.current
    // A fresh helper can see a change that this process won't see until relaunch.
    void api.capturePermission(false).then(status => {
      if (mine !== generation.current || !alive.current) return
      if (!status.supported || status.why === 'incognito' || status.why === 'disk') return
      if (status.permission !== 'allowed' && status.permission !== 'missing') return
      const fresh = status.permission === 'allowed' ? 'granted' : 'missing'
      newer.current = screen.current !== fresh ? fresh : undefined
      if (fresh === 'missing' && screen.current === 'granted') setAsked(true)
      setRestart(fresh === 'granted' && screen.current === 'missing')
      setRows(previous => previous.map(row => row.id === 'screen' ? { ...row, state: fresh } : row))
    }).catch(() => undefined)
  }, [api])
  const look = useCallback(() => {
    if (looking.current) return looking.current
    const next = readMacPermissions().then(found => {
      if (alive.current && looking.current === next) {
        const current = found.find(row => row.id === 'screen')
        if (current) {
          if (current.state !== screen.current) {
            newer.current = undefined
            setRestart(false)
          }
          screen.current = current.state
          if (newer.current) current.state = newer.current
        }
        setRows(found)
      }
      return found
    }).finally(() => { if (looking.current === next) looking.current = undefined })
    looking.current = next
    return next
  }, [])
  const recheck = useCallback(() => { void look().then(() => { if (alive.current) checkScreen() }) }, [look, checkScreen])
  const stop = useCallback(() => {
    run.current?.abort()
    run.current = undefined
    setActive(undefined)
    setExternal(false)
  }, [])
  useEffect(() => {
    alive.current = true
    recheck()
    const timer = setInterval(() => { void look() }, 1000)
    const focus = () => { focused.current = true; recheck() }
    const blur = () => { focused.current = false }
    const stopFocus = onWindowFocus(focus)
    window.addEventListener('blur', blur)
    return () => {
      alive.current = false
      generation.current++
      looking.current = undefined
      run.current?.abort()
      clearInterval(timer)
      stopFocus()
      window.removeEventListener('blur', blur)
    }
  }, [look, recheck])
  useEffect(() => { if (disabled) stop() }, [disabled, stop])

  const start = async (ids: PermissionId[]) => {
    if (run.current || disabled || !ids.length) return
    const controller = new AbortController()
    run.current = controller
    const { signal } = controller
    setError(undefined)
    let asking = ids[0]
    try {
      for (const id of ids) {
        asking = id
        if (signal.aborted) return
        setActive(id)
        const row = (await look()).find(item => item.id === id)
        if (signal.aborted) return
        if (!row || !canRequest(row) && !(row.state === 'limited' && ids.length === 1)) continue
        const settings = opensSettings(row, asked)
        const outside = settings || id === 'screen'
        proceed.current = false
        await askPermission(row, settings)
        if (signal.aborted) return
        if (id === 'screen') {
          setAsked(true)
          checkScreen()
        }
        // The OS owns its dialog. A settings trip may end with no change at all.
        setExternal(outside && id !== ids.at(-1))
        do {
          if (signal.aborted) return
          const next = (await look()).find(item => item.id === id)
          if (signal.aborted) return
          const answered = next && !next.pending && next.state !== 'unknown' && next.state !== row.state
          if (outside && (id === ids.at(-1) || proceed.current)) break
          if (answered && (id === ids.at(-1) || focused.current)) break
          await new Promise(resolve => setTimeout(resolve, 400))
        } while (!signal.aborted)
        if (!signal.aborted) setExternal(false)
      }
    } catch {
      if (!signal.aborted) setError(asking)
    } finally {
      if (run.current === controller) stop()
    }
  }

  return { rows, asked, active, error, external, restart, start, stop, recheck, resume: () => { proceed.current = true } }
}
