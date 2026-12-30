import {useEffect,useRef,useState} from 'react'
import {ChevronRight} from 'lucide-react'
import {useApi} from '../workspace'
import {useI18n} from '../i18n'
import type {FinishedPage,FinishedWork} from '../../../../packages/core/src/activity/finishedWork'
import type {LiveWork} from '../../../../packages/core/src/activity/liveActivity'
import {ActivityRow} from './LiveActivity'
import {errorMessage} from './ui'

/** What is over for longer, also from before Solum was started. It is read when somebody opens it. */
export function EarlierActivity({modelName,pick}:{modelName:(id:string)=>string;pick:(item:LiveWork)=>void}) {
  const api=useApi(),{t}=useI18n()
  const [page,setPage]=useState<FinishedPage>(),[busy,setBusy]=useState(false),[problem,setProblem]=useState('')
  const asked=useRef(0)
  useEffect(()=>{setPage(undefined);setProblem('');setBusy(false);return()=>{asked.current++}},[api])
  async function read(before?:string) {
    const mine=++asked.current
    setBusy(true);setProblem('')
    try{
      const next=await api.finishedActivity(before)
      if(mine===asked.current)setPage(old=>({...next,items:[...before&&old?old.items:[],...next.items] as FinishedWork[]}))
    }catch(error){if(mine===asked.current)setProblem(errorMessage(error))}
    finally{if(mine===asked.current)setBusy(false)}
  }
  return <details className="disclosure" onToggle={event=>{if(event.currentTarget.open)void read()}}>
    <summary><ChevronRight/>{t('Earlier')}</summary>
    <div className="disclosure-content live-group">
      {!!page?.items.length&&<ul>{page.items.map(item=><ActivityRow key={item.id} item={item} modelName={modelName} when={item.finishedAt} open={()=>pick(item)}/>)}</ul>}
      {page&&!page.items.length&&<p className="muted">{t('No background work has finished yet.')}</p>}
      {busy&&!page&&<p role="status" className="muted">{t('Loading…')}</p>}
      {problem&&<p role="alert">{problem}</p>}
      {page?.next&&<button type="button" className="btn" disabled={busy} onClick={()=>void read(page.next)}>{t('Show more')}</button>}
    </div>
  </details>
}
