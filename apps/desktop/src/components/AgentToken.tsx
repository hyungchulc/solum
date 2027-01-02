import { useEffect, useRef } from 'react'
import { TOKEN_DAYS } from '../../../../packages/core/src/adapters/agentIcons'
import { useI18n, type MessageKey } from '../i18n'
import { CopyText } from './ui'

const ENDS: Record<typeof TOKEN_DAYS[number],MessageKey> = { 0:'No end', 30:'30 days', 90:'90 days', 365:'1 year' }
export function TokenEnd({days,choose,busy}:{days:number;choose:(days:number)=>void;busy:boolean}) {
  const {t} = useI18n()
  return <label className="block space-y-1"><span>{t('How long the token is good')}</span><select className="field" value={days} disabled={busy} onChange={e=>choose(Number(e.target.value))}>{TOKEN_DAYS.map(one=><option key={one} value={one}>{t(ENDS[one])}</option>)}</select></label>
}

/** The one time that the token is there to see. */
export function NewToken({agent,token,forget}:{agent:{name:string};token:string;forget:()=>void}) {
  const {t} = useI18n(), box = useRef<HTMLDivElement>(null)
  useEffect(()=>box.current?.focus(),[token])
  return <div ref={box} tabIndex={-1} role="group" aria-label={t('Token of {name}',{name:agent.name})} className="warning rounded-lg p-3 space-y-2">
    <p>{t('This token is shown only now. Solum keeps no copy that could be shown again. When this view closes and you do not have it, make a new one.')}</p>
    <CopyText text={token}/>
    <p>{t('Put it only where {name} asks for a secret, never into its chat.',{name:agent.name})}</p>
    <div className="actions"><button className="btn" onClick={forget}>{t('I have put it there')}</button></div>
  </div>
}
