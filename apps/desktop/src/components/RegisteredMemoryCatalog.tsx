import {useEffect,useState} from 'react'
import {placeOfSource} from '../../../../packages/core/src/pluginSource'
import type {Bootstrap} from '../api'
import {bundled,memoryLocation,useMemoryEntries,useMemoryReview,type Status} from './MemoryChoice'
import {useI18n} from '../i18n'
import {useLedHere} from '../openedConnection'
import {useApi} from '../workspace'
import {MemoryAbout} from './MemoryAbout'
import {AddPlugin} from './MemoryManagement'
import {MemoryServiceAction} from './MemoryServices'
import {StatusPill,useAction,type ViewProps} from './ui'

type CatalogProps = Pick<Bootstrap,'memoryStatuses'|'activeMemorySystem'> & {
  refresh?:ViewProps['refresh'];query?:string;onConnectedCount?:(count:number)=>void;onMatchCount?:(count:number)=>void
}
const ready=(status?:Status)=>!!status&&status.connected!==false&&status.problem===undefined&&status.unavailableDir===undefined

/** Only the workspace snapshot drives discovery. No server requests or plugin code run on display or search. */
export function RegisteredMemoryCatalog({memoryStatuses,activeMemorySystem,refresh,query='',onConnectedCount,onMatchCount}:CatalogProps) {
  const target=useLedHere('memory')
  const {t}=useI18n(),api=useApi(),{run,busy,error,clear}=useAction(refresh)
  const [open,setOpen]=useState<string>(), [removing,setRemoving]=useState<string>()
  const [workingOn,setWorkingOn]=useState<string>()
  const current=memoryStatuses.find(status=>status.kind===activeMemorySystem&&status.connected!==false)
  const {request,review}=useMemoryReview(current,memoryStatuses,!!busy)
  const matches=useMemoryEntries(memoryStatuses).filter(({kind,name,description})=>
    [t('Memory'),'Memory',name,description,kind].join(' ').toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()))
  const count=ready(current)?1:0
  useEffect(()=>onConnectedCount?.(count),[count,onConnectedCount])
  useEffect(()=>onMatchCount?.(matches.length),[matches.length,onMatchCount])
  if(!matches.length)return null
  return <section ref={target} tabIndex={-1} data-memory-connections className="space-y-3" aria-label={t('Memory')}>
    <h2>{t('Memory')}</h2>
    <p className="muted">{t('Only the connected memory receives new notes and searches.')}</p>
    {review}
    <fieldset disabled={!!review} className="card divide-y">
      {matches.map(({kind,name,description,Icon,status,service})=>{
        const active=!!status&&current===status,connected=active&&ready(status),custom=status&&!bundled(status)
        const row=kind+'-'+(status?.instance??status?.pluginDir??''),expanded=open===row
        const toggle=()=>{clear();setRemoving(undefined);setOpen(expanded?undefined:row)}
        const act=async(job:()=>Promise<unknown>)=>{
          setWorkingOn(row)
          const ok=await run(row,job)
          if(ok){setOpen(undefined);setRemoving(undefined)}
          return ok
        }
        const plugin=status?.kind.startsWith('custom:'),reload=status?.pluginDir
        const connect=(job:(replace?:string)=>Promise<unknown>,target=name,place?:string)=>request(target,place,replace=>act(()=>job(replace)))
        return <article key={row} aria-label={name} aria-busy={busy===row} className="flex flex-wrap items-center gap-3 py-3">
          <Icon className="text-accent shrink-0" aria-hidden="true"/>
          <div className="min-w-0 flex-1 basis-52 break-words">
            <h3>{name}</h3>
            {custom&&name!==kind.slice('custom:'.length)&&<p className="muted break-all">{kind.slice('custom:'.length)}</p>}
            <p className="muted">{description}</p>
          </div>
          {active&&<StatusPill tone={connected?'success':'warning'}>{t('Active memory')}</StatusPill>}
          {status?.readOnly&&<span className="chip">{t('Read only')}</span>}
          {kind!=='add'&&!connected&&<StatusPill tone={active?'warning':'neutral'}>{t(active?'Unavailable':'Not connected')}</StatusPill>}
          {!active&&status&&!status.problem&&!status.unavailableDir?
            <button type="button" className="btn" disabled={!!busy} aria-label={t('Connect {name}',{name})} onClick={()=>void connect(replace=>api.switchMemory(status.kind,status.instance,replace),name,memoryLocation(status))}>{t('Connect')}</button>:
            !connected&&(service&&!status?<MemoryServiceAction service={service} busy={!!busy} register={connect}/>:
              <button type="button" className="btn" disabled={!!busy} aria-label={expanded&&!reload?t('Cancel'):t('Connect {name}',{name})} aria-expanded={reload?undefined:expanded}
                onClick={reload&&status?()=>void connect(replace=>api.addMemoryPlugin(reload,status.kind,undefined,replace),name,memoryLocation(status)):toggle}>{t(expanded&&!reload?'Cancel':'Connect')}</button>)}
          {status&&(connected||reload||!active&&!status.problem&&!status.unavailableDir)&&<button type="button" className="btn" disabled={!!busy} aria-expanded={expanded} onClick={toggle}>{t('Manage')}</button>}
          {expanded&&<div className="basis-full space-y-3">
            {status&&<>
              {connected&&<p>{t('Pages: {pages} · Pending: {pending}',{pages:status.fileCount,pending:status.pendingProposals})}</p>}
              <p className="muted font-mono break-all">{memoryLocation(status)}</p>
              <MemoryAbout about={status.about} label={t('What {name} can do',{name})}/>
            </>}
            {(!status&&kind.startsWith('custom:')||kind==='add')?<AddPlugin mode={kind==='add'?'custom':'markdown'} busy={!!busy} add={(source,digest,target)=>connect(replace=>api.addMemoryPlugin(source,undefined,digest,replace),target,placeOfSource(source))}/>:
              status&&plugin?<div className="space-y-2">
                {active?<p className="muted">{t('Switch to another memory first')}</p>:removing===row?<div className="space-y-2">
                  <p>{t('Solum forgets this plugin. Its pages stay where they are, and you can add it again.')}</p>
                  <div className="actions"><button className="btn" disabled={!!busy} onClick={()=>setRemoving(undefined)}>{t('Cancel')}</button>
                    <button className="btn danger" disabled={!!busy} onClick={()=>void act(()=>api.removeMemoryPlugin(status.kind))}>{t('Forget registration')}</button></div>
                </div>:<button className="btn" disabled={!!busy} onClick={()=>setRemoving(row)}>{t('Forget {name}',{name})}</button>}
              </div>:(kind==='memory-forest'||kind==='llm-wiki')&&<form className="space-y-2" onSubmit={event=>{
                event.preventDefault()
                const path=String(new FormData(event.currentTarget).get('path')).trim()
                if(path)void connect(replace=>api.connect(kind,path,replace),name,path)
              }}>
                <label className="block">{t('Existing folder of {name}',{name})}<input className="field" name="path" required disabled={!!busy} placeholder={t('Absolute folder path')}/></label>
                <button className="btn" disabled={!!busy}>{t('Connect and activate this folder')}</button>
              </form>}
          </div>}
          {workingOn===row&&error&&<p className="basis-full" role="alert">{error}</p>}
        </article>
      })}
    </fieldset>
  </section>
}
