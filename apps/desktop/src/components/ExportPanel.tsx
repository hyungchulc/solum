import { useEffect,useState } from 'react'
import { isImeEvent } from '../commandPalette'
import { type ElsewhereMemory, type ExportPlan, type ExportState, type LeftOut } from '../api'
import { useApi } from '../workspace'
import { formatNumber, useI18n, type MessageKey } from '../i18n'
import { errorText } from '../i18n/said'
import { formatBytes } from './StoragePanel'
import { errorMessage, memoryNames, useAction } from './ui'

/** Where another panel leads to. */
export const EXPORT_FIELD = 'export-folder'
const EVERY = 1000, MOST_SHOWN = 200
const steps: Record<ExportState['step'],MessageKey> = {files:'Copying your files…',texts:'Writing notes, chats and data…',memory:'Copying memory pages…',finishing:'Finishing the export…'}
const reasons: Record<LeftOut['reason'],MessageKey> = {
  missing:'The file is missing.', folder:'It is a folder. Its files are there one by one.', link:'It is a link to somewhere else.', short:'It was only partly there.',
  hidden:'Its name begins with a dot, so it is hidden.', unreachable:'The plugin did not give its pages.', own_format:'The plugin has a format of its own. Its pages are in the export.',
  no_folder:'The folder is not there, such as on a disk that is not connected.', empty:'The folder is empty, such as when its disk is not connected.', unreadable:'It could not be read.', workspace:'It is the workspace of Solum, which has passwords. Its data is in the export already.',
}
const key = ({system,dir}:ElsewhereMemory) => system+'\0'+dir

