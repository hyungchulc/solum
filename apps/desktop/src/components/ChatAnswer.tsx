import {useRef,useState,type ReactNode} from 'react'
import {ChevronRight,RotateCcw} from 'lucide-react'
import type {Bootstrap,ConversationTurn} from '../api'
import type {LookPlace,ToolStep} from '../../../../packages/core/src/models/chatTools'
import {MessageLanguage,translate,useI18n,type SupportedLocale,type MessageKey} from '../i18n'
import {saidFirst,whyText} from '../i18n/said'
import {NO_AI_TEXTS} from '../../../../packages/core/src/models/noAi'
import {languageOfMessage} from '../../../../packages/core/src/languages'
import {TASK_AUTHORIZED,TASK_PROPOSED} from '../../../../packages/core/src/models/taskMessages'
import {LOCAL_TEXTS,type SolumText} from '../../../../packages/core/src/texts'
import {HOME_CHANGE_TEXTS} from '../../../../packages/core/src/models/homeChanges'
import {HOME_WIDGET_TEXTS} from '../../../../packages/core/src/models/homeWidgets'
import {MODE_NAMES,modelName as nameOfModel} from '../modelChoice'
import {accountIn} from '../../../../packages/core/src/models/accountIds'
import {insteadText} from '../limits'
import {homeReason} from '../homeError'
import {closeMarkdown} from '../markdown/partial'
import {CopyButton,Markdown} from './Markdown'
import {CONNECTED_PLACES,ConnectedSources} from './ConnectedSources'
import {ContextSources,type SourceDoor} from './ContextSources'
import {AnswerSources} from './TurnHelp'
import {NoteReceipts} from './NoteReceipt'
import {ChangeReceipts} from './ChangeReceipt'
import {ProjectReceipts} from './ProjectReceipt'
import {TaskReceiptList} from './TaskReceipt'
import {TaskAnswerReceipts} from './TaskAnswerReceipt'
import {JobProposals} from './OwnJobs'
import {WidgetProposals} from './WidgetProposal'
import {ToolsUsed} from './ChatTools'
import {RulesUsed} from './RulesUsed'
import {AssistantAvatar,type Identity} from './AssistantIdentity'
import {Disclosure,StatusPill} from './ui'
import {parseDrawnAnswer} from '../../../../packages/core/src/capture/answerDrawing'
import {AnswerDrawing,answerDrawingParts} from './AnswerDrawing'
import {useContextMenu,type ContextMenuItem} from '../contextMenu'

/** Older chats hold this text. */
const OLD_NO_AI='No language model was used. Solum Local cannot choose search tools or reason over workspace sources. Select an available model to ask the assistant.'
/** Whether this says that no AI has answered, and not something that Solum Local found. */
export const isNoAi=({reply,modelUsed}:{reply:string;modelUsed?:string})=>modelUsed==='solum-local'&&(reply===OLD_NO_AI||(Object.values(NO_AI_TEXTS) as string[]).includes(reply))

/** What Home says itself. "Added" and "Changed" stand only next to a receipt, whatever a model has written. */
const homeText=({reply,tools}:Pick<ConversationTurn,'reply'|'tools'>)=>{
  if(tools?.some(step=>step.widgetProposal)) return HOME_WIDGET_TEXTS.proposed
  if(tools?.some(step=>step.tool==='plan_widget')||reply===HOME_WIDGET_TEXTS.unclear) return Object.values(HOME_WIDGET_TEXTS).slice(1).find(text=>text===reply)
  const change=tools?.find(step=>step.change)?.change
  return change?HOME_CHANGE_TEXTS[change.made==='create'?'created':'edited']:tools?.some(step=>step.tool==='change_record')||reply===HOME_CHANGE_TEXTS.notHere?Object.values(HOME_CHANGE_TEXTS).slice(2).find(text=>text===reply):undefined
}
type AnswerWords=Pick<ConversationTurn,'reply'|'modelUsed'|'tools'>&{message?:string}
function taskText({message,reply,tools}:AnswerWords,locale:SupportedLocale) {
  if(!message)return
  const receipt=tools?.find(step=>step.server==='Solum'&&step.tool==='plan_task'&&step.outcome==='answered'&&step.text===reply&&step.taskProposal)?.taskProposal
  if(!receipt?.runId||!receipt.recordId||receipt.state!=='admitted')return
  const words=receipt.start==='running'&&receipt.authorization?.source==='home_full_access'?TASK_AUTHORIZED
    :receipt.start==='not_started'&&!receipt.authorization?TASK_PROPOSED:undefined
  if(words&&Object.values(words).includes(reply))return words[languageOfMessage(message,locale)]
}
/** What Solum says itself in an answer is in the language of the message, as what a model says would be. */
const saidIn=({message}:{message?:string},locale:SupportedLocale)=>message?languageOfMessage(message,locale):locale
const OWN=['This is the job as Solum would save it. Nothing is saved before your yes.','No job was proposed. Say in one message what should happen and when.','Nothing was saved. A note needs an explicit direct request with the exact words to keep.','Nothing was saved. This turn cannot create an ordinary searchable note.'] as const satisfies readonly MessageKey[]
/** What of an answer is shown, and read aloud. */
export const answerText=(answer:AnswerWords,t:(key:MessageKey)=>string,locale:SupportedLocale):string=>{
  const task=taskText(answer,locale)
  if(task)return task
  const said=saidIn(answer,locale),own=homeText(answer)??(answer.tools?.some(step=>step.savedNote)?'Saved as a note.':OWN.find(text=>text===answer.reply))
  if(own)return said===locale?t(own):translate(said,own)
  return answer.modelUsed==='solum-local'?saidFirst(answer.reply===OLD_NO_AI?NO_AI_TEXTS.none:answer.reply,LOCAL_TEXTS,said):answer.reply
}
function AnswerHeader({identity,model,children}:{identity?:Identity;model?:string;children?:ReactNode}) {
  return <div className="chat-answer-header"><AssistantAvatar icon={identity?.assistantIcon} size={12}/>{identity?.assistantName&&<><strong dir="auto">{identity.assistantName}</strong>{model&&<span aria-hidden="true">·</span>}</>}{model&&<span dir="auto">{model}</span>}{children}</div>
}

