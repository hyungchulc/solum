import {useEffect,useState} from 'react'
import {BookOpen,FolderOpen,Plug,Trees,type LucideIcon} from 'lucide-react'
import {mem0Connection,ONE_FILE_PLUGIN,MARKDOWN_PLUGIN} from '../../../../packages/core/src/pluginSource'
import type {Bootstrap,MemorySystemKind} from '../api'
import {useI18n} from '../i18n'
import {useApi} from '../workspace'
import {MemoryAbout} from './MemoryAbout'
import {AddPlugin} from './MemoryManagement'
import {MemoryServiceAction,memoryServices} from './MemoryServices'
import {StatusPill,memoryNames,useAction,type ViewProps} from './ui'

type CatalogProps = Pick<Bootstrap,'memoryStatuses'|'activeMemorySystem'> & {
  refresh?:ViewProps['refresh'];query?:string;onConnectedCount?:(count:number)=>void;onMatchCount?:(count:number)=>void
}
type Status=Bootstrap['memoryStatuses'][number]
type Entry={kind:MemorySystemKind|'add';name:string;description:string;Icon:LucideIcon;service?:typeof memoryServices[number];status?:Status}
const ready=(status?:Status)=>!!status && status.problem===undefined && status.unavailableDir===undefined

/** A custom plugin can use an included plugin's ID. Its claims and destination are its own. */
function bundled({kind,pluginDir}:Status) {
  if(!kind.startsWith('custom:'))return true
  if(!pluginDir)return false
  if(kind==='custom:one-file')return pluginDir===ONE_FILE_PLUGIN
  if(kind==='custom:markdown-folder')return pluginDir.startsWith(MARKDOWN_PLUGIN+'#')
  return kind==='custom:mem0'&&!!mem0Connection(pluginDir)
}

