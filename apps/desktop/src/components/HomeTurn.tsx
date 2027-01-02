import {useEffect,useId,useRef} from 'react'
import {LoaderCircle,X} from 'lucide-react'
import type {HomeActive,HomeLive,HomeNext} from '../api'
import {homeReason} from '../homeError'
import {useI18n} from '../i18n'
import {isImeEvent} from '../commandPalette'
import {pressed} from '../shortcuts'
import type {NextMessagesOf,Why} from '../useHomeTurn'
import type {Identity} from './AssistantIdentity'
import {PartialAnswer} from './ChatAnswer'
import {AllowCall,ToolsUsed,type Decision} from './ChatTools'
import {CopyButton} from './Markdown'
import {TaskReceiptList} from './TaskReceipt'
import {ContextMenuArea,type ContextMenuItem} from '../contextMenu'

const short=(text:string)=>{const line=text.trim().replace(/\s+/g,' ');return line.length>40?line.slice(0,39).trimEnd()+'…':line}

/** From which paired device a message came. */
export function AskedOn({device}:{device?:string}) {
  const {t}=useI18n()
  return device===undefined?null:<div className="muted mt-1">{t('Asked on {device}',{device})}</div>
}

/** The message that is answered now, with all that is known of its answer. The same in Home, Timeline and Quick Ask. */
export function HomeTurn({active,live,several,identity,nameOf,model,steps=active.tools,deciding,decide,stopping=false,cancel,stop,visible,another,onOpenRecord,onOpenModelSettings,onReviewHome,messageMenu}:{
  active:HomeActive;live:{partial?:string;doing?:HomeLive['doing']}
  /** Others wait, so that the button says which message it stops. */
  several:boolean
  identity?:Identity;nameOf:(id:string)=>string
  /** Who asks to use a tool. */
  model:string;steps?:HomeActive['tools'];deciding:boolean;decide:(decision:Decision)=>void;stopping?:boolean;cancel:()=>void;stop:string
  visible?:boolean
  /** Who can answer instead, when the program that was asked is at its limit. */
  another?:{name:string;ask:()=>void}
  onOpenRecord?:(id:string)=>void|Promise<unknown>;onOpenModelSettings?:()=>void;onReviewHome?:()=>void|Promise<void>
  /** The right-click menu of the message that is answered. */
  messageMenu?:(text:string)=>readonly ContextMenuItem[]
}) {
  const {t,locale}=useI18n(),{phase,waiting:call}=active,{partial,doing}=live
  const problem=phase==='interrupted'&&homeReason(active.problem,locale)
  const running=phase==='running'||phase==='cancelling'
  const now=phase==='waiting'?t('Waiting for your approval'):phase==='interrupted'?t('Interrupted'):phase==='cancelling'?t('Stopping…')
    :doing?.kind==='web'?t('Searching the web…')
    :doing?.kind==='tool'?doing.name?t('Using {name}…',{name:doing.name}):t('Using a tool…')
    :doing?.kind==='reading'?doing.count?t('Reading sources ({count})…',{count:doing.count}):doing.name?t('Reading {name}…',{name:doing.name}):t('Reading…')
    :t(partial?'Answering…':'Thinking…')
  return <>
    <ContextMenuArea className="message-user" items={()=>messageMenu?.(active.message)??[]}>{active.message}{active.privateMode&&<div className="muted mt-1">{t('Private mode')}</div>}<AskedOn device={active.device}/></ContextMenuArea>
    {active.additions?.map(item=><ContextMenuArea key={item.id} className="message-user" items={()=>messageMenu?.(item.message)??[]}>{item.message}<AskedOn device={item.device}/></ContextMenuArea>)}
    {!!active.tools?.length&&<><TaskReceiptList steps={steps??[]} message={active.message} visible={visible} modelName={nameOf} onOpenRecord={onOpenRecord} onOpenModelSettings={onOpenModelSettings} onReviewHome={onReviewHome}/><ToolsUsed steps={active.tools}/></>}
    {partial&&<PartialAnswer text={partial} identity={identity} model={active.modelId&&nameOf(active.modelId)} writing={running}/>}
    {phase==='waiting'&&call&&<AllowCall call={call} model={call.position?.model?nameOf(call.position.model):call.picture?nameOf(call.picture.model):model} busy={deciding} decide={decide}/>}
    <div className="muted flex flex-wrap gap-2 items-center">{running&&<LoaderCircle className="animate-spin" aria-hidden="true"/>}
      <span role="status">{now}{phase==='interrupted'&&partial&&<> · {t('This answer is not complete.')}</>}{problem&&<> · {problem}</>}</span>
      {problem&&(another?<button type="button" className="btn" onClick={event=>{toField(event.currentTarget);another.ask()}}>{t('Ask {model} instead',{model:another.name})}</button>
        :onOpenModelSettings?<button type="button" className="btn" onClick={onOpenModelSettings}>{t('Open model routing settings')}</button>
        :onReviewHome&&<button type="button" className="btn" onClick={()=>void onReviewHome()}>{t('Open Home')}</button>)}
      {phase!=='interrupted'&&<button type="button" className="btn" disabled={stopping||phase==='cancelling'} onClick={cancel}>{stop}{several&&<>: <span dir="auto">{short(active.message)}</span></>}</button>}</div>
  </>
}

/** Back to where the user writes, in whichever of the three this is. */
const toField=(from:Element)=>from.closest('.home-view,[data-timeline-conversation]')?.querySelector<HTMLTextAreaElement>('[data-home-composer],.timeline-conversation-compose textarea')?.focus()

/** The messages that were sent while an answer was made or without a connection, in their order. */
export function NextMessages({next,nameOf}:{next:NextMessagesOf;nameOf:(id:string)=>string}) {
  return next.items.map(item=><NextMessage key={item.id} item={item} next={next} nameOf={nameOf}/>)
}
function NextMessage({item,next,nameOf}:{item:HomeNext;next:NextMessagesOf;nameOf:(id:string)=>string}) {
  const {t,locale}=useI18n(),words=useId(),edit=useRef<HTMLButtonElement>(null)
  const editing=next.editing?.id===item.id?next.editing:undefined,busy=!!next.busy,held=item.state==='held'
  const reason=homeReason(item.reason,locale)
  const said=held?reason?t('Not sent: {reason}',{reason}):t('Not sent'):t(item.state==='joining'?'Goes into the answer that is being made':item.state==='offline'?'Waits for a connection':'Waiting')
  // The focus goes back to where the change began, once that button works again.
  const began=useRef(false)
  useEffect(()=>{if(editing)began.current=true;else if(began.current&&!busy){began.current=false;edit.current?.focus()}},[editing,busy])
  const save=()=>void next.save(item)
  return <div className="message-queued" role="group" aria-labelledby={words}>
    <div id={words} className="message-user">{item.message}{item.files.map(file=><div key={file.id} className="muted mt-1">{file.name}</div>)}<AskedOn device={item.device}/></div>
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
