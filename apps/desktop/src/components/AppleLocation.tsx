import { onWindowFocus } from '../windowFocus'
import { useEffect, useRef, useState } from 'react'
import { MapPin } from 'lucide-react'
import type { AppleLocationStatus } from '../api'
import { locationClient, type LocationClient, type LocationState, type Whereabouts } from '../appleLocation'
import { useI18n, type MessageKey } from '../i18n'
import { useApi } from '../workspace'
import { nowhereTexts, PositionFound } from './PositionFound'
import { StatusPill, errorMessage, useAction, type StatusTone } from './ui'

const states: Record<LocationState['permission'], readonly [MessageKey, StatusTone]> = {
  'not-asked': ['Not asked yet', 'neutral'], restricted: ['Restricted by system', 'destructive'], denied: ['Not allowed', 'destructive'], allowed: ['Allowed', 'success'],
  'services-off': ['Location Services are off', 'destructive'], unknown: ['Unknown', 'neutral'],
}
/** How often, and how long, to look whether the user has answered macOS. */
const EVERY = 750, WHILE = 60_000

/** Where this Mac is, for a question in Home that needs it. Showing this looks up nothing and asks macOS for nothing. */
export function AppleLocation({ client = locationClient }: { client?: LocationClient }) {
  const api = useApi(), { t } = useI18n(), { busy, error, run } = useAction()
  const [status, setStatus] = useState<AppleLocationStatus>(), [state, setState] = useState<LocationState>(), [found, setFound] = useState<Whereabouts>(), [failed, setFailed] = useState('')
  const alive = useRef(false), turn = useRef(0), here = client.here()
  const look = async () => { const next = await client.state(); if (alive.current) setState(next); return next }
  useEffect(() => {
    alive.current = true
    void api.appleLocation().then(({ status }) => { if (alive.current) setStatus(status) }, failure => { if (alive.current) setFailed(errorMessage(failure)) })
    // Back from System Settings, it can be another one. What was found before that is not about now any more.
    const again = () => { if (here) void look().catch(() => { if (alive.current) setState(undefined) }) }
    again();
    const stopFocus = onWindowFocus(again)
    return () => { alive.current = false; turn.current++; stopFocus() }
  }, [api, client])

  /** macOS asks the user only when it has not done so yet, and only after a press of theirs. */
  const permission = async () => {
    let next = await look()
    if (next.permission !== 'not-asked') return next
    await client.request()
    for (const end = Date.now() + WHILE; alive.current && Date.now() < end; await new Promise(resolve => setTimeout(resolve, EVERY))) if ((next = await look()).permission !== 'not-asked' || !next.pending) break
    return next
  }
  const set = async (on: boolean, exact: boolean) => { turn.current++; setFound(undefined); setFailed(''); const { status } = await api.setAppleLocation(on, exact); if (alive.current) setStatus(status); return status }
  const switchOn = () => run('on', async () => { if ((await set(true, false)).on && here) await permission() })
  // It counts at once, also while something else is going on.
  const switchOff = () => void set(false, false).catch(failure => setFailed(errorMessage(failure)))
  const test = () => run('look', async () => {
    const mine = ++turn.current
    setFound(undefined); setFailed('')
    await permission()
    if (mine !== turn.current) return
    const answer = await client.look(status!.exact)
    if (alive.current && mine === turn.current) setFound(answer)
    if (alive.current) await look()
  })

  const pill = state && (state.permission === 'allowed' && state.full !== null ? [state.full ? 'Allowed, also exactly' : 'Allowed, only roughly', 'success'] as const : states[state.permission])
  return <section className="space-y-3">
    <h2>{t('Location')}</h2>
    <p className="muted">{t('When a question in Home needs to know where you are, such as “a bakery near me”, the model can ask for it. Solum then shows you exactly what would go and to whom, and sends it only after your yes, each time. It never follows where you are, and keeps no position.')}</p>
    <article className="card space-y-3" aria-label={t('Location')}>
      <div className="flex items-center gap-2 flex-wrap"><MapPin className="text-accent"/><h3>{t('Location of this Mac')}</h3>
        {status && !status.supported ? <StatusPill tone="neutral">{t('Only on a Mac')}</StatusPill> : pill && <StatusPill tone={pill[1]}>{t(pill[0])}</StatusPill>}</div>
      {status && !status.supported && <p className="muted">{t('For now, only the Solum app on a Mac can find out where it is.')}</p>}
      {status?.supported && <>
        {!here && <p className="muted">{t('Open this in the main window of the Solum app on your Mac. Only that window can ask macOS where it is.')}</p>}
        {(here || status.on) && <label className="flex items-center gap-2"><button type="button" role="switch" className="mac-switch" aria-label={t('Models in Home may ask where I am')} aria-checked={status.on} disabled={!status.on && !!busy} onClick={() => status.on ? switchOff() : void switchOn()}><span/></button><span>{t('Models in Home may ask where I am')}</span></label>}
        {!status.on && here && <p>{t('When you switch this on, macOS asks you whether Solum may use your location. Nothing is looked up yet.')}</p>}
        {busy && state?.permission === 'not-asked' && <p role="status">{t('macOS is asking whether Solum may use your location. Answer there.')}</p>}
        {status.on && here && <>
          <fieldset className="space-y-1" disabled={!!busy}><legend className="muted">{t('How exact')}</legend>
            {([[false, 'Rounded to about 1 km (recommended)'], [true, 'Exact, to a few metres where macOS allows it']] as const).map(([exact, words]) => <label key={words} className="flex items-center gap-2">
              <input type="radio" name="location-exact" checked={status.exact === exact} onChange={() => void run('exact', () => set(true, exact))}/><span>{t(words)}</span></label>)}</fieldset>
          {status.exact && state?.full === false && <p className="muted">{t('macOS gives Solum only a rough position, so it stays rounded.')}</p>}
          {(state?.permission === 'denied' || state?.permission === 'restricted' || state?.permission === 'services-off') && !found && <p role="status" className="warning rounded-lg p-3">{t(nowhereTexts[state.permission])}</p>}
          <div className="actions"><button type="button" className="btn" disabled={!!busy} onClick={() => void test()}>{t('Where am I now?')}</button></div>
          {busy === 'look' && state?.permission !== 'not-asked' && <p role="status" className="muted">{t('Looking up where this Mac is…')}</p>}
          {found && <div role="status" className="space-y-2">{'position' in found ? <><PositionFound position={found.position}/><p className="muted">{t('This was only for you to see. It went to no model, and is gone when you leave this page.')}</p></> : <p>{t(nowhereTexts[found.nowhere])}</p>}</div>}
        </>}
        <p className="muted">{t('Switched off, Solum looks up nothing. To take back the permission itself, open System Settings, Privacy & Security, Location Services, and switch Solum off there.')}</p>
        {here && <div className="actions"><button type="button" className="btn" onClick={() => void client.openSettings().catch(failure => setFailed(errorMessage(failure)))}>{t('Open System Settings')}</button></div>}
      </>}
      {(error || failed) && <p role="alert">{error || failed}</p>}
    </article>
  </section>
}
