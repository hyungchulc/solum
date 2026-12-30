import { useEffect, useRef, useState } from 'react'
import { positionText, type Nowhere, type Position } from '../../../../packages/core/src/connectors/position'
import type { ToolCall } from '../api'
import { locationClient, type LocationClient, type Whereabouts } from '../appleLocation'
import { useI18n, type MessageKey } from '../i18n'
import { useApi } from '../workspace'
import { nowhereTexts, PositionFound } from './PositionFound'
import { errorMessage } from './ui'

/** What the user says to that question. The position goes only together with a yes. */
export type PositionDecision = { position: Position; text: string } | { nowhere: Nowhere }
type Asked = NonNullable<ToolCall['position']>
const PLACES = {
  here: 'It stays on this computer.', provider: 'It leaves this computer, through {name} to its provider.', host: 'It leaves this computer, to {name}.',
  program: 'To the program {name} on this computer, which can send it on', unknown: 'Nobody could say where this model runs',
} as const satisfies Record<Asked['place']['at'], MessageKey>

/** A model asks where the user is. It is looked up here first, so that they see exactly what would go before they say yes. */
export function AskPosition({ position: { place, web, exact }, model, busy, decide, client = locationClient }: { position: Asked; model: string; busy: boolean; decide: (decision: false | PositionDecision) => void; client?: LocationClient }) {
  const api = useApi(), { t } = useI18n(), [found, setFound] = useState<Whereabouts>(), [looking, setLooking] = useState(false), [problem, setProblem] = useState('')
  // Every lookup has a number. One that is not the newest any more, or whose question is gone, is dropped.
  const newest = useRef(0), here = client.here()
  const look = async () => {
    const mine = ++newest.current
    setLooking(true); setFound(undefined); setProblem('')
    try {
      const { status } = await api.appleLocation()
      if (mine !== newest.current) return
      if (!status.on) { setProblem(t('Location was switched off meanwhile, so nothing was sent. Answer without it, or switch it on under Connections.')); return }
      const answer = await client.look(exact && status.exact)
      if (mine === newest.current) setFound(answer)
    } catch (failure) { if (mine === newest.current) setProblem(errorMessage(failure)) }
    finally { if (mine === newest.current) setLooking(false) }
  }
  // macOS gives a position only to the window in front. Otherwise it waits for the button.
  useEffect(() => { if (here && document.hasFocus()) void look(); return () => { newest.current++ } }, [])
  const position = found && 'position' in found ? found.position : undefined, nowhere = found && 'nowhere' in found ? found.nowhere : undefined
  return <div role="group" aria-label={t('Allow this call?')} className="warning rounded-lg p-3 space-y-2">
    <p>{t('{model} wants to know where you are, to answer this message.', { model })}</p>
    {!here && <p>{t('Only the main window of the Solum app on your Mac can look that up. Open Home there, or go on without it.')}</p>}
    {here && !position && !nowhere && !problem && <p role="status">{t(looking ? 'Looking up where this Mac is… Nothing has been sent.' : 'Nothing has been looked up or sent yet.')}</p>}
    {position && <><PositionFound position={position}/>
      <p>{t('{model} gets exactly this:', { model })}</p>
      <pre className="whitespace-pre-wrap break-words">{positionText(position)}</pre>
      <p>{t(PLACES[place.at], { name: 'name' in place ? place.name : '' })}{web && ' ' + t('It can also use it to search the web.')}</p>
      <p className="muted">{t('It goes with this message only, and Solum does not keep it. The answer stays in the chat and can name the area.')}</p></>}
    {nowhere && <p role="status">{t(nowhereTexts[nowhere])}</p>}
    {problem && <p role="alert">{problem}</p>}
    <div className="actions">
      <button type="button" className="btn" disabled={busy} onClick={() => decide(nowhere ? { nowhere } : false)}>{t(position ? 'Do not allow' : 'Answer without it')}</button>
      {here && <button type="button" className="btn" disabled={busy || looking} onClick={() => void look()}>{t(found || problem ? 'Look again' : 'Look it up')}</button>}
      {position && <button type="button" className="btn primary" disabled={busy} onClick={() => decide({ position, text: positionText(position) })}>{t('Allow once')}</button>}
    </div>
  </div>
}
