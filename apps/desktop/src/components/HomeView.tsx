import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ArrowUp, CalendarDays, File, Folder, History, Image, LoaderCircle, MessageSquarePlus, Monitor, Paperclip, Search, WifiOff, X } from 'lucide-react'
import { useI18n, type MessageKey } from '../i18n'
import { said, saidFirst } from '../i18n/said'
import { LOCAL_TEXTS, PICK_TEXTS } from '../../../../packages/core/src/texts'
import { type AttachmentMeta, type Conversation, type ConversationTurn, type EvaluatedDashboard, type ToolCall } from '../api'
import { useApi } from '../workspace'
import { Disclosure, Mark, errorMessage, type ViewProps } from './ui'
import { useUploads } from './uploads'
import { ModelPicker, OnDeviceSwitch } from './ModelPicker'
import { DashboardPicker } from './Dashboard'
import { chatOrigins } from './ChatImport'
import { ConversationList } from './ConversationList'
import { CopyButton, Markdown } from './Markdown'
import { RulesUsed } from './RulesUsed'
import { AnswerSources } from './TurnHelp'
import { AllowCall, ToolsUsed, useMyTools } from './ChatTools'
import { pressed } from '../shortcuts'
import { WEB_MODELS } from '../../../../packages/core/src/captions/captions'
import { readChatDraft, writeChatDraft } from '../chatDraft'
import { useOnline } from './OfflineNotice'
import { chatNeedsConnection, connectionFailure, localModelFor } from '../offline'

const prompts = [
  {icon:Monitor,label:'Build a live dashboard',message:'Build a live dashboard for active projects'},
  {icon:CalendarDays,label:'Plan my week',message:'Plan my week around upcoming tasks and events'},
  {icon:Search,label:'Search memory',message:'Search memory for recent project notes'}
] as const satisfies readonly {icon:unknown;label:MessageKey;message:MessageKey}[]
type Message = {text:string; model?:string; files?:string[]; context?:string[]; rationale?:string; rules?:number[]; web?:ConversationTurn['web']; tools?:ConversationTurn['tools']; onDevice?:boolean; offline?:boolean}

/** One message and the choices that go with it, kept so that a message queued while offline goes out exactly as it was written. */
type Delivery = {
  text:string; files:AttachmentMeta[]
  /** What solumd is asked for. Undefined follows the default of the workspace. */
  modelId?:string; onDevice:boolean
  /** The model that may search the web or use the tools of the user, with the grant that was on. */
  webModel?:string; toolsModel?:string; toolsGrant?:string
  /** Answered on this computer because the model that was chosen needs a connection. */
  offline?:boolean
}

/** What the command palette asked for: the chat with this id, or a new one. */
export type ChatIntent = {id?:string}

