import {useEffect,useId,useRef,useState} from 'react'
import {ChevronRight,LoaderCircle,X} from 'lucide-react'
import type {HomeActive,HomeLive,HomeNext} from '../api'
import {homeReason} from '../homeError'
import {formatElapsed,useI18n,type MessageKey} from '../i18n'
import {isImeEvent} from '../commandPalette'
import {pressed} from '../shortcuts'
import type {DecisionOf,NextMessagesOf,Why} from '../useHomeTurn'
import type {Identity} from './AssistantIdentity'
import {SentFiles} from './AttachedFiles'
import {PartialAnswer} from './ChatAnswer'
import {AllowCall,ToolsUsed,type Decision} from './ChatTools'
import {CopyButton} from './Markdown'
import {TaskReceiptList} from './TaskReceipt'
import {StatusDot} from './ui'
import {ContextMenuArea,type ContextMenuItem} from '../contextMenu'

const short=(text:string)=>{const line=text.trim().replace(/\s+/g,' ');return line.length>40?line.slice(0,39).trimEnd()+'…':line}

/** From which paired device a message came. */
export function AskedOn({device}:{device?:string}) {
  const {t}=useI18n()
  return device===undefined?null:<div className="muted mt-1">{t('Asked on {device}',{device})}</div>
}

type Live={partial?:string;doing?:HomeLive['doing']}
const isOn=({phase}:HomeActive)=>phase==='running'||phase==='cancelling'
/** What goes on now, in words. */
const nowText=({phase,end}:HomeActive,{partial,doing}:Live,t:ReturnType<typeof useI18n>['t'])=>phase==='waiting'?t('Waiting for your approval'):phase==='interrupted'?t(end==='stopped'?'Stopped':'Interrupted'):phase==='cancelling'?t('Stopping…')
  :doing?.kind==='web'?t('Searching the web…')
  :doing?.kind==='tool'?doing.name?t('Using {name}…',{name:doing.name}):t('Using a tool…')
  :doing?.kind==='reading'?doing.count?t('Reading sources ({count})…',{count:doing.count}):doing.name?t('Reading {name}…',{name:doing.name}):t('Reading…')
  :doing?.kind==='hearing'?doing.name?t('Writing down what is said in {name}…',{name:doing.name}):t('Writing down what is said…')
  :t(partial?'Answering…':'Thinking…')

interface TurnProps {
  identity?:Identity;nameOf:(id:string)=>string
  /** Who asks to use a tool, when the turn does not say it. */
  model:string;deciding:boolean;decide:(decision:Decision)=>void
  visible?:boolean
  /** Who can answer instead, when the program that was asked is at its limit. */
  another?:{name:string;ask:()=>void}
  onOpenRecord?:(id:string)=>void|Promise<unknown>;onOpenModelSettings?:()=>void;onReviewHome?:()=>void|Promise<void>
}
/** What there is of an answer up to now, and the question that it has for the user. */
function TurnAnswer({turn,partial,steps=turn.tools,identity,nameOf,model,deciding,decide,visible,onOpenRecord,onOpenModelSettings,onReviewHome}:TurnProps&{turn:HomeActive;partial?:string;steps?:HomeActive['tools']}) {
  const {waiting:call}=turn
  return <>
    {!!turn.tools?.length&&<><TaskReceiptList steps={steps??[]} message={turn.message} visible={visible} modelName={nameOf} onOpenRecord={onOpenRecord} onOpenModelSettings={onOpenModelSettings} onReviewHome={onReviewHome}/><ToolsUsed steps={turn.tools}/></>}
    {partial&&<PartialAnswer text={partial} files={turn.files} identity={identity} model={turn.modelId&&nameOf(turn.modelId)} writing={isOn(turn)}/>}
    {turn.phase==='waiting'&&call&&<AllowCall call={call} model={call.position?.model?nameOf(call.position.model):call.picture?nameOf(call.picture.model):model} busy={deciding} decide={decide}/>}
  </>
}
function WhereToChange({onOpenModelSettings,onReviewHome}:Pick<TurnProps,'onOpenModelSettings'|'onReviewHome'>) {
  const {t}=useI18n()
  return onOpenModelSettings?<button type="button" className="btn" onClick={onOpenModelSettings}>{t('Open model routing settings')}</button>
    :onReviewHome&&<button type="button" className="btn" onClick={()=>void onReviewHome()}>{t('Open Home')}</button>
}

