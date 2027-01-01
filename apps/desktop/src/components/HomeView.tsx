import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import { ArrowUp, CalendarDays, File, Folder, Image, LayoutDashboard, LoaderCircle, Monitor, Paperclip, VenetianMask, X } from 'lucide-react'
import { useI18n, type MessageKey } from '../i18n'
import { homeError, homeReason } from '../homeError'
import { type AttachmentMeta, type Bootstrap, type ConversationTurn, type Effort, type EvaluatedDashboard, type LiveActivity as LiveActivityData } from '../api'
import { useApi } from '../workspace'
import { Disclosure, errorMessage, type ViewProps } from './ui'
import { AssistantAvatar } from './AssistantIdentity'
import { assistantIdentity } from '../../../../packages/core/src/settings/assistantIdentity'
import { useUploads } from './uploads'
import { Part } from './Part'
import { HomeModelControls,availabilityOfChoice,providerOfChoice } from './HomeModelControls'
import { useLearnChoice } from './LearnConsent'
import { VoiceInput } from './VoiceInput'
import { isChoosing } from '../../../../packages/core/src/settings/settings'
import { isOllama,MODE_NAMES } from '../modelChoice'
import { DashboardPicker } from './Dashboard'
import { DashboardSummaryDisclosure, HomeDashboardFallback } from './DashboardSummaryDisclosure'
import { emptyLiveActivity, LiveActivity } from './LiveActivity'
import { chatOrigins } from './ChatImport'
import { OlderChatsWindow } from './OlderChats'
import {ChatAnswer,isNoAi} from './ChatAnswer'
import {AnswerRating} from './AnswerRating'
import {NO_AI_TEXTS} from '../../../../packages/core/src/models/noAi'
import { AskedOn, HomeTurn, KeptMessages, NextMessages, WhyNotSent } from './HomeTurn'
import { useMyTools } from './ChatTools'
import { isImeEvent } from '../commandPalette'
import { pressed } from '../shortcuts'
import {helpOf,offersTools,searchesWeb} from '../homeHelp'
import type {SourceDoor} from './ContextSources'
import { readChatDraft, writeChatDraft, readChatDraftPrivate } from '../chatDraft'
import { triedModel } from '../triedModel'
import { turnCount, useCanonicalHome, type HomeSnapshot } from '../useCanonicalHome'
import { isRunning, newestAsked, useDecision, useHomeSend, useLiveAnswer, useNextMessages, useTries, type Why } from '../useHomeTurn'
import { useChatScroll } from '../useChatScroll'
import { useForChat } from '../widgets'
import { PrivateModeButton, PrivateModeNote, privateNow } from './PrivateModeChoice'
import { ComposerModels, HomeTaskAccess, type TaskAccess } from './HomeTaskAccess'
import { FORGETTING_CLIS } from '../../../../packages/core/src/incognito/clis'
import { ContextMenuArea } from '../contextMenu'
import { messageMenuItems, quoted, taskFromText } from '../contextMenus'

const prompts = [
  {icon:Monitor,label:'Build a live dashboard',message:'Build a live dashboard for active projects'},
  {icon:CalendarDays,label:'Plan my week',message:'Plan my week around upcoming tasks and events'}
] as const satisfies readonly {icon:unknown;label:MessageKey;message:MessageKey}[]
type Message = {/** The number of its turn. */of?:number; privateMode?:true; text:string; model?:string; files?:string[]; context?:string[]; memoryContext?:ConversationTurn['memoryContext']; recordContext?:ConversationTurn['recordContext']; routing?:ConversationTurn['routing']; rules?:number[]; web?:ConversationTurn['web']; tools?:ConversationTurn['tools']; unfinished?:ConversationTurn['unfinished']; onDevice?:boolean; /** The paired device that asked it. */ device?:string; /** The saved turn that this answer is from. */ turn?:HomeSnapshot['turns'][number]}

type HomeProps = ViewProps & {
  /** The model for this chat only. Empty follows the default of the workspace. */
  picked:string; defaultModel:string; selectModel:(id:string)=>void; visible:boolean; inspectorOpen?:boolean
  activity?:LiveActivityData; openTaskRecord?:(id:string)=>Promise<unknown>|void;openSource?:SourceDoor;openModelSettings?:()=>void;/** The models of Ollama, in Settings. */openLocalModels?:()=>void
  /** Setup at the step where an AI is chosen. */
  openSetup?:()=>void
}

/** While Solum is incognito for all of it, Home is the chat that is only in the memory of solumd. The shared conversation is left as it is. */
export function HomeView(props: HomeProps) {
  const session=props.data.incognito?.session
  return session ? <IncognitoHome {...props} session={session}/> : <CanonicalHome {...props}/>
}