export function HomeView({data,refresh,picked,defaultModel,selectModel,visible,intent,onIntentDone,inspector,openInspector}:ViewProps & {
  intent?:ChatIntent; onIntentDone?:()=>void
  /** The model for this chat only. Empty follows the default of the workspace. */
  picked:string; defaultModel:string; selectModel:(id:string)=>void; visible:boolean
}) {
  const api = useApi()
  const { t, locale } = useI18n()
  const [messages,setMessages]=useState<Message[]>([])
  /** The list as of now. A queue flushes several messages in a row, before React has rendered the one before. */
  const shown=useRef<Message[]>([])
  const showMessages=(next:Message[])=>{ shown.current=next; setMessages(next) }
  const online=useOnline()
  const onlineNow=useRef(online); onlineNow.current=online
  /** Messages that wait for a connection because the user chose that for offline. */
  const [queued,setQueued]=useState<{key:number;delivery:Delivery}[]>([])
  const queueNow=useRef<{key:number;delivery:Delivery}[]>([])
  const putQueue=(next:{key:number;delivery:Delivery}[])=>{ queueNow.current=next; setQueued(next) }
  const queueKey=useRef(0), flushing=useRef(false)
  const [conversation,setConversation]=useState<Conversation>()
  /** The chat as of now, so a second queued message goes into the chat that the first one started. */
  const conversationNow=useRef<Conversation|undefined>(undefined)
  const showConversation=(next:Conversation|undefined)=>{ conversationNow.current=next; setConversation(next) }
  const [listOpen,setListOpen]=useState(false)
  const [busy,setBusy]=useState(false)
  const draftKey=data.workspaceKey??''
  const [draft,setDraft]=useState(()=>readChatDraft(draftKey))
  const draftKeySeen=useRef(draftKey)
  useEffect(()=>{
    // A workspace is another place, even when the view stays open: never carry one's draft into another.
    if(draftKeySeen.current!==draftKey){ draftKeySeen.current=draftKey;setDraft(readChatDraft(draftKey));return }
    // While a message is on its way, the saved draft stays: a stop before it reached Solum leaves it to come back.
    if(busy) return
    writeChatDraft(draftKey,draft)
  },[draftKey,draft,busy])
  const [onDevice,setOnDevice]=useState(false)
  // The model that may search the web in this chat. It ends with the chat, the model and the switch, and coming back is no new yes.
  const [webFor,setWebFor]=useState<string>()
  const model=picked||defaultModel, canSearch=!onDevice&&WEB_MODELS.includes(model), web=canSearch&&webFor===model
  // The same for the tools of the user, which only exist when some are switched on.
  const mine=useMyTools('chat',visible), hasTools=!!mine.names.length, toolTerms=JSON.stringify([model,mine.grant]), [toolsFor,setToolsFor]=useState<string>()
  const canUseTools=!onDevice&&hasTools&&model!=='solum-local', tools=canUseTools&&toolsFor===toolTerms
  // Other tools need another yes, also when these come back.
  useEffect(()=>setToolsFor(undefined),[mine.grant])
  const forbid=()=>{ setWebFor(undefined);setToolsFor(undefined) }
  useEffect(forbid,[api,model,onDevice])
  /** The call that waits, and what ends the waiting. */
  const [asking,setAsking]=useState<{call:ToolCall; decide:(approved?:boolean)=>void}>()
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
  const boards=data.evaluatedDashboards
  const allBoards=generated&&!boards.some(b=>b.dashboard.id===generated.dashboard.id)?[generated,...boards]:boards

  useEffect(()=>{
    if(visible&&chat.current) chat.current.scrollTop=chat.current.scrollHeight
  },[messages,asking,visible])

  const modelName=(id:string)=>id==='auto'?t('Auto'):data.models.find(o=>o.id===id)?.name??id

  /** Sends one message and adds the answer. `restore` puts what was written back into the field when it fails. */
  async function deliver(delivery:Delivery,{restore=true}:{restore?:boolean}={}) {
    const {text,files:sent,modelId,onDevice:here,webModel,toolsModel,toolsGrant}=delivery
    const previous=shown.current
    showMessages([...previous,{text,files:sent.map(f=>f.name),onDevice:here}])
    setBusy(true)
    setError('')
    setDraft('')
    setFiles([])
    try {
      let result=await api.chat(text,modelId,sent.map(f=>f.id),here,conversationNow.current?.id,...(webModel||toolsModel?[webModel,...(toolsModel?[toolsModel,toolsGrant??'']:[])]:[]))
      while(result.waiting) {
        const call=result.waiting
        const approved=await new Promise<boolean|undefined>(decide=>setAsking({call,decide}))
        setAsking(undefined)
        if(approved===undefined) { void api.dropCall(call.id).catch(()=>{}); return false }
        result=await api.decideCall(call.id,approved)
      }
      showConversation(result.conversation)
      showMessages([...shown.current,{text:result.reply,model:result.modelUsed,context:result.contextSnippets,rationale:result.routing?.reason,rules:result.rules,web:result.web,tools:result.tools,offline:delivery.offline}])
      if(result.evaluatedDashboard||result.generatedDashboard){
        setGenerated(result.evaluatedDashboard??undefined)
        setDashboardId(result.evaluatedDashboard?.dashboard.id??result.generatedDashboard?.id)
        openInspector?.()
      }
      await refresh()
      return true
    } catch(e) {
      showMessages(previous)
      if(restore){ setDraft(text); setFiles(sent) }
      const reason=errorMessage(e)
      // A CLI or a service that cannot reach the network says so in words of its own. Say what it means here.
      setError(!onlineNow.current&&connectionFailure.test(reason) ? t('You’re offline, so {model} could not answer. Wait for the connection or switch to an on-device model.',{model:modelName(modelId??model)}) : reason)
      if(toolsModel) mine.look()
      return false
    } finally {setBusy(false)}
  }

  /** Queued messages go one after another as soon as the connection is back. A failed one stays for the next time. */
  async function flushQueue() {
    if(flushing.current) return
    flushing.current=true
    try {
      while(queueNow.current.length) {
        const next=queueNow.current[0]
        if(!await deliver(next.delivery,{restore:false})) break
        putQueue(queueNow.current.slice(1))
      }
    } finally {flushing.current=false}
  }
  useEffect(()=>{
    if(online) void flushQueue()
    // Only the connection coming back starts the queue; a failure waits for the next time it comes back.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[online])

  function send(text:string) {
    const message=text.trim()
    if(!message||locked) return
    const delivery:Delivery={text:message,files,modelId:picked||undefined,onDevice,...(web&&{webModel:model}),...(tools&&{toolsModel:model,toolsGrant:mine.grant})}
    if(!online&&chatNeedsConnection(data.models,{model,onDevice,priority:data.settings.models.providerPriority})) {
      const behavior=data.settings.models.offlineBehavior
      if(behavior==='local') {
        const local=localModelFor(data.models)
        if(!local) { setError(t('You’re offline, and no on-device model is available to answer instead. Switch to an on-device model, or choose what happens offline in Settings > Models.')); return }
        void deliver({text:message,files,modelId:local,onDevice:true,offline:true})
        return
      }
      if(behavior==='queue') {
        putQueue([...queueNow.current,{key:++queueKey.current,delivery}])
        setDraft(''); setError(''); setFiles([])
        return
      }
      setError(t('You’re offline, and {model} needs a connection. Switch to an on-device model, or choose what happens offline in Settings > Models.',{model:modelName(model)}))
      return
    }
    void deliver(delivery)
  }
  /** What the user has typed or attached stays, here and in open. */
  function startNew() {
    wish.current++;setOpening(undefined)
    showMessages([]);showConversation(undefined);forbid();setError('');selectModel('');composer.current?.focus()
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
    showConversation(result.conversation);forbid()
    // One that was imported can lack the question or the answer.
    showMessages(result.turns.flatMap(turn=>[
      ...(turn.imported&&!turn.message&&!turn.files.length?[]:[{text:turn.message,files:turn.files.map(f=>f.name),onDevice:turn.onDevice}]),
      ...(turn.imported&&!turn.reply&&!turn.context.length?[]:[{text:turn.reply,model:turn.modelUsed,context:turn.context,rationale:turn.routing?.reason,rules:turn.rules,web:turn.web,tools:turn.tools}])]))
    // What waits in the field was written for this computer only, so opening a chat never loosens that.
    const keep=waiting.current
    setOnDevice(on=>result.conversation.onDevice||(on&&keep));selectModel(result.conversation.modelId??'')
  }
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
  const empty=!messages.length
  const alone=model==='solum-local'
  const withheld=!onDevice&&messages.some(m=>m.onDevice)
  return <div className="home-view" hidden={!visible}>
      <div className="home-actions">
        {conversation && <h2 className="truncate me-auto">{conversation.title}</h2>}
        <button className="icon" title={t('Chats')} aria-label={t('Chats')} aria-expanded={listOpen} onClick={()=>setListOpen(!listOpen)}><History/></button>
        <button className="icon" disabled={busy||!!uploads.pending} title={t('New chat')} aria-label={t('New chat')} onClick={startNew}><MessageSquarePlus/></button>
      </div>
      {listOpen && <ConversationList workspace={data.workspaceDir} forest={data.forestTakes==='asked'} current={conversation} opening={opening} disabled={busy||!!uploads.pending} open={id=>void open(id)} close={()=>setListOpen(false)} changed={(id,next)=>{
        if (id!==conversation?.id) return
        if (next) showConversation(next); else startNew()
      }}/>}
      {!empty && <div ref={chat} role="log" className="chat-thread">
        <div className="chat-thread-inner">
          {conversation?.importedFrom&&<p className="muted">{t('Imported from {app}. When you go on here, the end of this chat goes along to the model that you choose. Tools and searches of the web never get it.',{app:chatOrigins[conversation.importedFrom]})}</p>}
          {messages.map((m,i)=>{
            // Solum Local quotes the user's notes under its first line.
            const text=m.model==='solum-local'?saidFirst(m.text,LOCAL_TEXTS,locale):m.text
            return m.model?<article key={i} className="message-assistant">
            <div className="flex items-center gap-2 font-medium mb-2"><Mark width={12}/>{data.models.find(o=>o.id===m.model)?.name??m.model}
              <span className="ms-auto"><CopyButton text={text} label={t('Copy answer')}/></span></div>
            <Markdown text={text}/>
            {m.offline && <p className="muted text-xs mt-2"><WifiOff size={13} aria-hidden="true" className="inline me-1"/>{t('You were offline, so this answer came from {model} on this computer.',{model:modelName(m.model)})}</p>}
            {m.web && <AnswerSources sources={m.web.pages.map(page=>({...page,kind:'page'}))} searched={m.web.searched}/>}
            {!!m.tools?.length && <ToolsUsed steps={m.tools}/>}
            {m.rationale && <p className="routing-rationale"><span>{t('Routing rationale')}</span> {said(m.rationale,PICK_TEXTS,locale)}</p>}
            {!!m.rules?.length&&<RulesUsed ids={m.rules} models={data.models}/>}
            {!!m.context?.length&&<Disclosure title={t('Context ({count})',{count:m.context.length})}>
              {m.context.map((c,j)=><p key={j} className="mt-2 break-words">{c}</p>)}</Disclosure>}
          </article>:<div key={i} className="message-user">
            {m.text}{m.files?.map((f,j)=><div key={j} className="muted mt-1">{f}</div>)}
          </div>})}
          {asking&&<AllowCall call={asking.call} model={data.models.find(o=>o.id===model)?.name??model} busy={false} decide={asking.decide}/>}
          {(busy||opening)&&!asking&&<div className="muted flex gap-2 items-center"><LoaderCircle className="animate-spin"/>{t(opening?'Opening chat…':'Thinking…')}</div>}
        </div>
      </div>}
      <div className={'compose-area '+(empty?'welcome':'')}>
        {empty&&<><Mark width={40}/><h2>{t('What’s on your mind?')}</h2><p>{t('Make room for your next idea.')}</p></>}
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
          <textarea ref={composer} rows={3} disabled={busy} placeholder={t('Ask Solum anything…')} aria-label={t('Message Solum')} value={draft}
            onChange={e=>setDraft(e.target.value)} onKeyDown={e=>{
              if(pressed(e,'send')&&!e.nativeEvent.isComposing) {e.preventDefault();void send(draft)}
            }}/>
          <div className="flex gap-2 items-center">
            <input hidden multiple type="file" ref={fileInput} onChange={e=>{
              void uploads.add(Array.from(e.target.files??[]));e.target.value=''
            }}/>
            <button type="button" className="btn !px-2" disabled={busy||!!uploads.pending} title={t('Attach files or drop a folder')} aria-label={t('Attach files')} onClick={()=>fileInput.current?.click()}><Paperclip/></button>
            <ModelPicker models={data.models} label={t('Chat model')} picked={picked} defaultModel={defaultModel} disabled={busy||!!opening} onChange={selectModel}/>
            <OnDeviceSwitch checked={onDevice} disabled={busy||!!opening} onChange={setOnDevice}/>
            <label className="flex items-center gap-2 text-xs" title={canSearch?undefined:t('Only Claude and Codex can search the web here.')}><input type="checkbox" checked={web} disabled={busy||!!opening||!canSearch} onChange={e=>setWebFor(e.target.checked?model:undefined)}/>{t('Look it up on the web')}</label>
            <label className="flex items-center gap-2 text-xs" title={hasTools?undefined:t('Add an MCP server under Connections and switch a tool on first.')}><input type="checkbox" checked={tools} disabled={busy||!!opening||!canUseTools} onChange={e=>setToolsFor(e.target.checked?toolTerms:undefined)}/>{t('Use my tools')}</label>
            <button className="send" disabled={locked||!draft.trim()} aria-label={t('Send message')}><ArrowUp/></button>
          </div>
        </form>
        {!empty&&<p className="muted text-xs mt-2">{t(alone?'Solum Local looks only at your message, not at the chat before it.':withheld?'Earlier messages of this chat go along with yours, except the ones that you kept on this computer.':'Earlier messages of this chat go along with yours.')}</p>}
        {web&&<p className="muted text-xs mt-2">{t('{model} searches the web with what you write in this chat. Your notes, files and earlier answers are not part of the search.',{model:data.models.find(o=>o.id===model)?.name??model})}</p>}
        {tools&&<p className="muted text-xs mt-2">{t('{model} chooses tools from what you write in this chat. Your notes, files and earlier answers are not part of it, but what a tool answers is.',{model:data.models.find(o=>o.id===model)?.name??model})} <span className="break-words">{mine.names.join(' · ')}</span></p>}
        {!!queued.length && <div className="refresh-notice offline-queue" role="status">
          <WifiOff size={16} aria-hidden="true"/><span>{t('{count} messages are waiting for a connection. They will be sent when you are back online.',{count:queued.length})}</span>
          <button type="button" className="btn" onClick={()=>putQueue([])}>{t('Remove queued messages')}</button></div>}
        {(error||uploads.error)&&<p role="alert">{error||uploads.error}</p>}
        {empty&&<div className="prompts">
          {prompts.map(({icon:Icon,label,message})=><button key={label} disabled={locked} title={t(message)} onClick={()=>send(t(message))}><Icon/>{t(label)}</button>)}
        </div>}
      </div>
    {inspector&&createPortal(<DashboardPicker key={dashboardId} boards={allBoards} records={data.records} initialId={dashboardId}/>,inspector)}
    {visible&&!inspector&&<div className="px-6 pb-4"><Disclosure title={t('Live Dashboard')}>
      <DashboardPicker key={dashboardId} boards={allBoards} records={data.records} initialId={dashboardId}/>
    </Disclosure></div>}
  </div>
}
