import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ArrowUp, CalendarDays, File, Folder, History, Image, LoaderCircle, MessageSquarePlus, Monitor, Paperclip, Search, VenetianMask, X } from 'lucide-react'
import { useI18n, type MessageKey } from '../i18n'
import { said, saidFirst } from '../i18n/said'
import { LOCAL_TEXTS, PICK_TEXTS } from '../../../../packages/core/src/texts'
import { type AttachmentMeta, type Conversation, type ConversationTurn, type EvaluatedDashboard, type ToolCall } from '../api'
import { useApi } from '../workspace'
import { insteadText } from '../limits'
import { Disclosure, Mark, errorMessage, type ViewProps } from './ui'
import { useUploads } from './uploads'
import { ModelPicker, OnDeviceSwitch } from './ModelPicker'
import { DashboardPicker } from './Dashboard'
import { chatOrigins } from './ChatImport'
import { useHeldWords } from './Incognito'
import { ConversationList } from './ConversationList'
import { CopyButton, Markdown } from './Markdown'
import { RulesUsed } from './RulesUsed'
import { AnswerSources } from './TurnHelp'
import { AllowCall, ToolsUsed, useMyTools } from './ChatTools'
import { pressed } from '../shortcuts'
import { WEB_MODELS } from '../../../../packages/core/src/captions/captions'
import { readChatDraft, writeChatDraft } from '../chatDraft'

const prompts = [
  {icon:Monitor,label:'Build a live dashboard',message:'Build a live dashboard for active projects'},
  {icon:CalendarDays,label:'Plan my week',message:'Plan my week around upcoming tasks and events'},
  {icon:Search,label:'Search memory',message:'Search memory for recent project notes'}
] as const satisfies readonly {icon:unknown;label:MessageKey;message:MessageKey}[]
type Message = {text:string; model?:string; files?:string[]; context?:string[]; routing?:ConversationTurn['routing']; rules?:number[]; web?:ConversationTurn['web']; tools?:ConversationTurn['tools']; onDevice?:boolean}

/** What the command palette asked for: the chat with this id, or a new one. */
export type ChatIntent = {id?:string; incognito?:true}

