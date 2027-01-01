import {useEffect,useRef,useState} from 'react'
import {BookOpen,FolderOpen,Plug,Trees,type LucideIcon} from 'lucide-react'
import {mem0Connection,ONE_FILE_PLUGIN,MARKDOWN_PLUGIN,placeOfSource} from '../../../../packages/core/src/pluginSource'
import type {Bootstrap,MemorySystemKind} from '../api'
import {useI18n} from '../i18n'
import {memoryServices} from './MemoryServices'
import {memoryNames} from './ui'

export type Status=Bootstrap['memoryStatuses'][number]
type Entry={kind:MemorySystemKind|'add';name:string;description:string;Icon:LucideIcon;service?:typeof memoryServices[number];status?:Status}

/** A custom plugin can use an included plugin's ID. Its claims and destination are its own. */
export function bundled({kind,pluginDir}:Status) {
  if(!kind.startsWith('custom:'))return true
  if(!pluginDir)return false
  if(kind==='custom:one-file')return pluginDir===ONE_FILE_PLUGIN
  if(kind==='custom:markdown-folder')return pluginDir.startsWith(MARKDOWN_PLUGIN+'#')
  return kind==='custom:mem0'&&!!mem0Connection(pluginDir)
}

export function useMemoryEntries(memoryStatuses:Status[]) {
  const {t}=useI18n()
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
  return Array.from(entries.values())
}

export const memoryLocation=(status:Status)=>status.pluginDir?placeOfSource(status.pluginDir):status.unavailableDir??status.rootDir
export const identity=(status?:Status)=>status&&[status.kind,status.instance,status.rootDir,status.unavailableDir,status.pluginDir,status.connected]

export function Impact({current,to,place,checked,change}:{current:Status;to:string;place?:string;checked:boolean;change:(value:boolean)=>void}) {
  const {t}=useI18n(),from=current.name??memoryNames[current.kind]
  return <div className="warning rounded-lg p-3 space-y-2 break-words">
    <h3>{t('Replace {from} with {to}?',{from,to})}</h3>
    {place&&<p className="font-mono break-all">{memoryLocation(current)} → {place}</p>}
    <label className="flex items-start gap-2"><input type="checkbox" className="mt-1 accent-accent" checked={checked} onChange={event=>change(event.target.checked)}/>
      {t('New notes and searches will use {to}. Existing notes and pending changes stay in {from}. Nothing is copied or deleted.',{from,to})}</label>
  </div>
}

type Review={scope:string;to:string;place?:string;save:(replace?:string)=>Promise<boolean>}
export function useMemoryReview(current:Status|undefined,statuses:Status[],busy:boolean) {
  const {t}=useI18n(),[pending,setPending]=useState<Review>(),[checked,setChecked]=useState(false)
  const scope=JSON.stringify([identity(current),statuses.map(identity)]), cancel=useRef<HTMLButtonElement>(null)
  const active=current?.connected===false?undefined:current
  const request=(to:string,place:string|undefined,save:Review['save'])=>{
    if(!active)return save()
    setChecked(false);setPending({scope,to,place,save})
    return Promise.resolve(true)
  }
  useEffect(()=>{if(pending)cancel.current?.focus()},[pending])
  useEffect(()=>setPending(undefined),[scope])
  const review=pending?.scope===scope&&active?<div role="group" aria-label={t('Replace memory')} className="basis-full space-y-2">
    <Impact current={active} to={pending.to} place={pending.place} checked={checked} change={setChecked}/>
    <div className="actions"><button ref={cancel} type="button" className="btn" disabled={busy} onClick={()=>setPending(undefined)}>{t('Keep this memory')}</button>
      <button type="button" className="btn primary" disabled={busy||!checked} onClick={()=>{setPending(undefined);void pending.save(active.instance)}}>{t('Replace memory')}</button></div>
  </div>:null
  return {request,review}
}
