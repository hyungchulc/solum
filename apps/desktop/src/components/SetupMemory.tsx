import {useRef,useState} from 'react'
import {placeOfSource} from '../../../../packages/core/src/pluginSource'
import type {Bootstrap,MemoryFolderLook,MemorySystemKind} from '../api'
import {useApi} from '../workspace'
import {useI18n,type MessageKey} from '../i18n'
import {MemoryAbout} from './MemoryAbout'
import {identity,Impact,memoryLocation,useMemoryEntries} from './MemoryChoice'
import {AddPlugin} from './MemoryManagement'
import {MemoryServiceAction,type MemoryJob,type RegisterMemory} from './MemoryServices'
import {Disclosure,useAction} from './ui'

const FOLDERS = {
  'agent-forest': 'This is an Agent Memory Forest with {count} pages. Solum only reads it.', 'memory-forest': 'This is a Memory Forest of Solum with {count} pages.', 'llm-wiki': 'This is an LLM Wiki with {count} pages.',
  empty: 'This folder is empty. Solum begins the memory that you picked above in it.', other: 'This folder holds other things and {count} Markdown files, so it cannot be connected as it is. “A folder of Markdown notes” further down can use it where it is.',
} as const satisfies Record<MemoryFolderLook['is'],MessageKey>

const snapshot=(data:Bootstrap)=>JSON.stringify([data.workspaceKey,data.activeMemorySystem,data.memoryStatuses.map(identity)])
type Draft={job:MemoryJob;name:string;place?:string}

/** Looking at a choice is local. Even an approved plugin or server waits for Finish setup. */
export function useSetupMemory(data:Bootstrap,disabled=false) {
  const {t}=useI18n(),api=useApi(),entries=useMemoryEntries(data.memoryStatuses)
  const opened=useRef(snapshot(data)), initial=entries.find(entry=>entry.kind===data.activeMemorySystem)?.status
  const current=initial?.connected===false?undefined:initial
  const [kind,setKind]=useState<MemorySystemKind|'add'|undefined>(current?.kind)
  const [folder,setFolder]=useState(''), [looked,setLooked]=useState<MemoryFolderLook>()
  const [draft,setDraft]=useState<Draft>(),[checked,setChecked]=useState(false)
  const committed=useRef<{instance:string;kind:typeof kind;path:string;draft?:Draft} | undefined>(undefined)
  const folderNow=useRef(''),look=useAction()
  const busy=!!look.busy
  const picked=entries.find(entry=>entry.kind===kind), status=picked?.status
  const name=draft?.name??picked?.name??t('Memory')
  const path=folder.trim(),changing=!!current&&(kind!==current.kind||!!path||!!draft)
  const valid=!!picked&&!!(status||draft)&&(!path||!!looked&&looked.is!=='other')&&(!changing||checked)
  const choose=(next:typeof kind)=>{
    setKind(next);setDraft(undefined);setChecked(false);setFolder('');setLooked(undefined);folderNow.current='';look.clear()
  }
  const stage:RegisterMemory=async(job,name,place)=>{setDraft({job,name,place});setChecked(false);return true}
  const save=async(fresh:Bootstrap)=>{
    if(!valid||busy)throw new Error(t('Choose one memory for this workspace.'))
    const done=committed.current
    if(done&&done.kind===kind&&done.path===path&&done.draft===draft&&fresh.memoryStatuses.some(row=>row.kind===fresh.activeMemorySystem&&row.instance===done.instance&&row.connected))return
    if(current&&!changing)return
    if(snapshot(fresh)!==opened.current)throw new Error('The memory system changed while Setup was open. Setup was not saved.')
    const result=draft?await draft.job(current?.instance)
      :!status?undefined:path?await api.connect(status.kind,path,current?.instance)
      :await api.switchMemory(status.kind,status.instance,current?.instance)
    if(result?.status?.instance)committed.current={instance:result.status.instance,kind,path,draft}
  }
  const row=(entry:typeof entries[number])=><div className="space-y-2" key={entry.kind}>
      <label className="flex gap-3 items-center rounded-lg border px-3 py-1 cursor-pointer memory-choice">
        <input type="radio" name="memory" className="accent-accent" checked={kind===entry.kind} onChange={()=>choose(entry.kind)}/>
        <span>{entry.name}<span className="block muted">{entry.description}</span></span>
      </label>
      {kind===entry.kind&&<div className="space-y-2">
        {draft?<div className="flex flex-wrap items-center gap-2"><strong>{name}</strong><p className="muted">{t('Ready to connect when you finish setup.')}</p>
          <button className="btn" type="button" onClick={()=>choose(kind)}>{t('Cancel')}</button></div>
          :!status&&entry.service?<MemoryServiceAction service={entry.service} busy={busy} register={stage}/>
          :!status?<AddPlugin mode={kind==='add'?'custom':'markdown'} busy={busy} add={(source,digest,name)=>stage(replace=>api.addMemoryPlugin(source,undefined,digest,replace),name,placeOfSource(source))}/>
          :<Disclosure title={t('Manage')} defaultOpen={!!path}>
            <p className="muted">{looked?.is==='agent-forest'||status.readOnly?t('Solum only reads this folder and leaves it as it is. The night work there is done elsewhere.'):t('Solum’s nightly run does its night work on this memory.')}</p>
            {!path&&status.about&&<MemoryAbout about={status.about} label={t('What {name} can do',{name})}/>}
            {!status.kind.startsWith('custom:')&&<>
              <div className="flex items-end gap-2">
                <label className="flex-1">{t('Connect an existing memory folder (optional)')}
                  <input className="field" value={folder} onChange={event=>{folderNow.current=event.target.value.trim();setFolder(event.target.value);setLooked(undefined);setChecked(false);look.clear()}} placeholder={t('Absolute folder path')}/>
                </label>
                <button type="button" className="btn" disabled={busy||!path||!!looked} onClick={()=>void look.run('look',async()=>{
                  const found=await api.lookAtMemoryFolder(path)
                  if(folderNow.current!==path)return
                  if(found.kind&&found.is!=='empty')setKind(found.kind)
                  setLooked(found);setChecked(false)
                })}>{t(busy?'Looking…':'Look at this folder')}</button>
              </div>
              {look.error&&<p role="alert">{look.error}</p>}
              {looked&&<div role="group" aria-label={t('What is in this folder')} className="card space-y-2">
                <p>{t(FOLDERS[looked.is],{count:looked.more?`${looked.pages}+`:looked.pages})}</p>
                {!!looked.adds.length&&<p className="muted">{t('Connecting it adds what is missing, and changes no page: {names}',{names:looked.adds.join(', ')})}</p>}
                {looked.kind&&<MemoryAbout about={looked.about} label={t('What is in this folder')}/>}
              </div>}
            </>}
          </Disclosure>}
        {changing&&current&&(draft||status&&(!path||looked&&looked.is!=='other'))&&
          <Impact current={current} to={name} place={draft?.place??(path||status&&memoryLocation(status))} checked={checked} change={setChecked}/>}
      </div>}
    </div>
  const primary=(entry:typeof entries[number])=>entry.kind==='memory-forest'||entry.kind==='llm-wiki'||entry.kind===current?.kind||entry.kind===kind
  const picker=<fieldset className="space-y-2" disabled={disabled}>
    <legend>{t('Choose one memory for this workspace.')}</legend>
    {entries.filter(primary).map(row)}
    <Disclosure title={t('More')}>{entries.filter(entry=>!primary(entry)).map(row)}</Disclosure>
  </fieldset>
  return {picker,valid,save,name,busy}
}
