import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { flushSync } from 'react-dom'
import { ChevronDown, ChevronUp, Eye, History, Paperclip, Pencil, Trash2 } from 'lucide-react'
import { type CalendarChangeInfo, type CalendarEventFacts, type CalendarTaskFacts, type OneDbRecord, type RecordField, type RepeatScope, type RecordStatus, type RecordType, type UpdateRecordInput } from '../api'
import { useApi } from '../workspace'
import { useI18n } from '../i18n'
import { isImeEvent } from '../commandPalette'
import { fixedKey, pressed } from '../shortcuts'
import { fields, RecordHistory, useFieldText } from './RecordHistory'
import { DirectiveWarning } from './DirectiveWarning'
import { ProjectOverview } from './ProjectOverview'
import { RecordLinks } from './RecordLinks'
import { RecordProperties } from './RecordProperties'
import { RecordOriginLine } from './RecordOrigin'
import { recordIcons } from './RecordGallery'
import { targetOf, WhoDoesIt } from './WhoDoesIt'
import { TaskStart } from './TaskStart'
import type { TaskExecutionTargetSpec } from '../../../../packages/core/src/db/taskRouting'
import { serializeTaskExecutionTarget } from '../../../../packages/core/src/db/taskRouting'
import { alarmsIn } from '../../../../packages/core/src/calendar/alarmTimes'
import { ownPropertiesOf } from '../../../../packages/core/src/db/ownProperties'
import { atOfDue, movedSeries, planOf, ruleOf } from '../../../../packages/core/src/calendar/repeat'
import { draftFrom, inputOf, RepeatFields, zoneHere } from './Repeats'
import { AlarmField, useRingTimes } from './AlarmField'
import { CalendarAsk, CalendarResult, useChangeText, UndoChange } from './CalendarChange'
import { NotesEditor } from './NotesEditor'
import { OpenPage } from './PageWindow'
import { Markdown } from './Markdown'
import { setTask } from '../markdown/editing'
import { begins, daysBetween, endIn, endsAt, endsBefore, endsOn, later, spanOf, timeOf, type Span } from '../eventTimes'
import { usualEnd } from '../../../../packages/core/src/calendar/eventEnd'
import { dialogPart } from './Part'
import { dateOf, dayKey, Modal, priorities, recordTypes, statuses, useAction, type ViewProps } from './ui'
import { useUploads } from './uploads'
import { ExampleBadge, isExample } from './Examples'

// One DB has no capture (issue 957): what the screen showed is a moment in the Timeline, not a record here.
export const types:RecordType[]=['task','event','project','note','artifact','dashboard']

interface Props {
  record?:OneDbRecord; records:OneDbRecord[]; close:()=>void; refresh:ViewProps['refresh']
  /** The setting. */
  flagDirectives:boolean
  /** Shows another record in place of this one, so the caller gives the form a key by record. */
  open:(record:OneDbRecord)=>void
  /** Shows Home, after a project was put into its draft. */
  openHome?:()=>void
  /** Gets a new record once it is stored. */
  made?:(record:OneDbRecord)=>void
  /** What stands before and after it in the list behind the window. */
  around?:readonly [OneDbRecord|undefined,OneDbRecord|undefined]
  /** Shows it in One DB, when another page is behind the window. */
  showInOneDb?:()=>void
}
/** A date field takes a year of six digits without it, and Solum has days of four. */
const LAST_DAY='9999-12-31'
type Seen=Required<Pick<UpdateRecordInput,RecordField>>
/** As it is compared and sent. No date is null. */
const seenOf=({title,type,body,status,priority,tags,properties,dueAt=null,startAt=null,endAt=null,repeat=null}:OneDbRecord|Seen):Seen=>({title,type,body,status,priority,tags,properties,dueAt,startAt,endAt,repeat})
/** Of a task that repeats, these can be meant for this one time or for all from here on. */
const FOR_ALL:RecordField[]=['title','body','priority','tags','properties','dueAt']
/** What the calendar of an event has as well. */
const IN_CALENDAR:RecordField[]=['title','body','startAt','endAt']
const pieces=(text:string)=>text.split(',').map(piece=>piece.trim()).filter(Boolean)
/** The tags in the field. One that the record had already can have a comma in it, from a file or from Notion, and stays whole. */
function tagsIn(text:string,had:string[]) {
  if(text===had.join(', ').trim()) return had
  const all=pieces(text), whole=had.map(tag=>({tag,parts:pieces(tag)})).filter(({parts})=>parts.length>1).sort((a,b)=>b.parts.length-a.parts.length)
  const tags=new Set<string>()
  for(let i=0;i<all.length;) {
    const one=whole.find(({parts})=>parts.every((part,n)=>part===all[i+n]))
    tags.add(one?.tag??all[i]!)
    i+=one?.parts.length??1
  }
  return [...tags]
}
const pickFields=(from:Seen,names:RecordField[])=>Object.fromEntries(names.map(name=>[name,from[name]])) as UpdateRecordInput