/** The one shared Home conversation, saved in One DB. */
function CanonicalHome({data,refresh,picked,defaultModel,selectModel,visible,inspector,inspectorOpen,openInspector,activity,openTaskRecord,openSource,openModelSettings,openLocalModels,openSetup}:HomeProps) {
  const api = useApi()
  const hasInspector = !!inspector && inspectorOpen !== false
  const { t, locale } = useI18n()
  const identity=assistantIdentity(data.settings.general)
  const models=data.homeModels??data.models
  // Picking a model whose terms say that what is sent to it may learn asks first.
  const learn = useLearnChoice(data, refresh)
  const draftKey=data.workspaceKey??''
  const [legacyValue,legacyPrivate]=useMemo(()=>[readChatDraft(draftKey),readChatDraftPrivate(draftKey)] as const,[draftKey])
  const canonical=useCanonicalHome(draftKey,true,{value:legacyValue,onDevice:legacyPrivate,consume:()=>{
    // Consume only the exact pre-upgrade unsent draft. Never mirror server
    // drafts to this old key: another window may already have sent them.
    if(readChatDraft(draftKey)===legacyValue&&readChatDraftPrivate(draftKey)===legacyPrivate)writeChatDraft(draftKey,'')
  }})
  const conversation=canonical.snapshot?.conversation
  const queue=canonical.snapshot?.queue??[]
  const active=canonical.snapshot?.active
  const live=useLiveAnswer(canonical,visible),next=useNextMessages(canonical)
  const [resetPreview,setResetPreview]=useState<Awaited<ReturnType<typeof api.previewHomeReset>>>()
  const [resetBusy,setResetBusy]=useState(false)
  const [older,setOlder]=useState(false)
  const draft=canonical.draft.value
  const onDevice=!!data.settings?.privacy?.homeLocalOnly || canonical.draft.onDevice
  const setDraft=(value:string)=>canonical.editDraft(current=>({value,onDevice:current.onDevice||onDevice}))
  const messages=useMemo<Message[]>(()=>(canonical.snapshot?.turns??[]).flatMap(turn=>[
    ...(!turn.message&&!turn.files.length?[]:[{of:turn.id,text:turn.message,files:turn.files.map(f=>f.name),onDevice:turn.onDevice,privateMode:turn.privateMode,device:turn.device}]),
    ...(turn.imported&&!turn.reply&&!turn.context.length?[]:[{of:turn.id,text:turn.reply,model:turn.modelUsed,context:turn.context,memoryContext:turn.memoryContext,recordContext:turn.recordContext,routing:turn.routing,rules:turn.rules,web:turn.web,unfinished:turn.unfinished,tools:turn.tools,turn}]),
  ]),[canonical.snapshot?.turns])
  // Twice, because the first one can be a look that began before the change.
  const rated=async()=>{await canonical.refresh();await canonical.refresh()}
  const sharedPick=canonical.draft.modelId??''
  const requestedModel=sharedPick||defaultModel
  const isLocal=(id:string)=>isChoosing(id)||id==='solum-local'||models.some(item=>item.id===id&&item.kind==='local')
  const model=onDevice&&!isLocal(requestedModel)?'auto':requestedModel
  // The inspector mirrors the shared selection, never owns it.
  useEffect(()=>{if(canonical.ready)selectModel(model===requestedModel?sharedPick:model)},[canonical.ready,model,requestedModel,sharedPick,selectModel])
  const web=!onDevice&&data.settings?.privacy?.homeWebSearch!==false&&searchesWeb(models,model)
  // Only already enabled tools and their exact current grant are offered. No new grants or Auto provider switching.
  const mine=useMyTools('chat',visible,true)
  const tools=!onDevice&&offersTools(model,mine)
  const [localFiles,setLocalFiles]=useState<AttachmentMeta[]>([])
  const [generated,setGenerated]=useState<EvaluatedDashboard>()
  const [dashboardId,setDashboardId]=useState<string>()
  const uploads=useUploads(file=>{
    setLocalFiles(list=>[...list,file])
    canonical.editDraft(current=>({attachmentIds:[...new Set([...current.attachmentIds,file.id])],onDevice:current.onDevice||onDevice}))
  })
  const files=canonical.draft.attachmentIds.map(id=>[...(canonical.draft.attachments??[]),...localFiles].find(item=>item.id===id)??{id,name:t('Attachment'),kind:'file' as const})
  const fileInput=useRef<HTMLInputElement>(null)
  const composer=useRef<HTMLTextAreaElement>(null)
  const modelAvailable=availabilityOfChoice(models,model)
  const picks=model===requestedModel
  const widget=useForChat(canonical.ready&&!canonical.conflict,question=>canonical.editDraft(now=>({value:[now.value.trimEnd(),question].filter(Boolean).join('\n\n')})))
  const [consent,setConsent]=useState<{workspace:string;grant:TaskAccess}>()
  const taskAccess=consent?.workspace===draftKey?consent.grant:undefined
  useEffect(()=>{setConsent(undefined)},[draftKey,data.settings.models.autoTaskProposals,data.settings.privacy.homeLocalOnly])
  const eligible=taskAccess&&!widget.changing&&!privateNow(canonical)&&!onDevice&&!files.length
  const {send,sending:preparing,why,tried,error:recentError,setError}=useHomeSend(canonical,{onDevice,modelId:picks?canonical.draft.modelId:model,effort:picks?canonical.draft.effort:undefined,available:modelAvailable,uploading:!!uploads.pending,
    more:accepted=>({...helpOf(accepted.onDevice,model,web,tools?mine.grant:undefined),...(widget.changing&&{widget:widget.changing.id}),...(eligible&&{taskAccess})}),
    before:()=>{widget.goes();canonical.newest()},
    failed:()=>{widget.failed();if(tools)mine.look()},
    after:async result=>{
      if('next' in result)return
      if(eligible&&'taskProposal' in result&&result.taskProposal?.start==='not_started')setConsent(undefined)
      if(!result.waiting&&!result.queued&&(result.evaluatedDashboard||result.generatedDashboard)){
        setGenerated(result.evaluatedDashboard??undefined)
        setDashboardId(result.evaluatedDashboard?.dashboard.id??result.generatedDashboard?.id)
        openInspector?.()
      }
      await refresh()
    }})
  // "Try in this chat" at a new model in the settings. A chat that stays here goes on staying here.
  const wantedModel=useSyncExternalStore(triedModel.watch,triedModel.get)
  useEffect(()=>{
    if(!wantedModel||!canonical.ready)return
    triedModel.set(undefined)
    if(onDevice&&!isLocal(wantedModel)){setError(t('This Home chat stays on this computer, so it cannot use {model}.',{model:wantedModel}));return}
    canonical.editDraft({modelId:wantedModel,effort:undefined})
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[wantedModel,canonical.ready])
  const {deciding,decide}=useDecision(canonical,setError,()=>mine.look()),cancelInFlight=useRef(false)
  useEffect(()=>{
    if(canonical.ready&&onDevice&&!canonical.draft.onDevice&&(draft.trim()||files.length||uploads.pending))canonical.editDraft({onDevice:true})
  },[canonical.ready,canonical.draft.onDevice,onDevice,draftKey,draft,files.length,uploads.pending,preparing])
  const boards=data.evaluatedDashboards
  const allBoards=generated&&!boards.some(b=>b.dashboard.id===generated.dashboard.id)?[generated,...boards]:boards

  const scroll=useChatScroll(visible,canonical.snapshot&&newestAsked(canonical.snapshot),[conversation?.updatedAt,active?.phase,queue.length,live.partial?.length,active?.additions?.length,...next.items.map(item=>item.state)].join(' '),canonical.snapshot?.turns[0]?.id)
  const [fetching,setFetching]=useState(false)
  const showEarlier=async()=>{scroll.beforeEarlier();setFetching(true);try{await canonical.earlier()}finally{setFetching(false)}}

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
  /** Only puts the last question back into the box. The user looks at it, can choose another model, and sends it. */
  const asked=canonical.snapshot?.turns.at(-1)
  const askAgain=asked?.message&&!draft.trim()&&!files.length&&canonical.ready&&!canonical.conflict&&!preparing?()=>{
    canonical.editDraft(current=>({value:asked.message,attachmentIds:asked.files.map(file=>file.id),onDevice:current.onDevice||onDevice||asked.onDevice,...(asked.privateMode&&{privateMode:true})}))
    composer.current?.focus()
  }:undefined
  const legacyHistory=canonical.snapshot?.legacyHistory===true
  const empty=!messages.length&&!queue.length&&!active&&!next.items.length&&!legacyHistory
  const modelName=(id:string)=>models.find(o=>o.id===id)?.name??id
  const nameOf=(id:string)=>isChoosing(id)?t(MODE_NAMES[id]):modelName(id)
  const alone=model==='solum-local'
  const others=models.some(item=>item.available&&item.id!=='solum-local'&&!isChoosing(item.id))
  /** Nobody can answer now: there is no AI, or none of those that Auto may ask is there. */
  const withoutAi=alone||!modelAvailable&&(isChoosing(model)||!others)
  const last=messages.at(-1)
  const withheld=!onDevice&&(messages.some(m=>m.onDevice)||!!canonical.snapshot?.earlier?.here)
  // What is different from an ordinary message, in words. When nothing is, no line is shown.
  const localModel=onDevice||alone||models.some(item=>item.id===model&&item.kind==='local')
  const pictures=files.filter(file=>file.kind==='image'), otherFiles=files.filter(file=>file.kind!=='image')
  const excludesHistory=withheld&&!localModel
  const contextNotes=[
    ...(excludesHistory?[t('Without earlier messages')]:[]),
    ...(pictures.length?[t('With a picture of your screen')]:[]),
    ...(otherFiles.length?[otherFiles.length===1?t('1 file goes to {model}',{model:modelName(model)}):t('{count} files go to {model}',{count:otherFiles.length,model:modelName(model)})]:[]),
    ...(tools&&!localModel?[t('Tools can be used')]:[]),
  ]
  /** Reply puts the message in the field as a quote, and sends nothing before the user sends it. */
  const replyTo=(text:string)=>{
    canonical.editDraft(current=>({value:current.value.trimEnd()?current.value.trimEnd()+'\n\n'+quoted(text)+'\n\n':quoted(text)+'\n\n'}))
    composer.current?.focus()
  }
  const makeTaskOf=(text:string)=>{
    const record=taskFromText(text)
    if(!record)return
    void api.create(record).then(()=>refresh(),failure=>setError(errorMessage(failure)))
  }
  const messageMenu=(text:string)=>messageMenuItems({t,text,onReply:replyTo,onMakeTask:makeTaskOf})
  // A keystroke can change whether Ask again is available, but does not otherwise
  // change completed answers or their rendered Markdown.
  const history=useMemo(()=>messages.map((m,i)=>{
    // By its turn, so that it stays what it is when earlier ones come before it.
    const key=m.of===undefined?i:(m.model?'answer-':'question-')+m.of
    return m.model?<ChatAnswer key={key} identity={identity} stays={m.turn?.onDevice} onAskAgain={i===messages.length-1&&!active?askAgain:undefined} answer={{message:m.turn?.message,reply:m.text,modelUsed:m.model,context:m.context??[],memoryContext:m.memoryContext,recordContext:m.recordContext,unfinished:m.unfinished,routing:m.routing,rules:m.rules,web:m.web,tools:m.tools}} modelName={modelName} models={data.models} records={data.records} visible={visible} openSource={openSource} onOpenRecord={openTaskRecord} onOpenModelSettings={openModelSettings} onConnect={withoutAi?openSetup:undefined} menu={messageMenu}
      rating={conversation&&m.turn?.id&&m.turn.message&&!isNoAi({reply:m.text,modelUsed:m.model})?<AnswerRating key={conversation.id+'/'+m.turn.id} chat={conversation.id} turn={m.turn.id} rated={m.turn.rated} question={m.turn.message} pages={m.turn.pages??[]} onDevice={m.turn.onDevice} models={data.models} changed={rated}/>:undefined}/>:<ContextMenuArea key={key} className="message-user" items={()=>messageMenu(m.text)}>{m.text}{m.files?.map((f,j)=><div key={j} className="muted mt-1">{f}</div>)}{m.privateMode&&<div className="muted mt-1">{t('Private mode')}</div>}<AskedOn device={m.device}/>
  </ContextMenuArea>}),[messages,!!active,!!askAgain,onDevice,visible,withoutAi,models,data.models,data.records,data.settings.general,
    conversation?.id,locale,openSource,openTaskRecord,openModelSettings,openSetup,api,refresh,canonical.editDraft,canonical.refresh])
  return <div className="home-view" hidden={!visible}>
      {!empty && <div ref={scroll.ref} onScroll={scroll.onScroll} role="log" className="chat-thread">
        <div className="chat-thread-inner">
          {conversation?.importedFrom&&<p className="muted">{t('Imported from {app}. When you go on here, the end of this chat goes along to the model that you choose. Tools and searches of the web never get it.',{app:chatOrigins[conversation.importedFrom]})}</p>}
          {!!canonical.snapshot?.earlier&&<p className="text-center"><button type="button" className="btn" disabled={fetching} onClick={()=>void showEarlier()}>{t('Earlier messages')}</button></p>}
          {history}
          {queue.map(item=><div key={'queued-'+item.id} className="message-queued">
            <ContextMenuArea className="message-user" items={()=>messageMenu(item.message)}>{item.message}{item.files.map(file=><div key={file.id} className="muted mt-1">{file.name}</div>)}</ContextMenuArea>
            <div className="queued-line">
              <span>{item.state==='waiting'?t('Previous queued message for {model}',{model:nameOf(item.chosen)})
                :item.state==='sending'?t('On its way to {model}…',{model:nameOf(item.chosen)})
                :t('Not sent: {reason}',{reason:homeReason(item.reason,locale)})}
                {item.web&&<> · {t('Look it up on the web')}</>}</span>
              <span className="muted">{t('A previous message is kept. New requests wait until it is resolved.')}</span>
            </div>
          </div>)}
          {(!!queue.length||legacyHistory)&&<section className="refresh-notice space-y-2" aria-label={t('Review old conversation history')}>
            {resetPreview?<><p>{t('Delete every chat in this workspace, not only the one shown here? That is {conversations} chats ({imported} of them imported from other apps) with {turns} questions and answers, {queued} queued messages, the unsent draft, and {files} files that were put into chats. This cannot be undone. Records with their files, memory and captures are kept.',{conversations:resetPreview.conversations,imported:resetPreview.imported,turns:resetPreview.turns,queued:resetPreview.queued,files:resetPreview.files})}</p>
              <button type="button" className="btn" disabled={resetBusy} onClick={()=>setResetPreview(undefined)}>{t('Cancel')}</button>
              <button type="button" className="btn danger" disabled={resetBusy||canonical.saving||canonical.conflict} onClick={()=>void confirmReset()}>{t('Clear conversation history')}</button></>:<>{legacyHistory&&<button type="button" className="btn" onClick={()=>setOlder(true)}>{t('Show older chats')}</button>} <button type="button" className="btn" disabled={resetBusy||canonical.saving||canonical.conflict||!!(active&&active.phase!=='interrupted')} onClick={()=>void previewReset()}>{t('Review old conversation history')}</button></>}
            {older&&<OlderChatsWindow data={data} incognito={false} close={()=>setOlder(false)}/>}
          </section>}
          {active&&<HomeTurn active={active} live={live} several={!!next.items.length} identity={identity} nameOf={nameOf} model={nameOf(active.modelId??'auto')} deciding={deciding} decide={decision=>void decide(decision)} cancel={()=>void cancel()} stop={t('Cancel')}
            steps={active.tools?.filter(step=>!step.taskProposal||!messages.some(message=>message.tools?.some(previous=>previous.taskProposal?.runId===step.taskProposal?.runId)))} visible={visible} onOpenRecord={openTaskRecord} onOpenModelSettings={openModelSettings} messageMenu={messageMenu}/>}
          <NextMessages next={next} nameOf={nameOf}/>
        </div>
      </div>}
      <div className={'compose-area '+(empty?'welcome':'')}>
        {empty&&<><AssistantAvatar icon={identity.assistantIcon} size={40}/><h2>{t('What’s on your mind?')}</h2><p>{t('Make room for your next idea.')}</p></>}
        {canonical.conflict&&<div className="refresh-notice" role="status"><span>{t('The draft changed in another window. Choose which version to keep.')}</span><button type="button" className="btn" disabled={canonical.saving} onClick={()=>void canonical.retryLocal()}>{t('Keep this draft')}</button><button type="button" className="btn" disabled={canonical.saving} onClick={()=>void canonical.useRemote()}>{t('Use shared draft')}</button></div>}
        <KeptMessages next={next}/>
        <form className="composer" {...(preparing?{}:uploads.dropProps())} onSubmit={e=>{e.preventDefault();void send(draft)}}>
          <div className="drop-overlay" aria-hidden="true"><Paperclip/>{t('Drop files or folders to attach')}</div>
          {(!!files.length||uploads.pending||widget.changing)&&<div className="flex flex-wrap gap-2 mb-3">
            {widget.changing&&<span className="chip max-w-full"><LayoutDashboard/><span className="truncate">{t('Changes “{name}”',{name:widget.changing.title})}</span>
              <button type="button" aria-label={t('Do not change “{name}”',{name:widget.changing.title})} onClick={()=>{widget.stop();composer.current?.focus()}}><X/></button></span>}
            {files.map(f=>{
              const Icon=f.kind==='folder'?Folder:f.kind==='image'?Image:File
              return <span className="chip max-w-full" key={f.id}><Icon/><span className="truncate">{f.name}</span>
                <button type="button" aria-label={t('Remove {item}',{item:f.name})} onClick={()=>canonical.editDraft(current=>({attachmentIds:current.attachmentIds.filter(id=>id!==f.id)}))}><X/></button>
              </span>
            })}
            {uploads.pending&&<span className="muted">{t('Uploading…')}</span>}
          </div>}
          <textarea ref={composer} {...canonical.composerEvents} data-home-composer rows={3} disabled={preparing} placeholder={identity.assistantName?t('Ask {assistant} anything…',{assistant:identity.assistantName}):t('Ask Solum anything…')} aria-label={identity.assistantName?t('Message {assistant}',{assistant:identity.assistantName}):t('Message Solum')} value={draft}
            onChange={e=>setDraft(e.target.value)} onKeyDown={e=>{
              if(!canonical.composing.current&&!isImeEvent(e)&&pressed(e,'send')) {e.preventDefault();if(!e.repeat)void send(draft)}
            }}/>
          <div className="home-composer-actions flex flex-wrap gap-2 items-center">
            <input hidden multiple type="file" ref={fileInput} onChange={e=>{
              void uploads.add(Array.from(e.target.files??[]));e.target.value=''
            }}/>
            <button type="button" className="btn !px-2" disabled={preparing||!!uploads.pending} title={t('Attach files or drop a folder')} aria-label={t('Attach files')} onClick={()=>fileInput.current?.click()}><Paperclip/></button>
            <ComposerModels name={isChoosing(model)?t(MODE_NAMES[model]):models.find(item=>item.id===model)?.name??model}>
              <HomeModelControls models={onDevice?models.filter(item=>isLocal(item.id)):models} picked={model!==requestedModel?model:sharedPick} defaultModel={onDevice&&!isLocal(defaultModel)?'auto':defaultModel} effort={model!==requestedModel?undefined:canonical.draft.effort} disabled={!canonical.ready||preparing||canonical.conflict} change={selection=>canonical.editDraft(selection)} learn={learn}/>
            </ComposerModels>
            <HomeTaskAccess key={draftKey} enabled={!!taskAccess} disabled={!canonical.ready||preparing||canonical.conflict} change={grant=>setConsent(grant&&{workspace:draftKey,grant})}/>
            <PrivateModeButton canonical={canonical} disabled={!canonical.ready||preparing||canonical.conflict}/>
            {/* A call that waits for a yes hears nothing said, so speech stays in the field and is never sent by itself. */}
            <VoiceInput data={data} refresh={refresh} field={composer} draft={draft} setDraft={setDraft} send={why||preparing||active?.waiting?undefined:send} visible={visible} disabled={preparing} onDevice={onDevice||!!privateNow(canonical)}
              chat={{last:asked,count:turnCount(canonical.snapshot),asking:!!active?.waiting,running:preparing||isRunning(active)||next.items.some(item=>item.state!=='held')}}/>
            <button className="send" disabled={!!why||preparing||!draft.trim()} title={why&&t(why.key)} aria-label={t('Send message')}><ArrowUp/></button>
          </div>
        </form>
        <div className="home-composer-notices">
          <WhyNotSent why={why} tried={tried} words={!!draft.trim()}/>
          {canonical.snapshot?.privateMode!=='settings'&&<PrivateModeNote canonical={canonical}/>}
          {onDevice&&<span className="home-privacy-note">{t('This Home chat stays on this computer.')}</span>}
          {/* Only the way to Setup. What is written here, its files, its model and its privacy stay as they are. */}
          {withoutAi&&!(last&&isNoAi({reply:last.text,modelUsed:last.model}))&&<span role="status">{t(!others?NO_AI_TEXTS.none:alone?NO_AI_TEXTS.picked:'None of the models Auto may ask is available.')}{openSetup&&<> <button type="button" className="btn" onClick={openSetup}>{t('Connect an AI')}</button></>}</span>}
          {!modelAvailable&&!withoutAi&&<span role="status">{t(!sharedPick&&model===defaultModel?'The default model from Settings is not available now. Choose another one here, or change it in Settings → Models. What you wrote stays.':'This model is not available now. Choose another one here. What you wrote stays.')}</span>}
          {!modelAvailable&&isOllama(model)&&openLocalModels&&<button type="button" className="btn" onClick={openLocalModels}>{t('Local models in Ollama')}</button>}
          {!!contextNotes.length&&(excludesHistory||web||tools?<details className="home-context-details"><summary>{contextNotes.join(' · ')}</summary>
            {excludesHistory&&<p>{t('Earlier messages of this chat go along with yours, except the ones that you kept on this computer.')}</p>}
            {web&&<p>{t('{model} may search the web when the selected model decides it is needed. Your notes, files and earlier answers are not part of the search.',{model:modelName(model)})}</p>}
            {tools&&<p>{t('{model} chooses tools from what you write in this chat. Your notes, files and earlier answers are not part of it, but what a tool answers is.',{model:modelName(model)})} <span className="break-words">{mine.names.join(' · ')}</span></p>}
          </details>:<span className="home-context-note">{contextNotes.join(' · ')}</span>)}
        </div>
        {(recentError||canonical.error||uploads.error)&&<p role="alert">{recentError||canonical.error||uploads.error}</p>}
        {empty&&!draft.trim()&&!files.length&&<div className="prompts">
          {prompts.map(({icon:Icon,label,message})=><button key={label} disabled={!!why||preparing} title={t(message)} onClick={()=>{setDraft(t(message));composer.current?.focus()}}><Icon/>{t(label)}</button>)}
        </div>}
      </div>
    {hasInspector&&inspector&&createPortal(<Part kind="inspector" visible={visible}><LiveActivity activity={activity??data.activity??emptyLiveActivity()} models={data.homeModels??data.models} onOpenModelSettings={openModelSettings} onOpenRecord={openTaskRecord}/><DashboardPicker boards={allBoards} records={data.records} selectedId={dashboardId} onSelectedChange={setDashboardId} refresh={refresh}/>{visible&&<DashboardSummaryDisclosure key={data.workspaceKey} workspaceKey={data.workspaceKey}/>}</Part>,inspector)}
    {visible&&!hasInspector&&<HomeDashboardFallback workspaceKey={data.workspaceKey}><Part kind="inspector">
      <LiveActivity activity={activity??data.activity??emptyLiveActivity()} models={data.homeModels??data.models} onOpenModelSettings={openModelSettings} onOpenRecord={openTaskRecord}/>
      <DashboardPicker boards={allBoards} records={data.records} selectedId={dashboardId} onSelectedChange={setDashboardId} refresh={refresh}/>
    </Part></HomeDashboardFallback>}
  </div>
}

type IncognitoSession = NonNullable<Bootstrap['incognito']['session']>

/**
 * Home while Solum is incognito: the chat is only in the memory of solumd and is discarded when the user leaves. Nothing is saved,
 * the shared conversation is not written, and files are uploaded into the memory of solumd only. A program that can keep a history
 * of its own (anything but Claude and Codex) gets nothing here.
 */
function IncognitoHome({data,refresh,picked,defaultModel,selectModel,visible,inspector,inspectorOpen,activity,openTaskRecord,openModelSettings,openLocalModels,openSetup,session}:HomeProps & {session:IncognitoSession}) {
  const api=useApi()
  // A hidden inspector cannot be the only route to the live dashboard in a narrow window.
  const hasInspector=!!inspector&&inspectorOpen!==false
  const {t,locale}=useI18n()
  const identity=assistantIdentity(data.settings.general)
  const models=data.homeModels??data.models
  const learn=useLearnChoice(data,refresh)
  const [draft,setDraft]=useState('')
  const [files,setFiles]=useState<AttachmentMeta[]>([])
  const [turns,setTurns]=useState<ConversationTurn[]>([])
  const [held,setHeld]=useState<string>()
  const [effort,setEffort]=useState<Effort>()
  const [busy,setBusy]=useState(false)
  const [recentError,setError]=useState('')
  const onDevice=!!data.settings?.privacy?.homeLocalOnly
  const isLocal=(id:string)=>isChoosing(id)||id==='solum-local'||models.some(item=>item.id===id&&item.kind==='local')
  const requestedModel=picked||defaultModel
  const model=onDevice&&!isLocal(requestedModel)?'auto':requestedModel
  const web=!onDevice&&data.settings?.privacy?.homeWebSearch!==false&&searchesWeb(models,model)
  const modelAvailable=availabilityOfChoice(models,model)
  const provider=providerOfChoice(models,model)
  /** Its program can keep what it gets, so solumd gives it nothing of an incognito chat. */
  const keeps=!isChoosing(model)&&models.some(item=>item.id===provider&&item.kind==='cli')&&!FORGETTING_CLIS.includes(provider)
  const uploads=useUploads(file=>setFiles(list=>[...list,file]),undefined,true)
  const fileInput=useRef<HTMLInputElement>(null)
  const composer=useRef<HTMLTextAreaElement>(null)
  const locked=busy||!!uploads.pending||!modelAvailable||keeps
  const why:Why|undefined=uploads.pending?{key:'A file is still being uploaded. You can send when it is there.'}:!modelAvailable||keeps?{key:'No model is available for this message. Choose another one.',quiet:true}:undefined
  const {tried,tell}=useTries(why)
  /** Reply puts the message in the field as a quote, and sends nothing before the user sends it. */
  const replyTo=(text:string)=>{
    setDraft(current=>current.trimEnd()?current.trimEnd()+'\n\n'+quoted(text)+'\n\n':quoted(text)+'\n\n')
    composer.current?.focus()
  }
  const makeTaskOf=(text:string)=>{
    const record=taskFromText(text)
    if(!record)return
    void api.create(record).then(()=>refresh(),failure=>setError(errorMessage(failure)))
  }
  const messageMenu=(text:string)=>messageMenuItems({t,text,onReply:replyTo,onMakeTask:makeTaskOf})
  const messages:Message[]=turns.flatMap(turn=>[
    {text:turn.message,files:turn.files.map(f=>f.name),onDevice:turn.onDevice},
    {text:turn.reply,model:turn.modelUsed,context:turn.context,routing:turn.routing,rules:turn.rules,web:turn.web,tools:turn.tools},
  ])
  const modelName=(id:string)=>models.find(o=>o.id===id)?.name??id
  const empty=!messages.length&&!busy
  const scroll=useChatScroll(visible,busy?'asked '+turns.length:undefined,turns.length+' '+busy)
  // Another window may have begun this session's chat already; solumd holds it in memory only.
  const newest=data.incognito?.chats?.[0]?.id
  useEffect(()=>{
    if(!newest||held) return
    let alive=true
    api.conversation(newest).then(({conversation,turns})=>{ if(alive&&!held){ setHeld(conversation.id); setTurns(turns) } },()=>{})
    return ()=>{alive=false}
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[newest,held,session.id])
  // A held chat that was ended in another window goes from here too.
  const heldStill=data.incognito?.chats?.some(item=>item.id===held)
  useEffect(()=>{
    if(!busy&&held&&data.incognito&&!heldStill){ setHeld(undefined); setTurns([]); setError('') }
  },[busy,held,heldStill,data.incognito])
  async function send(text:string) {
    const message=text.trim()
    if(message&&why&&!busy) tell()
    if(!message||locked) return
    setBusy(true);setError('')
    const sentFiles=files, beganHeld=held
    setDraft('');setFiles([])
    try {
      const answer=await api.chatIncognito({message,modelId:picked||undefined,attachmentIds:sentFiles.map(f=>f.id),onDevice,conversationId:beganHeld,web:web?model:undefined,reads:session.reads,...(effort&&{effort})})
      setHeld(answer.conversation.id)
      const at=new Date().toISOString()
      setTurns(list=>[...list,{message,reply:answer.reply,modelUsed:answer.modelUsed,onDevice,routing:answer.routing,rules:answer.rules,web:answer.web,context:answer.contextSnippets??[],files:sentFiles.map(f=>({id:f.id,name:f.name})),createdAt:at}])
      await refresh()
    } catch(failure){
      setError(homeError(failure,locale))
      setDraft(message);setFiles(sentFiles)
    } finally {setBusy(false)}
  }
  return <div className="home-view" hidden={!visible}>
      {!empty && <div ref={scroll.ref} onScroll={scroll.onScroll} role="log" className="chat-thread">
        <div className="chat-thread-inner">
          {messages.map((m,i)=>{
            return m.model?<ChatAnswer key={i} identity={identity} stays={m.turn?.onDevice} answer={{reply:m.text,modelUsed:m.model,context:m.context??[],routing:m.routing,rules:m.rules,web:m.web,tools:m.tools}} modelName={modelName} models={data.models} records={data.records} visible={visible} onOpenRecord={openTaskRecord} onOpenModelSettings={openModelSettings} menu={messageMenu}/>:<ContextMenuArea key={i} className="message-user" items={()=>messageMenu(m.text)}>
            {m.text}{m.files?.map((f,j)=><div key={j} className="muted mt-1">{f}</div>)}
          </ContextMenuArea>})}
          {busy&&<div className="muted flex gap-2 items-center"><LoaderCircle className="animate-spin"/>{t('Thinking…')}</div>}
        </div>
      </div>}
      <div className={'compose-area '+(empty?'welcome':'')}>
        {empty&&<><AssistantAvatar icon={identity.assistantIcon} size={40}/><h2>{t('What’s on your mind?')}</h2><p>{t('Make room for your next idea.')}</p></>}
        <form className="composer" {...(busy?{}:uploads.dropProps())} onSubmit={e=>{e.preventDefault();void send(draft)}}>
          <div className="drop-overlay" aria-hidden="true"><Paperclip/>{t('Drop files or folders to attach')}</div>
          {(!!files.length||uploads.pending)&&<div className="flex flex-wrap gap-2 mb-3">
            {files.map(f=>{
              const Icon=f.kind==='folder'?Folder:f.kind==='image'?Image:File
              return <span className="chip max-w-full" key={f.id}><Icon/><span className="truncate">{f.name}</span>
                <button type="button" aria-label={t('Remove {item}',{item:f.name})} onClick={()=>{void api.dropUpload(f.id).catch(()=>{});setFiles(list=>list.filter(item=>item.id!==f.id))}}><X/></button>
              </span>
            })}
            {uploads.pending&&<span className="muted">{t('Uploading…')}</span>}
          </div>}
          <textarea ref={composer} data-home-composer rows={3} disabled={busy} placeholder={identity.assistantName?t('Ask {assistant} anything…',{assistant:identity.assistantName}):t('Ask Solum anything…')} aria-label={identity.assistantName?t('Message {assistant}',{assistant:identity.assistantName}):t('Message Solum')} value={draft}
            onChange={e=>setDraft(e.target.value)} onKeyDown={e=>{
              if(!isImeEvent(e)&&pressed(e,'send')) {e.preventDefault();if(!e.repeat)void send(draft)}
            }}/>
          <div className="home-composer-actions flex flex-wrap gap-2 items-center">
            <input hidden multiple type="file" ref={fileInput} onChange={e=>{
              void uploads.add(Array.from(e.target.files??[]));e.target.value=''
            }}/>
            <button type="button" className="btn !px-2" disabled={busy||!!uploads.pending} title={t('Attach files or drop a folder')} aria-label={t('Attach files')} onClick={()=>fileInput.current?.click()}><Paperclip/></button>
            <HomeModelControls models={onDevice?models.filter(item=>isLocal(item.id)):models} picked={model!==requestedModel?model:picked} defaultModel={onDevice&&!isLocal(defaultModel)?'auto':defaultModel} effort={effort} disabled={busy} change={selection=>{ if(Object.hasOwn(selection,'modelId')) selectModel(selection.modelId??''); if(Object.hasOwn(selection,'effort')) setEffort(selection.effort) }} learn={learn}/>
            <VoiceInput data={data} refresh={refresh} field={composer} draft={draft} setDraft={setDraft} send={locked?undefined:send} visible={visible} disabled={busy} onDevice={onDevice} chat={{last:turns.at(-1),count:turns.length,asking:false,running:busy}}/>
            <button className="send" disabled={locked||!draft.trim()} title={why&&t(why.key)} aria-label={t('Send message')}><ArrowUp/></button>
          </div>
        </form>
        <div className="home-composer-notices">
          <WhyNotSent why={why} tried={tried} words={!!draft.trim()}/>
          <span className="home-privacy-note" role="status"><VenetianMask size={14} aria-hidden="true"/> {t('Incognito')} · {t('This chat is only in the memory of solumd until you leave incognito.')}</span>
          {keeps&&<span role="status">{t('{model} can keep a history of its own, and Solum cannot switch that off, so it gets nothing in incognito. Choose another model.',{model:modelName(model)})}</span>}
          {!modelAvailable&&!keeps&&<span role="status">{t(!picked&&model===defaultModel?'The default model from Settings is not available now. Choose another one here, or change it in Settings → Models. What you wrote stays.':'This model is not available now. Choose another one here. What you wrote stays.')}</span>}
          {!modelAvailable&&isOllama(model)&&openLocalModels&&<button type="button" className="btn" onClick={openLocalModels}>{t('Local models in Ollama')}</button>}
          {!session.reads&&<span>{t('Off, a chat gets only what you write and attach in it, and your rules. This holds for the whole time that Solum is incognito.')}</span>}
          {!empty&&!keeps&&<p>{t('Of each request, Solum notes only the time, how long it took, the model, where that runs, the tokens, the cost and how it ended. What the provider of the model keeps is its own matter.')}</p>}
        </div>
        {(recentError||uploads.error)&&<p role="alert">{recentError||uploads.error}</p>}
        {empty&&!draft.trim()&&!files.length&&<div className="prompts">
          {prompts.filter(({label})=>label!=='Build a live dashboard').map(({icon:Icon,label,message})=><button key={label} disabled={locked} title={t(message)} onClick={()=>{setDraft(t(message));composer.current?.focus()}}><Icon/>{t(label)}</button>)}
        </div>}
      </div>
    {hasInspector&&inspector&&createPortal(<Part kind="inspector" visible={visible}><LiveActivity activity={activity??data.activity??emptyLiveActivity()} models={data.homeModels??data.models} onOpenModelSettings={openModelSettings} onOpenRecord={openTaskRecord}/></Part>,inspector)}
    {visible&&!hasInspector&&<div className="px-6 pb-4"><Disclosure title={t('Live Dashboard')}><Part kind="inspector">
      <LiveActivity activity={activity??data.activity??emptyLiveActivity()} models={data.homeModels??data.models} onOpenModelSettings={openModelSettings} onOpenRecord={openTaskRecord}/>
    </Part></Disclosure></div>}
  </div>
}