/** Only the workspace snapshot drives discovery. No server requests or plugin code run on display or search. */
export function RegisteredMemoryCatalog({memoryStatuses,activeMemorySystem,refresh,query='',onConnectedCount,onMatchCount}:CatalogProps) {
  const {t}=useI18n(),api=useApi(),{run,busy,error,clear}=useAction(refresh)
  const [open,setOpen]=useState<string>(), [removing,setRemoving]=useState<string>()
  const [workingOn,setWorkingOn]=useState<string>()
  const known:Entry[]=[
    {kind:'memory-forest',name:memoryNames['memory-forest'],Icon:Trees,description:t('Organize notes automatically by memory layer.')},
    {kind:'llm-wiki',name:memoryNames['llm-wiki'],Icon:BookOpen,description:t('Keep a wiki of linked Markdown pages.')},
    ...memoryServices.map(service=>({...service,description:t(service.description),service})),
    {kind:'custom:markdown-folder',name:t('A folder of Markdown notes'),Icon:FolderOpen,description:t('Comes with Solum. It uses the notes that you have, such as those of Obsidian or Logseq, where they are. Nothing is moved or copied.')},
  ]
  const entries=new Map(known.map(entry=>[entry.kind,entry]))
  for(const status of memoryStatuses){
    const {kind}=status, base=entries.get(kind)
    entries.set(kind,base&&bundled(status)?{...base,status}:
      {kind,name:status.name||memoryNames[kind],Icon:Plug,description:t('A memory plugin that you added.'),status})
  }
  entries.set('add',{kind:'add',name:t('Add another memory'),Icon:Plug,description:t('A memory plugin is a folder with a solum-memory.json file.')})
  const matches=Array.from(entries.values()).filter(({kind,name,description})=>
    [t('Memory'),'Memory',name,description,kind].join(' ').toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()))
  const count=Array.from(entries.values()).filter(({status})=>ready(status)).length
  useEffect(()=>onConnectedCount?.(count),[count,onConnectedCount])
  useEffect(()=>onMatchCount?.(matches.length),[matches.length,onMatchCount])
  if(!matches.length)return null
  return <section className="space-y-3" aria-label={t('Memory')}>
    <h2>{t('Memory')}</h2>
    <p className="muted">{t('Only one memory is in use at a time. The others stay as they are, with what waits there for your yes, and you can switch back.')}</p>
    <div className="card divide-y">
      {matches.map(({kind,name,description,Icon,status,service})=>{
        const connected=ready(status),active=!!status&&kind===activeMemorySystem,custom=status&&!bundled(status)
        const row=kind+'-'+(status?.instance??status?.pluginDir??''),expanded=open===row
        const toggle=()=>{clear();setRemoving(undefined);setOpen(expanded?undefined:row)}
        const act=async(job:()=>Promise<unknown>)=>{
          setWorkingOn(row)
          const ok=await run(row,job)
          if(ok){setOpen(undefined);setRemoving(undefined)}
          return ok
        }
        const plugin=status?.kind.startsWith('custom:'),reload=status?.pluginDir
        return <article key={row} aria-label={name} aria-busy={busy===row} className="flex flex-wrap items-center gap-3 py-3">
          <Icon className="text-accent shrink-0" aria-hidden="true"/>
          <div className="min-w-0 flex-1 basis-52 break-words">
            <h3>{name}</h3>
            {custom&&name!==kind.slice('custom:'.length)&&<p className="muted break-all">{kind.slice('custom:'.length)}</p>}
            <p className="muted">{description}</p>
          </div>
          {active&&<StatusPill tone={connected?'success':'warning'}>{t('Active memory')}</StatusPill>}
          {status?.readOnly&&<span className="chip">{t('Read only')}</span>}
          {kind!=='add'&&(!active||!connected)&&<StatusPill tone={connected?'success':status?'warning':'neutral'}>{t(connected?'Connected':status?'Unavailable':'Not connected')}</StatusPill>}
          {status&&connected&&!active&&<button className="btn" disabled={!!busy} aria-label={t('Switch memory to {name}',{name})} onClick={()=>void act(()=>api.switchMemory(status.kind,status.instance))}>{t('Switch')}</button>}
          {!connected&&(service&&!status?<MemoryServiceAction service={service} busy={!!busy} register={act}/>:
            <button className="btn" disabled={!!busy} aria-label={expanded&&!reload?t('Cancel'):t('Connect {name}',{name})} aria-expanded={reload?undefined:expanded}
              onClick={reload&&status?()=>void act(()=>api.addMemoryPlugin(reload,status.kind)):toggle}>{t(expanded&&!reload?'Cancel':'Connect')}</button>)}
          {status&&(connected||reload)&&<button className="btn" disabled={!!busy} aria-expanded={expanded} onClick={toggle}>{t('Manage')}</button>}
          {expanded&&<div className="basis-full space-y-3">
            {status&&<>
              {connected&&<p>{t('Pages: {pages} · Pending: {pending}',{pages:status.fileCount,pending:status.pendingProposals})}</p>}
              <MemoryAbout about={status.about} label={t('What {name} can do',{name})}/>
            </>}
            {(!status&&kind.startsWith('custom:')||kind==='add')?<AddPlugin mode={kind==='add'?'custom':'markdown'} busy={!!busy} add={(source,digest)=>act(()=>api.addMemoryPlugin(source,undefined,digest))}/>:
              status&&plugin?<div className="space-y-2">
                {active?<p className="muted">{t('Switch to another memory first')}</p>:removing===row?<div className="space-y-2">
                  <p>{t('Solum forgets this plugin. Its pages stay where they are, and you can add it again.')}</p>
                  <div className="actions"><button className="btn" disabled={!!busy} onClick={()=>setRemoving(undefined)}>{t('Cancel')}</button>
                    <button className="btn danger" disabled={!!busy} onClick={()=>void act(()=>api.removeMemoryPlugin(status.kind))}>{t('Disconnect')}</button></div>
                </div>:<button className="btn" disabled={!!busy} onClick={()=>setRemoving(row)}>{t('Disconnect {name}',{name})}</button>}
              </div>:(kind==='memory-forest'||kind==='llm-wiki')&&<form className="space-y-2" onSubmit={event=>{
                event.preventDefault()
                const path=String(new FormData(event.currentTarget).get('path')).trim()
                if(path)void act(()=>api.connect(kind,path))
              }}>
                <label className="block">{t('Existing folder of {name}',{name})}<input className="field" name="path" required disabled={!!busy} placeholder={t('Absolute folder path')}/></label>
                <button className="btn" disabled={!!busy}>{t('Connect and activate this folder')}</button>
              </form>}
          </div>}
          {workingOn===row&&error&&<p className="basis-full" role="alert">{error}</p>}
        </article>
      })}
    </div>
  </section>
}