/** The message that is answered now, with all that is known of its answer. The same in Home, Timeline and Quick Ask. */
export function HomeTurn({active,live,several,steps,stopping=false,cancel,stop,messageMenu,answerOnly=false,...answer}:TurnProps&{
  active:HomeActive;live:Live
  /** Others wait or go on beside it, so that the button says which message it stops. */
  several:boolean
  steps?:HomeActive['tools'];stopping?:boolean;cancel:()=>void;stop:string
  /** The right-click menu of the message that is answered. */
  messageMenu?:(text:string)=>readonly ContextMenuItem[]
  /** Without the message, where the user has just written it and there is little room. */
  answerOnly?:boolean
}) {
  const {t,locale}=useI18n(),{phase}=active,{partial}=live,running=isOn(active)
  const problem=phase==='interrupted'&&homeReason(active.problem,locale)
  return <>
    {!answerOnly&&<>
      <ContextMenuArea className="message-user" data-answering="" items={()=>messageMenu?.(active.message)??[]}>{active.message}<SentFiles files={active.files}/>{active.privateMode&&<div className="muted mt-1">{t('Private mode')}</div>}<AskedOn device={active.device}/></ContextMenuArea>
      {active.additions?.map(item=><ContextMenuArea key={item.id} className="message-user" items={()=>messageMenu?.(item.message)??[]}>{item.message}<AskedOn device={item.device}/></ContextMenuArea>)}
    </>}
    <TurnAnswer turn={active} partial={partial} steps={steps} {...answer}/>
    <div className="muted flex flex-wrap gap-2 items-center">{running&&<LoaderCircle className="animate-spin" aria-hidden="true"/>}
      <span role="status">{nowText(active,live,t)}{phase==='interrupted'&&active.end!=='stopped'&&partial&&<> · {t('This answer is not complete.')}</>}{problem&&<> · {problem}</>}</span>
      {problem&&(answer.another?<button type="button" className="btn" onClick={event=>{toField(event.currentTarget);answer.another!.ask()}}>{t('Ask {model} instead',{model:answer.another.name})}</button>:<WhereToChange {...answer}/>)}
      {phase!=='interrupted'&&<button type="button" className="btn" disabled={stopping||phase==='cancelling'} onClick={cancel}>{stop}{several&&<>: <span dir="auto">{short(active.message)}</span></>}</button>}</div>
  </>
}

/** Back to where the user writes, in whichever of the three this is. */
const toField=(from:Element)=>from.closest('.home-view,[data-timeline-conversation]')?.querySelector<HTMLTextAreaElement>('[data-home-composer],.timeline-conversation-compose textarea')?.focus()

/** How long something has been going on, from the first full minute on. */
function useElapsed(since:string,on:boolean) {
  const {locale}=useI18n(),[now,setNow]=useState(Date.now)
  useEffect(()=>{
    if(!on)return
    setNow(Date.now())
    const timer=setInterval(()=>setNow(Date.now()),15_000)
    return()=>clearInterval(timer)
  },[on])
  const seconds=(now-Date.parse(since))/1000
  return on&&seconds>=60?formatElapsed(locale,seconds):''
}

type BesideProps=Omit<TurnProps,'deciding'|'decide'>&{decision:DecisionOf;stop:(turn:HomeActive)=>unknown;stopping?:boolean;next:NextMessagesOf}
/** What goes on beside the newest question, a line for each: what it is, what it does now, and a way to stop it. Its answer comes into the
 * conversation by itself. One without an answer says why, until the user puts it away or asks something else. */
