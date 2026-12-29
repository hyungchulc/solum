import { useEffect, useState } from 'react'
import { type CleanupPlan, type StorageAudit } from '../api'
import { useApi } from '../workspace'
import { intlLocale, formatDate, formatNumber, useI18n, type SupportedLocale } from '../i18n'
import { errorMessage, useAction } from './ui'

export function formatBytes(locale:SupportedLocale,bytes:number) {
  const units = ['byte','kilobyte','megabyte','gigabyte','terabyte']
  const step = Math.min(units.length-1,Math.max(0,Math.floor(Math.log10(Math.max(1,bytes))/3)))
  return new Intl.NumberFormat(intlLocale(locale),{style:'unit',unit:units[step],unitDisplay:step?'short':'long',maximumFractionDigits:step?1:0}).format(bytes/1000**step)
}

const MAX_DAYS = 36_500

/** What captures take, and a way to remove old ones. Nothing is removed before the user has seen what that would be. */
export function StoragePanel({removed}:{removed:()=>Promise<void>}) {
  const api = useApi()
  const {t,locale} = useI18n()
  const [audit,setAudit] = useState<StorageAudit>()
  const [failure,setFailure] = useState('')
  const [days,setDays] = useState('90')
  const [plan,setPlan] = useState<CleanupPlan>()
  const [done,setDone] = useState('')
  const {run,busy,error} = useAction()
  const count = (value:number) => formatNumber(locale,value)
  const bytes = (value:number) => formatBytes(locale,value)
  const load = async() => { try { setAudit(await api.storage()) } catch (e) { setFailure(errorMessage(e)) } }
  useEffect(()=>{ void load() },[])
  const valid = /^[1-9]\d*$/.test(days) && Number(days)<=MAX_DAYS

  return <div className="space-y-3 p-3">
    {(failure||error) && <p role="alert">{failure||error}</p>}
    {!audit ? !failure && <p role="status">{t('Loading…')}</p> : <>
      <p>{t('Captures: {count}, with {size} of text. Bookmarked: {bookmarked}.',{count:count(audit.captures),size:bytes(audit.textBytes),bookmarked:count(audit.bookmarked)})}
        {audit.oldest && ' '+t('The oldest is from {date}.',{date:formatDate(locale,audit.oldest)})}</p>
      <p className="muted">{t('The whole workspace takes {size} on disk.',{size:bytes(audit.disk.reduce((sum,item)=>sum+item.bytes,0))})}</p>
      {!!audit.sound.meetings && <p>{t('Meetings with sound: {count}, {size}.',{count:count(audit.sound.meetings),size:bytes(audit.sound.bytes)})}
        {audit.sound.oldest && ' '+t('The oldest is from {date}.',{date:formatDate(locale,audit.sound.oldest)})} <span className="muted">{t('Settings, Advanced says how long it is kept.')}</span></p>}
      {!!(audit.trash.records||audit.historyBytes) && <p className="muted">{t('Records in the trash: {count}, {size} with their files. Earlier versions of records take {history}.',{count:count(audit.trash.records),size:bytes(audit.trash.bytes),history:bytes(audit.historyBytes)})}</p>}
      {!!audit.apps.length && <ul aria-label={t('Captures by app')}>{audit.apps.slice(0,5).map(({app,captures,textBytes})=><li key={app} className="flex gap-2"><span className="flex-1 break-words">{app||t('Unknown app')}</span><span className="muted">{count(captures)} · {bytes(textBytes)}</span></li>)}</ul>}
      {!!audit.captures && <div className="flex flex-wrap items-center gap-2">
        <label className="flex items-center gap-2">{t('Remove captures older than (days)')}<input className="field w-24!" type="number" min={1} max={MAX_DAYS} value={days} disabled={!!busy} onChange={e=>{setDays(e.target.value);setPlan(undefined);setDone('')}}/></label>
        <button type="button" className="btn" disabled={!!busy||!valid} onClick={()=>void run('plan',async()=>{ setDone(''); setPlan(await api.planCleanup(Number(days))) })}>{t('Check')}</button>
      </div>}
    </>}
    {plan && <div role="group" aria-label={t('Remove old captures')} className="card space-y-2">
      <p>{plan.captures ? t('This removes {count} captures from before {date} for good, with their files.',{count:count(plan.captures),date:formatDate(locale,plan.before)}) : t('There is nothing to remove.')}</p>
      {!!plan.kept && <p>{t('Older captures that stay, because they are bookmarked or in use: {count}.',{count:count(plan.kept)})}</p>}
      {!!plan.memoryPages && <p>{t('Pages in memory made from these captures: {count}. They stay.',{count:count(plan.memoryPages)})}</p>}
      <div className="actions"><button type="button" className="btn" disabled={!!busy} onClick={()=>setPlan(undefined)}>{t('Cancel')}</button>
        {!!plan.captures && <button type="button" className="btn danger" disabled={!!busy} onClick={()=>void run('clean',async()=>{
          // Whatever happens, this plan is over: it was carried out, or it does not hold any more.
          setPlan(undefined)
          const result = await api.cleanStorage(plan)
          setDone(t('Removed captures: {count}. The database is {size} smaller.',{count:count(result.captures),size:bytes(result.freedBytes)})
            +(result.filesLeft ? ' '+t('Files that could not be removed yet: {count}. The next cleanup tries again.',{count:count(result.filesLeft)}) : ''))
          await Promise.all([load(),removed()])
        })}>{t(busy==='clean'?'Removing…':'Remove for good')}</button>}</div>
    </div>}
    {done && <p role="status">{done}</p>}
  </div>
}
