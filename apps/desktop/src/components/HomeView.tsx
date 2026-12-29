import type { HomeSearchIntent } from '../homeSearchIntent'
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ArrowUp, CalendarDays, File, Folder, History, Image, LoaderCircle, MessageSquarePlus, Monitor, Paperclip, Search, X } from 'lucide-react'
import { useI18n, type MessageKey } from '../i18n'
import { errorText, said, saidFirst } from '../i18n/said'
import { inEnglish, LOCAL_TEXTS, PICK_TEXTS } from '../../../../packages/core/src/texts'
import { type AttachmentMeta, type Conversation, type ConversationTurn, type EvaluatedDashboard, type LiveActivity as LiveActivityData, type QueuedMessage, type ToolCall } from '../api'
import { useApi } from '../workspace'
import { insteadText } from '../limits'
import { Disclosure, Mark, errorMessage, type ViewProps } from './ui'
import { AssistantAvatar } from './AssistantIdentity'
import { assistantIdentity } from '../../../../packages/core/src/settings/assistantIdentity'
import { useUploads } from './uploads'
import { ModelPicker } from './ModelPicker'
import { DashboardPicker } from './Dashboard'
import { emptyLiveActivity, LiveActivity } from './LiveActivity'
import { chatOrigins } from './ChatImport'
import { ConversationList } from './ConversationList'
import { CopyButton, Markdown } from './Markdown'
import { RulesUsed } from './RulesUsed'
import { AnswerSources } from './TurnHelp'
import { AllowCall, alwaysOf, ToolsUsed, useMyTools, type Decision } from './ChatTools'
import { pressed } from '../shortcuts'
import { WEB_MODELS } from '../../../../packages/core/src/captions/captions'
import { readChatDraft, writeChatDraft, readChatDraftPrivate } from '../chatDraft'

const prompts = [
  {icon:Monitor,label:'Build a live dashboard',message:'Build a live dashboard for active projects'},
  {icon:CalendarDays,label:'Plan my week',message:'Plan my week around upcoming tasks and events'},
  {icon:Search,label:'Search memory',message:'Search memory for recent project notes'}
] as const satisfies readonly {icon:unknown;label:MessageKey;message:MessageKey}[]
/** How often a chat with messages that wait is read again. */
const LOOK_MS = 3000
type Message = {text:string; model?:string; files?:string[]; context?:string[]; memoryContext?:ConversationTurn['memoryContext']; routing?:ConversationTurn['routing']; rules?:number[]; web?:ConversationTurn['web']; tools?:ConversationTurn['tools']; onDevice?:boolean}

/** What the command palette asked for: the chat with this id, or a new one. */
export type ChatIntent = {id?:string}

