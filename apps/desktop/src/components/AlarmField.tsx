import { alarmList, alarmsIn } from '../../../../packages/core/src/calendar/alarmTimes'
import { useI18n, type MessageKey } from '../i18n'
import { dateOf, stamp } from './ui'

/** In minutes before the date. A whole day begins at midnight, when nobody wants to hear of it, so there it is nine in the morning. */
const TIMED:[string,MessageKey][]=[['0','At the time'],['10','10 minutes before'],['60','1 hour before'],['1440','1 day before']]
const WHOLE:[string,MessageKey][]=[['-540','On the day at {time}'],['900','The day before at {time}']]

/** When it rings, in words of the clock. */
export function useRingTimes() {
  const {locale}=useI18n()
  return (alarms:unknown,date:string)=>alarmsIn(alarms).map(before=>stamp(new Date(dateOf(date).getTime()-before*60_000).toISOString(),locale)).join(' · ')
}

/** The alarm of a task or an event. What is there already and is none of these stays as it is until another one is chosen. */
export function AlarmField({value,date,own,only,change}:{
  value:unknown; date:string
  /** It is only in Solum, so without an alarm of its own the settings say when Solum tells. */
  own:boolean
  /** `google`: an event there rings only before it begins. `google-tasks`: there is no place for an alarm there. */
  only?:'google'|'google-tasks'
  change:(value:string)=>void
}) {
  const {t,locale}=useI18n(), times=useRingTimes(), now=alarmList(value), whole=date.length===10
  const time=new Date(2030,0,7,9).toLocaleTimeString(locale,{hour:'numeric',minute:'2-digit'})
  const choices=(whole?WHOLE:TIMED).filter(([minutes])=>only!=='google'||!minutes.startsWith('-'))
  return <label>{t('Alarm')}<select className="field" value={now} onChange={event=>change(event.target.value)}>
    <option value="">{t(own?'As in the settings':'None')}</option>
    {choices.map(([minutes,words])=><option key={minutes} value={minutes}>{t(words,{time})}</option>)}
    {!!now&&!choices.some(([minutes])=>minutes===now)&&<option value={now}>{t('As it is now: {times}',{times:times(now,date)})}</option>}
  </select>{only==='google-tasks'&&<span className="muted text-xs">{t('Google Tasks has no alarms, so this one is only in Solum.')}</span>}</label>
}