/** Takes everything out in open formats. solumd does the work, so it goes on when this is closed, and is here again when it is opened. */
export function ExportPanel({workspace}:{workspace:string}) {
  const api = useApi()
  const {t,locale} = useI18n()
  const [plan,setPlan] = useState<ExportPlan>()
  const [work,setWork] = useState<ExportState|null>(null)
  const [known,setKnown]=useState(false),[recheck,setRecheck]=useState(0)
  const [folder,setFolder] = useState('')
  const [chosen,setChosen] = useState<string[]>([])
  const [lost,setLost] = useState('')
  /** Why there is no plan. Nothing can be exported without one, so it stays while other questions are answered. */
  const [unplanned,setUnplanned] = useState('')
  const {run,busy,error} = useAction()
  const count = (value:number) => formatNumber(locale,value), size = (value:number) => formatBytes(locale,value)
  const running = !!work?.running, result = work?.result

  useEffect(()=>{
    let live=true,wait:ReturnType<typeof setTimeout>|undefined
    setKnown(false)
    const look=()=>void api.exportState().then(next=>{
      if(!live)return
      setLost('');setKnown(true);setWork(next)
      if(next?.running)wait=setTimeout(look,EVERY)
    },problem=>{
      if(!live)return
      setKnown(false);setLost(errorMessage(problem));wait=setTimeout(look,EVERY*5)
    })
    look()
    return()=>{live=false;clearTimeout(wait)}
  },[api,running,recheck])
  useEffect(()=>{
    let live=true,again:ReturnType<typeof setTimeout>|undefined
    // Never carry an earlier plan (or an approval to copy an old folder) past
    // a failed status check, a new workspace, or an export that may have changed it.
    setPlan(undefined);setChosen([]);setUnplanned('')
    if(!known||running)return
    const measure=()=>void api.exportPlan().then(next=>{
      if(live){setPlan(next);setUnplanned('')}
    },problem=>{
      if(!live)return
      setPlan(undefined);setUnplanned(errorMessage(problem));again=setTimeout(measure,EVERY*5)
    })
    measure()
    return()=>{live=false;clearTimeout(again)}
  },[api,known,running,recheck])
  const canStart=known&&!running&&!busy&&!lost&&!!plan&&!!folder.trim()
  const start=()=>{
    if(!canStart)return
    const request={workspace,folder:folder.trim(),language:locale,copy:(plan?.elsewhere??[]).filter(item=>chosen.includes(key(item)))}
    // A submit consumes this plan, even if the daemon refuses it or completes
    // synchronously. No second submit can observe the previous folder choice.
    setKnown(false);setPlan(undefined);setChosen([])
    void run('start',async()=>{try{setWork(await api.startExport(request))}finally{setRecheck(value=>value+1)}})
  }

  return <form className="space-y-3 p-3" onKeyDown={event=>{if(event.key==="Enter"&&isImeEvent(event))event.preventDefault()}} onSubmit={event=>{ event.preventDefault(); start() }}>
    <p className="muted">{t('Everything that you have in Solum, to read without it or to take elsewhere: notes, chats, memory pages and meetings as Markdown, all records, settings, rules, jobs, usage and logs as JSON, and your files and recordings as they are.')}</p>
    <p>{t('The export is not encrypted. Anyone who can open the folder can read all of it. Passwords, tokens and keys of messengers and tool servers are not in it. What you have written yourself is, also a password in a note.')}</p>
    {plan && <p>{t('About {size}. Records: {records}. Captures: {captures}. In the trash: {trash}. Chats: {chats}. Meetings: {meetings}. Files: {files}.',
      {size:size(plan.bytes),records:count(plan.counts.records),captures:count(plan.counts.captures),trash:count(plan.counts.trash),chats:count(plan.counts.chats),meetings:count(plan.counts.meetings),files:count(plan.counts.files)})}</p>}
    {!!plan?.elsewhere.length && <fieldset className="space-y-1" disabled={running||!!busy}>
      <legend>{t('Memory folders elsewhere are only named in the export. Choose the ones that you want copied too.')}</legend>
      {plan.elsewhere.map(item=><label key={key(item)} className="flex items-center gap-2 wrap-anywhere"><input type="checkbox" checked={chosen.includes(key(item))}
        onChange={event=>setChosen(event.target.checked?[...chosen,key(item)]:chosen.filter(one=>one!==key(item)))}/>{memoryNames[item.system as keyof typeof memoryNames]}: {item.dir}{item.leadsTo && ` (${t('It is a link to {path}.',{path:item.leadsTo})})`}</label>)}
    </fieldset>}
    <label className="block space-y-1"><span>{t('Folder that gets the export')}</span>
      <input id={EXPORT_FIELD} className="field" value={folder} disabled={running||!!busy} spellCheck={false} placeholder={t('The whole path of a folder that exists')} aria-describedby="export-place" onChange={event=>setFolder(event.target.value)}/></label>
    <p id="export-place" className="muted">{t('Solum makes a new folder in it and never writes over anything.')}</p>
    <div className="actions"><button className="btn primary" disabled={!canStart}>{t(running||busy==='start'?'Exporting…':'Export everything')}</button></div>
    {(error||lost||(!running&&unplanned)) && <p role="alert">{error||lost||unplanned}</p>}
    {work && <div className="space-y-2">
      {running && <div className="flex items-center gap-3">
        <progress className="flex-1" aria-label={t('Export everything')} {...(work.step!=='finishing'&&{value:Math.min(work.written.bytes,work.expected),max:Math.max(1,work.expected)})}/>
        <span className="muted">{t('Written so far: {size}',{size:size(work.written.bytes)})}</span>
        <button type="button" className="btn" disabled={busy==='stop'} onClick={()=>void run('stop',async()=>{try{setWork(await api.stopExport(work.id))}finally{setKnown(false);setPlan(undefined);setChosen([]);setRecheck(value=>value+1)}})}>{t('Stop')}</button>
      </div>}
      <p role="status" className="wrap-anywhere">{running ? t(steps[work.step]) : result ? t('Exported to {folder}. Files: {count}. Size: {size}.',{folder:result.folder,count:count(result.files),size:size(result.bytes)})
        : t(work.stopped?'The export was stopped.':'The export has failed.')}</p>
      {work.error!==undefined && <p role="alert">{errorText(work.error,work.errorText,locale)}</p>}
      {work.left && <p role="alert">{t('A part of it is still in {folder}. It is not encrypted. Delete that folder.',{folder:work.left})}</p>}
      {!!result?.leftOut.length && <details><summary>{t('Not in it: {count}',{count:count(result.leftOut.length)})}</summary>
        <ul className="muted max-h-40 overflow-y-auto wrap-anywhere">{result.leftOut.slice(0,MOST_SHOWN).map(({what,reason},index)=><li key={index}>{what}: {t(reasons[reason])}</li>)}</ul>
        {result.leftOut.length>MOST_SHOWN && <p className="muted">{t('The first {count} are shown.',{count:count(MOST_SHOWN)})}</p>}</details>}
      {!!result?.unknown.length && <p role="alert">{t('This version of Solum does not know these parts of the database, so they are not in it: {names}',{names:result.unknown.join(', ')})}</p>}
      {!!result?.unfinished.length && <p>{t('Exports that were cut off earlier are still there, and are not encrypted. Solum cannot tell whose they are. Delete only your own, when no other Solum is writing one: {folders}',{folders:result.unfinished.join(', ')})}</p>}
    </div>}
  </form>
}
