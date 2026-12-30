import {useRef,type ReactNode} from 'react'
import {ChevronRight,RotateCcw} from 'lucide-react'
import type {Bootstrap,ConversationTurn} from '../api'
import {useI18n} from '../i18n'
import {saidFirst,whyText} from '../i18n/said'
import {NO_AI_TEXTS} from '../../../../packages/core/src/models/noAi'
import {LOCAL_TEXTS} from '../../../../packages/core/src/texts'
import {HOME_CHANGE_TEXTS} from '../../../../packages/core/src/models/homeChanges'
import {MODE_NAMES} from '../modelChoice'
import {insteadText} from '../limits'
import {CopyButton,Markdown} from './Markdown'
import {RecordContextSources} from './RecordContextSources'
import {AnswerSources} from './TurnHelp'
import {NoteReceipts} from './NoteReceipt'
import {ChangeReceipts} from './ChangeReceipt'
import {ProjectReceipts} from './ProjectReceipt'
import {TaskReceiptList} from './TaskReceipt'
import {JobProposals} from './OwnJobs'
import {ToolsUsed} from './ChatTools'
import {RulesUsed} from './RulesUsed'
import {AssistantAvatar,type Identity} from './AssistantIdentity'
import {Disclosure,StatusPill} from './ui'

/** Older chats hold this text. */
const OLD_NO_AI='No language model was used. Solum Local cannot choose search tools or reason over workspace sources. Select an available model to ask the assistant.'
/** Whether this says that no AI has answered, and not something that Solum Local found. */
export const isNoAi=({reply,modelUsed}:{reply:string;modelUsed?:string})=>modelUsed==='solum-local'&&(reply===OLD_NO_AI||(Object.values(NO_AI_TEXTS) as string[]).includes(reply))

/** What Home says itself. "Added" and "Changed" stand only next to a receipt, whatever a model has written. */
const homeText=({reply,tools}:Pick<ConversationTurn,'reply'|'tools'>)=>{
  const change=tools?.find(step=>step.change)?.change
  return change?HOME_CHANGE_TEXTS[change.made==='create'?'created':'edited']:tools?.some(step=>step.tool==='change_record')||reply===HOME_CHANGE_TEXTS.notHere?Object.values(HOME_CHANGE_TEXTS).slice(2).find(text=>text===reply):undefined
}