export function HomeView({data,refresh,picked,defaultModel,selectModel,visible,intent,onIntentDone,inspector,openInspector}:ViewProps & {
  intent?:ChatIntent; onIntentDone?:()=>void
  /** The model for this chat only. Empty follows the default of the workspace. */
  picked:string; defaultModel:string; selectModel:(id:string)=>void; visible:boolean
}) {
  const api = useApi()
  const { t, locale } = useI18n()
  const [messages,setMessages]=useState<Message[]>([])
  const [conversation,setConversation]=useState<Conversation>()
  const [listOpen,setListOpen]=useState(false)
  const [busy,setBusy]=useState(false)
  const draftKey=data.workspaceKey??''
  // Incognito for all of Solum, or only for this chat. Whatever is typed or attached then is never put away, here or in solumd.
  const session=data.incognito?.session, [alsoSecret,setAlsoSecret]=useState(false), secret=!!session||alsoSecret||!!conversation?.incognito
  const [reads,setReads]=useState(true), mayRead=reads&&(session?.reads??true), words=useHeldWords(), [ending,setEnding]=useState(false), [note,setNote]=useState('')
  // What was saved before the session waits there. It is not the user's present text.
  const [draft,setDraft]=useState(()=>secret?'':readChatDraft(draftKey))
  const wasSecret=useRef(secret), inSession=useRef(!!session), before=useRef(''), period=useRef(0)
  const draftKeySeen=useRef(draftKey)
  useEffect(()=>{
    // A workspace is another place, even when the view stays open: never carry one's draft into another.
    if(draftKeySeen.current!==draftKey){ draftKeySeen.current=draftKey;wasSecret.current=secret;inSession.current=!!session;before.current='';setDraft(secret?'':readChatDraft(draftKey));return }
    if(inSession.current&&!session) {
      // It is over, here or in another window, and so is all that belonged to it. Text from before it stays.
      inSession.current=wasSecret.current=false;period.current++
      const next=draft&&draft===before.current?draft:readChatDraft(draftKey)
      writeChatDraft(draftKey,next)
      setDraft(next);setMessages([]);setConversation(undefined);setFiles([]);setAlsoSecret(false);setEnding(false);setError('');forbid()
      return
    }
    inSession.current=!!session
    if(secret) {
      // What is in the field from before goes on only in the field.
      if(!wasSecret.current) { wasSecret.current=true;before.current=draft;writeChatDraft(draftKey,'') }
      return
    }
    wasSecret.current=false
    // While a message is on its way, the saved draft stays: a stop before it reached Solum leaves it to come back.
    if(busy) return
    writeChatDraft(draftKey,draft)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[draftKey,draft,busy,secret,!!session])
  const [onDevice,setOnDevice]=useState(false)
  // The model that may search the web in this chat. It ends with the chat, the model and the switch, and coming back is no new yes.
  const [webFor,setWebFor]=useState<string>()
  const model=picked||defaultModel, canSearch=!onDevice&&WEB_MODELS.includes(model), web=canSearch&&webFor===model
  // The same for the tools of the user, which only exist when some are switched on.
  const mine=useMyTools('chat',visible), hasTools=!!mine.names.length, toolTerms=JSON.stringify([model,mine.grant]), [toolsFor,setToolsFor]=useState<string>()
  const canUseTools=!secret&&!onDevice&&hasTools&&model!=='solum-local', tools=canUseTools&&toolsFor===toolTerms
  // Other tools need another yes, also when these come back.
  useEffect(()=>setToolsFor(undefined),[mine.grant])
  const forbid=()=>{ setWebFor(undefined);setToolsFor(undefined) }
  useEffect(forbid,[api,model,onDevice,secret])
  /** The call that waits, and what ends the waiting. */
  const [asking,setAsking]=useState<{call:ToolCall; decide:(approved?:boolean)=>void}>()
  const waitingCall=useRef(asking);waitingCall.current=asking
  useEffect(()=>()=>waitingCall.current?.decide(),[api])
  const [error,setError]=useState('')
  const [files,setFiles]=useState<AttachmentMeta[]>([])
  const [generated,setGenerated]=useState<EvaluatedDashboard>()
  const [dashboardId,setDashboardId]=useState<string>()
  const uploads=useUploads(file=>setFiles(list=>[...list,file]),undefined,secret)
  /** One that solumd holds only in its memory has no place in the workspace. */
  const isHeld=(file:AttachmentMeta)=>file.relativePath===''
  const drop=(file:AttachmentMeta)=>{ if(isHeld(file)) void api.dropUpload(file.id).catch(()=>{}) }
  useEffect(()=>{
    const wrong=files.filter(file=>isHeld(file)!==secret)
    if(!wrong.length) return
    wrong.forEach(drop)
    setFiles(list=>list.filter(file=>isHeld(file)===secret))
    setError(t('Files stay with the kind of chat that they were attached for, so they were taken out. Attach them again.'))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[files,secret])
  const fileInput=useRef<HTMLInputElement>(null)
  const chat=useRef<HTMLDivElement>(null)
  const composer=useRef<HTMLTextAreaElement>(null)
  /** The chat that is being opened. Only the newest wish counts, so an answer that comes late changes nothing. */
  const [opening,setOpening]=useState<string>()
  const wish=useRef(0)
  /** A saved chat can be read, and nothing can be added to it while this is incognito. */
  const readOnly=secret&&!!conversation&&!conversation.incognito
  const locked=busy||!!uploads.pending||!!opening||readOnly
  /** Whether something is written, attached or still uploading, as of the last render. `open` waits, so its own values are old by then. */
  const waiting=useRef(false)
  waiting.current=!!(draft.trim()||files.length||uploads.pending)
  const boards=data.evaluatedDashboards
  const allBoards=generated&&!boards.some(b=>b.dashboard.id===generated.dashboard.id)?[generated,...boards]:boards

  useEffect(()=>{
    if(visible&&chat.current) chat.current.scrollTop=chat.current.scrollHeight
  },[messages,asking,visible])

  async function send(text:string) {
    const message=text.trim()
    if(!message||locked) return
    const previous=messages, began=period.current
    setMessages([...messages,{text:message,files:files.map(f=>f.name),onDevice}])
    setBusy(true)
    setError('')
    setDraft('')
    setFiles([])
    try {
      if(secret) {
        const answer=await api.chatIncognito({message,modelId:picked||undefined,attachmentIds:files.map(f=>f.id),onDevice,conversationId:conversation?.id,web:web?model:undefined,reads:mayRead})
        if(began!==period.current) return
        setConversation(answer.conversation)
        setMessages(list=>[...list,{text:answer.reply,model:answer.modelUsed,context:answer.contextSnippets,routing:answer.routing,rules:answer.rules,web:answer.web}])
        await refresh()
        return
      }
      let result=await api.chat(message,picked||undefined,files.map(f=>f.id),onDevice,conversation?.id,...(web||tools?[web?model:undefined,...(tools?[model,mine.grant]:[])]:[]))
      while(result.waiting) {
        const call=result.waiting
        const approved=await new Promise<boolean|undefined>(decide=>setAsking({call,decide}))
        setAsking(undefined)
        if(approved===undefined) { void api.dropCall(call.id).catch(()=>{}); return }
        result=await api.decideCall(call.id,approved)
      }
      setConversation(result.conversation)
      setMessages(list=>[...list,{text:result.reply,model:result.modelUsed,context:result.contextSnippets,routing:result.routing,rules:result.rules,web:result.web,tools:result.tools}])
      if(result.evaluatedDashboard||result.generatedDashboard){
        setGenerated(result.evaluatedDashboard??undefined)
        setDashboardId(result.evaluatedDashboard?.dashboard.id??result.generatedDashboard?.id)
        openInspector?.()
      }
      await refresh()
    } catch(e) {
      // What was asked in a session that is over does not come back into a field that is saved.
      if(began!==period.current) return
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
    // What waits in the field was written in incognito, so a new chat never loosens that.
    setAlsoSecret(secret&&waiting.current);setEnding(false);setNote('')
    setMessages([]);setConversation(undefined);forbid();setError('');selectModel('');composer.current?.focus()
  }
  /** Of this one chat. A session is left at the top. */
  async function end() {
    if(!conversation||busy) return
    try {
      const {discarded}=await api.deleteConversation(conversation.id)
      startNew()
      if(discarded) setNote(t('Discarded: {what}',{what:words(discarded)}))
      await refresh()
    } catch(e) { setEnding(false);setError(errorMessage(e)) }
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
    setAlsoSecret(secret&&waiting.current);setEnding(false);setNote('')
    setConversation(result.conversation);forbid()
    // One that was imported can lack the question or the answer.
    setMessages(result.turns.flatMap(turn=>[
      ...(turn.imported&&!turn.message&&!turn.files.length?[]:[{text:turn.message,files:turn.files.map(f=>f.name),onDevice:turn.onDevice}]),
      ...(turn.imported&&!turn.reply&&!turn.context.length?[]:[{text:turn.reply,model:turn.modelUsed,context:turn.context,routing:turn.routing,rules:turn.rules,web:turn.web,tools:turn.tools}])]))
    // What waits in the field was written for this computer only, so opening a chat never loosens that.
    const keep=waiting.current
    setOnDevice(on=>result.conversation.onDevice||(on&&keep));selectModel(result.conversation.modelId??'')
  }
  useEffect(()=>{
    if(!intent) return
    // The same as for the buttons: not while an answer or a file is on its way.
    if(!busy&&!uploads.pending) {
      if(intent.id) void open(intent.id)
      else { startNew();if(intent.incognito) setAlsoSecret(true) }
    }
    onIntentDone?.()
    // It is done once, when it arrives.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[intent])
  const modelName=(id:string)=>data.models.find(o=>o.id===id)?.name??id
  const empty=!messages.length
  const alone=model==='solum-local'
  const withheld=!onDevice&&messages.some(m=>m.onDevice)
  return <div className="home-view" hidden={!visible}>
      <div className="home-actions">
        {conversation && <h2 className="truncate me-auto">{conversation.title}</h2>}
        {secret && !readOnly && <span className="chip"><VenetianMask/>{t('Incognito')}</span>}
        {conversation?.incognito && !ending && <button className="btn" disabled={busy} onClick={()=>setEnding(true)}>{t('End and discard')}</button>}
        <button className="icon" title={t('Chats')} aria-label={t('Chats')} aria-expanded={listOpen} onClick={()=>setListOpen(!listOpen)}><History/></button>
        <button className="icon" disabled={busy||!!uploads.pending} title={t('New chat')} aria-label={t('New chat')} onClick={startNew}><MessageSquarePlus/></button>
      </div>
      {ending && conversation && <div role="group" aria-label={t('End and discard')} className="warning rounded-lg p-3 mx-4 space-y-2">
        <p>{t('Discard “{title}” with its messages and files? It is saved nowhere, so it cannot be brought back.',{title:conversation.title})}</p>
        <div className="actions"><button className="btn" autoFocus onClick={()=>setEnding(false)}>{t('Cancel')}</button><button className="btn danger" onClick={()=>void end()}>{t('Discard')}</button></div>
      </div>}
      {note && <p className="muted px-4" role="status">{note}</p>}
      {listOpen && <ConversationList held={data.incognito?.chats} session={!!session} workspace={data.workspaceDir} forest={data.forestTakes==='asked'} current={conversation} opening={opening} disabled={busy||!!uploads.pending} open={id=>void open(id)} close={()=>setListOpen(false)} changed={(id,next)=>{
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
            {!!m.context?.length&&<Disclosure title={t('Context ({count})',{count:m.context.length})}>
              {m.context.map((c,j)=><p key={j} className="mt-2 break-words">{c}</p>)}</Disclosure>}
          </article>:<div key={i} className="message-user">
            {m.text}{m.files?.map((f,j)=><div key={j} className="muted mt-1">{f}</div>)}
          </div>})}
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
                <button type="button" aria-label={t('Remove {item}',{item:f.name})} onClick={()=>{drop(f);setFiles(list=>list.filter(item=>item.id!==f.id))}}><X/></button>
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
            <label className="flex items-center gap-2 text-xs" title={t(session?'All of Solum is incognito. Leave that at the top.':conversation&&!conversation.incognito&&!alsoSecret?'A saved chat cannot become incognito. Start a new one.':'This chat is saved nowhere, and ends when you end it or when Solum stops.')}><input type="checkbox" checked={secret} disabled={busy||!!opening||!!session||!!conversation?.incognito||!!conversation&&!alsoSecret} onChange={e=>setAlsoSecret(e.target.checked)}/>{t('Incognito')}</label>
            {secret&&<label className="flex items-center gap-2 text-xs"><input type="checkbox" checked={mayRead} disabled={busy||session?.reads===false} onChange={e=>setReads(e.target.checked)}/>{t('Use my memory and records')}</label>}
            <button className="send" disabled={locked||!draft.trim()} aria-label={t('Send message')}><ArrowUp/></button>
          </div>
        </form>
        {readOnly&&<p className="muted text-xs mt-2" role="status">{t('This chat is saved, so it cannot go on in incognito. Start a new one.')} <button type="button" className="btn" disabled={busy||!!uploads.pending} onClick={startNew}>{t('New chat')}</button></p>}
        {secret&&!readOnly&&<p className="muted text-xs mt-2">{t(session?'This chat is only in the memory of solumd until you leave incognito.':'This chat is only in the memory of solumd, until you end it or Solum stops. The rest of Solum goes on as always, also the capture of other windows.')} {t('Of each request, Solum notes only the time, how long it took, the model, where that runs, the tokens, the cost and how it ended. What the provider of the model keeps is its own matter.')}</p>}
        {!empty&&!readOnly&&<p className="muted text-xs mt-2">{t(alone?'Solum Local looks only at your message, not at the chat before it.':withheld?'Earlier messages of this chat go along with yours, except the ones that you kept on this computer.':'Earlier messages of this chat go along with yours.')}</p>}
        {web&&<p className="muted text-xs mt-2">{t('{model} searches the web with what you write in this chat. Your notes, files and earlier answers are not part of the search.',{model:modelName(model)})}</p>}
        {tools&&<p className="muted text-xs mt-2">{t('{model} chooses tools from what you write in this chat. Your notes, files and earlier answers are not part of it, but what a tool answers is.',{model:modelName(model)})} <span className="break-words">{mine.names.join(' · ')}</span></p>}
        {(error||uploads.error)&&<p role="alert">{error||uploads.error}</p>}
        {empty&&<div className="prompts">
          {prompts.filter(({label})=>!secret||label!=='Build a live dashboard').map(({icon:Icon,label,message})=><button key={label} disabled={locked} title={t(message)} onClick={()=>send(t(message))}><Icon/>{t(label)}</button>)}
        </div>}
      </div>
    {inspector&&createPortal(<DashboardPicker key={dashboardId} boards={allBoards} records={data.records} initialId={dashboardId}/>,inspector)}
    {visible&&!inspector&&<div className="px-6 pb-4"><Disclosure title={t('Live Dashboard')}>
      <DashboardPicker key={dashboardId} boards={allBoards} records={data.records} initialId={dashboardId}/>
    </Disclosure></div>}
  </div>
}
