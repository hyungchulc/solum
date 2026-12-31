import { useState } from 'react'
import type { SchedulerJob } from '../api'
import { useI18n, type MessageKey } from '../i18n'
import { jobName } from '../i18n/jobLabels'
import { EVENTS, readSchedule, weekdayName, writeSchedule, type Choice, type Every } from '../schedule'
import { dialogPart } from './Part'
import { Modal } from './ui'

const NAMES = {hour:'Every hour',day:'Every day',workdays:'Monday to Friday',week:'Every week',once:'Once',change:'When memory changes',event:'When something happens',custom:'Custom'} as const satisfies Record<Every,MessageKey>

/** What counts, so that nobody waits for something else. */
const COUNTS = {
  '@event-begins':'An event of the calendar with a time. One for whole days does not count, and neither does one that you have declined.',
  '@event-ended':'An event of the calendar with an end. One for whole days does not count, and neither does one that you have declined.',
  '@task-due':'An open task at its time, or on its day at the hour that the reminders in Settings have.',
  '@meeting-summary':'A recorded meeting of the last seven days that has got its first summary.',
  '@page-changed':'A page that is new or has another text, once nobody has changed it for two minutes. What Solum copies from the screen does not count.',
} as const satisfies Record<Choice['event'],MessageKey>

/** When a job runs. `kinds` are the ones that this job can have. */
export function ScheduleFields({choice,kinds,timeZone,change}:{choice:Choice; kinds:readonly Every[]; timeZone:string; change:(choice:Choice)=>void}) {
  const {t,locale} = useI18n(), {every} = choice
  return <>
    <label>{t('Runs')}<select className="field" value={every} onChange={e=>change({...choice,every:e.target.value as Every})}>
      {kinds.map(kind=><option key={kind} value={kind}>{t(NAMES[kind])}</option>)}
    </select></label>
    {every==='week' && <label>{t('Day')}<select className="field" value={choice.weekday} onChange={e=>change({...choice,weekday:e.target.value})}>
      {['1','2','3','4','5','6','0'].map(value=><option key={value} value={value}>{weekdayName(locale,value)}</option>)}
    </select></label>}
    {every==='once' && <label>{t('Date')}<input className="field" type="date" required value={choice.date} onChange={e=>change({...choice,date:e.target.value})}/></label>}
    {(every==='day'||every==='workdays'||every==='week'||every==='once') && <label>{t('Time')}<input className="field" type="time" required value={choice.time} onChange={e=>change({...choice,time:e.target.value})}/></label>}
    {every==='hour' && <label>{t('Minute')}<input className="field" type="number" required min={0} max={59} step={1} value={choice.minute} onChange={e=>change({...choice,minute:e.target.value})}/></label>}
    {every==='event' && <label>{t('What happens')}<select className="field" value={choice.event} onChange={e=>change({...choice,event:e.target.value as Choice['event']})}>
      {(Object.keys(EVENTS) as Choice['event'][]).map(event=><option key={event} value={event}>{t(EVENTS[event])}</option>)}
    </select></label>}
    {every==='custom' && <label>{t('Cron schedule')}<input className="field font-mono" required value={choice.cron} onChange={e=>change({...choice,cron:e.target.value})}/></label>}
    <p className="muted">{every==='change' ? t('Runs after the memory in use has changed, at most once every 15 minutes.')
      : every==='event' ? t(COUNTS[choice.event])
      : every==='custom' ? t('Minute, hour, day of month, month and day of week, in {zone}.',{zone:timeZone}) : t('In the time zone {zone}.',{zone:timeZone})}</p>
  </>
}

export const ScheduleForm = dialogPart(function ScheduleForm({job,timeZone,busy,error,save,close}:{
  job:SchedulerJob; timeZone:string; busy:boolean; error:string; save:(schedule:string)=>void; close:()=>void
}) {
  const {t} = useI18n()
  const [choice,setChoice] = useState(()=>readSchedule(job.schedule))
  return <Modal title={t('Schedule of {job}',{job:jobName(job.id,job.type,job.name,t)})} close={close} busy={busy}>
    <form className="space-y-4" onSubmit={e=>{e.preventDefault();save(writeSchedule(choice))}}>
      <ScheduleFields choice={choice} kinds={['hour','day','workdays','week','change','custom']} timeZone={timeZone} change={setChoice}/>
      {!job.enabled && <p className="muted">{t('This job is off. It runs on its own only once you turn it on.')}</p>}
      {error && <p role="alert">{error}</p>}
      <div className="actions"><button type="button" className="btn" disabled={busy} onClick={close}>{t('Cancel')}</button>
        <button className="btn primary" disabled={busy}>{t('Save schedule')}</button></div>
    </form>
  </Modal>
})