type Answer = Pick<ConversationTurn,'reply'|'modelUsed'|'web'|'tools'|'routing'|'rules'|'recordContext'|'memoryContext'|'context'>
export function ChatAnswer({answer,identity,onAskAgain,modelName,models=[],records,memoryStatuses,visible,onOpenRecord,onReviewHome,onOpenModelSettings,onConnect,rating}:{answer:Answer;identity?:Identity;modelName:(id:string)=>string;models?:Bootstrap['models'];records?:Bootstrap['records'];memoryStatuses?:Bootstrap['memoryStatuses'];visible?:boolean;onOpenRecord?:(id:string)=>void|Promise<unknown>;onReviewHome?:()=>void|Promise<void>;onOpenModelSettings?:()=>void
  /** Opens the step of Setup where an AI is chosen. */
  onConnect?:()=>void
  /** Puts the question back into the box, and sends nothing. */
  onAskAgain?:()=>void
  /** Only for an answer that is saved. */
  rating?:ReactNode}) {
  const {t,locale}=useI18n(),details=useRef<HTMLDetailsElement>(null)
  const own=homeText(answer),text=answer.tools?.some(step=>step.savedNote)?t('Saved as a note.'):answer.reply==='This is the job as Solum would save it. Nothing is saved before your yes.'?t('This is the job as Solum would save it. Nothing is saved before your yes.')
    :answer.reply==='No job was proposed. Say in one message what should happen and when.'?t('No job was proposed. Say in one message what should happen and when.'):answer.reply==='Nothing was saved. A note needs an explicit direct request with the exact words to keep.'?t('Nothing was saved. A note needs an explicit direct request with the exact words to keep.'):answer.reply==='Nothing was saved. This turn cannot create an ordinary searchable note.'?t('Nothing was saved. This turn cannot create an ordinary searchable note.'):answer.modelUsed==='solum-local'?saidFirst(answer.reply===OLD_NO_AI?NO_AI_TEXTS.none:answer.reply,LOCAL_TEXTS,locale):answer.reply
  const instead=insteadText(locale,answer.routing,answer.modelUsed,modelName)
  const count=(answer.recordContext?.sources.length??0)+(answer.memoryContext?.sources.length??0)+(answer.web?.pages.length??0)
  const citationActions=new Map<string,()=>void>()
  const add=(label:string)=>citationActions.set(label,()=>{
    const panel=details.current
    if(!panel)return
    panel.open=true
    const target=[...panel.querySelectorAll<HTMLElement>('[data-chat-citation]')].find(row=>row.dataset.chatCitation===label)
    if(target){const disclosure=target.closest('details');if(disclosure)disclosure.open=true;target.focus()}
  })
  answer.recordContext?.sources.forEach((_,index)=>add('[R'+(index+1)+']'))
  answer.memoryContext?.sources.forEach((_,index)=>add('[M'+(index+1)+']'))
  answer.web?.pages.filter(page=>page.cited).forEach(page=>add('['+page.number+']'))
  const tools=answer.tools?.filter(step=>!step.savedNote&&!step.change&&!step.jobProposal&&!step.project)
  const detailsExist=!!(answer.routing||answer.web||tools?.length||answer.rules?.length||count||answer.context.length)
  const toolWarnings=answer.tools?.filter(step=>step.outcome==='failed'||step.takenBack||step.withheld)??[]
  return <article className="message-assistant chat-answer">
    <div className="chat-answer-header"><AssistantAvatar icon={identity?.assistantIcon} size={12}/>{identity?.assistantName&&<><strong dir="auto">{identity.assistantName}</strong><span aria-hidden="true">·</span></>}<span dir="auto">{modelName(answer.modelUsed)}</span>{answer.routing?.why?.some(({key})=>key==='It could use its own tools without any question: Bypass permissions.')&&<StatusPill tone="warning">{t('Bypass permissions')}</StatusPill>}</div>
    <Markdown text={text} citations={citationActions}/>
    <NoteReceipts steps={answer.tools} visible={visible} onOpenRecord={onOpenRecord}/>
    <ChangeReceipts steps={answer.tools} visible={visible} onOpenRecord={onOpenRecord}/>
    {onConnect&&isNoAi(answer)&&<div className="actions"><button type="button" className="btn primary" onClick={onConnect}>{t('Connect an AI')}</button></div>}
    {/* Live approval and durable Task controls remain outside the disclosure. */}
    {!!answer.tools?.length&&<TaskReceiptList steps={answer.tools} visible={visible} onOpenRecord={onOpenRecord} onReviewHome={onReviewHome} onOpenModelSettings={onOpenModelSettings}/>}
    <JobProposals steps={answer.tools} models={models} visible={visible} onReviewHome={onReviewHome}/>
    <ProjectReceipts steps={answer.tools} records={records} visible={visible} onOpenRecord={onOpenRecord}/>
    {instead&&<p className="chat-answer-warning" role="status">{instead}</p>}
    {!!answer.web?.searched.length&&!answer.web.pages.length&&<p className="chat-answer-warning">{t('The search named no page, so check this answer yourself.')}</p>}
    {toolWarnings.map((step,index)=><p key={index} className="chat-answer-warning">{step.server}: {step.tool} · {step.outcome==='failed'&&t('Failed. It may have changed something all the same.')}{step.takenBack&&' '+t('You took the permission back while it ran, so Solum stopped it.')}{step.withheld&&' '+t('This has words that you have excluded, so no model got it.')}</p>)}
    <div className="chat-answer-actions">
      <span className="chat-answer-buttons"><CopyButton text={text} label={t('Copy answer')}/>
        {onAskAgain&&<button type="button" className="icon" aria-label={t('Ask again')} title={t('Put this question back into the box. Nothing is sent before you send it.')} onClick={onAskAgain}><RotateCcw/></button>}</span>
      {rating}
      {detailsExist&&<details ref={details} className="chat-answer-details">
        <summary><ChevronRight/>{t('Answer details')}{count>0&&<> · {t('Sources ({count})',{count})}</>}</summary>
        <div className="chat-answer-detail-body">
          {/^codex\/.+\/fast$/.test(answer.modelUsed)&&<p className="muted">{t('Fast mode was asked for. Solum is not told whether the provider used it.')}</p>}
          {answer.routing&&<p className="routing-rationale"><span>{t(answer.routing.mode?MODE_NAMES[answer.routing.mode]:'Routing rationale')}</span> {whyText(answer.routing,locale)}</p>}
          {answer.web&&<AnswerSources sources={answer.web.pages.map(page=>({...page,kind:'page'}))} searched={answer.web.searched}/>}
          {answer.recordContext&&<RecordContextSources context={answer.recordContext} records={records} onOpenRecord={onOpenRecord}/>}
          {!!answer.memoryContext?.sources.length&&<section className="mt-3 border-t pt-2 space-y-1"><h4>{t('Memory sources supplied ({count})',{count:answer.memoryContext.sources.length})}</h4>
            <p className="muted">{t(answer.modelUsed==='solum-local'?'These are the memory passages quoted in this answer.':'These memory passages were supplied with the request. They do not prove which claims the model used.')}</p>
            <ul className="divide-y">{answer.memoryContext.sources.map((source,index)=>{
              const current=memoryStatuses?.find(item=>item.kind===source.system)
              const stale=!current||current.instance!==source.instance||current.currentRevision!==answer.memoryContext!.revision||!!current.unavailableDir||!!current.readOnly
              return <li key={index} data-chat-citation={'[M'+(index+1)+']'} tabIndex={-1} className="py-2 break-words"><strong>[M{index+1}] {source.title}</strong>
                <p className="muted">{source.system} · {source.path} · {t('Line {line}',{line:source.line})}</p>
                {stale&&<p role="status" className="muted">{t('Historical source (live revision not confirmed)')}</p>}
              </li>
            })}</ul>
          </section>}
          {!!tools?.length&&<ToolsUsed steps={tools} prominentWarnings/>}
          {!!answer.rules?.length&&<RulesUsed ids={answer.rules} models={models}/>}
          {!!answer.context.length&&<Disclosure title={t('Context ({count})',{count:answer.context.length})}>{answer.context.map((c,index)=><p key={index} className="mt-2 break-words">{c}</p>)}</Disclosure>}
        </div>
      </details>}
    </div>
  </article>
}