export const RecordForm = dialogPart(function RecordForm(props:Props) {
  /** Counts up when the user takes what is stored now in place of the draft. */
  const [start,setStart]=useState({record:props.record,count:0})
  return <Form key={start.count} {...props} record={start.record} restart={record=>setStart(({count})=>({record,count:count+1}))} take={record=>setStart(({count})=>({record,count}))}/>
})

/** As many lines as it needs, and never a line break of its own. */
function TitleField({first=''}:{first?:string}) {
  const {t}=useI18n(), [title,setTitle]=useState(first)
  return <div className="record-title" data-text={title}><textarea className="field" name="title" rows={1} required aria-label={t('Title')} placeholder={t('Record title')} value={title}
    onChange={e=>setTitle(e.target.value.trim()&&e.target.value.replace(/\s*[\r\n]+\s*/g,' '))} onKeyDown={e=>{if(e.key==='Enter'&&!isImeEvent(e)) {e.preventDefault();e.currentTarget.form!.requestSubmit()}}}/></div>
}

interface SaveWay {scope?:RepeatScope; onlyHere?:boolean; /** What comes once it is stored, in place of closing the window. */ then?:()=>void}

function Form({record,records,flagDirectives,close,open,openHome,made,around,showInOneDb,refresh,restart,take}:Props & {restart:(record:OneDbRecord)=>void; /** Goes on in the same form. */ take:(record:OneDbRecord)=>void}) {
  const api=useApi()
  const {t,locale}=useI18n()
  const fieldText=useFieldText(true)
  const form=useRef<HTMLFormElement>(null)
  const [type,setType]=useState<RecordType>(record?.type??'task')
  const [deleting,setDeleting]=useState(false)
  const [history,setHistory]=useState(false)
  const [changed,setChanged]=useState(false)
  const [body,setBody]=useState(record?.body??'')
  /** Notes are shown as they look until the user wants to change them. */
  const [writing,setWriting]=useState(!record?.body)
  const [properties,setProperties]=useState(record?.properties??{})
  /** Who is to do a new task. It goes into the record with everything else in the form. */
  const [target,setTarget]=useState<TaskExecutionTargetSpec>({target:'auto'})
  /** Another choice of who does a task that is there already. It is stored at once, apart from the rest of the form. */
  const choosing=useRef<Promise<unknown>>(Promise.resolve())
  /** Where among the properties it says who does the task. */
  const [who,setWho]=useState<HTMLDivElement|null>(null)
  const [repeats,setRepeats]=useState(()=>draftFrom(record?.repeat))
  const chosenRepeat=useRef<Parameters<typeof movedSeries>[0]>(undefined)
  /** What waits for the user to say whom a change of a task that repeats is for. */
  const [asking,setAsking]=useState<{go:(scope:RepeatScope)=>void}>()
  const [facts,setFacts]=useState<CalendarEventFacts|null>()
  const [listed,setListed]=useState<CalendarTaskFacts|null>()
  const ringTimes=useRingTimes()
  /** A change of an event that waits for the user to say what it is for in the calendar, and what came of it. */
  const [calendar,setCalendar]=useState<{op:'edit';changes:UpdateRecordInput;seen:UpdateRecordInput;onlyHere:()=>void}>()
  const [heard,setHeard]=useState<CalendarChangeInfo>()
  const changeText=useChangeText()
  useEffect(()=>{
    if(record?.type!=='event'&&record?.type!=='task') return
    let here=true
    // Without an answer, everything stays in Solum as it does for any other record.
    api.calendarEvent(record.id).then(({event,task})=>{if(here) {setFacts(event);setListed(task)}},()=>{})
    return ()=>{here=false}
  },[record?.id])
  /** Solum never changes such an event in the calendar by itself, so the user is asked each time. */
  const asks=!!facts?.writes&&facts.open&&(facts.repeats||facts.guests>0)
  /** What waits for the user to say whether the draft may go, and whether that can come after saving it too. */
  const [leaving,setLeaving]=useState<{go:()=>void;saves:boolean}>()
  const before=useRef<Element|null>(null)
  const {run,busy,error,clear}=useAction(refresh)
  const uploads=useUploads(undefined,refresh)
  /** As it is stored now, because files and links can come while the form is open. */
  const now=record&&(records.find(({id})=>id===record.id)??record), attachments=now?.attachments??[]
  const projects=records.filter(one=>one.type==='project'&&one.id!==record?.id), part=now?.partOf?.find(id=>projects.some(one=>one.id===id))??''
  /** The record as the user has seen it here. A draft is what differs from it. A ticked box is in both. */
  const seen=useRef(record&&seenOf(record))
  /**
   * Fields of the draft that something else has changed meanwhile, and the record at that refusal. It stays what the user
   * looks at and decides about, also when the list is refreshed. Only another refusal puts a newer one in its place.
   */
  const [conflict,setConflict]=useState<{names:RecordField[];stored:OneDbRecord}>()
  const stale=async(error:unknown,names:RecordField[])=>{
    const {status,record:stored}=error as {status?:number;record?:OneDbRecord}
    if(status!==409||!stored) throw error
    setConflict({names,stored})
    await refresh()
  }
  async function tick(line:number,done:boolean) {
    const next=setTask(body,line,done), base=seen.current
    if(next===null) return
    // Notes of a new record, and notes that were changed here and not saved yet, are saved with the form.
    if(!record||body!==base?.body) {setBody(next);setChanged(true);return}
    setBody(next)
    let saved=false
    await run('tick',async()=>{
      try {await api.update(record.id,{body:next},{body:base.body});saved=true}
      catch(e) {await stale(e,['body'])}
    })
    if(saved) seen.current={...base,body:next}
    else setBody(body)
  }
  function change() {setChanged(true);setLeaving(undefined);setAsking(undefined);setCalendar(undefined)}
  /** Without a draft the form takes what a Task has put into its record, and nothing else. A draft finds out at its save. */
  const idle=useRef(true),notes=useRef<HTMLDivElement>(null);idle.current=!changed&&!conflict&&!deleting&&!busy
  async function ended() {
    await refresh()
    const {records:[stored]}=await api.recordsOf([record!.id])
    if(!stored||!idle.current) return
    const {body:text,status,properties}=stored,known=body.split('\n')
    const heading=text.split('\n').find(line=>line.startsWith('## ')&&!known.includes(line))?.slice(3)
    seen.current={...seen.current!,body:text,status,properties}
    flushSync(()=>{setBody(text);setWriting(!text);setProperties(properties);take({...record!,body:text,status,properties})})
    const result=[...notes.current?.querySelectorAll('h3,h4,h5,h6')??[]].find(one=>one.textContent===heading)
    result?.scrollIntoView({block:'start'})
  }
  function write() {
    flushSync(()=>setWriting(true))
    const field=form.current!.querySelector<HTMLTextAreaElement>('.record-main textarea')!
    field.setSelectionRange(0,0);field.focus({preventScroll:true})
  }
  /** Escape, which also ends the input of Korean or Japanese, must not take what was written with it. */
  function leave(go=close,saves=true) {
    if(!changed) {go();return}
    if(!leaving) before.current=document.activeElement
    setDeleting(false);setAsking(undefined);setCalendar(undefined);setLeaving({go,saves})
  }
  function stay() {setLeaving(undefined);if(before.current instanceof HTMLElement) before.current.focus()}
  const revert=(id:number)=>leave(async()=>{setLeaving(undefined);if(await run('revert',()=>api.revertRecord(record!.id,id))) close()},false)
  const undo=(receipt:string)=>leave(async()=>{setLeaving(undefined);if(await run('undo',()=>api.undoRecordChange(record!.id,receipt))) close()},false)
  function choose(next:TaskExecutionTargetSpec) {
    const stored=seen.current!.properties.taskExecutionTarget, choice=run('routing',async()=>{
      const saved=await api.saveTaskRouting(record!.id,next.target==='auto'?null:next,stored===undefined?null:targetOf(stored))
      const kept=(values:Record<string,unknown>)=>{
        const next={...values};if(saved.defaulted)delete next.taskExecutionTarget;else next.taskExecutionTarget=serializeTaskExecutionTarget(saved.spec);return next
      }
      seen.current={...seen.current!,properties:kept(seen.current!.properties)}
      setProperties(kept)
    })
    choosing.current=choice
    return choice
  }
  const initial=record?.type==='event'?record.startAt:record?.dueAt
  const initialDay=initial?dayKey(dateOf(initial)):''
  const [day,setDay]=useState(initialDay)
  /** What rings in the calendar or list that it came from. It is no property to write in. */
  const alarms=initial&&record?alarmsIn(record.properties.alarms):[], outside=record&&(record.properties.calendarEvent??record.properties.calendarTask)!==undefined
  /** Its alarm can be chosen where that goes to the calendar or list as well, and always for what is only in Solum. */
  const rings=(type==='task'||type==='event')&&type===(record?.type??type)&&(!outside||(type==='task'?!!listed?.writes:!!facts?.writes&&(facts.open||!(facts.repeats||facts.guests>0))))
  const hidden=[...new Set([...(record?ownPropertiesOf(record):[]),...(type==='task'?['taskExecutionTarget']:[]),...(type==='event'?['location']:[]),...(alarms.length||rings?['alarms']:[])])]
  const initialTime=timeOf(initial)
  const [time,setTime]=useState(initialTime)
  /** The start and the end of an event. The end goes along when the start moves. */
  const [span,setSpan]=useState<Span>(()=>spanOf(initial,record?.endAt))
  const ends=(next:Span)=>{setSpan(next);change()}
  /** What is stored already is no mistake of the user. */
  const wrongEnd=type==='event'&&!!day&&endsBefore(span)&&(span.end!==record?.endAt||span.start!==initial)
  /** The date in the form. One that had a time keeps it on another day. */
  const dateOn=(day:string,at=time)=>{
    if(day&&at!==initialTime) return at?new Date(`${day}T${at}`).toISOString():day
    const days=day&&initialDay?daysBetween(initialDay,day):0
    return day===initialDay?initial:initial&&days?later(initial,days):day||undefined
  }
  /**
   * A rule that is being made goes along with the date. The one that the task has already waits for the answer of the user. It is moved
   * from where the user has chosen it, because a date that is typed is another date with each key, and each of those would change it.
   */
  function pickDate(next:string,at:string) {
    const {plan,fromDone,touched}=repeats, from=dateOn(day), to=dateOn(next,at), rule=plan&&ruleOf(plan,fromDone)
    if(rule&&from&&(touched||!record?.repeat)) chosenRepeat.current??={rule,at:atOfDue(from,zoneHere()),...(fromDone&&{fromDone})}
    if(next&&to&&chosenRepeat.current) {
      const moved=movedSeries(chosenRepeat.current,atOfDue(to,zoneHere()))
      if(moved) setRepeats({...repeats,plan:planOf(moved.rule,moved.at,fromDone)})
    }
    setDay(next);setTime(at);setSpan(begins(span,to))
  }
  function pickType(next:RecordType) {
    // What becomes an event here gets an end as a new one does.
    if(next==='event'&&record?.type!=='event'&&day&&!span.end) setSpan(spanOf(dateOn(day),usualEnd(dateOn(day))))
    setType(next)
  }
  /** What it is part of is a link and no field, so it is stored before the rest and by itself. */
  async function submit(way?:SaveWay) {
    const data=new FormData(form.current!), project=data.get('project')
    if(wrongEnd) return
    await choosing.current
    if(record&&project!==null&&project!==part&&!await run('save',async()=>{
      if(project) await api.linkRecord(record.id,String(project),true)
      if(part) await api.linkRecord(record.id,part,false)
    })) return
    await save(data,way)
  }
  async function save(form:FormData,{scope,onlyHere=false,then=close}:SaveWay={}) {
    const value=(key:string)=>String(form.get(key)??'').trim()
    const title=value('title')
    if(!title) return
    const common={title,type,priority:value('priority') as OneDbRecord['priority'],
      status:value('status') as RecordStatus,tags:tagsIn(value('tags'),record?.tags??[])}
    const date=dateOn(day), repeat=type==='task'&&date?inputOf(repeats):undefined
    if(type==='task'&&date&&repeats.touched&&repeats.plan&&!repeat) return
    const isEvent=type==='event', endAt=date&&endIn(span)
    if(!record||!seen.current) {
      const chosen=type==='task'&&target.target!=='auto'?{taskExecutionTarget:serializeTaskExecutionTarget(target)}:{}, own={...properties,...chosen}, project=value('project')
      if(await run('save',async()=>{
        const {record:stored}=await api.create({...common,body,...(Object.keys(own).length>0&&{properties:own}),provenance:'user_direct',...(repeat&&{repeat}),...(isEvent?{startAt:date,...(endAt&&{endAt})}:{dueAt:date})})
        if(project) await api.linkRecord(stored.id,project,true)
        made?.(stored)
      })) close()
      return
    }
    // Who does it is stored by itself, so it is no part of the draft.
    const base=seen.current, own={...properties}
    if(base.properties.taskExecutionTarget===undefined) delete own.taskExecutionTarget
    else own.taskExecutionTarget=base.properties.taskExecutionTarget
    const next:Seen={...base,...common,body,properties:own,...(day!==initialDay||day&&time!==initialTime||isEvent!==(record.type==='event')||isEvent&&span.end!==record.endAt?isEvent
      ?{startAt:date??null,endAt:endAt??null,dueAt:null}:{dueAt:date??null,...(record.type==='event'&&{startAt:null,endAt:null})}:{})}
    // Only what was changed here. Everything else may have changed elsewhere since the form opened.
    const mine=(Object.keys(next) as RecordField[]).filter(name=>JSON.stringify(next[name])!==JSON.stringify(base[name]))
    // Without a date there is nothing to count from. solumd does the same for another kind of record.
    const rule=!record.repeat&&!repeat||record.repeat?.elsewhere?undefined:repeats.touched?repeat??null:record.repeat&&!date?null:undefined
    if(!mine.length&&rule===undefined) {setChanged(false);setLeaving(undefined);then();return}
    if(rule===undefined&&record.repeat&&!record.repeat.elsewhere&&!record.repeat.closed&&type==='task'&&!scope&&mine.some(name=>FOR_ALL.includes(name))) {
      before.current=document.activeElement
      setLeaving(undefined);setAsking({go:scope=>{setAsking(undefined);void save(form,{scope,then})}})
      return
    }
    let stored:OneDbRecord|undefined
    // The user has seen what is stored now for the fields of a conflict. It is compared once more, because it can change again.
    const now=conflict?{...base,...pickFields(seenOf(conflict.stored),conflict.names)}:base
    if(asks&&!onlyHere&&isEvent&&(mine.some(name=>IN_CALENDAR.includes(name))||(mine.includes('properties')&&['location','alarms'].some(name=>(next.properties[name]??null)!==(base.properties[name]??null))))) {
      setLeaving(undefined);setCalendar({op:'edit',changes:pickFields(next,mine),seen:pickFields(now,mine),onlyHere:()=>{setCalendar(undefined);void save(form,{onlyHere:true,then})}})
      return
    }
    await run('save',async()=>{
      const names:RecordField[]=rule!==undefined||scope?[...mine,'repeat']:mine
      try {({record:stored}=await api.update(record.id,{...pickFields(next,mine),...(rule!==undefined&&{repeat:rule})},pickFields(now,names),...(scope?[scope]:[])))}
      catch(e) {await stale(e,names)}
    })
    if(!stored) return
    if(then!==close) {seen.current=seenOf(stored);setChanged(false);setLeaving(undefined);setConflict(undefined);setRepeats(draftFrom(stored.repeat));take(stored)}
    then()
  }
  /** For what counts on the record as it is here: it comes when everything is stored. */
  async function saved(then:()=>void) {
    await choosing.current
    if(!changed) then()
    else if(form.current!.reportValidity()) await submit({then})
  }
  /** The change is made here. What it came to in the calendar is said before the form closes. */
  function told(made:CalendarChangeInfo|null) {void refresh();if(made) setHeard(made);else close()}
  const Icon=recordIcons[type], asked=deleting||!!heard||!!asking||!!calendar||!!leaving
  function onKeyDown(event:KeyboardEvent<HTMLDialogElement>) {
    // Not of a window over this one, and not what a field has taken, such as the next line of a text or the next choice of a list.
    if(event.defaultPrevented||isImeEvent(event)||(event.target as Element).closest('dialog')!==event.currentTarget) return
    const step=pressed(event,'previousRecord')?0:pressed(event,'nextRecord')?1:undefined
    if(pressed(event,'saveRecord')) {event.preventDefault();if((changed||!record)&&(!asked||leaving?.saves)) form.current!.requestSubmit()}
    else if(step!==undefined&&around&&!(event.target as Element).closest('textarea,select,input')) {event.preventDefault();const next=around[step];if(next&&!busy) leave(()=>open(next))}
  }
  const go=changed?undefined:open
  return <Modal size="record" reading={!!record} title={t(record?'Edit record':'New Record')} heading={record?<><Icon aria-hidden="true"/>{t(recordTypes[type])}</>:t('New Record')} close={()=>heard?close():leave()} busy={!!busy} onKeyDown={onKeyDown} actions={record&&<>
    {around&&([['Previous record','previousRecord',ChevronUp],['Next record','nextRecord',ChevronDown]] as const).map(([name,keys,Arrow],step)=><button key={name} type="button" className="icon" aria-label={t(name)} title={`${t(name)} (${fixedKey(keys)})`}
      disabled={!around[step]||!!busy} onClick={()=>leave(()=>open(around[step]!))}><Arrow/></button>)}
    <OpenPage page="One DB" go={showInOneDb&&(()=>leave(showInOneDb))}/>
    <button type="button" className="icon" aria-label={t('History')} title={t('History')} aria-pressed={history} onClick={()=>setHistory(!history)}><History/></button>
    <button type="button" className="icon" aria-label={t('Delete record')} title={t('Delete record')} disabled={!!busy||!!heard} onClick={()=>{setLeaving(undefined);setAsking(undefined);setCalendar(undefined);setDeleting(true)}}><Trash2/></button>
  </>}>
    <form ref={form} className="record" {...(record&&uploads.dropProps(record.id))} onSubmit={e=>{e.preventDefault();void submit(leaving?.saves?{then:leaving.go}:{})}} onChange={e=>{if((e.target as unknown as HTMLInputElement).name) change()}}>
      <div className="record-body" inert={deleting||!!heard}>
        <TitleField first={record?.title}/>
        {history&&record&&<div className="record-main"><RecordHistory recordId={record.id} busy={!!busy} revert={({id})=>revert(id)} undo={undo}/></div>}
        <div className="record-main" hidden={history}>
          <div><div className="record-heading"><h3>{t('Notes')}</h3>
            {!!body.trim()&&<button type="button" className="btn quiet" disabled={!!busy} onClick={()=>writing?setWriting(false):write()}>{writing?<><Eye/>{t('Show as it looks')}</>:<><Pencil/>{t('Edit notes')}</>}</button>}</div>
            {writing?<NotesEditor value={body} change={text=>{setBody(text);change()}} records={records} own={record?.id}/>
              :<div ref={notes}><Markdown text={body} note={{records,open:go,tick:busy?undefined:(line,done)=>void tick(line,done)}}/></div>}</div>
          {flagDirectives&&record&&record.provenance!=='user_direct'&&<DirectiveWarning text={record.title+'\n'+body}/>}
          {record?.type==='capture'&&typeof properties.secretsRemoved==='number'&&<p className="muted">{t('Keys and passwords that were taken out before this was stored: {count}. Which ones is written nowhere.',{count:new Intl.NumberFormat(locale).format(properties.secretsRemoved)})}</p>}
          {record?.type==='task'&&type==='task'&&<TaskStart record={record} target={properties.taskExecutionTarget} choose={choose} place={who} files={!!attachments.length} blocked={changed||!!conflict} save={then=>void saved(then)} busy={asked||!!conflict||!!busy&&busy!=='routing'} done={()=>void run('done',()=>api.update(record.id,{status:'done'},{status:seen.current?.status})).then(ok=>{if(ok) close()})} ended={()=>ended().catch(()=>{})}/>}
          {record?.type==='project'&&<ProjectOverview record={record} records={records} open={go} goOn={openHome&&(()=>{close();openHome()})}/>}
          {!!attachments.length&&<section aria-label={t('Files')}><h3 className="mb-1">{t('Files')}</h3><ul className="space-y-1">{attachments.map(({id,name})=>
            <li key={id} className="flex items-center gap-2"><Paperclip className="size-4 shrink-0 text-tertiary" aria-hidden="true"/><span className="min-w-0">{name}</span></li>)}</ul></section>}
          {record&&<RecordLinks record={record} records={records} busy={!!busy} run={run} open={go} project={part}>
            <label className={'btn'+(uploads.pending?' upload-disabled':'')}><Paperclip/>{t(uploads.pending?'Uploading…':'Attach files')}<input className="sr-only" type="file" multiple disabled={!!uploads.pending} onChange={e=>{void uploads.add(Array.from(e.target.files??[]),record.id);e.target.value=''}}/></label>
          </RecordLinks>}
          {uploads.error&&<p role="alert">{uploads.error}</p>}
        </div>
        <div className="record-side" role="group" aria-label={t('Properties')}>
          <div className="record-rows">
            <label>{t('Status')}<select key={record?.status} className="field" name="status" defaultValue={record?.status}>{Object.entries(statuses).map(([s,text])=><option key={s} value={s}>{t(text)}</option>)}</select></label>
            {record?.type==='task'&&type==='task'&&<div ref={setWho} className="contents"/>}
            {!record&&type==='task'&&<WhoDoesIt value={target} change={next=>{setTarget(next);change()}}/>}
            <label>{t(type==='event'?'Event date':'Due date')}<input type="date" className="field" name="day" max={LAST_DAY} value={day} onChange={e=>pickDate(e.target.value,time)}/></label>
            {!!day&&<label>{t('Time')}<input type="time" className="field" name="time" value={time} onChange={e=>pickDate(day,e.target.value)}/></label>}
            {type==='event'&&!!day&&<><label>{t('Ends on')}<input type="date" className="field" max={LAST_DAY} value={span.end?dayKey(dateOf(span.end)):''} onChange={e=>ends(endsOn(span,e.target.value,timeOf(span.end)))}/></label>
              {!!time&&<label>{t('Ends at')}<input type="time" className="field" value={timeOf(span.end)} onChange={e=>ends(endsAt(span,e.target.value))}/></label>}</>}
            {wrongEnd&&<p role="alert">{t('The end is before the start.')}</p>}
            {type==='event'&&<label>{t('Place')}<input className="field" value={String(properties.location??'')} onChange={e=>{const {location:_,...others}=properties,location=e.target.value;setProperties({...others,...(location&&{location})});change()}}/></label>}
            {rings&&!!dateOn(day)&&<AlarmField value={properties.alarms} date={dateOn(day)!} own={type==='task'?!listed?.writes||!!listed.google:!facts?.writes} only={type==='task'?listed?.google&&'google-tasks':facts?.google&&'google'}
              change={value=>{const {alarms:_,...others}=properties;setProperties({...others,...(value&&{alarms:value})});change()}}/>}
            {!!alarms.length&&!rings&&<p className="muted">{t('Rings in the calendar: {times}',{times:ringTimes(record!.properties.alarms,initial!)})}</p>}
            {type==='task'&&<RepeatFields record={record?.type==='task'?record:undefined} records={records} due={dateOn(day)} draft={repeats} change={next=>{chosenRepeat.current=undefined;setRepeats(next);change()}} busy={!!busy} blocked={changed}
              skip={()=>void run('skip',()=>api.skipTask(record!.id)).then(ok=>{if(ok) close()})} stop={()=>void run('stop',()=>api.update(record!.id,{repeat:null},{repeat:record!.repeat})).then(ok=>{if(ok) close()})} open={go}/>}
            {facts?.writes&&!facts.open&&(facts.repeats||facts.guests>0)&&<p className="muted">{t('Solum does not understand all of this event, so what you change here stays in Solum.')}</p>}
            {facts?.change&&<div className="space-y-2"><p className="muted">{changeText(facts.change)}</p>{facts.change.undo&&!changed&&<UndoChange change={facts.change} done={()=>{void refresh();close()}}/>}</div>}
            <label>{t('Priority')}<select className="field" name="priority" defaultValue={record?.priority??'medium'}>{Object.entries(priorities).map(([p,text])=><option key={p} value={p}>{t(text)}</option>)}</select></label>
            {!!projects.length&&type!=='project'&&<label>{t('Project')}<select key={part} className="field" name="project" defaultValue={part}>
              <option value="">{t('None')}</option>{projects.filter(one=>one.status!=='archived'||one.id===part).map(({id,title})=><option key={id} value={id}>{title}</option>)}</select></label>}
            <label>{t('Tags')}<input className="field" name="tags" placeholder={t('Separate with commas')} defaultValue={record?.tags.join(', ')}/></label>
            <label>{t('Type')}<select className="field" name="type" value={type} onChange={e=>pickType(e.target.value as RecordType)}>{types.map(item=><option key={item} value={item}>{t(recordTypes[item])}</option>)}</select></label>
            <RecordProperties values={Object.fromEntries(Object.entries(properties).filter(([key])=>!hidden.includes(key)))} change={values=>{setProperties({...values,...Object.fromEntries(Object.entries(properties).filter(([key])=>hidden.includes(key)))});change()}} records={records} fixed={record?.type==='capture'} reserved={hidden}/>
          </div>
          {record&&<div className="flex flex-wrap items-center gap-2"><RecordOriginLine record={record} records={records} open={go}/>{isExample(record)&&<ExampleBadge/>}</div>}
        </div>
      </div>
      {(changed||!record||asked||conflict||error)&&<div className="record-foot">
        {error&&<p role="alert">{error}</p>}
        {conflict&&<div className="space-y-2"><p role="alert">{t('This record was changed elsewhere while it was open here. Nothing was saved. This is what is stored now:')}</p>
          <dl className="muted break-words whitespace-pre-wrap" tabIndex={0} aria-label={t('What is stored now')}>{conflict.names.map(name=><div key={name}><dt className="inline font-medium">{t(fields[name])}: </dt><dd className="inline">{fieldText(name,conflict.stored[name])}</dd></div>)}</dl>
          <button type="button" className="btn" disabled={!!busy} onClick={()=>{clear();restart(conflict.stored)}}>{t('Go on with what is stored')}</button></div>}
        {heard?<CalendarResult change={heard} close={close}/>
          :deleting&&record?asks?<CalendarAsk recordId={record.id} facts={facts!} op="delete" cancel={()=>setDeleting(false)} done={told} onlyHere={()=>void run('delete',()=>api.remove(record.id)).then(ok=>{if(ok) close()})}/>
            :<div role="alertdialog" aria-label={t('Delete record')} className="record-ask"><p>{t('Move “{title}” and its attachments to the trash? You can restore it there.',{title:record.title})}</p>
              <div className="actions"><button type="button" className="btn" autoFocus disabled={!!busy} onClick={()=>setDeleting(false)}>{t('Cancel')}</button>
                <button type="button" className="btn text-destructive" disabled={!!busy} onClick={async()=>{if(await run('delete',()=>api.remove(record.id))) close()}}>{t('Move to trash')}</button></div></div>
          :calendar?<CalendarAsk recordId={record!.id} facts={facts!} {...calendar} cancel={()=>setCalendar(undefined)} done={told}/>
          :asking?<div role="alertdialog" aria-label={t('This task repeats.')} className="record-ask"><p>{t('This task repeats. What should your change count for?')}</p>
            <div className="actions"><button type="button" className="btn" onClick={()=>{setAsking(undefined);if(before.current instanceof HTMLElement) before.current.focus()}}>{t('Keep writing')}</button>
              <button type="button" className="btn" autoFocus onClick={()=>asking.go('one')}>{t('Only this one')}</button>
              <button type="button" className="btn" onClick={()=>asking.go('series')}>{t('This one and all that follow')}</button></div></div>
          :leaving?<div role="alertdialog" aria-label={t('What you changed here is not saved.')} className="record-ask"><p>{t('What you changed here is not saved.')}</p>
            <div className="actions"><button type="button" className="btn text-destructive" disabled={!!busy} onClick={leaving.go}>{t('Discard')}</button>
              <button type="button" className="btn" autoFocus onClick={stay}>{t('Keep writing')}</button>
              {leaving.saves&&<button className="btn primary" disabled={!!busy}>{t(record?'Save changes':'Create record')}</button>}</div></div>
          :(changed||!record)&&<div className="actions"><button type="button" className="btn" onClick={()=>leave()} disabled={!!busy}>{t('Cancel')}</button>
            <button className="btn primary" disabled={!!busy}>{t(conflict?'Save mine anyway':record?'Save changes':'Create record')}</button></div>}
      </div>}
    </form>
  </Modal>
}
