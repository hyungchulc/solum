import { onWindowFocus } from '../windowFocus'
import {useEffect,useId,useRef,useState} from 'react'
import type {CliPermissionCli,CliPermissionPreset} from '../../../../packages/core/src/models/cliPermissions'
import type {CliProbeHistoryEntry} from '../../../../packages/core/src/models/cliPermissionStore'
import type {CliCapabilityResult} from '../api'
import {formatMoment,useI18n} from '../i18n'
import {useApi} from '../workspace'
import {CliPresetChoice} from './CliPresetChoice'
import {StatusPill} from './ui'

const CLIS={claude:'Claude Code',codex:'Codex',grok:'Grok CLI',agy:'Antigravity CLI',opencode:'OpenCode'} satisfies Record<CliPermissionCli,string>
const knownCli=(value:unknown):value is CliPermissionCli=>typeof value==='string'&&Object.hasOwn(CLIS,value)
const options = Object.keys(CLIS) as CliPermissionCli[]
const safeVersion=(value:unknown)=>typeof value==='string'&&/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(value)&&value.length<=80?value:undefined
// Render only bounded parsed identifiers, not arbitrary probe stdout or error text.
const safeFlags=(value:unknown)=>Array.isArray(value)?value.filter((flag):flag is string=>typeof flag==='string'&&/^--[A-Za-z][A-Za-z0-9_-]{0,79}$/.test(flag)).slice(0,100):[]
const safeValues=(value:unknown)=>Array.isArray(value)?value.filter((flag):flag is string=>typeof flag==='string'&&/^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(flag)).slice(0,100):[]
const time=(value:unknown)=>typeof value==='string'&&Number.isFinite(Date.parse(value))?value:undefined

