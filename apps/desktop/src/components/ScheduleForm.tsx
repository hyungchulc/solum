import { useState } from 'react'
import type { SchedulerJob } from '../api'
import { useI18n } from '../i18n'
import { jobName } from '../i18n/jobLabels'
import { readSchedule, weekdayName, writeSchedule, type Every } from '../schedule'
import { dialogPart } from './Part'
import { Modal } from './ui'

export const ScheduleForm = dialogPart(function ScheduleForm({job,timeZone,busy,error,save,close}:{
  job:SchedulerJob; timeZone:string; busy:boolean; error:string; save:(schedule:string)=>void; close:()=>void
}) {
  const {t,locale} = useI18n()
  const [choice,setChoice] = useState(()=>readSchedule(job.schedule))
  const {every} = choice
  const timed = every==='day' || every==='week'
  return <Modal title={t('Schedule of {job}',{job:jobName(job.id,job.type,job.name,t)})} close={close} busy={busy}>
    <form className="space-y-4" onSubmit={e=>{e.preventDefault();save(writeSchedule(choice))}}>
      <label>{t('Runs')}<select className="field" value={every} onChange={e=>setChoice({...choice,every:e.target.value as Every})}>
        <option value="hour">{t('Every hour')}</option>
        <option value="day">{t('Every day')}</option>
        <option value="week">{t('Every week')}</option>
        <option value="change">{t('When memory changes')}</option>
        <option value="custom">{t('Custom')}</option>
      </select></label>
      {every==='week' && <label>{t('Day')}<select className="field" value={choice.weekday} onChange={e=>setChoice({...choice,weekday:e.target.value})}>
        {['1','2','3','4','5','6','0'].map(value=><option key={value} value={value}>{weekdayName(locale,value)}</option>)}
      </select></label>}
      {timed && <label>{t('Time')}<input className="field" type="time" required value={choice.time} onChange={e=>setChoice({...choice,time:e.target.value})}/></label>}
      {every==='hour' && <label>{t('Minute')}<input className="field" type="number" required min={0} max={59} step={1} value={choice.minute} onChange={e=>setChoice({...choice,minute:e.target.value})}/></label>}
      {every==='custom' && <label>{t('Cron schedule')}<input className="field font-mono" required value={choice.cron} onChange={e=>setChoice({...choice,cron:e.target.value})}/></label>}
      <p className="muted">{every==='change' ? t('Runs after the memory in use has changed, at most once every 15 minutes.')
        : every==='custom' ? t('Minute, hour, day of month, month and day of week, in {zone}.',{zone:timeZone}) : t('In the time zone {zone}.',{zone:timeZone})}</p>
      {!job.enabled && <p className="muted">{t('This job is off. It runs on its own only once you turn it on.')}</p>}
      {error && <p role="alert">{error}</p>}
      <div className="actions"><button type="button" className="btn" disabled={busy} onClick={close}>{t('Cancel')}</button>
        <button className="btn primary" disabled={busy}>{t('Save schedule')}</button></div>
    </form>
  </Modal>
})
