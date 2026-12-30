import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ArrowUp, CalendarDays, File, Folder, Image, LoaderCircle, Monitor, Paperclip, X } from 'lucide-react'
import { useI18n, type MessageKey } from '../i18n'
import { errorText, said } from '../i18n/said'
import { inEnglish, PICK_TEXTS } from '../../../../packages/core/src/texts'
import { type AttachmentMeta, type ConversationTurn, type EvaluatedDashboard, type LiveActivity as LiveActivityData } from '../api'
import { useApi } from '../workspace'
import { Disclosure, errorMessage, type ViewProps } from './ui'
import { AssistantAvatar } from './AssistantIdentity'
import { assistantIdentity } from '../../../../packages/core/src/settings/assistantIdentity'
import { useUploads } from './uploads'
import { HomeModelControls,availabilityOfChoice,providerOfChoice } from './HomeModelControls'
import { ProfilePicker } from './ModelPicker'
import { DEFAULT_PROFILE, lastProfile, profileEffects, profileName } from '../profiles'
import { useLearnChoice } from './LearnConsent'
import { isChoosing } from '../../../../packages/core/src/settings/settings'
import { MODE_NAMES } from '../modelChoice'
import { DashboardPicker } from './Dashboard'
import { emptyLiveActivity, LiveActivity } from './LiveActivity'
import { chatOrigins } from './ChatImport'
import {ChatAnswer,isNoAi} from './ChatAnswer'
import {NO_AI_TEXTS} from '../../../../packages/core/src/models/noAi'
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
type Message = {text:string; model?:string; files?:string[]; context?:string[]; memoryContext?:ConversationTurn['memoryContext']; recordContext?:ConversationTurn['recordContext']; routing?:ConversationTurn['routing']; rules?:number[]; web?:ConversationTurn['web']; tools?:ConversationTurn['tools']; onDevice?:boolean; profile?:ConversationTurn['profile']}

