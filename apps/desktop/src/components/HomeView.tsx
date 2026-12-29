import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ArrowUp, CalendarDays, File, Folder, History, Image, LoaderCircle, MessageSquarePlus, Monitor, Paperclip, Search, X } from 'lucide-react'
import { useI18n, type MessageKey } from '../i18n'
import { errorText, said, saidFirst, whyText } from '../i18n/said'
import { inEnglish, LOCAL_TEXTS, PICK_TEXTS } from '../../../../packages/core/src/texts'
import { type AttachmentMeta, type Conversation, type ConversationTurn, type Effort, type EvaluatedDashboard, type LiveActivity as LiveActivityData, type QueuedMessage, type ToolCall } from '../api'
import { useApi } from '../workspace'
import { insteadText } from '../limits'
import { Disclosure, Mark, errorMessage, type ViewProps } from './ui'
import { useUploads } from './uploads'
import { EffortPicker, ModelPicker, OnDeviceSwitch, ProfilePicker } from './ModelPicker'
import { effortsFor, MODE_NAMES } from '../modelChoice'
import { DEFAULT_PROFILE, lastProfile, profileEffects, profileName } from '../profiles'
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
import { readChatDraft, writeChatDraft } from '../chatDraft'

const prompts = [
  {icon:Monitor,label:'Build a live dashboard',message:'Build a live dashboard for active projects'},
  {icon:CalendarDays,label:'Plan my week',message:'Plan my week around upcoming tasks and events'},
  {icon:Search,label:'Search memory',message:'Search memory for recent project notes'}
] as const satisfies readonly {icon:unknown;label:MessageKey;message:MessageKey}[]
/** How often a chat with messages that wait is read again. */
const LOOK_MS = 3000
type Message = {text:string; model?:string; files?:string[]; context?:string[]; routing?:ConversationTurn['routing']; rules?:number[]; web?:ConversationTurn['web']; tools?:ConversationTurn['tools']; onDevice?:boolean; profile?:ConversationTurn['profile']; imported?:true}

/** What the command palette asked for: the chat with this id, or a new one. */
export type ChatIntent = {id?:string}