/** What there is of an answer that is not complete. A screen reader gets the answer once, when it is there, and not each piece. */
export function PartialAnswer({text,identity,model,writing}:{text:string;identity?:Identity;model?:string;writing:boolean}) {
  // While a drawn answer streams, the solum-drawing block stays out of the text and the drawing appears under the sentences once it is whole.
  const drawn=parseDrawnAnswer(text),shown=drawn.hasDrawingBlock?drawn.sentences:text
  return <article className="message-assistant chat-answer" aria-live="off" aria-busy={writing}>
    <AnswerHeader identity={identity} model={model}/>
    {shown&&<Markdown text={closeMarkdown(shown)}/>}
    {drawn.drawing&&<AnswerDrawing drawing={drawn.drawing}/>}
  </article>
}
const PLACES={records:'Notes, tasks and events',captures:'Captures of the screen',meetings:'Meetings',memory:'Memory',...CONNECTED_PLACES} as const satisfies Record<LookPlace,MessageKey>
type Look=NonNullable<ToolStep['looked']>[number]
/** Why the memory was left out, which is not that it failed, or that it was lost on the way. */
const WHY={not_allowed:'Home did not search your memory, because it is a plugin that you have not allowed there. You can allow it in Settings → Memory.',stays_here:'Your memory was not searched, because it is a plugin and this question stays on this computer.',read_on:'The memory stopped responding while a page was read, so something may be missing here.',online:'Your connected online services were not searched, because this question stays on this computer.',signed_out:'Google does not let Solum in any more, so nothing was searched there. Connect it again under Connections.'} as const satisfies Record<NonNullable<Look['why']>,MessageKey>
/** A place, and for a plugin which one. */
type Where=Pick<Look,'place'|'name'>
/** Where Solum looked for this answer. A place that failed once and was searched after that has been searched. */
function looksOf(steps:readonly ToolStep[]=[]):{nothing:Where[];failed:Where[];why:NonNullable<Look['why']>[];keptBack:number} {
  const all=steps.flatMap(step=>step.looked??[]),looks=all.filter(look=>!look.why),places=(Object.keys(PLACES) as LookPlace[]).flatMap((place):Where[]=>[...new Set(looks.filter(look=>look.place===place).map(look=>look.name))].map(name=>({place,name})))
  const found=({place,name}:Where)=>looks.filter(look=>look.place===place&&look.name===name&&look.found!==null)
  return {nothing:places.filter(place=>found(place).length&&found(place).every(look=>!look.found)),failed:places.filter(place=>!found(place).length),why:[...new Set(all.flatMap(look=>look.why&&look.why in WHY?[look.why]:[]))],keptBack:Math.max(0,...steps.map(step=>step.keptBack??0))}
}

