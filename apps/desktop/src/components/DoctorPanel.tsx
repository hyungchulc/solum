import { useEffect, useRef, useState } from 'react'
import type { ProgramView } from '../../../../packages/core/src/models/programs'
import { type DoctorReport } from '../api'
import { usesManagedDaemon } from '../daemonConnection'
import { useApi } from '../workspace'
import { useI18n, type MessageKey } from '../i18n'
import { ProgramPlaces, programLabel } from './ModelPrograms'
import { StatusPill } from './ui'

const labels:Record<string,MessageKey>={'disk.space':'Free space on the disk',node:'Node.js',workspace:'Workspace','workspace.permissions':'Workspace permissions',database:'Database','database.permissions':'Database permissions','database.integrity':'Database integrity',port:'Daemon port',memory:'Memory','memory.runtime':'Memory adapter','memory.active':'Memory adapter',scheduler:'Scheduler',embedding:'Embedding model',config:'Stored settings','speech.copies':'Copies of meeting sound'}
export const cliNames:Record<string,string>={codex:'Codex',claude:'Claude',grok:'Grok',agy:'Gemini',opencode:'OpenCode'}
export function DoctorPanel() {
  const api=useApi()
  const {t}=useI18n()
  const [report,setReport]=useState<DoctorReport>()
  const [programs,setPrograms]=useState<ProgramView[]>()
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState(false)
  const pending=useRef<AbortController|undefined>(undefined)
  useEffect(()=>()=>{pending.current?.abort();pending.current=undefined},[])
  const check=async()=>{
    if(pending.current)return
    const controller=pending.current=new AbortController()
    setBusy(true);setError(false);setReport(undefined)
    try {
      const result=await api.doctor(controller.signal)
      if(!controller.signal.aborted) {
        if(result.report.version!==1 || !Array.isArray(result.report.checks)) throw Error('Unknown report')
        setReport(result.report);setPrograms(result.programs)
      }
    } catch {if(!controller.signal.aborted)setError(true)}
    finally {if(pending.current===controller){pending.current=undefined;setBusy(false)}}
  }
  const program=(id:string)=>id.startsWith('cli.')?programs?.find(one=>one.command===id.slice(4)):undefined
  const label=(id:string)=>id==='cli.cursor-agent'&&program(id)?`CLI: ${programLabel(program(id)!)}`:id.startsWith('cli.')?`CLI: ${cliNames[id.slice(4)]??id.slice(4)}`:id.startsWith('memory.plugin.')?t('Plugin {count}',{count:id.slice(14)}):id.startsWith('config.')?`${t('Stored settings')}: ${id.slice(7)}`:id==='memory.memory-forest'?'Memory Forest':id==='memory.llm-wiki'?'LLM Wiki':t(labels[id]??'Diagnostic check')
  const count=(status:'pass'|'warn'|'fail')=>report?.checks.filter(check=>check.status===status).length??0
  return <section className="space-y-3 p-4" aria-label={t('Setup health')}>
    <p className="muted">{t('Run a local diagnostic without changing settings or calling a model. CLI sign-in status may take a few seconds.')}</p>
    <button type="button" className="btn" disabled={busy} onClick={()=>void check()}>{t(busy?'Checking…':'Check setup')}</button>
    {error&&<p role="alert">{t(usesManagedDaemon()?'The check did not finish. Try it again. If that does not help, quit Solum and open it again.':'Setup check could not complete. Run solum doctor in a terminal if the daemon is unreachable.')}</p>}
    {report&&<>
      <p role="status" className="flex flex-wrap gap-3">{t('Checks passed: {count}',{count:count('pass')})} · {t('Warnings: {count}',{count:count('warn')})} · {t('Failures: {count}',{count:count('fail')})}</p>
      <ul className="max-h-80 overflow-y-auto divide-y divide-[var(--separator)]" aria-label={t('Setup health')}>
        {report.checks.map(check=><li key={check.id} className="py-2 space-y-1">
          <div className="flex gap-2 items-center flex-wrap"><span className="font-medium me-auto">{label(check.id)}</span><StatusPill tone={check.status==='pass'?'success':check.status==='warn'?'warning':'destructive'}>{t(check.status==='pass'?'Passed':check.status==='warn'?'Warning':'Failed')}</StatusPill></div>
          <p className="muted break-words">{t(check.message)}</p>
          {program(check.id)&&<ProgramPlaces program={program(check.id)!}/>}
        </li>)}
      </ul>
    </>}
  </section>
}