export function HomeView({data,refresh,picked,defaultModel:workspaceModel,selectModel,visible,intent,onIntentDone,inspector,openInspector,activity}:ViewProps & {
  intent?:ChatIntent; onIntentDone?:()=>void
  /** The model for this chat only. Empty follows the default of the workspace. */
  picked:string; defaultModel:string; selectModel:(id:string)=>void; visible:boolean
  activity?:LiveActivityData
}) {
  const api = useApi()
  const { t, locale } = useI18n()
  const [messages,setMessages]=useState<Message[]>([])
  const [conversation,setConversation]=useState<Conversation>()
  /** What was written in this chat and is not sent yet. */
  const [queue,setQueue]=useState<QueuedMessage[]>([])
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
  // The one that is chosen here counts, and it is always on the screen. An earlier chat brings its own along.
  const [profileId,setProfileId]=useState(()=>lastProfile.get(draftKey))
  const profile=profileId===DEFAULT_PROFILE?undefined:data.profiles.find(({id})=>id===profileId), noProfile=profileId!==DEFAULT_PROFILE&&!profile
  const defaultModel=profile?.defaultModel??workspaceModel, terms=JSON.stringify([profileId,profile?.digest])
  const [wantsHere,setOnDevice]=useState(false), onDevice=wantsHere||!!profile?.onDeviceOnly
  // The model that may search the web in this chat. It ends with the chat, the profile, the model and the switch, and coming back is no new yes.
  const [webFor,setWebFor]=useState<string>()
  // Apart from the model, and like it only for this chat.
  const [effort,setEffort]=useState<Effort|''>('')
  const model=picked||defaultModel, level=effort&&effortsFor(data.models,model).includes(effort)?effort:undefined, canSearch=!onDevice&&profile?.webSearch!==false&&WEB_MODELS.includes(model), webTerms=model+terms, web=canSearch&&webFor===webTerms
  // The same for the tools of the user, which only exist when some are switched on.
  const mine=useMyTools('chat',visible&&!noProfile,profile), hasTools=!!mine.names.length, toolTerms=JSON.stringify([model,mine.grant,terms]), [toolsFor,setToolsFor]=useState<string>()
  const canUseTools=!onDevice&&hasTools&&model!=='solum-local', tools=canUseTools&&toolsFor===toolTerms
  // Other tools need another yes, also when these come back.
  useEffect(()=>setToolsFor(undefined),[mine.grant])
  const forbid=()=>{ setWebFor(undefined);setToolsFor(undefined) }
  useEffect(forbid,[api,model,onDevice,terms])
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
  const locked=busy||!!uploads.pending||!!opening||noProfile
  /** Whether something is written, attached or still uploading, as of the last render. `open` waits, so its own values are old by then. */
  const waiting=useRef(false)
  waiting.current=!!(draft.trim()||files.length||uploads.pending)
  const boards=data.evaluatedDashboards
  const allBoards=generated&&!boards.some(b=>b.dashboard.id===generated.dashboard.id)?[generated,...boards]:boards

  useEffect(()=>{
    if(visible&&chat.current) chat.current.scrollTop=chat.current.scrollHeight
  },[messages,queue,asking,visible])

  async function send(text:string) {
    const message=text.trim()
    if(!message||locked) return
    const previous=messages
    const under=profile&&{id:profile.id,name:profile.name,digest:profile.digest}
    setMessages([...messages,{text:message,files:files.map(f=>f.name),onDevice,profile:under}])
    setBusy(true)
    setError('')
    setDraft('')
    setFiles([])
    try {
      const more:[web?:string,tools?:string,grant?:string,effort?:Effort,profile?:typeof profile]
        =profile?[web?model:undefined,tools?model:undefined,tools?mine.grant:undefined,level,profile]:level?[web?model:undefined,tools?model:undefined,tools?mine.grant:undefined,level]:tools?[web?model:undefined,model,mine.grant]:web?[model]:[]
      let result=await api.chat(message,picked||undefined,files.map(f=>f.id),onDevice,conversation?.id,...more)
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
      setMessages(list=>[...list,{text:result.reply,model:result.modelUsed,context:result.contextSnippets,routing:result.routing,rules:result.rules,web:result.web,tools:result.tools,profile:under}])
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
      // The profile can be another one by now. What was written is still there.
      if(profile&&(e as {status?:number}).status===409) void refresh()
    } finally {setBusy(false)}
  }
  /** For this chat and the new ones after it. A model that was picked under another profile is no choice for this one. */
  function selectProfile(id:string) {
    setProfileId(id);lastProfile.set(draftKey,id);selectModel('');setEffort('');forbid();setError('')
    if(data.profiles.find(one=>one.id===id)?.onDeviceOnly) keepHere()
  }
  /** What the user has typed or attached stays, here and in open. */
  function startNew() {
    wish.current++;setOpening(undefined)
    setMessages([]);setQueue([]);setConversation(undefined);forbid();setError('');selectModel('');setEffort('');composer.current?.focus()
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
    setConversation(result.conversation);forbid();setProfileId(result.conversation.profile?.id??DEFAULT_PROFILE)
    show(result)
    // What waits in the field was written for this computer only, so opening a chat never loosens that.
    const keep=waiting.current
    setOnDevice(on=>result.conversation.onDevice||(on&&keep));selectModel(result.conversation.modelId??'');setEffort('')
  }
  function show(result:Awaited<ReturnType<typeof api.conversation>>) {
    setQueue(result.queue??[])
    // One that was imported can lack the question or the answer.
    setMessages(result.turns.flatMap(turn=>[
      ...(turn.imported&&!turn.message&&!turn.files.length?[]:[{text:turn.message,files:turn.files.map(f=>f.name),onDevice:turn.onDevice,profile:turn.profile,imported:turn.imported}]),
      ...(turn.imported&&!turn.reply&&!turn.context.length?[]:[{text:turn.reply,model:turn.modelUsed,context:turn.context,routing:turn.routing,rules:turn.rules,web:turn.web,tools:turn.tools,profile:turn.profile}])]))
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
  /** Off wins: what waits in this chat does not leave this computer after that. */
  function stayHere(on:boolean) {
    setOnDevice(on)
    if(on) keepHere()
  }
  function keepHere() {
    if(!queued) return
    const mine=wish.current
    void api.holdChat(queued).then(result=>{ if(wish.current===mine) setQueue(result.queue) },e=>setError(errorMessage(e)))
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
  const empty=!messages.length&&!queue.length
  const modelName=(id:string)=>data.models.find(o=>o.id===id)?.name??id
  const nameOf=(id:string)=>id==='auto'?t('Auto'):modelName(id)
  const alone=model==='solum-local'
  const withheld=!onDevice&&messages.some(m=>m.onDevice)
  const elsewhere=messages.some(m=>!m.model&&!m.imported&&(m.profile?.id??DEFAULT_PROFILE)!==profileId)
  const nameNow=({id,name}:{id:string;name:string})=>data.profiles.find(now=>now.id===id)?.name??name
  return <div className="home-view" hidden={!visible}>
      <div className="home-actions">
        {conversation && <h2 className="truncate me-auto">{conversation.title}</h2>}
        <button className="icon" title={t('Chats')} aria-label={t('Chats')} aria-expanded={listOpen} onClick={()=>setListOpen(!listOpen)}><History/></button>
        <button className="icon" disabled={busy||!!uploads.pending} title={t('New chat')} aria-label={t('New chat')} onClick={startNew}><MessageSquarePlus/></button>
      </div>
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
            {m.profile && <p className="routing-rationale"><span>{t('Project profile')}</span> {nameNow(m.profile)}{!data.profiles.some(({id,digest})=>id===m.profile?.id&&digest===m.profile.digest)&&' · '+t('changed or deleted since')}</p>}
            {m.routing && <p className="routing-rationale"><span>{t(m.routing.mode?MODE_NAMES[m.routing.mode]:'Routing rationale')}</span> {whyText(m.routing,locale)}</p>}
            {instead && <p className="routing-rationale">{instead}</p>}
            {!!m.rules?.length&&<RulesUsed ids={m.rules} models={data.models}/>}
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
          <div className="flex flex-wrap gap-2 items-center">
            <input hidden multiple type="file" ref={fileInput} onChange={e=>{
              void uploads.add(Array.from(e.target.files??[]));e.target.value=''
            }}/>
            <button type="button" className="btn !px-2" disabled={busy||!!uploads.pending} title={t('Attach files or drop a folder')} aria-label={t('Attach files')} onClick={()=>fileInput.current?.click()}><Paperclip/></button>
            <ProfilePicker profiles={data.profiles} picked={profileId} goneName={conversation?.profile?.id===profileId?conversation.profile.name:undefined} disabled={busy||!!opening} onChange={selectProfile}/>
            <ModelPicker only={profile?.models} ofProfile={!!profile} models={data.models} label={t('Chat model')} picked={picked} defaultModel={defaultModel} disabled={busy||!!opening} onChange={selectModel}/>
            <EffortPicker models={data.models} modelId={model} picked={effort} disabled={busy||!!opening} onChange={setEffort}/>
            <OnDeviceSwitch checked={onDevice} disabled={busy||!!opening||!!profile?.onDeviceOnly} onChange={stayHere}/>
            <label className="flex items-center gap-2 text-xs" title={canSearch?undefined:t(profile?.webSearch===false?'No search of the web.':'Only Claude and Codex can search the web here.')}><input type="checkbox" checked={web} disabled={busy||!!opening||!canSearch} onChange={e=>setWebFor(e.target.checked?webTerms:undefined)}/>{t('Look it up on the web')}</label>
            <label className="flex items-center gap-2 text-xs" title={hasTools?undefined:t(profile?'This profile uses none of the tools that are switched on.':'Add an MCP server under Connections and switch a tool on first.')}><input type="checkbox" checked={tools} disabled={busy||!!opening||!canUseTools} onChange={e=>setToolsFor(e.target.checked?toolTerms:undefined)}/>{t('Use my tools')}</label>
            <button className="send" disabled={locked||!draft.trim()} aria-label={t('Send message')}><ArrowUp/></button>
          </div>
        </form>
        {noProfile&&<p role="alert">{t('This profile was deleted. Choose another one to go on. Nothing is sent until then.')}</p>}
        {profile&&<p className="muted text-xs mt-2 break-words"><strong>{profileName(profile,t)}</strong> {profileEffects(profile,data.models,t).join(' ')||t('Goes by Settings in everything that you see here.')}</p>}
        {!empty&&<p className="muted text-xs mt-2">{t(alone?'Solum Local looks only at your message, not at the chat before it.':withheld?'Earlier messages of this chat go along with yours, except the ones that you kept on this computer.':'Earlier messages of this chat go along with yours.')}{elsewhere&&!alone&&' '+t('What was written under another profile stays out.')}</p>}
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