export function HomeView({data,refresh,picked,defaultModel,selectModel,visible,intent,onIntentDone,inspector,openInspector,activity,lookup,lookupOpen,toggleLookup,searchIntent}:ViewProps & {
  intent?:ChatIntent; onIntentDone?:()=>void
  lookup?:React.ReactNode; lookupOpen?:boolean; toggleLookup?:()=>void; searchIntent?:HomeSearchIntent
  /** The model for this chat only. Empty follows the default of the workspace. */
  picked:string; defaultModel:string; selectModel:(id:string)=>void; visible:boolean
  activity?:LiveActivityData
}) {
  const api = useApi()
  const { t, locale } = useI18n()
  const identity=assistantIdentity(data.settings.general)
  const [messages,setMessages]=useState<Message[]>([])
  const [conversation,setConversation]=useState<Conversation>()
  /** What was written in this chat and is not sent yet. */
  const [queue,setQueue]=useState<QueuedMessage[]>([])
  const [listOpen,setListOpen]=useState(false)
  const [busy,setBusy]=useState(false)
  const draftKey=data.workspaceKey??''
  const [draft,setDraft]=useState(()=>readChatDraft(draftKey))
  const [privateDraft,setPrivateDraft]=useState(()=>readChatDraftPrivate(draftKey))
  const [pendingLookup,setPendingLookup]=useState<HomeSearchIntent>()
  const handledLookup=useRef(0)
  useEffect(()=>{
    if (!searchIntent?.continueInChat || !searchIntent.query.trim() || searchIntent.workspaceKey!==draftKey || searchIntent.requestId===handledLookup.current) return
    handledLookup.current=searchIntent.requestId
    setPendingLookup(undefined)
    if (!draft.trim()) setDraft(searchIntent.query)
    else if (draft!==searchIntent.query) setPendingLookup(searchIntent)
  },[searchIntent,draftKey,draft])
  const draftKeySeen=useRef(draftKey)
  const switchingDraft=draftKeySeen.current!==draftKey
  useEffect(()=>{
    // A workspace is another place, even when the view stays open: never carry one's draft into another.
    if(draftKeySeen.current!==draftKey){ draftKeySeen.current=draftKey;setDraft(readChatDraft(draftKey));setPrivateDraft(readChatDraftPrivate(draftKey));return }
  },[draftKey])
  const onDevice=!!data.settings?.privacy?.homeLocalOnly || !!conversation?.onDevice || privateDraft
  const requestedModel=picked||defaultModel
  const isLocal=(id:string)=>id==='auto'||id==='solum-local'||data.models.some(item=>item.id===id&&item.kind==='local')
  const model=onDevice&&!isLocal(requestedModel)?'auto':requestedModel
  const modelForSend=model!==requestedModel?'auto':picked||undefined
  const web=!onDevice&&data.settings?.privacy?.homeWebSearch!==false&&WEB_MODELS.includes(model)
  // Only already enabled tools and their exact current grant are offered. No new grants or Auto provider switching.
  const mine=useMyTools('chat',visible,true)
  const tools=!onDevice&&model!=='solum-local'&&model!=='auto'&&!!mine.names.length&&!!mine.grant
  /** The call that waits, and what ends the waiting. */
  const [asking,setAsking]=useState<{call:ToolCall; decide:(decision?:Decision)=>void}>()
  const waitingCall=useRef(asking);waitingCall.current=asking
  useEffect(()=>()=>waitingCall.current?.decide(),[api])
  const [error,setError]=useState('')
  const [files,setFiles]=useState<AttachmentMeta[]>([])
  const [generated,setGenerated]=useState<EvaluatedDashboard>()
  const [dashboardId,setDashboardId]=useState<string>()
  const uploads=useUploads(file=>setFiles(list=>[...list,file]))
  const fileInput=useRef<HTMLInputElement>(null)
  const chat=useRef<HTMLDivElement>(null)
  const composer=useRef<HTMLTextAreaElement>(null)
  /** The chat that is being opened. Only the newest wish counts, so an answer that comes late changes nothing. */
  const [opening,setOpening]=useState<string>()
  const wish=useRef(0)
  const locked=busy||!!uploads.pending||!!opening
  /** Whether something is written, attached or still uploading, as of the last render. `open` waits, so its own values are old by then. */
  const waiting=useRef(false)
  waiting.current=!!(draft.trim()||files.length||uploads.pending)
  useEffect(()=>{
    if(busy||switchingDraft) return
    const keep=waiting.current && onDevice
    setPrivateDraft(keep)
    // Text and its privacy marker are saved together. While sending, keep the old draft.
    writeChatDraft(draftKey,draft,undefined,keep)
  },[draftKey,draft,files.length,uploads.pending,onDevice,busy,switchingDraft])
  const boards=data.evaluatedDashboards
  const allBoards=generated&&!boards.some(b=>b.dashboard.id===generated.dashboard.id)?[generated,...boards]:boards

  useEffect(()=>{
    if(visible&&chat.current) chat.current.scrollTop=chat.current.scrollHeight
  },[messages,queue,asking,visible])

  async function send(text:string) {
    const message=text.trim()
    if(!message||locked) return
    const previous=messages
    setMessages([...messages,{text:message,files:files.map(f=>f.name),onDevice}])
    setBusy(true)
    setError('')
    setDraft('')
    setFiles([])
    try {
      let result=await api.chat(message,modelForSend,files.map(f=>f.id),onDevice,conversation?.id,...(web||tools?[web?model:undefined,...(tools?[model,mine.grant]:[])]:[]))
      while(result.waiting) {
        const call=result.waiting
        const decision=await new Promise<Decision|undefined>(decide=>setAsking({call,decide}))
        setAsking(undefined)
        if(decision===undefined) { void api.dropCall(call.id).catch(()=>{}); return }
        result=await api.decideCall(call.id,decision!==false,...alwaysOf(call,decision))
        // The tools are other ones by this.
        if(decision==='always') mine.look()
      }
      setConversation(result.conversation)
      if(result.queued) {
        const {queued}=result
        setMessages(previous);setQueue(list=>[...list,queued])
        await refresh()
        return
      }
      // An answer on this computer can keep back what still waits here.
      if(queue.length) void look(result.conversation.id)
      setMessages(list=>[...list,{text:result.reply,model:result.modelUsed,context:result.contextSnippets,memoryContext:result.memoryContext,routing:result.routing,rules:result.rules,web:result.web,tools:result.tools}])
      if(result.evaluatedDashboard||result.generatedDashboard){
        setGenerated(result.evaluatedDashboard??undefined)
        setDashboardId(result.evaluatedDashboard?.dashboard.id??result.generatedDashboard?.id)
        openInspector?.()
      }
      await refresh()
    } catch(e) {
      setMessages(previous)
      setDraft(text)
      setFiles(files)
      setError(errorMessage(e))
      if(tools) mine.look()
    } finally {setBusy(false)}
  }
  /** What the user has typed or attached stays, here and in open. */
  function startNew() {
    wish.current++;setOpening(undefined)
    setMessages([]);setQueue([]);setConversation(undefined);setError('');selectModel('');composer.current?.focus()
  }
  /** With the model and the switch that were used in it last. */
  async function open(id:string) {
    if(busy) return
    const mine=++wish.current
    setOpening(id);setError('')
    let result:Awaited<ReturnType<typeof api.conversation>>
    try { result=await api.conversation(id) }
    catch(e) {
      if(wish.current===mine) {setOpening(undefined);setError(errorMessage(e))}
      return
    }
    if(wish.current!==mine) return
    setOpening(undefined)
    setConversation(result.conversation)
    show(result)
    // What waits in the field was written for this computer only, so opening a chat never loosens that.
    if(waiting.current&&onDevice) setPrivateDraft(true)
    selectModel(result.conversation.modelId??'')
  }
  function show(result:Awaited<ReturnType<typeof api.conversation>>) {
    setQueue(result.queue??[])
    // One that was imported can lack the question or the answer.
    setMessages(result.turns.flatMap(turn=>[
      ...(turn.imported&&!turn.message&&!turn.files.length?[]:[{text:turn.message,files:turn.files.map(f=>f.name),onDevice:turn.onDevice}]),
      ...(turn.imported&&!turn.reply&&!turn.context.length?[]:[{text:turn.reply,model:turn.modelUsed,context:turn.context,memoryContext:turn.memoryContext,routing:turn.routing,rules:turn.rules,web:turn.web,tools:turn.tools}])]))
  }
  /** Reads the open chat again. Nothing comes of it when the user has gone on meanwhile. */
  async function look(id:string,still=()=>true) {
    const mine=wish.current
    const result=await api.conversation(id).catch(()=>undefined)
    if(!result||wish.current!==mine||!still()) return
    setConversation(result.conversation);show(result)
    if(result.conversation.updatedAt!==conversation?.updatedAt) void refresh()
  }
  const lookNow=useRef(look);lookNow.current=look
  const queued=conversation&&queue.some(({state})=>state!=='held')?conversation.id:undefined
  useEffect(()=>{
    if(!queued||!visible||busy||opening) return
    let live=true
    const timer=setInterval(()=>void lookNow.current(queued,()=>live),LOOK_MS)
    return ()=>{live=false;clearInterval(timer)}
  },[api,queued,visible,busy,opening])
  /** Its words go back into the field, in front of what is there, so that nothing is lost. */
  async function takeBack(item:QueuedMessage) {
    setError('')
    const mine=wish.current
    try {
      const taken=await api.takeBack(item.id)
      setDraft(now=>[taken.message,now].filter(text=>text.trim()).join('\n\n'))
      setFiles(list=>[...taken.files,...list])
      if(wish.current!==mine) return
      setQueue(list=>list.filter(({id})=>id!==item.id))
      if(!taken.conversation) setConversation(undefined)
      if(taken.late) setError(t('This message may have arrived already. If you send it again, it can get there twice.'))
    } catch(e) {
      if(wish.current!==mine) return
      setError(errorMessage(e))
      if(conversation) void look(conversation.id)
    }
  }
  // The daemon also holds all queued Home messages on privacy changes. Reflect that in this open chat.
  useEffect(()=>{
    if(!onDevice||!queued) return
    const mine=wish.current
    void api.holdChat(queued).then(result=>{ if(wish.current===mine) setQueue(result.queue) },e=>setError(errorMessage(e)))
  },[api,onDevice,queued])
  useEffect(()=>{
    if(!intent) return
    // The same as for the buttons: not while an answer or a file is on its way.
    if(!busy&&!uploads.pending) {
      if(intent.id) void open(intent.id)
      else startNew()
    }
    onIntentDone?.()
    // It is done once, when it arrives.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[intent])
  const empty=!messages.length&&!queue.length
  const modelName=(id:string)=>data.models.find(o=>o.id===id)?.name??id
  const nameOf=(id:string)=>id==='auto'?t('Auto'):modelName(id)
  const alone=model==='solum-local'
  const withheld=!onDevice&&messages.some(m=>m.onDevice)
  return <div className="home-view" hidden={!visible}>
      <div className="home-actions">
        {conversation && <h2 className="truncate me-auto">{conversation.title}</h2>}
        {toggleLookup && <button className="btn" type="button" aria-expanded={!!lookupOpen} aria-controls="home-local-lookup" onClick={toggleLookup}>{t('Find records and memory')}</button>}
        <button className="icon" title={t('Chats')} aria-label={t('Chats')} aria-expanded={listOpen} onClick={()=>setListOpen(!listOpen)}><History/></button>
        <button className="icon" disabled={busy||!!uploads.pending} title={t('New chat')} aria-label={t('New chat')} onClick={startNew}><MessageSquarePlus/></button>
      </div>
      {lookup && <section id="home-local-lookup" className="home-local-lookup" hidden={!lookupOpen} aria-label={t('Find records and memory')}>{lookup}</section>}
      {listOpen && <ConversationList workspace={data.workspaceDir} forest={data.forestTakes==='asked'} current={conversation} opening={opening} disabled={busy||!!uploads.pending} open={id=>void open(id)} close={()=>setListOpen(false)} changed={(id,next)=>{
        if (id!==conversation?.id) return
        if (next) setConversation(next); else startNew()
      }}/>}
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
            {!!m.tools?.length && <ToolsUsed steps={m.tools}/>}
            {m.routing && <p className="routing-rationale"><span>{t('Routing rationale')}</span> {said(m.routing.reason,PICK_TEXTS,locale)}</p>}
            {instead && <p className="routing-rationale">{instead}</p>}
            {!!m.rules?.length&&<RulesUsed ids={m.rules} models={data.models}/>}
            {m.memoryContext&&<section className="mt-3 border-t pt-2 space-y-1"><h4>{t('Memory sources supplied ({count})',{count:m.memoryContext.sources.length})}</h4>
              <p className="muted">{t(m.model==='solum-local'?'These are the memory passages quoted in this answer.':'These memory passages were supplied with the request. They do not prove which claims the model used.')}</p>
              <ul className="divide-y">{m.memoryContext.sources.map((source,index)=>{
                const current=data.memoryStatuses.find(item=>item.kind===source.system)
                const stale=!current||current.instance!==source.instance||current.currentRevision!==m.memoryContext!.revision||!!current.unavailableDir||!!current.readOnly
                return <li key={index} className="py-2 break-words"><strong>{source.title}</strong>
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
              <span>{item.state==='waiting'?t('Waits until {model} can be reached. Solum sends it then.',{model:nameOf(item.chosen)})
                :item.state==='sending'?t('On its way to {model}…',{model:nameOf(item.chosen)})
                :t('Not sent: {reason}',{reason:typeof item.reason==='object'?errorText(inEnglish(item.reason),item.reason,locale):item.reason??''})}
                {item.web&&<> · {t('Look it up on the web')}</>}</span>
              <button type="button" className="btn" disabled={busy||!!opening} title={t('Puts it back into the message field.')} onClick={()=>void takeBack(item)}>{t(item.state==='held'?'Take back':'Cancel')}</button>
            </div>
          </div>)}
          {asking&&<AllowCall call={asking.call} model={modelName(model)} busy={false} decide={asking.decide}/>}
          {(busy||opening)&&!asking&&<div className="muted flex gap-2 items-center"><LoaderCircle className="animate-spin"/>{t(opening?'Opening chat…':'Thinking…')}</div>}
        </div>
      </div>}
      <div className={'compose-area '+(empty?'welcome':'')}>
        {empty&&<><AssistantAvatar icon={identity.assistantIcon} size={40}/><h2>{t('What’s on your mind?')}</h2><p>{t('Make room for your next idea.')}</p></>}
        {pendingLookup && <div className="refresh-notice"><span>{t('Keep your draft, or use the lookup query in chat.')}</span><button type="button" className="btn" onClick={()=>{setDraft(value=>[value,pendingLookup.query].filter(Boolean).join('\n'));setPendingLookup(undefined);composer.current?.focus()}}>{t('Add lookup query')}</button><button type="button" className="btn" onClick={()=>setPendingLookup(undefined)}>{t('Close')}</button></div>}
        <form className="composer" {...(busy?{}:uploads.dropProps())} onSubmit={e=>{e.preventDefault();void send(draft)}}>
          <div className="drop-overlay" aria-hidden="true"><Paperclip/>{t('Drop files or folders to attach')}</div>
          {(!!files.length||uploads.pending)&&<div className="flex flex-wrap gap-2 mb-3">
            {files.map(f=>{
              const Icon=f.kind==='folder'?Folder:f.kind==='image'?Image:File
              return <span className="chip max-w-full" key={f.id}><Icon/><span className="truncate">{f.name}</span>
                <button type="button" aria-label={t('Remove {item}',{item:f.name})} onClick={()=>setFiles(list=>list.filter(item=>item.id!==f.id))}><X/></button>
              </span>
            })}
            {uploads.pending&&<span className="muted">{t('Uploading…')}</span>}
          </div>}
          <textarea ref={composer} rows={3} disabled={busy} placeholder={identity.assistantName?t('Ask {assistant} anything…',{assistant:identity.assistantName}):t('Ask Solum anything…')} aria-label={identity.assistantName?t('Message {assistant}',{assistant:identity.assistantName}):t('Message Solum')} value={draft}
            onChange={e=>setDraft(e.target.value)} onKeyDown={e=>{
              if(pressed(e,'send')&&!e.nativeEvent.isComposing) {e.preventDefault();void send(draft)}
            }}/>
          <div className="flex gap-2 items-center">
            <input hidden multiple type="file" ref={fileInput} onChange={e=>{
              void uploads.add(Array.from(e.target.files??[]));e.target.value=''
            }}/>
            <button type="button" className="btn !px-2" disabled={busy||!!uploads.pending} title={t('Attach files or drop a folder')} aria-label={t('Attach files')} onClick={()=>fileInput.current?.click()}><Paperclip/></button>
            <ModelPicker models={onDevice?data.models.filter(item=>isLocal(item.id)):data.models} label={t('Chat model')} picked={model!==requestedModel?model:picked} defaultModel={onDevice&&!isLocal(defaultModel)?'auto':defaultModel} disabled={busy||!!opening} onChange={selectModel}/>
            <button className="send" disabled={locked||!draft.trim()} aria-label={t('Send message')}><ArrowUp/></button>
          </div>
        </form>
        {!empty&&<p className="muted text-xs mt-2">{t(alone?'Solum Local looks only at your message, not at the chat before it.':withheld?'Earlier messages of this chat go along with yours, except the ones that you kept on this computer.':'Earlier messages of this chat go along with yours.')}</p>}
        {onDevice&&<p className="muted text-xs mt-2">{t('This Home chat stays on this computer. Manage new chats in Settings, Privacy & Security.')}</p>}
        {web&&<p className="muted text-xs mt-2">{t('{model} searches the web with what you write in this chat. Your notes, files and earlier answers are not part of the search.',{model:modelName(model)})}</p>}
        {tools&&<p className="muted text-xs mt-2">{t('{model} chooses tools from what you write in this chat. Your notes, files and earlier answers are not part of it, but what a tool answers is.',{model:modelName(model)})} <span className="break-words">{mine.names.join(' · ')}</span></p>}
        {(error||uploads.error)&&<p role="alert">{error||uploads.error}</p>}
        {empty&&<div className="prompts">
          {prompts.map(({icon:Icon,label,message})=><button key={label} disabled={locked} title={t(message)} onClick={()=>send(t(message))}><Icon/>{t(label)}</button>)}
        </div>}
      </div>
    {inspector&&createPortal(<><LiveActivity activity={activity??data.activity??emptyLiveActivity()} models={data.models}/><DashboardPicker key={dashboardId} boards={allBoards} records={data.records} initialId={dashboardId}/></>,inspector)}
    {visible&&!inspector&&<div className="px-6 pb-4"><Disclosure title={t('Live Dashboard')}>
      <LiveActivity activity={activity??data.activity??emptyLiveActivity()} models={data.models}/>
      <DashboardPicker key={dashboardId} boards={allBoards} records={data.records} initialId={dashboardId}/>
    </Disclosure></div>}
  </div>
}
