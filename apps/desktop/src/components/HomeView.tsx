import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ArrowUp, CalendarDays, File, Folder, Image, LoaderCircle, Monitor, Paperclip, X } from 'lucide-react'
import { useI18n, type MessageKey } from '../i18n'
import { errorText, said, saidFirst, whyText } from '../i18n/said'
import { inEnglish, LOCAL_TEXTS, PICK_TEXTS } from '../../../../packages/core/src/texts'
import { type AttachmentMeta, type ConversationTurn, type EvaluatedDashboard, type LiveActivity as LiveActivityData } from '../api'
import { useApi } from '../workspace'
import { insteadText } from '../limits'
import { Disclosure, Mark, errorMessage, type ViewProps } from './ui'
import { AssistantAvatar } from './AssistantIdentity'
import { assistantIdentity } from '../../../../packages/core/src/settings/assistantIdentity'
import { useUploads } from './uploads'
import { EffortPicker, ModelPicker } from './ModelPicker'
import { isChoosing } from '../../../../packages/core/src/settings/settings'
import { effortsFor, MODE_NAMES } from '../modelChoice'
import { DashboardPicker } from './Dashboard'
import { emptyLiveActivity, LiveActivity } from './LiveActivity'
import { chatOrigins } from './ChatImport'
import { CopyButton, Markdown } from './Markdown'
import { RulesUsed } from './RulesUsed'
import { AnswerSources } from './TurnHelp'
import { RecordContextSources } from './RecordContextSources'
import { TaskReceiptList } from './TaskReceipt'
import { AllowCall, alwaysOf, ToolsUsed, useMyTools, type Decision } from './ChatTools'
import { pressed } from '../shortcuts'
import { WEB_MODELS } from '../../../../packages/core/src/captions/captions'
import { readChatDraft, writeChatDraft, readChatDraftPrivate } from '../chatDraft'
import { useCanonicalHome } from '../useCanonicalHome'

const prompts = [
  {icon:Monitor,label:'Build a live dashboard',message:'Build a live dashboard for active projects'},
  {icon:CalendarDays,label:'Plan my week',message:'Plan my week around upcoming tasks and events'}
] as const satisfies readonly {icon:unknown;label:MessageKey;message:MessageKey}[]
type Message = {text:string; model?:string; files?:string[]; context?:string[]; memoryContext?:ConversationTurn['memoryContext']; recordContext?:ConversationTurn['recordContext']; routing?:ConversationTurn['routing']; rules?:number[]; web?:ConversationTurn['web']; tools?:ConversationTurn['tools']; onDevice?:boolean}

