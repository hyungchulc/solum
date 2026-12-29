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
import { chatNeedsConnection, connectionFailure, localModelFor, readChatQueue, taskOfMessage, writeChatQueue, type QueuedDelivery, type QueuedItem } from '../offline'

const prompts = [
  {icon:Monitor,label:'Build a live dashboard',message:'Build a live dashboard for active projects'},
  {icon:CalendarDays,label:'Plan my week',message:'Plan my week around upcoming tasks and events'},
  {icon:Search,label:'Search memory',message:'Search memory for recent project notes'}
] as const satisfies readonly {icon:unknown;label:MessageKey;message:MessageKey}[]
type Message = {text:string; model?:string; files?:string[]; context?:string[]; rationale?:string; rules?:number[]; web?:ConversationTurn['web']; tools?:ConversationTurn['tools']; onDevice?:boolean; offline?:boolean}

/** One message and the choices that go with it, kept so that a message queued while offline goes out exactly as it was written. */
type Delivery = QueuedDelivery

/** Workspaces whose queue is being sent right now, so a remount or a second view never sends the same message twice. */
const flushing = new Set<string>()
let newChatSeq = 0
const newChatToken = () => `new-chat-${Date.now()}-${++newChatSeq}`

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
  const [conversation,setConversation]=useState<Conversation>()
  /** The chat as of now, so a queued message goes into the chat that it was written for. */
  const conversationNow=useRef<Conversation|undefined>(undefined)
  /** The new chat being written in; messages queued there share it so they land in one chat. Reset by opening or starting a chat. */
  const newChat=useRef<string|undefined>(undefined)
  const showConversation=(next:Conversation|undefined)=>{ conversationNow.current=next; if(next) newChat.current=undefined; setConversation(next) }
  const [listOpen,setListOpen]=useState(false)
  const [busy,setBusy]=useState(false)
  const draftKey=data.workspaceKey??''
  const workspaceNow=useRef(draftKey); workspaceNow.current=draftKey
  /** Messages waiting for a connection, of this workspace, kept in local storage so a remount or another workspace does not drop them. */
  const [queued,setQueued]=useState<QueuedItem[]>(()=>readChatQueue(draftKey))
  const queueNow=useRef<QueuedItem[]>(queued); queueNow.current=queued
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
  /** The composer as of now: a queued message never clears or overwrites something written later. */
  const draftNow=useRef(draft); draftNow.current=draft
  const filesNow=useRef(files); filesNow.current=files
  /** The consent of the composer switches as of now, read right before a queued message is sent. */
  const consent=useRef({web, tools, model, onDevice, grant:mine.grant, terms:toolTerms, models:data.models})
  consent.current={web, tools, model, onDevice, grant:mine.grant, terms:toolTerms, models:data.models}
  /** The "When offline" choice as of now: a message queued for that choice is not sent once it is taken back. */
  const behaviorNow=useRef<string|undefined>(data.settings?.models?.offlineBehavior)
  behaviorNow.current=data.settings?.models?.offlineBehavior
  /** Auto's provider list and task overrides as of now: a queued Auto message is not sent under a changed routing. */
  const autoNow=useRef({ priority: data.settings?.models?.providerPriority ?? [], overrides: data.settings?.models?.taskOverrides ?? {} })
  autoNow.current = { priority: data.settings?.models?.providerPriority ?? [], overrides: data.settings?.models?.taskOverrides ?? {} }

  function saveQueue(items:QueuedItem[], forWorkspace=draftKey) {
    const kept=writeChatQueue(forWorkspace, items)
    if(kept && workspaceNow.current===forWorkspace){ queueNow.current=items; setQueued(items) }
    return kept
  }
  function clearComposer() {
    setDraft(''); draftNow.current=''
    setFiles([]); filesNow.current=[]
    setError('')
  }
  /** A message whose request left but whose answer was never seen may already be in the chat: it is never sent again by itself. */
  function tellUnsure(items:QueuedItem[], message?:string) {
    setError(message??t('A queued message may have been sent before Solum stopped. It was not sent again; check the chat.'))
    const text=items.map(item=>item.delivery.text).join('\n')
    if(text && !draftNow.current && !filesNow.current.length){
      setDraft(text); draftNow.current=text
      if(items.length===1){ setFiles(items[0]!.delivery.files); filesNow.current=items[0]!.delivery.files }
    }
  }
  function dropUnsure(workspaceKey:string) {
    const stored=readChatQueue(workspaceKey)
    const unsure=stored.filter(item=>item.delivery.sending)
    if(!unsure.length) return
    const rest=stored.filter(item=>!item.delivery.sending)
    writeChatQueue(workspaceKey, rest)
    if(workspaceNow.current===workspaceKey){ queueNow.current=rest; setQueued(rest); tellUnsure(unsure) }
  }
  /**
   * The switches of the composer as they are now, right before a queued message is sent. "Only on this computer" now
   * sends it with the on-device model and no web or tools (null when no on-device model can answer). Unchecking web
   * or tools, or a new tools grant, takes that consent away.
   */
  function consented(delivery:Delivery):Delivery | null {
    const now=consent.current
    let {webModel,toolsModel,toolsGrant,modelId}=delivery
    if(now.onDevice){
      const local=localModelFor(now.models)
      if(!local) return null
      return {...delivery, modelId:local, onDevice:true, webModel:undefined, toolsModel:undefined, toolsGrant:undefined, offline:true}
    }
    const webOk=!!webModel && !delivery.onDevice && now.web && now.model===webModel && (WEB_MODELS as readonly string[]).includes(webModel)
    const toolsOk=!!toolsModel && !delivery.onDevice && now.tools && now.model===toolsModel && toolsGrant===now.grant && now.terms===JSON.stringify([toolsModel,now.grant])
    if(!webOk){ webModel=undefined }
    if(!toolsOk){ toolsModel=undefined; toolsGrant=undefined }
    return {...delivery, modelId, webModel, toolsModel, toolsGrant}
  }

  /**
   * Sends one message and adds the answer to the chat that is open, when it is the one it was written for.
   * `restore` (a message written just now, not queued) puts the text back into an empty composer when it fails.
   */
  async function deliver(delivery:Delivery,{restore=true,conversationId,onScreen=true}:{restore?:boolean;conversationId?:string;onScreen?:boolean}={}):Promise<{outcome:'ok'|'failed'|'uncertain'|'cancelled';conversation?:Conversation}> {
    const {text,files:sent,modelId,onDevice:here,webModel,toolsModel,toolsGrant,offline}=delivery
    const previous=shown.current
    if(onScreen) showMessages([...previous,{text,files:sent.map(f=>f.name),onDevice:here}])
    setBusy(true)
    setError('')
    try {
      let result=await api.chat(text,modelId,sent.map(f=>f.id),here,conversationId,...(webModel||toolsModel?[webModel,...(toolsModel?[toolsModel,toolsGrant??'']:[])]:[]))
      while(result.waiting) {
        const call=result.waiting
        const approved=await new Promise<boolean|undefined>(decide=>setAsking({call,decide}))
        setAsking(undefined)
        if(approved===undefined) { void api.dropCall(call.id).catch(()=>{}); return {outcome:'cancelled'} }
        result=await api.decideCall(call.id,approved)
      }
      if(onScreen && (conversationNow.current?.id??undefined)===(conversationId??undefined)){
        showConversation(result.conversation)
        showMessages([...shown.current,{text:result.reply,model:result.modelUsed,context:result.contextSnippets,rationale:result.routing?.reason,rules:result.rules,web:result.web,tools:result.tools,offline}])
        if(result.evaluatedDashboard||result.generatedDashboard){
          setGenerated(result.evaluatedDashboard??undefined)
          setDashboardId(result.evaluatedDashboard?.dashboard.id??result.generatedDashboard?.id)
          openInspector?.()
        }
      }
      await refresh()
      return {outcome:'ok',conversation:result.conversation}
    } catch(e) {
      if(onScreen && (conversationNow.current?.id??undefined)===(conversationId??undefined)) showMessages(previous)
      // Nothing from solumd proves that a queued message was not kept: the model may have answered before a later
      // error (or the answer may have been lost). So a failure of a queued send is always unsure and never retried
      // by itself; only a message typed right now is put back for the user.
      const outcome:'failed'|'uncertain'=restore ? 'failed' : 'uncertain'
      if(restore && !draftNow.current && !filesNow.current.length){ setDraft(text); draftNow.current=text; setFiles(sent); filesNow.current=sent }
      const reason=errorMessage(e)
      // A CLI or a service that cannot reach the network says so in words of its own. Say what it means here.
      setError(outcome==='uncertain' && !restore ? t('Solum did not answer whether this queued message was sent. It was not sent again; check the chat.')
        : !onlineNow.current&&connectionFailure.test(reason) ? t('You’re offline, so {model} could not answer. Wait for the connection or switch to an on-device model.',{model:modelName(modelId??model)}) : reason)
      if(toolsModel) mine.look()
      return {outcome}
    } finally {setBusy(false)}
  }

  /**
   * Queued messages go one after another as soon as the connection is back. Each keeps the chat and model it was
   * written for, and the current web/tools consent is checked before it leaves. A failed one stays for the next time;
   * one that may already have been delivered is never sent again by itself.
   */
  async function flushQueue(workspaceKey=draftKey) {
    if(flushing.has(workspaceKey)) return
    flushing.add(workspaceKey)
    try {
      for(;;) {
        if(!onlineNow.current || workspaceNow.current!==workspaceKey) break
        const stored=readChatQueue(workspaceKey)
        if(!stored.length) break
        const item=stored[0]!
        if(item.delivery.sending) {
          const rest=stored.slice(1)
          writeChatQueue(workspaceKey, rest)
          if(workspaceNow.current===workspaceKey){ queueNow.current=rest; setQueued(rest); tellUnsure([item]) }
          break
        }
        // The "When offline" choice was taken back (e.g. to "Just tell me"): queued messages are not sent on its word.
        if(behaviorNow.current!=='queue'){
          if(workspaceNow.current===workspaceKey) setError(t('Queued messages are waiting because “When offline” is no longer “Queue until online”. Switch it back or remove them.'))
          break
        }
        // The queue after this item, as stored now (also used before sending for refusals).
        const pendingAfter=()=>readChatQueue(workspaceKey).filter(it=>it.key!==item.key)
        // An Auto message was queued under a provider list and task overrides that were changed since: it is not
        // sent under routing the user did not choose for it.
        if(item.delivery.modelId==='auto' && item.delivery.autoRouting){
          const now=autoNow.current, frozen=item.delivery.autoRouting
          const liveOverrides=now.overrides as Record<string,string>
          const keys=['chat','coding','analysis','quick_lookup','local_private']
          const same=JSON.stringify(frozen.priority)===JSON.stringify(now.priority) && keys.every(key=>(frozen.overrides[key]??'')===(liveOverrides[key]??''))
          if(!same){
            const rest=pendingAfter()
            writeChatQueue(workspaceKey, rest)
            if(workspaceNow.current===workspaceKey){
              queueNow.current=rest; setQueued(rest)
              tellUnsure([{...item,delivery:{...item.delivery,sending:false}}],t('Auto’s provider list or per-task overrides changed after this message was queued, so it was not sent. Send it again to use the new Auto settings.'))
            }
            break
          }
        }
        const effective=consented(item.delivery)
        // "Only on this computer" was turned on and no on-device model can answer: it stays queued and goes nowhere.
        if(!effective){
          if(workspaceNow.current===workspaceKey) setError(t('You chose “Only on this computer”, and no on-device model is available to answer. Switch it off or choose an on-device model.'))
          break
        }
        // The mark that the request may be leaving has to be kept before anything is sent: otherwise a stop in the middle
        // would look like "not sent yet" and send it again.
        const marked=writeChatQueue(workspaceKey, [{...item,delivery:{...effective,sending:true}},...stored.slice(1)])
        if(!marked){
          if(workspaceNow.current===workspaceKey) setError(t('Solum could not keep the queued message on this computer, so it was not sent. Make room and try again.'))
          break
        }
        if(workspaceNow.current===workspaceKey){ queueNow.current=readChatQueue(workspaceKey); setQueued(queueNow.current) }
        const target=effective.conversationId
        const onScreen=(conversationNow.current?.id??undefined)===target
        const {outcome,conversation}=await deliver(effective,{restore:false,conversationId:target,onScreen})
        const after=readChatQueue(workspaceKey).filter(it=>it.key!==item.key)
        if(outcome==='ok') {
          // Messages written in the same new chat now go into the chat this one started.
          const chatId=conversation?.id
          const next=!item.delivery.conversationId && item.delivery.newChat && chatId
            ? after.map(it=>it.delivery.newChat===item.delivery.newChat && !it.delivery.conversationId ? {...it,delivery:{...it.delivery,conversationId:chatId,newChat:undefined}} : it)
            : after
          writeChatQueue(workspaceKey, next)
          if(workspaceNow.current===workspaceKey){ queueNow.current=next; setQueued(next) }
          continue
        }
        if(outcome==='uncertain') {
          // The request may have reached solumd before the answer was lost: take it out of the queue and say so.
          writeChatQueue(workspaceKey, after)
          if(workspaceNow.current===workspaceKey){
            queueNow.current=after; setQueued(after)
            tellUnsure([{key:item.key,delivery:{...effective,sending:false}}],t('Solum did not answer whether this queued message was sent. It was not sent again; check the chat.'))
          }
          break
        }
        // The user stopped the tool call, so nothing was kept.
        writeChatQueue(workspaceKey, after)
        if(workspaceNow.current===workspaceKey){ queueNow.current=after; setQueued(after) }
        break
      }
    } finally { flushing.delete(workspaceKey) }
  }
  const queueWorkspace=useRef(draftKey)
  useEffect(()=>{
    if(queueWorkspace.current===draftKey) return
    queueWorkspace.current=draftKey
    queueNow.current=readChatQueue(draftKey); setQueued(queueNow.current)
  },[draftKey])
  useEffect(()=>{
    dropUnsure(draftKey)
    if(onlineNow.current) void flushQueue(draftKey)
    // On enter and when the connection or the workspace changes; a failed message waits for the connection to come back.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[online,draftKey])

  function send(text:string) {
    const message=text.trim()
    if(!message||locked) return
    const base:Delivery={text:message,files,workspaceKey:draftKey,modelId:picked||undefined,onDevice,...(web&&{webModel:model}),...(tools&&{toolsModel:model,toolsGrant:mine.grant})}
    if(!online&&chatNeedsConnection(data.models,{model,onDevice,priority:data.settings.models.providerPriority,overrides:data.settings.models.taskOverrides,task:taskOfMessage(message)})) {
      const behavior=data.settings.models.offlineBehavior
      if(behavior==='local') {
        const local=localModelFor(data.models)
        if(!local) { setError(t('You’re offline, and no on-device model is available to answer instead. Switch to an on-device model, or choose what happens offline in Settings > Models.')); return }
        const conversationId=conversationNow.current?.id
        clearComposer()
        void deliver({...base,files,modelId:local,onDevice:true,webModel:undefined,toolsModel:undefined,toolsGrant:undefined,offline:true},{conversationId})
        return
      }
      if(behavior==='queue') {
        // Fix everything now: the model that is shown, the chat that is open (or this new chat), the consent that is on,
        // and for Auto the provider list and overrides it may ask.
        const target=conversationNow.current?.id
        const frozenModel=picked||defaultModel||undefined
        const delivery:Delivery={...base,files,workspaceKey:draftKey,modelId:frozenModel,...(target?{conversationId:target}:{newChat:newChat.current??(newChat.current=newChatToken())}),
          ...(frozenModel==='auto'&&{autoRouting:{priority:[...autoNow.current.priority],overrides:{...autoNow.current.overrides}}})}
        const key=Math.max(0,...queueNow.current.map(item=>item.key))+1
        // If this computer will not keep the queue, the message stays in the composer: nothing is lost on a remount.
        if(!saveQueue([...queueNow.current,{key,delivery}])){
          setError(t('Solum could not keep the queued message on this computer, so it was not sent. Make room and try again.'))
          return
        }
        clearComposer()
        return
      }
      setError(t('You’re offline, and {model} needs a connection. Switch to an on-device model, or choose what happens offline in Settings > Models.',{model:modelName(model)}))
      return
    }
    const conversationId=conversationNow.current?.id
    clearComposer()
    void deliver(base,{conversationId})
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
          <WifiOff size={16} aria-hidden="true"/>
          <div className="min-w-0 flex-1">
            <span>{t('{count} messages are waiting for a connection. They will be sent when you are back online.',{count:queued.length})}</span>
            <ul>
              {queued.map(item=><li key={item.key} className="flex items-center gap-2">
                <span className="truncate">{item.delivery.text}</span>
                <button type="button" className="btn" aria-label={t('Remove queued message: {text}',{text:item.delivery.text})} onClick={()=>saveQueue(queueNow.current.filter(other=>other.key!==item.key))}>{t('Remove')}</button>
              </li>)}
            </ul>
          </div>
          <button type="button" className="btn" onClick={()=>saveQueue([])}>{t('Remove queued messages')}</button></div>}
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