/** Explicit, local --version/--help capability probe, and the choice of how the program is started. No model prompt. */
export function CliCapabilityReview({refresh}:{refresh?:()=>unknown}={}){
  const api=useApi(),{t,locale}=useI18n(),panelId=useId()
  const [open,setOpen]=useState(false),[cli,setCli]=useState<CliPermissionCli>('claude'),[reload,setReload]=useState(0)
  const [history,setHistory]=useState<CliProbeHistoryEntry[]>(),[historyFailed,setHistoryFailed]=useState(false)
  const [result,setResult]=useState<CliCapabilityResult>(),[failed,setFailed]=useState(false),[busy,setBusy]=useState(false)
  const [presets,setPresets]=useState<Partial<Record<CliPermissionCli,CliPermissionPreset>>>(),[presetsFailed,setPresetsFailed]=useState(false)
  const probeController=useRef<AbortController|null>(null),generation=useRef(0),probeLock=useRef(false)
  useEffect(()=>{setResult(undefined);setPresets(undefined);setPresetsFailed(false);setFailed(false);setBusy(false);probeLock.current=false;return()=>{generation.current++;probeController.current?.abort();probeController.current=null;probeLock.current=false}},[api,open])
  useEffect(()=>{
    const controller=new AbortController();setHistory(undefined);setHistoryFailed(false)
    if(open)void api.cliProbeHistory(controller.signal).then(value=>{if(!controller.signal.aborted){if(Array.isArray(value.entries))setHistory(value.entries);else setHistoryFailed(true)}},()=>{if(!controller.signal.aborted)setHistoryFailed(true)})
    return()=>controller.abort()
  },[api,open,reload])
  useEffect(()=>{
    const controller=new AbortController()
    const look=()=>void api.cliPermissions(controller.signal).then(({clis})=>{if(!controller.signal.aborted){setPresets(Object.fromEntries(clis.map(({cli,preset})=>[cli,preset])));setPresetsFailed(false)}},()=>{if(!controller.signal.aborted)setPresetsFailed(true)})
    // It can be taken back in the list above, or in another window.
    if (open) look()
    const stopFocus = open ? onWindowFocus(look) : undefined
    return()=>{controller.abort();stopFocus?.()}
  },[api,open,reload])
  async function probe(){
    if(probeLock.current)return
    probeLock.current=true;const mine=++generation.current, controller=new AbortController();probeController.current=controller
    setBusy(true);setFailed(false);setResult(undefined)
    try{
      const response=await api.probeCliCapability(cli,controller.signal)
      if(mine!==generation.current||controller.signal.aborted)return
      const measured=response.results?.find(item=>item?.agentId===cli)
      if(!measured||!['ok','missing','probe_failed'].includes(measured.status)){setFailed(true);return}
      setResult(measured);setReload(n=>n+1)
    }catch{if(mine===generation.current&&!controller.signal.aborted)setFailed(true)}
    finally{if(mine===generation.current){setBusy(false);probeLock.current=false;probeController.current=null}}
  }
  const rows=history?.filter(row=>row&&knownCli(row.cli)&&safeVersion(row.cliVersion)&&time(row.probedAt))??[]
  return <section className="card space-y-3">
    <button type="button" className="btn" aria-expanded={open} aria-controls={panelId} onClick={()=>setOpen(value=>!value)}>{t('What command-line programs may do')}</button>
    {open&&<div id={panelId} className="space-y-3">
      <p className="muted">{t('Check the installed CLI version and advertised options. No chat request is sent. An outdated stored permission choice may be reset to Manual.')}</p>
      <div className="flex flex-wrap items-end gap-2">
        <label className="min-w-0 flex-1">{t('Command-line program')}<select className="field" value={cli} disabled={busy} onChange={e=>{const next=e.target.value;if(knownCli(next)){setCli(next);setResult(undefined);setFailed(false)}}}>{options.map(key=><option key={key} value={key}>{CLIS[key]}</option>)}</select></label>
        <button type="button" className="btn primary" disabled={busy} onClick={()=>void probe()}>{t(busy?'Checking…':'Check CLI capabilities')}</button>
      </div>
      {failed&&<p role="alert">{t('Could not check CLI capabilities.')}</p>}
      {result&&<div role="status" className="space-y-2">
        <StatusPill tone={result.status==='ok'?'success':'warning'}>{t(result.status==='ok'?'Probe completed':result.status==='missing'?'Not installed':'Probe could not verify the CLI')}</StatusPill>
        {result.status==='ok'&&<>
          <p>{t('CLI version')}: <strong>{safeVersion(result.version)??t('Unknown')}</strong></p>
          <p className="break-words">{t('Advertised flags')}: {safeFlags(result.capabilities?.flags).join(', ')||t('Unknown')}</p>
          <p className="break-words">{t('Advertised option values')}: {safeValues(result.capabilities?.accepts).join(', ')||t('Unknown')}</p>
        </>}
        {result.invalidated===true&&result.currentMode==='manual'&&<p>{t('The outdated stored permission choice was reset to Manual.')}</p>}
      </div>}
      {presetsFailed?<p role="alert">{t('Could not read how this program is started.')}</p>:presets&&<CliPresetChoice key={cli} cli={cli} name={CLIS[cli]} preset={presets[cli]??'manual'} checked={result} busy={busy} changed={()=>{setReload(n=>n+1);void refresh?.()}}/>}
      <div className="flex items-center justify-between gap-2"><h3>{t('CLI probe history')}</h3><button type="button" className="btn" disabled={busy} onClick={()=>setReload(n=>n+1)}>{t('Refresh')}</button></div>
      {historyFailed?<p role="alert">{t('Could not read CLI probe history.')}</p>:!history?<p role="status">{t('Loading…')}</p>:rows.length?<ul className="divide-y max-h-72 overflow-auto">{rows.map(row=><li key={row.id} className="py-2 flex flex-wrap gap-x-2 justify-between"><strong>{CLIS[row.cli]} · {row.cliVersion}</strong><span className="muted">{formatMoment(locale,row.probedAt)}</span></li>)}</ul>:<p className="muted">{t(history.length?'Unavailable':'No CLI probes recorded yet.')}</p>}
    </div>}
  </section>
}