export function BesideTurns({turns,...props}:BesideProps&{turns?:HomeActive[]}) {
  const {t}=useI18n()
  return turns?.length?<ul className="beside-turns" aria-label={t('Also in progress')}>{turns.map(turn=><BesideTurn key={turn.id} turn={turn} {...props}/>)}</ul>:null
}
function BesideTurn({turn,decision,stop,stopping=false,next,...answer}:BesideProps&{turn:HomeActive}) {
  const {t,locale}=useI18n(),body=useId(),{phase,message,additions=[],partial,doing,waiting:call}=turn
  // What it asks the user is in view without a press, each time anew.
  const [chosen,choose]=useState<{call?:string;open:boolean}>(),shown=chosen&&chosen.call===call?.id?chosen.open:!!call
  const failed=phase==='interrupted',problem=failed&&homeReason(turn.problem,locale),elapsed=useElapsed(turn.startedAt,phase==='running')
  const now=[nowText(turn,{partial,doing},t),problem,elapsed].filter(Boolean).join(' · ')
  const leave=(does:()=>unknown)=>(event:{currentTarget:Element})=>{const from=event.currentTarget;toField(from);void does()}
  return <li>
    <div className="beside-line">
      <button type="button" className="beside-what" aria-expanded={shown} aria-controls={shown?body:undefined} title={shown?undefined:message} onClick={()=>choose({call:call?.id,open:!shown})}>
        {isOn(turn)?<LoaderCircle className="animate-spin" aria-hidden="true"/>:<StatusDot tone={failed?'destructive':'warning'}/>}
        <span className="beside-copy"><span className="beside-title" dir="auto">{shown?message:[message,...additions.map(item=>item.message)].join(' ').trim().replace(/\s+/g,' ')}</span>
          <span className="beside-now" role={isOn(turn)?undefined:'status'}>{now}</span></span>
        <ChevronRight aria-hidden="true"/>
      </button>
      {failed?<><button type="button" className="btn" title={t('Put this question back into the box. Nothing is sent before you send it.')} onClick={leave(()=>next.askAgain(turn))}>{t('Ask again')}</button>
        <button type="button" className="icon" aria-label={t('Dismiss')} title={t('Dismiss')} disabled={stopping} onClick={leave(()=>stop(turn))}><X/></button></>
        :<button type="button" className="btn" disabled={stopping||phase==='cancelling'} aria-label={t('Stop: {request}',{request:short(message)})} onClick={leave(()=>stop(turn))}>{t('Stop')}</button>}
    </div>
    {shown&&<div id={body} className="beside-body">
      <SentFiles files={turn.files}/>{turn.privateMode&&<div className="muted">{t('Private mode')}</div>}<AskedOn device={turn.device}/>
      {additions.map(item=><div key={item.id}><p className="whitespace-pre-wrap" dir="auto">{item.message}</p><AskedOn device={item.device}/></div>)}
      <TurnAnswer {...answer} turn={turn} partial={partial} model={turn.modelId?answer.nameOf(turn.modelId):answer.model} deciding={decision.deciding(turn)} decide={chosen=>void decision.decide(turn,chosen)}/>
      {failed&&partial&&<p className="muted">{t('This answer is not complete.')}</p>}
      {problem&&<div className="actions"><WhereToChange {...answer}/></div>}
    </div>}
  </li>
}