type Answer = AnswerWords&Pick<ConversationTurn,'web'|'routing'|'rules'|'recordContext'|'memoryContext'|'context'|'unfinished'>&{/** Why it is not complete. */problem?:SolumText}
export function ChatAnswer({answer,identity,onAskAgain,modelName,models=[],records,visible,onOpenRecord,openSource,onReviewHome,onOpenModelSettings,onConnect,rating,stays,menu}:{answer:Answer;identity?:Identity;modelName:(id:string)=>string;models?:Bootstrap['models'];records?:Bootstrap['records'];visible?:boolean;onOpenRecord?:(id:string)=>void|Promise<unknown>;openSource?:SourceDoor;onReviewHome?:()=>void|Promise<void>;onOpenModelSettings?:()=>void
  /** Opens the step of Setup where an AI is chosen. */
  onConnect?:()=>void
  /** Puts the question back into the box, and sends nothing. */
  onAskAgain?:()=>void
  /** Only for an answer that is saved. */
  rating?:ReactNode
  /** The turn goes to no AI elsewhere. */
  stays?:boolean
  /** The right-click menu of the message, with the text it shows. */
  menu?:(text:string)=>readonly ContextMenuItem[]}) {
  const {t,locale}=useI18n(),details=useRef<HTMLDetailsElement>(null),[shown,setShown]=useState(false)
  const text=answerText(answer,t,locale),said=saidIn(answer,locale)
  // A drawn answer (issue 954): the sentences first, the drawing after them. The raw solum-drawing block never shows as text.
  const drawn=parseDrawnAnswer(text)
  const shownText=drawn.hasDrawingBlock?drawn.sentences:text
  const copyText=drawn.hasDrawingBlock?[drawn.sentences,...(drawn.drawing?[answerDrawingParts(drawn.drawing,t).join('\n')]:[])].filter(Boolean).join('\n\n'):text
  const contextMenu=useContextMenu(()=>menu?menu(text):[])
  // An account can stand behind a model, and such a pair has no row of its own.
  const nameOf=(id:string)=>accountIn(id)?nameOfModel(models,id,t):modelName(id)
  const localCard=answer.modelUsed==='solum-local'&&answer.tools?.some(step=>step.server==='Solum'&&step.tool==='plan_widget')
  const instead=insteadText(locale,answer.routing,answer.modelUsed,nameOf)
  const connected=answer.tools?.flatMap(step=>step.sources??[])??[]
  const count=connected.length+(answer.recordContext?.sources.length??0)+(answer.memoryContext?.sources.length??0)+(answer.web?.pages.length??0)
  const looked=looksOf(answer.tools),whereText=({place,name}:Where)=>name?t('Plugin: {name}',{name}):t(PLACES[place])
  const citationActions=new Map<string,()=>void>()
  const add=(label:string)=>citationActions.set(label,()=>{
    const panel=details.current
    if(!panel)return
    panel.open=true;setShown(true)
    const target=[...panel.querySelectorAll<HTMLElement>('[data-chat-citation]')].find(row=>row.dataset.chatCitation===label)
    if(target){const disclosure=target.closest('details');if(disclosure)disclosure.open=true;target.focus()}
  })
  answer.recordContext?.sources.forEach((_,index)=>add('[R'+(index+1)+']'))
  answer.memoryContext?.sources.forEach((_,index)=>add('[M'+(index+1)+']'))
  connected.forEach(({label})=>add(label))
  answer.web?.pages.filter(page=>page.cited).forEach(page=>add('['+page.number+']'))
  const stopped=answer.tools?.filter(step=>step.server==='Solum'&&step.tool==='stop_work'&&step.outcome==='answered')??[]
  const tools=answer.tools?.filter(step=>!stopped.includes(step)&&!step.taskProposal&&!step.savedNote&&!step.change&&!step.taskAnswer&&!step.jobProposal&&!step.widgetProposal&&!step.project)
  const detailsExist=!!(answer.routing||answer.web||tools?.length||answer.rules?.length||count||answer.context.length)
  const toolWarnings=answer.tools?.filter(step=>step.outcome==='failed'||step.takenBack||step.withheld)??[]
  return <article ref={contextMenu.ref} onContextMenu={contextMenu.onContextMenu} className="message-assistant chat-answer">
    <AnswerHeader identity={identity} model={localCard?t('Dashboard'):nameOf(answer.modelUsed)}>{answer.routing?.why?.some(({key})=>key==='It could use its own tools without any question: Bypass permissions.')&&<StatusPill tone="warning">{t('Bypass permissions')}</StatusPill>}</AnswerHeader>
    {shownText&&<Markdown text={answer.unfinished?closeMarkdown(shownText):shownText} citations={citationActions}/>}
    {drawn.drawing&&<AnswerDrawing drawing={drawn.drawing}/>}
    {answer.unfinished&&<p className="muted">{answer.unfinished==='stopped'?t('Stopped'):[t('This answer is not complete.'),homeReason(answer.problem,locale)].filter(Boolean).join(' ')}</p>}
    <MessageLanguage value={said}>
      <NoteReceipts steps={answer.tools} visible={visible} onOpenRecord={onOpenRecord}/>
      <ChangeReceipts steps={answer.tools} visible={visible} onOpenRecord={onOpenRecord}/>
      <ProjectReceipts steps={answer.tools} records={records} visible={visible} onOpenRecord={onOpenRecord}/>
    </MessageLanguage>
    {stays&&answer.tools?.some(step=>step.savedNote)&&<p className="muted">{t('This chat stays on this computer. The note is like every other note: an AI that may search your notes can find it.')}</p>}
    {stopped.map((step,index)=><p key={index} className="muted">{translate(said,'Stopped: {request}',{request:String(step.input.title)})}</p>)}
    {onConnect&&isNoAi(answer)&&<div className="actions"><button type="button" className="btn primary" onClick={onConnect}>{t('Connect an AI')}</button></div>}
    {/* Live approval and durable Task controls remain outside the disclosure. */}
    {!!answer.tools?.length&&<TaskReceiptList steps={answer.tools} visible={visible} onOpenRecord={onOpenRecord} onReviewHome={onReviewHome} onOpenModelSettings={onOpenModelSettings}/>}
    <TaskAnswerReceipts steps={answer.tools} onOpenRecord={onOpenRecord}/>
    <JobProposals steps={answer.tools} models={models} visible={visible} onReviewHome={onReviewHome}/>
    <WidgetProposals steps={answer.tools} models={models} visible={visible} onReviewHome={onReviewHome} onOpenRecord={onOpenRecord}/>
    {instead&&<p className="chat-answer-warning" role="status">{instead}</p>}
    {!!answer.web?.searched.length&&!answer.web.pages.length&&<p className="chat-answer-warning">{t('The search named no page, so check this answer yourself.')}</p>}
    {!!looked.failed.length&&<p className="chat-answer-warning" role="status">{t('Could not look here, so something may be there all the same: {places}',{places:looked.failed.map(whereText).join(' · ')})}</p>}
    {looked.why.map(why=><p key={why} className="chat-answer-warning" role="status">{t(WHY[why])}</p>)}
    {!count&&!!looked.nothing.length&&<p className="chat-answer-warning">{t('Looked here and found nothing that fits: {places}',{places:looked.nothing.map(whereText).join(' · ')})}</p>}
    {toolWarnings.map((step,index)=><p key={index} className="chat-answer-warning">{step.server}: {step.tool} · {step.outcome==='failed'&&t('Failed. It may have changed something all the same.')}{step.takenBack&&' '+t('You took the permission back while it ran, so Solum stopped it.')}{step.withheld&&' '+t('This has words that you have excluded, so no model got it.')}</p>)}
    <div className="chat-answer-actions">
      <span className="chat-answer-buttons"><CopyButton text={copyText} label={t('Copy answer')}/>
        {onAskAgain&&<button type="button" className="icon" aria-label={t('Ask again')} title={t('Put this question back into the box. Nothing is sent before you send it.')} onClick={onAskAgain}><RotateCcw/></button>}</span>
      {rating}
      {detailsExist&&<details ref={details} className="chat-answer-details" onToggle={event=>setShown(event.currentTarget.open)}>
        <summary><ChevronRight/>{t('Answer details')}{count>0&&<> · {t('Sources ({count})',{count})}</>}</summary>
        <div className="chat-answer-detail-body">
          {/^codex\/.+\/fast$/.test(answer.modelUsed)&&<p className="muted">{t('Fast mode was asked for. Solum is not told whether the provider used it.')}</p>}
          {answer.routing&&<p className="routing-rationale">{[answer.routing.mode&&t(MODE_NAMES[answer.routing.mode]),whyText(answer.routing,locale)].filter(Boolean).join(' · ')}</p>}
          {answer.web&&<AnswerSources sources={answer.web.pages.map(page=>({...page,kind:'page'}))} searched={answer.web.searched}/>}
          <ConnectedSources sources={connected}/>
          <ContextSources turn={answer} shown={shown} door={openSource}/>
          {looked.keptBack>0&&<p className="muted">{t('Kept back because of the apps and words that you exclude: {count}. No model got them.',{count:looked.keptBack})}</p>}
          {!!tools?.length&&<ToolsUsed steps={tools} prominentWarnings/>}
          {!!answer.rules?.length&&<RulesUsed ids={answer.rules} models={models}/>}
          {!!answer.context.length&&<Disclosure title={t('Context ({count})',{count:answer.context.length})}>{answer.context.map((c,index)=><p key={index} className="plain-text">{c}</p>)}</Disclosure>}
        </div>
      </details>}
    </div>
  </article>
}