export function HomeView({data,refresh,picked,defaultModel,selectModel,visible,inspector,openInspector,activity,openTaskRecord,openModelSettings,openSetup}:ViewProps & {
  /** The model for this chat only. Empty follows the default of the workspace. */
  picked:string; defaultModel:string; selectModel:(id:string)=>void; visible:boolean
  activity?:LiveActivityData; openTaskRecord?:(id:string)=>Promise<unknown>|void;openModelSettings?:()=>void
  /** Setup at the step where an AI is chosen. */
  openSetup?:()=>void
}) {
  const api = useApi()
  const { t, locale } = useI18n()
  const identity=assistantIdentity(data.settings.general)
  const models=data.homeModels??data.models
  const profiles=data.profiles??[]
  // Picking a model whose terms say that what is sent to it may learn asks first.
  const learn = useLearnChoice(data, refresh)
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
  /** The profile that the user chose for the next message; until then the conversation goes on under the profile of its last message. */
  const [profileChoice,setProfileChoice]=useState<string|undefined>(undefined)
  const [recentError,setError]=useState('')
  const [resetPreview,setResetPreview]=useState<Awaited<ReturnType<typeof api.previewHomeReset>>>()
  const [resetBusy,setResetBusy]=useState(false)
  const draft=canonical.draft.value
  // The profile belongs to the conversation as it goes on and to each message, never to a list of chats.
  const profileId=profileChoice??conversation?.profile?.id??lastProfile.get(draftKey)
  const profileShort=profiles.find(({id})=>id===profileId)
  const profile=profileId===DEFAULT_PROFILE?undefined:profileShort
  const noProfile=profileId!==DEFAULT_PROFILE&&!profileShort
  // Every message names its profile, the default one too, so that a message after another profile goes back to the default.
  const profileUnder=profileShort&&{id:profileShort.id,name:profileShort.name,digest:profileShort.digest}
  const profileDefault=profile?.defaultModel??defaultModel
  const onDevice=!!data.settings?.privacy?.homeLocalOnly || canonical.draft.onDevice || !!profile?.onDeviceOnly
  const setDraft=(value:string)=>canonical.editDraft(current=>({value,onDevice:current.onDevice||onDevice}))
  const messages:Message[]=(canonical.snapshot?.turns??[]).flatMap(turn=>[
    ...(turn.imported&&!turn.message&&!turn.files.length?[]:[{text:turn.message,files:turn.files.map(f=>f.name),onDevice:turn.onDevice,profile:turn.profile}]),
    ...(turn.imported&&!turn.reply&&!turn.context.length?[]:[{text:turn.reply,model:turn.modelUsed,context:turn.context,memoryContext:turn.memoryContext,recordContext:turn.recordContext,routing:turn.routing,rules:turn.rules,web:turn.web,tools:turn.tools,profile:turn.profile}]),
  ])
  const sharedPick=canonical.draft.modelId??''
  const requestedModel=sharedPick||profileDefault
  const isLocal=(id:string)=>isChoosing(id)||id==='solum-local'||models.some(item=>item.id===id&&item.kind==='local')
  const model=onDevice&&!isLocal(requestedModel)?'auto':requestedModel
  // The inspector mirrors the shared selection, never owns it.
  useEffect(()=>{if(canonical.ready)selectModel(model===requestedModel?sharedPick:model)},[canonical.ready,model,requestedModel,sharedPick,selectModel])
  const web=!onDevice&&data.settings?.privacy?.homeWebSearch!==false&&profile?.webSearch!==false&&WEB_MODELS.includes(providerOfChoice(models,model))
  // Only already enabled tools and their exact current grant are offered. No new grants or Auto provider switching.
  const mine=useMyTools('chat',visible&&!noProfile,true,profileShort?{id:profileShort.id,digest:profileShort.digest}:profileId!==DEFAULT_PROFILE?{id:profileId}:undefined)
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
  const modelAvailable=availabilityOfChoice(models,model)
  const locked=!modelAvailable||noProfile||busy||!!(active&&active.phase!=='interrupted')||!!queue.length||!!uploads.pending||!canonical.ready||canonical.conflict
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
        ...(profileUnder?{profile:profileUnder}:{}),...(web&&!accepted.onDevice?{web:model}:{}),...(tools&&!accepted.onDevice?{tools:model,toolsGrant:mine.grant}:{})})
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
  const modelName=(id:string)=>models.find(o=>o.id===id)?.name??id
  const nameOf=(id:string)=>isChoosing(id)?t(MODE_NAMES[id]):modelName(id)
  const alone=model==='solum-local'
  const others=models.some(item=>item.available&&item.id!=='solum-local'&&!isChoosing(item.id))
  /** Nobody can answer now: there is no AI, or none of those that Auto may ask is there. */
  const withoutAi=alone||!modelAvailable&&(isChoosing(model)||!others)
  const last=messages.at(-1)
  const withheld=!onDevice&&messages.some(m=>m.onDevice)
  const elsewhere=messages.some(m=>!m.model&&(m.profile?.id??DEFAULT_PROFILE)!==profileId)
  return <div className="home-view" hidden={!visible}>
      {!empty && <div ref={chat} role="log" className="chat-thread">
        <div className="chat-thread-inner">
          {conversation?.importedFrom&&<p className="muted">{t('Imported from {app}. When you go on here, the end of this chat goes along to the model that you choose. Tools and searches of the web never get it.',{app:chatOrigins[conversation.importedFrom]})}</p>}
          {messages.map((m,i)=>{
            const profileLine=m.profile&&<p className="routing-rationale"><span>{t('Project profile')}</span> {profiles.find(now=>now.id===m.profile?.id)?.name??m.profile.name}{!profiles.some(({id,digest})=>id===m.profile?.id&&digest===m.profile.digest)&&' · '+t('changed or deleted since')}</p>
            return m.model?<ChatAnswer key={i} answer={{reply:m.text,modelUsed:m.model,context:m.context??[],memoryContext:m.memoryContext,recordContext:m.recordContext,routing:m.routing,rules:m.rules,web:m.web,tools:m.tools}} modelName={modelName} models={data.models} records={data.records} memoryStatuses={data.memoryStatuses} visible={visible} onOpenRecord={openTaskRecord} onOpenModelSettings={openModelSettings} onConnect={withoutAi?openSetup:undefined}/>:<div key={i} className="message-user">
            {m.text}{m.files?.map((f,j)=><div key={j} className="muted mt-1">{f}</div>)}
            {profileLine}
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
          {!!active?.tools?.length&&<><TaskReceiptList steps={active.tools.filter(step=>!step.taskProposal||!messages.some(message=>message.tools?.some(previous=>previous.taskProposal?.runId===step.taskProposal?.runId)))} visible={visible} onOpenRecord={openTaskRecord} onOpenModelSettings={openModelSettings}/><ToolsUsed steps={active.tools}/></>}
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
            <ProfilePicker profiles={profiles} picked={profileId} goneName={conversation?.profile?.id===profileId?conversation.profile.name:undefined} disabled={!canonical.ready||preparing||canonical.conflict} onChange={id=>{setProfileChoice(id);lastProfile.set(draftKey,id)}}/>
            <HomeModelControls models={onDevice?models.filter(item=>isLocal(item.id)):models} only={profile?.models} picked={model!==requestedModel?model:sharedPick} defaultModel={onDevice&&!isLocal(profileDefault)?'auto':profileDefault} effort={model!==requestedModel?undefined:canonical.draft.effort} disabled={!canonical.ready||preparing||canonical.conflict} change={selection=>canonical.editDraft(selection)} learn={learn}/>
            <button className="send" disabled={locked||!draft.trim()} aria-label={t('Send message')}><ArrowUp/></button>
          </div>
        </form>
        <div className="home-composer-notices">
          {onDevice&&<span className="home-privacy-note">{t('This Home chat stays on this computer.')}</span>}
          {noProfile&&<p role="alert">{t('This profile was deleted. Choose another one to go on. Nothing is sent until then.')}</p>}
          {profile&&<p className="muted text-xs break-words"><strong>{profileName(profile,t)}</strong> {profileEffects(profile,data.models??[],t).join(' ')||t('Goes by Settings in everything that you see here.')}</p>}
          {/* Only the way to Setup. What is written here, its files, its model and its privacy stay as they are. */}
          {withoutAi&&!(last&&isNoAi({reply:last.text,modelUsed:last.model}))&&<span role="status">{t(!others?NO_AI_TEXTS.none:alone?NO_AI_TEXTS.picked:'None of the models Auto may ask is available.')}{openSetup&&<> <button type="button" className="btn" onClick={openSetup}>{t('Connect an AI')}</button></>}</span>}
          {!modelAvailable&&!withoutAi&&<span role="status">{t('Selected model is unavailable.')}</span>}
          {(!empty||web||tools||onDevice)&&<details className="home-context-details"><summary>{t('Context & privacy')}{web&&<span> · {t('Web allowed')}</span>}{tools&&<span> · {t('Tools allowed')}</span>}</summary>
            {!empty&&!alone&&<p>{t(withheld?'Earlier messages of this chat go along with yours, except the ones that you kept on this computer.':'Earlier messages of this chat go along with yours.')}{elsewhere&&' '+t('What was written under another profile stays out.')}</p>}
            {onDevice&&<p>{t('Manage new chats in Settings, Privacy & Security.')}</p>}
            {web&&<p>{t('{model} may search the web when the selected model decides it is needed. Your notes, files and earlier answers are not part of the search.',{model:modelName(model)})}</p>}
            {tools&&<p>{t('{model} chooses tools from what you write in this chat. Your notes, files and earlier answers are not part of it, but what a tool answers is.',{model:modelName(model)})} <span className="break-words">{mine.names.join(' · ')}</span></p>}
          </details>}
        </div>
        {(recentError||canonical.error||uploads.error)&&<p role="alert">{recentError||canonical.error||uploads.error}</p>}
        {empty&&!draft.trim()&&!files.length&&<div className="prompts">
          {prompts.map(({icon:Icon,label,message})=><button key={label} disabled={locked} title={t(message)} onClick={()=>{setDraft(t(message));composer.current?.focus()}}><Icon/>{t(label)}</button>)}
        </div>}
      </div>
    {inspector&&createPortal(<><LiveActivity activity={activity??data.activity??emptyLiveActivity()} models={data.homeModels??data.models} onOpenModelSettings={openModelSettings}/><DashboardPicker key={dashboardId} boards={allBoards} records={data.records} initialId={dashboardId}/></>,inspector)}
    {visible&&!inspector&&<div className="px-6 pb-4"><Disclosure title={t('Live Dashboard')}>
      <LiveActivity activity={activity??data.activity??emptyLiveActivity()} models={data.homeModels??data.models} onOpenModelSettings={openModelSettings}/>
      <DashboardPicker key={dashboardId} boards={allBoards} records={data.records} initialId={dashboardId}/>
    </Disclosure></div>}
  </div>
}