/** The messages that were sent while an answer was made or without a connection, in their order. */
export function NextMessages({next,nameOf}:{next:NextMessagesOf;nameOf:(id:string)=>string}) {
  return next.items.map(item=><NextMessage key={item.id} item={item} next={next} nameOf={nameOf}/>)
}
const WAITS_FOR={room:'Goes out as soon as one of the answers is done',here:'Goes out as soon as the model on this computer is free',answer:'Goes out after the answer that it belongs to'} as const satisfies Record<NonNullable<HomeNext['waitsFor']>,MessageKey>
function NextMessage({item,next,nameOf}:{item:HomeNext;next:NextMessagesOf;nameOf:(id:string)=>string}) {
  const {t,locale}=useI18n(),words=useId(),edit=useRef<HTMLButtonElement>(null)
  const editing=next.editing?.id===item.id?next.editing:undefined,busy=!!next.busy,held=item.state==='held'
  const reason=homeReason(item.reason,locale)
  const said=held?reason?t('Not sent: {reason}',{reason}):t('Not sent'):t(item.state==='joining'?'Goes into the answer that is being made':item.state==='offline'?'Waits for a connection':item.waitsFor?WAITS_FOR[item.waitsFor]:'Waiting')
  // The focus goes back to where the change began, once that button works again.
  const began=useRef(false)
  useEffect(()=>{if(editing)began.current=true;else if(began.current&&!busy){began.current=false;edit.current?.focus()}},[editing,busy])
  const save=()=>void next.save(item)
  return <div className="message-queued" role="group" aria-labelledby={words}>
    <div id={words} className="message-user">{item.message}<SentFiles files={item.files}/><AskedOn device={item.device}/></div>
    {editing&&<form className="space-y-2 mt-2" onSubmit={event=>{event.preventDefault();save()}}>
      <textarea className="field" rows={3} maxLength={16000} autoFocus aria-label={t('Edit')} value={editing.text} onChange={event=>next.change(event.target.value)} onKeyDown={event=>{
        if(isImeEvent(event))return
        if(event.key==='Escape'){event.preventDefault();event.stopPropagation();next.stopEditing()}
        else if(pressed(event,'send')){event.preventDefault();if(!event.repeat)save()}
      }}/>
      <div className="actions"><button type="button" className="btn" onClick={next.stopEditing}>{t('Back')}</button><button type="submit" className="btn primary" disabled={busy||!editing.text.trim()}>{t('Save')}</button></div>
    </form>}
    <div className="queued-line flex-wrap"><span>{[said,item.modelId&&nameOf(item.modelId),item.onDevice&&t('Only on this computer'),item.privateMode&&t('Private mode')].filter(Boolean).join(' · ')}</span>
      {item.state!=='joining'&&<>
        {(held||item.state==='offline')&&<button type="button" className="btn" disabled={busy} onClick={()=>void next.sendAgain(item)}>{t(held?'Send again':'Try now')}</button>}
        <button ref={edit} type="button" className="btn" aria-expanded={!!editing} disabled={busy} onClick={()=>editing?next.stopEditing():next.edit(item)}>{t('Edit')}</button>
        <button type="button" className="btn" disabled={busy} onClick={event=>{const from=event.currentTarget.closest('.home-view,[data-timeline-conversation]');void next.takeBack(item).then(done=>{if(done&&from)toField(from)})}}>{t('Take back')}</button>
      </>}
    </div>
  </div>
}

/** What was taken back while the field had other words, and what could not be done with a message that waits. */
export function KeptMessages({next}:{next:NextMessagesOf}) {
  const {t}=useI18n()
  return <>
    {next.kept.map((words,index)=><div key={index} className="refresh-notice" role="status"><span className="whitespace-pre-wrap break-words max-h-24 overflow-auto">{t('Not sent, kept here: {text}',{text:words.message})}</span>
      <button type="button" className="btn" onClick={event=>{next.use(words);toField(event.currentTarget)}}>{t('Put it into the field')}</button><CopyButton text={words.message} label={t('Copy')}/>
      <button type="button" className="icon" aria-label={t('Remove')} title={t('Remove')} onClick={event=>{next.drop(words);toField(event.currentTarget)}}><X/></button></div>)}
    {next.error&&<p role="alert">{next.error}</p>}
  </>
}

/** Why Send does not work, once there is something to send. A try is always answered. */
export function WhyNotSent({why,tried,words}:{why:Why|undefined;tried:number;words:boolean}) {
  const {t}=useI18n()
  if(!why||!tried&&(why.quiet||!words))return null
  return <p key={tried} role={tried?'alert':undefined} className="muted">{t(why.key)}</p>
}
