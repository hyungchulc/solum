import { useEffect, useRef, useState } from 'react'
import { MessageCircle, Settings2 } from 'lucide-react'
import { assistantIdentity } from '../../../../packages/core/src/settings/assistantIdentity'
import { useI18n } from '../i18n'
import { MemoryPages } from './MemoryPages'
import { EmptyState, memoryNames, type ViewProps } from './ui'

type MemoryViewProps = ViewProps & {page?:{path:string;instance?:string;line?:number};openSearch?:()=>void;openSettings?:()=>void;chooseMemory?:()=>void}

/** `page` is one that the command palette asked for. */
export function MemoryView({data,refresh,page,openSearch,openSettings,chooseMemory}:MemoryViewProps) {
  const {t} = useI18n()
  const {activeMemorySystem:active,memoryStatuses,memoryProposals,settings:{general,memory,privacy}} = data
  const current = memoryStatuses.find(s=>s.kind===active), instance = current?.instance
  const name = current?.name??memoryNames[active], assistant = assistantIdentity(general).assistantName||'Solum'
  const reachable = !!current&&!current.unavailableDir&&!current.problem
  // Another memory has other pages, also when somebody switches away and back.
  const scope = JSON.stringify([data.workspaceKey,data.workspaceDir,active,instance])
  const activeScope = useRef({key:scope,token:Symbol()})
  if (activeScope.current.key!==scope) activeScope.current = {key:scope,token:Symbol()}
  const {token} = activeScope.current
  /** Only for the connection that it was asked for. */
  const [requested,setRequested] = useState<{token:symbol; page:{path:string;line?:number}}>()
  useEffect(()=>{
    if (page&&(!page.instance||page.instance===instance)) setRequested({token,page})
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[page])

  if (current?.connected===false) return <div className="page memory-view"><div className="memory-pages"><div className="memory-panes memory-empty">
    <EmptyState level={2} title={t('Nothing is remembered yet')} description={t('You have not chosen a memory yet.')}
      action={chooseMemory&&<button type="button" className="btn primary" onClick={chooseMemory}>{t('Choose a memory')}</button>}/></div></div></div>
  if (!reachable||!instance) return <div className="page memory-view">
    <p role="alert">{t('{name} is out of reach.',{name})} {current?.problem??(current?.unavailableDir&&t('Its folder {folder} cannot be opened.',{folder:current.unavailableDir}))}</p>
    {openSettings&&<button type="button" className="btn" onClick={openSettings}><Settings2/>{t('Memory settings')}</button>}
  </div>
  return <div className="page memory-view">
    <MemoryPages key={scope} workspace={data.workspaceDir} memory={current} requested={requested?.token===token?requested.page:undefined} refresh={refresh}
      days={memory.timelineWindowDays} waiting={memoryProposals.filter(({status,system})=>status==='pending'&&system===active)} assistant={assistant} warn={privacy.flagSuspiciousDirectives}
      ask={openSearch&&<button type="button" className="btn quiet" onClick={openSearch}><MessageCircle/>{t('Ask {assistant}',{assistant})}</button>}
      settings={openSettings&&<button type="button" className="icon" aria-label={t('Memory settings')} title={`${name} · ${t('Memory settings')}`} onClick={openSettings}><Settings2/></button>}/>
  </div>
}