export function HomeView({data,refresh,picked,defaultModel,selectModel,visible,inspector,openInspector,activity,openTaskRecord}:ViewProps & {
  /** The model for this chat only. Empty follows the default of the workspace. */
  picked:string; defaultModel:string; selectModel:(id:string)=>void; visible:boolean
  activity?:LiveActivityData; openTaskRecord?:(id:string)=>Promise<unknown>|void
}) {
  const api = useApi()
  const { t, locale } = useI18n()
  const identity=assistantIdentity(data.settings.general)
  const draftKey=data.workspaceKey??''
  const legacyValue=readChatDraft(draftKey),legacyPrivate=readChatDraftPrivate(draftKey)
  const canonical=useCanonicalHome(draftKey,true,{value:legacyValue,onDevice:legacyPrivate,consume:()=>{
    // Consume only the exact pre-upgrade unsent draft. Never mirror server
    // drafts to this old key: another window may already have sent them.
    if(readChatDraft(draftKey)===legacyValue&&readChatDraftPrivate(draftKey)===legacyPrivate)writeChatDraft(draftKey,'')
  }})
  const conversation=canonical.snapshot?.conversation
  const queue=canonical.snapshot?.queue??[]
  const active=canonical.snapshot?.active
  const [busy,setBusy]=useState(false)
  const [recentError,setError]=useState('')
  const [resetPreview,setResetPreview]=useState<Awaited<ReturnType<typeof api.previewHomeReset>>>()
  const [resetBusy,setResetBusy]=useState(false)
  const draft=canonical.draft.value
  const onDevice=!!data.settings?.privacy?.homeLocalOnly || canonical.draft.onDevice
  const setDraft=(value:string)=>canonical.editDraft(current=>({value,onDevice:current.onDevice||onDevice}))
  const messages:Message[]=(canonical.snapshot?.turns??[]).flatMap(turn=>[
    ...(turn.imported&&!turn.message&&!turn.files.length?[]:[{text:turn.message,files:turn.files.map(f=>f.name),onDevice:turn.onDevice}]),
    ...(turn.imported&&!turn.reply&&!turn.context.length?[]:[{text:turn.reply,model:turn.modelUsed,context:turn.context,memoryContext:turn.memoryContext,recordContext:turn.recordContext,routing:turn.routing,rules:turn.rules,web:turn.web,tools:turn.tools}]),
  ])
  const sharedPick=canonical.draft.modelId??''
  const requestedModel=sharedPick||defaultModel
  const isLocal=(id:string)=>isChoosing(id)||id==='solum-local'||data.models.some(item=>item.id===id&&item.kind==='local')
  const model=onDevice&&!isLocal(requestedModel)?'auto':requestedModel
  // The inspector mirrors the shared selection, never owns it.
  useEffect(()=>{if(canonical.ready)selectModel(model===requestedModel?sharedPick:model)},[canonical.ready,model,requestedModel,sharedPick,selectModel])
  const web=!onDevice&&data.settings?.privacy?.homeWebSearch!==false&&WEB_MODELS.includes(model)
  // Only already enabled tools and their exact current grant are offered. No new grants or Auto provider switching.
  const mine=useMyTools('chat',visible,true)
  const tools=!onDevice&&model!=='solum-local'&&!isChoosing(model)&&!!mine.names.length&&!!mine.grant
  const asking=active?.waiting
  const [localFiles,setLocalFiles]=useState<AttachmentMeta[]>([])
  const [generated,setGenerated]=useState<EvaluatedDashboard>()
  const [dashboardId,setDashboardId]=useState<string>()
  const uploads=useUploads(file=>{
    setLocalFiles(list=>[...list,file])
    canonical.editDraft(current=>({attachmentIds:[...new Set([...current.attachmentIds,file.id])],onDevice:current.onDevice||onDevice}))
  })
  const files=canonical.draft.attachmentIds.map(id=>[...(canonical.draft.attachments??[]),...localFiles].find(item=>item.id===id)??{id,name:t('Attachment'),kind:'file' as const})
  const fileInput=useRef<HTMLInputElement>(null)
  const chat=useRef<HTMLDivElement>(null)
  const composer=useRef<HTMLTextAreaElement>(null)
  const preparing=busy&&(!active||active.phase==='interrupted')
  const locked=busy||!!(active&&active.phase!=='interrupted')||!!queue.length||!!uploads.pending||!canonical.ready||canonical.conflict
  const submitInFlight=useRef(false),cancelInFlight=useRef(false)
  useEffect(()=>{
    if(canonical.ready&&onDevice&&!canonical.draft.onDevice&&(draft.trim()||files.length||uploads.pending))canonical.editDraft({onDevice:true})
  },[canonical.ready,canonical.draft.onDevice,onDevice,draftKey,draft,files.length,uploads.pending,busy])
  const boards=data.evaluatedDashboards
  const allBoards=generated&&!boards.some(b=>b.dashboard.id===generated.dashboard.id)?[generated,...boards]:boards

  useEffect(()=>{
    if(visible&&chat.current) chat.current.scrollTop=chat.current.scrollHeight
  },[canonical.snapshot?.conversation?.updatedAt,active?.id,active?.phase,queue.length,visible])

  async function send(text:string) {
    const message=text.trim()
    if(!message||locked||submitInFlight.current)return
    const selectionAtClick=model!==requestedModel?model:canonical.draft.modelId
    const effortAtClick=model!==requestedModel?undefined:canonical.draft.effort
    const attachmentIdsAtClick=canonical.draft.attachmentIds
    submitInFlight.current=true;setBusy(true);setError('')
    try {
      // Flush this draft through its exact revision before the sole canonical
      // Ask route claims it. Never construct a conversation or send on a read.
      canonical.editDraft({value:text,onDevice,modelId:selectionAtClick,effort:effortAtClick})
      const accepted=await canonical.flush()
      if(!accepted)return
      if(accepted.value.trim()!==message||accepted.modelId!==selectionAtClick||accepted.effort!==effortAtClick||JSON.stringify(accepted.attachmentIds)!==JSON.stringify(attachmentIdsAtClick)){setError(t('The shared draft changed. Review it before sending.'));return}
      // Do not silently choose a different model or data flow from the one
      // visible when Send was pressed. A newer privacy gate means retry.
      if(accepted.onDevice!==onDevice){setError(t('Home chat privacy settings changed. Nothing more was sent. Check Settings and try again.'));return}
      const result=await api.askHome({message,modelId:accepted.modelId,effort:accepted.effort,attachmentIds:accepted.attachmentIds,onDevice:accepted.onDevice,expectedRevision:accepted.revision,
        ...(web&&!accepted.onDevice?{web:model}:{}),...(tools&&!accepted.onDevice?{tools:model,toolsGrant:mine.grant}:{})})
      if(!result.waiting&&!result.queued&&(result.evaluatedDashboard||result.generatedDashboard)){
        setGenerated(result.evaluatedDashboard??undefined)
        setDashboardId(result.evaluatedDashboard?.dashboard.id??result.generatedDashboard?.id)
        openInspector?.()
      }
      await canonical.refresh();await refresh()
    } catch(failure){
      setError(errorMessage(failure))
      if(tools)mine.look()
      await canonical.refresh()
    } finally {submitInFlight.current=false;setBusy(false)}
  }
  async function decide(decision:Decision) {
    if(!asking||submitInFlight.current)return
    submitInFlight.current=true;setBusy(true);setError('')
    try{await api.decideHomeCall(asking.id,decision!==false,...alwaysOf(asking,decision));if(decision==='always')mine.look()}
    catch(failure){setError(errorMessage(failure))}
    finally{await canonical.refresh();submitInFlight.current=false;setBusy(false)}
  }
  async function previewReset() {
    if(resetBusy||canonical.conflict)return
    setResetBusy(true);setError('')
    try{if(!await canonical.flush())return;setResetPreview(await api.previewHomeReset())}
    catch(failure){setError(errorMessage(failure))}
    finally{setResetBusy(false)}
  }
  async function confirmReset() {
    if(resetBusy||!resetPreview||canonical.conflict)return
    setResetBusy(true);setError('')
    try{await api.confirmHomeReset(resetPreview.token);setResetPreview(undefined);await canonical.refresh()}
    catch(failure){setResetPreview(undefined);setError(errorMessage(failure));await canonical.refresh()}
    finally{setResetBusy(false)}
  }
  async function cancel() {
    if(!active||cancelInFlight.current)return
    cancelInFlight.current=true;setError('')
    try{await api.cancelHome(active.id);await canonical.refresh()}
    catch(failure){setError(errorMessage(failure))}
    finally{cancelInFlight.current=false}
  }
  const legacyHistory=canonical.snapshot?.legacyHistory===true
  const empty=!messages.length&&!queue.length&&!active&&!legacyHistory
  const modelName=(id:string)=>data.models.find(o=>o.id===id)?.name??id
  const nameOf=(id:string)=>isChoosing(id)?t(MODE_NAMES[id]):modelName(id)
  const alone=model==='solum-local'
  const withheld=!onDevice&&messages.some(m=>m.onDevice)
  return <div className="home-view" hidden={!visible}>
      {!empty && <div ref={chat} role="log" className="chat-thread">
        <div className="chat-thread-inner">
          {conversation?.importedFrom&&<p className="muted">{t('Imported from {app}. When you go on here, the end of this chat goes along to the model that you choose. Tools and searches of the web never get it.',{app:chatOrigins[conversation.importedFrom]})}</p>}
          {messages.map((m,i)=>{
            // Solum Local quotes the user's notes under its first line.
            const text=m.model==='solum-local'?saidFirst(m.text,LOCAL_TEXTS,locale):m.text
            const instead=m.model&&insteadText(locale,m.routing,m.model,modelName)
            return m.model?<article key={i} className="message-assistant">
            <div className="flex items-center gap-2 font-medium mb-2"><Mark width={12}/>{modelName(m.model)}
              <span className="ms-auto"><CopyButton text={text} label={t('Copy answer')}/></span></div>
            <Markdown text={text}/>
            {m.web && <AnswerSources sources={m.web.pages.map(page=>({...page,kind:'page'}))} searched={m.web.searched}/>}
            {!!m.tools?.length && <><TaskReceiptList steps={m.tools} visible={visible} onOpenRecord={openTaskRecord}/><ToolsUsed steps={m.tools}/></>}
            {m.routing && <p className="routing-rationale"><span>{t(m.routing.mode?MODE_NAMES[m.routing.mode]:'Routing rationale')}</span> {whyText(m.routing,locale)}</p>}
            {instead && <p className="routing-rationale">{instead}</p>}
            {!!m.rules?.length&&<RulesUsed ids={m.rules} models={data.models}/>}
            {m.recordContext&&<RecordContextSources context={m.recordContext} records={data.records}/>}
            {m.memoryContext&&<section className="mt-3 border-t pt-2 space-y-1"><h4>{t('Memory sources supplied ({count})',{count:m.memoryContext.sources.length})}</h4>
              <p className="muted">{t(m.model==='solum-local'?'These are the memory passages quoted in this answer.':'These memory passages were supplied with the request. They do not prove which claims the model used.')}</p>
              <ul className="divide-y">{m.memoryContext.sources.map((source,index)=>{
                const current=data.memoryStatuses.find(item=>item.kind===source.system)
                const stale=!current||current.instance!==source.instance||current.currentRevision!==m.memoryContext!.revision||!!current.unavailableDir||!!current.readOnly
                return <li key={index} className="py-2 break-words"><strong>[M{index+1}] {source.title}</strong>
                  <p className="muted">{source.system} · {source.path} · {t('Line {line}',{line:source.line})}</p>
                  {stale&&<p role="status" className="muted">{t('Historical source (live revision not confirmed)')}</p>}
                </li>
              })}</ul>
            </section>}
            {!!m.context?.length&&<Disclosure title={t('Context ({count})',{count:m.context.length})}>
              {m.context.map((c,j)=><p key={j} className="mt-2 break-words">{c}</p>)}</Disclosure>}
          </article>:<div key={i} className="message-user">
            {m.text}{m.files?.map((f,j)=><div key={j} className="muted mt-1">{f}</div>)}
          </div>})}
          {queue.map(item=><div key={'queued-'+item.id} className="message-queued">
            <div className="message-user">{item.message}{item.files.map(file=><div key={file.id} className="muted mt-1">{file.name}</div>)}</div>
            <div className="queued-line">
              <span>{item.state==='waiting'?t('Previous queued message for {model}',{model:nameOf(item.chosen)})
                :item.state==='sending'?t('On its way to {model}…',{model:nameOf(item.chosen)})
                :t('Not sent: {reason}',{reason:typeof item.reason==='object'?errorText(inEnglish(item.reason),item.reason,locale):item.reason??''})}
                {item.web&&<> · {t('Look it up on the web')}</>}</span>
              <span className="muted">{t('A previous message is kept. New requests wait until it is resolved.')}</span>
            </div>
          </div>)}
          {(!!queue.length||legacyHistory)&&<section className="refresh-notice space-y-2" aria-label={t('Review old conversation history')}>
            {resetPreview?<><p>{t('Clear {conversations} conversations, {turns} turns, {queued} queued messages and the unsent draft? Records, memory, captures and stored attachments are kept.',{conversations:resetPreview.conversations,turns:resetPreview.turns,queued:resetPreview.queued})}</p>
              <button type="button" className="btn" disabled={resetBusy} onClick={()=>setResetPreview(undefined)}>{t('Cancel')}</button>
              <button type="button" className="btn danger" disabled={resetBusy||canonical.saving||canonical.conflict} onClick={()=>void confirmReset()}>{t('Clear conversation history')}</button></>:<button type="button" className="btn" disabled={resetBusy||canonical.saving||canonical.conflict||!!(active&&active.phase!=='interrupted')} onClick={()=>void previewReset()}>{t('Review old conversation history')}</button>}
          </section>}
          {active&&<div className="message-user">{active.message}</div>}
          {!!active?.tools?.length&&<><TaskReceiptList steps={active.tools.filter(step=>!step.taskProposal||!messages.some(message=>message.tools?.some(previous=>previous.taskProposal?.runId===step.taskProposal?.runId)))} visible={visible} onOpenRecord={openTaskRecord}/><ToolsUsed steps={active.tools}/></>}
          {asking&&<AllowCall call={asking} model={nameOf(active?.modelId??'auto')} busy={busy} decide={decision=>void decide(decision)}/>}
          {asking&&active&&<button type='button' className='btn' onClick={()=>void cancel()}>{t('Cancel')}</button>}
          {active&&!asking&&<div className="muted flex gap-2 items-center">{active.phase==='interrupted'?t('Interrupted'):<><LoaderCircle className="animate-spin"/>{t('Thinking…')}</>}<button type="button" className="btn" onClick={()=>void cancel()}>{t('Cancel')}</button></div>}
        </div>
      </div>}
      <div className={'compose-area '+(empty?'welcome':'')}>
        {empty&&<><AssistantAvatar icon={identity.assistantIcon} size={40}/><h2>{t('What’s on your mind?')}</h2><p>{t('Make room for your next idea.')}</p></>}
        {canonical.conflict&&<div className="refresh-notice" role="status"><span>{t('The draft changed in another window. Choose which version to keep.')}</span><button type="button" className="btn" disabled={canonical.saving} onClick={()=>void canonical.retryLocal()}>{t('Keep this draft')}</button><button type="button" className="btn" disabled={canonical.saving} onClick={()=>void canonical.useRemote()}>{t('Use shared draft')}</button></div>}
        <form className="composer" {...(preparing?{}:uploads.dropProps())} onSubmit={e=>{e.preventDefault();void send(draft)}}>
          <div className="drop-overlay" aria-hidden="true"><Paperclip/>{t('Drop files or folders to attach')}</div>
          {(!!files.length||uploads.pending)&&<div className="flex flex-wrap gap-2 mb-3">
            {files.map(f=>{
              const Icon=f.kind==='folder'?Folder:f.kind==='image'?Image:File
              return <span className="chip max-w-full" key={f.id}><Icon/><span className="truncate">{f.name}</span>
                <button type="button" aria-label={t('Remove {item}',{item:f.name})} onClick={()=>canonical.editDraft(current=>({attachmentIds:current.attachmentIds.filter(id=>id!==f.id)}))}><X/></button>
              </span>
            })}
            {uploads.pending&&<span className="muted">{t('Uploading…')}</span>}
          </div>}
          <textarea ref={composer} data-home-composer rows={3} disabled={preparing} placeholder={identity.assistantName?t('Ask {assistant} anything…',{assistant:identity.assistantName}):t('Ask Solum anything…')} aria-label={identity.assistantName?t('Message {assistant}',{assistant:identity.assistantName}):t('Message Solum')} value={draft}
            onChange={e=>setDraft(e.target.value)} onKeyDown={e=>{
              if(pressed(e,'send')&&!e.nativeEvent.isComposing) {e.preventDefault();void send(draft)}
            }}/>
          <div className="flex flex-wrap gap-2 items-center">
            <input hidden multiple type="file" ref={fileInput} onChange={e=>{
              void uploads.add(Array.from(e.target.files??[]));e.target.value=''
            }}/>
            <button type="button" className="btn !px-2" disabled={preparing||!!uploads.pending} title={t('Attach files or drop a folder')} aria-label={t('Attach files')} onClick={()=>fileInput.current?.click()}><Paperclip/></button>
            <ModelPicker models={onDevice?data.models.filter(item=>isLocal(item.id)):data.models} label={t('Chat model')} picked={model!==requestedModel?model:sharedPick} defaultModel={onDevice&&!isLocal(defaultModel)?'auto':defaultModel} disabled={!canonical.ready||preparing} onChange={id=>canonical.editDraft(current=>({modelId:id||undefined,effort:current.effort&&effortsFor(data.models,id||defaultModel).includes(current.effort)?current.effort:undefined}))}/>
            <EffortPicker models={onDevice?data.models.filter(item=>isLocal(item.id)):data.models} modelId={model} picked={canonical.draft.effort??''} disabled={!canonical.ready||preparing} onChange={effort=>canonical.editDraft({effort:effort||undefined})}/>
            <button className="send" disabled={locked||!draft.trim()} aria-label={t('Send message')}><ArrowUp/></button>
          </div>
        </form>
        {!empty&&<p className="muted text-xs mt-2">{t(alone?'Solum Local is not a language model. Connect an available model for continuous conversation.':withheld?'Earlier messages of this chat go along with yours, except the ones that you kept on this computer.':'Earlier messages of this chat go along with yours.')}</p>}
        {onDevice&&<p className="muted text-xs mt-2">{t('This Home chat stays on this computer. Manage new chats in Settings, Privacy & Security.')}</p>}
        {web&&<p className="muted text-xs mt-2">{t('{model} may search the web when the selected model decides it is needed. Your notes, files and earlier answers are not part of the search.',{model:modelName(model)})}</p>}
        {tools&&<p className="muted text-xs mt-2">{t('{model} chooses tools from what you write in this chat. Your notes, files and earlier answers are not part of it, but what a tool answers is.',{model:modelName(model)})} <span className="break-words">{mine.names.join(' · ')}</span></p>}
        {(recentError||canonical.error||uploads.error)&&<p role="alert">{recentError||canonical.error||uploads.error}</p>}
        {empty&&!draft.trim()&&!files.length&&<div className="prompts">
          {prompts.map(({icon:Icon,label,message})=><button key={label} disabled={locked} title={t(message)} onClick={()=>{setDraft(t(message));composer.current?.focus()}}><Icon/>{t(label)}</button>)}
        </div>}
      </div>
    {inspector&&createPortal(<><LiveActivity activity={activity??data.activity??emptyLiveActivity()} models={data.models}/><DashboardPicker key={dashboardId} boards={allBoards} records={data.records} initialId={dashboardId}/></>,inspector)}
    {visible&&!inspector&&<div className="px-6 pb-4"><Disclosure title={t('Live Dashboard')}>
      <LiveActivity activity={activity??data.activity??emptyLiveActivity()} models={data.models}/>
      <DashboardPicker key={dashboardId} boards={allBoards} records={data.records} initialId={dashboardId}/>
    </Disclosure></div>}
  </div>
}
