import {useEffect,useRef,useState,type RefObject} from 'react'
import {Paperclip,Pencil,X} from 'lucide-react'
import {useApi} from '../workspace'
import type {AttachmentMeta,Bootstrap,Api} from '../api'
import type {Mark} from '../timelineDraw'
import {isChoosing} from '../../../../packages/core/src/settings/settings'
import {MODE_NAMES} from '../modelChoice'
import {HomeModelControls,availabilityOfChoice} from './HomeModelControls'
import {pressed,timelineHomeKeys} from '../shortcuts'
import {isImeEvent} from '../commandPalette'
import {useCanonicalHome} from '../useCanonicalHome'
import {useOverlayExchange} from '../useOverlayExchange'
import {noteOverlayAsk} from '../overlayPlace'
import {useI18n} from '../i18n'
import {nativeTimelineWindow} from '../nativeTimelineWindow'
import {AllowCall,alwaysOf,ToolsUsed,useMyTools,type Decision} from './ChatTools'
import {helpOf,offersTools,searchesWeb} from '../homeHelp'
import type {SourceDoor} from './ContextSources'
import {AssistantAvatar,type Identity} from './AssistantIdentity'
import {ChatAnswer} from './ChatAnswer'
import {TaskReceiptList} from './TaskReceipt'
import {errorMessage} from './ui'

/** Presentation only. Both Home and Timeline edit the same daemon-owned
 * revisioned draft and read the same conversation. No automatic submit,
 * local storage, conversation creation, or prompt handoff. */
export function TimelineConversation({workspaceKey,onExpandHome,nativeOverlay,beforeClose,identity,policyLocalOnly=false,modelChoices,modelDefault,quickAsk=false,openSource,moment,drawing=false,onDraw,takeMark}:{workspaceKey:string;onExpandHome:()=>void|Promise<void>;nativeOverlay:boolean;beforeClose:RefObject<(()=>Promise<boolean>)|undefined>;identity?:Identity;policyLocalOnly?:boolean;modelChoices?:Bootstrap["models"];modelDefault?:string;quickAsk?:boolean;openSource?:SourceDoor;moment?:{id:string;name:string;text:boolean;picture?:boolean};drawing?:boolean;onDraw?:(on:boolean)=>void;takeMark?:RefObject<((mark:Mark)=>Promise<boolean>)|undefined>}) {
  const api=useApi(),{t,locale}=useI18n(),canonical=useCanonicalHome(workspaceKey)
  const {snapshot,draft,ready,conflict,saving,error,editDraft,flush,refresh,retryLocal,useRemote}=canonical
  const currentExchange=useOverlayExchange(workspaceKey,snapshot)
  const localOnly=policyLocalOnly||draft.onDevice
  const [inventory,setInventory]=useState<Awaited<ReturnType<Api['homeModelChoices']>>>()
  const [modelError,setModelError]=useState('')
  // The main window already has the inventory. The native Timeline obtains a
  // narrow read-only catalog on its own slower schedule, never via bootstrap.
  useEffect(()=>{
    if(modelChoices!==undefined)return
    const stop=new AbortController()
    let timer:ReturnType<typeof setTimeout>|undefined
    const read=async()=>{
      try{
        const next=await api.homeModelChoices(stop.signal)
        if(stop.signal.aborted)return
        if(next.workspaceKey!==workspaceKey){setInventory(undefined);return}
        setInventory(next);setModelError('')
      }catch(problem){if(!stop.signal.aborted){setInventory(undefined);setModelError(errorMessage(problem))}}
      finally{if(!stop.signal.aborted)timer=setTimeout(()=>void read(),30_000)}
    }
    void read()
    return()=>{stop.abort();clearTimeout(timer)}
  },[api,workspaceKey,modelChoices===undefined])
  const currentInventory=inventory?.workspaceKey===workspaceKey?inventory:undefined
  const models=modelChoices??currentInventory?.models
  const defaultModel=modelDefault??currentInventory?.defaultModel
  const isLocal=(id:string)=>isChoosing(id)||id==='solum-local'||models?.some(item=>item.id===id&&item.kind==='local')===true
  const requestedModel=draft.modelId??defaultModel
  const model=requestedModel&&localOnly&&!isLocal(requestedModel)?'auto':requestedModel
  const available=!!model&&availabilityOfChoice(models??[],model)&&(!localOnly||isLocal(model))
  // Only what the daemon said for this window: Home asks for the yes itself, and there it can be given.
  const unasked=(id:string)=>currentInventory?.models.find(item=>item.id===id)?.learns===true
  const needsYes=!!model&&unasked(model)
  const allowedModels=(models??[]).filter(item=>!localOnly||isLocal(item.id)).map(item=>unasked(item.id)?{...item,available:false,name:item.name+' · '+t('May learn from what you send')}:item)
  const friendly=(id:string)=>isChoosing(id)?t(MODE_NAMES[id]):models?.find(item=>item.id===id)?.name??({claude:'Claude',codex:'Codex',agy:'Gemini',grok:'Grok','cursor-agent':'Cursor',opencode:'OpenCode','solum-local':'Solum Local'} as Record<string,string>)[id]??(id.startsWith('ollama/')?id.slice(7)+' (Ollama)':id)
  // The same help as on Home. solumd leaves the web out when that is off in the settings.
  const mine=useMyTools('chat',true,true)
  const web=!localOnly&&!!model&&searchesWeb(models??[],model),tools=!localOnly&&!!model&&offersTools(model,mine)
  const [pending,setPending]=useState(false),[sending,setSending]=useState(false),[failure,setFailure]=useState('')
  const operating=useRef(false),submitting=useRef(false),alive=useRef(true)
  useEffect(()=>{alive.current=true;return()=>{alive.current=false}},[])
  const latest=useRef(canonical);latest.current=canonical
  const syncBeforeClose=async()=>{
    const now=latest.current
    if(!now.ready)return true // no input was enabled yet
    const saved=await now.flush()
    if(!saved&&alive.current)setFailure(t(quickAsk?'Sync the draft before closing.':'Sync the draft before closing Timeline.'))
    return !!saved
  }
  const guard=useRef(syncBeforeClose);guard.current=syncBeforeClose
  useEffect(()=>{beforeClose.current=()=>guard.current();return()=>{beforeClose.current=undefined}},[beforeClose])
  const expand=async()=>{
    if(await guard.current())try{await onExpandHome()}catch(problem){if(alive.current)setFailure(errorMessage(problem))}
  }
  const expandNow=useRef(expand);expandNow.current=expand
  useEffect(()=>{
    const key=(event:KeyboardEvent)=>{
      if(event.target instanceof Element&&event.target.closest('[data-timeline-search]'))return
      if(!isImeEvent(event)&&pressed(event,'timelineHome')){
        event.preventDefault();event.stopPropagation();if(!event.repeat)void expandNow.current()
      }
    }
    document.addEventListener('keydown',key,true)
    return()=>document.removeEventListener('keydown',key,true)
  },[])
  useEffect(()=>{
    if(!nativeOverlay)return
    let live=true,dispose:(()=>void)|undefined
    void import('@tauri-apps/api/event').then(({listen})=>listen<number>('solum:timeline-before-close',event=>{
      if(!live||!Number.isSafeInteger(event.payload)||event.payload<=0)return
      const ticket=event.payload
      void guard.current().then(flushed=>{if(live)return nativeTimelineWindow.finishClose(ticket,flushed)}).catch(()=>{})
    })).then(stop=>{if(live)dispose=stop;else stop()}).catch(()=>{})
    return()=>{live=false;dispose?.()}
  },[nativeOverlay])
  async function action(run:()=>Promise<unknown>){
    if(operating.current)return false
    let done=false
    operating.current=true;setPending(true);setFailure('')
    try{await run();done=true}catch(problem){if(alive.current)setFailure(errorMessage(problem))}
    finally{if(alive.current){await refresh();setPending(false)}operating.current=false}
    return done
  }
  const send=async()=>{
    if(submitting.current||!ready||!available||needsYes||conflict||(snapshot?.active&&snapshot.active.phase!=='interrupted')||snapshot?.queue.length||!draft.value.trim())return
    const clicked={value:draft.value.trim(),modelId:model!==requestedModel?model:draft.modelId,effort:model!==requestedModel?undefined:draft.effort,attachmentIds:[...draft.attachmentIds],onDevice:localOnly}
    submitting.current=true;setSending(true);setFailure('')
    try {
      // No per-window privacy switch. An already-private draft or the workspace
      // policy remains private; never lower privacy for this submission.
      editDraft({value:clicked.value,modelId:clicked.modelId,effort:clicked.effort,onDevice:clicked.onDevice})
      const accepted=await flush()
      if(!accepted)return
      // A remote window may have edited the shared draft while our CAS was
      // in flight. Never submit a model/message/files different from the click.
      if(accepted.value.trim()!==clicked.value||accepted.modelId!==clicked.modelId||accepted.effort!==clicked.effort||JSON.stringify(accepted.attachmentIds)!==JSON.stringify(clicked.attachmentIds)){setFailure(t('The shared draft changed. Review it before sending.'));return}
      if(accepted.onDevice!==clicked.onDevice){setFailure(t('Home chat privacy settings changed. Nothing more was sent. Check Settings and try again.'));return}
      // Before the request, because the window can be gone when it is answered.
      const now=latest.current.snapshot
      noteOverlayAsk(workspaceKey,now?.conversation?.id??null,now?.turns.length??0)
      await api.askHome({message:accepted.value,modelId:accepted.modelId,effort:accepted.effort,attachmentIds:accepted.attachmentIds,onDevice:accepted.onDevice,expectedRevision:accepted.revision,
        ...(model&&helpOf(accepted.onDevice,model,web,tools?mine.grant:undefined))})
    }catch(problem){if(alive.current)setFailure(errorMessage(problem));mine.look()}
    finally{if(alive.current){await refresh();if(alive.current)setSending(false)}submitting.current=false}
  }
  // Only a press takes a moment along, and only the one that is on the screen then. It is a file of the draft from there on.
  // With a part that was marked, it is two, and they take the place of what was taken of this moment before.
  const [taken,setTaken]=useState<Record<string,string[]>>({}),[added,setAdded]=useState<AttachmentMeta[]>([])
  const has=!!moment&&draft.attachmentIds.includes(taken[moment.id]?.[0]??'')
  const field=useRef<HTMLTextAreaElement>(null),drawButton=useRef<HTMLButtonElement>(null),marked=useRef(false)
  const take=async(mark?:Mark)=>{
    if(!moment||has&&!mark||!ready||conflict||sending)return false
    const {id}=moment,before=taken[id]??[]
    return action(async()=>{
      const {attachment,picture}=await api.homeMoment(id,...(mark?[mark]:[])),files=[attachment,...(picture?[picture]:[])],ids=files.map(file=>file.id)
      setTaken(all=>({...all,[id]:ids}));setAdded(all=>[...all,...files])
      editDraft(now=>({attachmentIds:[...new Set([...now.attachmentIds.filter(file=>!mark||!before.includes(file)),...ids])],
        ...(mark&&!now.value.trim()&&{value:t('Explain the part that I marked.'),...(localOnly&&{onDevice:true})})}))
      marked.current=!!mark
    })
  }
  useEffect(()=>{if(takeMark)takeMark.current=take})
  // On to the question, which cannot have the focus while the files are added.
  useEffect(()=>{if(!pending&&marked.current){marked.current=false;field.current?.focus();field.current?.select()}},[pending])
  const drew=useRef(false)
  useEffect(()=>{if(drew.current&&!drawing&&document.activeElement===document.body)drawButton.current?.focus();drew.current=drawing},[drawing])
  const fileOf=(id:string)=>[...draft.attachments,...added].find(item=>item.id===id),fileNames=(id:string)=>fileOf(id)?.name??t('Attachment')
  // The two files of a mark have the same name but for the ending.
  const names=new Set(draft.attachmentIds.map(id=>fileOf(id)?.name)),withPart=draft.attachmentIds.some(id=>{const file=fileOf(id);return file?.kind==='image'&&names.has(file.name.replace(/jpg$/,'txt'))})
  const waiting=snapshot?.active?.phase==='waiting'?snapshot.active.waiting:undefined
  const decide=(choice:Decision)=>{
    if(!waiting)return
    void action(()=>api.decideHomeCall(waiting.id,choice!==false,...alwaysOf(waiting,choice)))
  }
  const exchange=<div className="timeline-conversation-log" role="log" aria-label={t('Home')}>
      {!ready&&<p role="status">{t('Loading…')}</p>}
      {!snapshot?.active&&currentExchange&&<div key={currentExchange.createdAt+':'+snapshot?.turns.length} className="timeline-conversation-turn">
        {!!(currentExchange.message||currentExchange.files.length)&&<div className="message-user whitespace-pre-wrap">{currentExchange.message}{currentExchange.files.map((file,index)=><div key={index} className="muted mt-1">{file.name}</div>)}</div>}
        <ChatAnswer answer={currentExchange} identity={identity} modelName={friendly} models={models} onReviewHome={expand} openSource={openSource??{open:expand,here:()=>false}}/>
      </div>}
      {snapshot?.queue.map(item=><p key={item.id} className="muted">{t('Waiting')}: {item.message}</p>)}
      {snapshot?.active&&<div><p className="message-user whitespace-pre-wrap">{snapshot.active.message}</p><p role="status">{t(snapshot.active.phase==='waiting'?'Waiting for your approval':snapshot.active.phase==='interrupted'?'Interrupted':snapshot.active.phase==='cancelling'?'Stopping…':'Running…')}</p>
        {!!snapshot.active.tools?.length&&<><TaskReceiptList steps={snapshot.active.tools} onReviewHome={expand}/><ToolsUsed steps={snapshot.active.tools}/></>}
        {waiting&&<AllowCall call={waiting} model={snapshot.active.modelId?friendly(snapshot.active.modelId):snapshot.conversation?.modelId?friendly(snapshot.conversation.modelId):t('Home')} busy={pending} decide={decide}/>}
        {snapshot.active.phase!=='interrupted'&&<button type="button" className="btn" disabled={pending||snapshot.active.phase==='cancelling'} onClick={()=>void action(()=>api.cancelHome(snapshot.active!.id))}>{t(waiting?'Cancel':'Stop')}</button>}
      </div>}
    </div>
  const compose=<form className="timeline-conversation-compose" onSubmit={event=>{event.preventDefault();void send()}}>
      {conflict&&<div role="alert"><p>{t('The draft changed in another window. Choose which version to keep.')}</p><button className="btn" type="button" disabled={saving} onClick={()=>void retryLocal()}>{t('Keep this draft')}</button><button className="btn" type="button" disabled={saving} onClick={()=>void useRemote()}>{t('Use shared draft')}</button></div>}
      {!!draft.attachmentIds.length&&<ul className="flex flex-wrap gap-1" aria-label={t('Files: {count}',{count:draft.attachmentIds.length})}>{draft.attachmentIds.map(id=><li key={id} className="chip"><span dir="auto">{fileNames(id)}</span>
        <button type="button" aria-label={t('Remove {name}',{name:fileNames(id)})} title={t('Remove {name}',{name:fileNames(id)})} onClick={()=>editDraft(now=>({attachmentIds:now.attachmentIds.filter(item=>item!==id)}))}><X/></button></li>)}</ul>}
      {moment?.text&&!has&&<button type="button" className="btn justify-self-start" disabled={!ready||pending||conflict} title={t('Adds the text on this screen to your question. It is sent only when you ask.')} onClick={()=>void take()}><Paperclip size={14} aria-hidden="true"/>{t('Ask about this moment: {moment}',{moment:moment.name})}</button>}
      {onDraw&&moment?.text&&moment.picture&&<button ref={drawButton} type="button" className="btn justify-self-start" aria-pressed={drawing} disabled={!ready||pending||conflict} title={t('Draw around a part of the picture to ask about it. It is sent only when you ask.')} onClick={()=>onDraw(!drawing)}><Pencil size={14} aria-hidden="true"/>{t('Draw to ask')}</button>}
      {(drawing||withPart)&&<p className="muted">{t('The model gets the text of the whole screen and where the marked part is. It does not get the picture.')}</p>}
      <textarea ref={field} className="field" rows={3} maxLength={16000} aria-label={identity?.assistantName?t('Message {assistant}',{assistant:identity.assistantName}):t('Message Solum')} placeholder={identity?.assistantName?t('Ask {assistant} anything…',{assistant:identity.assistantName}):t('Ask Solum anything…')} disabled={!ready||pending||sending} value={draft.value} onChange={event=>editDraft({value:event.target.value,...(localOnly&&{onDevice:true})})} onKeyDown={quickAsk?event=>{if(event.key==='Enter'&&!event.shiftKey&&!event.altKey&&!event.ctrlKey&&!event.metaKey&&!isImeEvent(event.nativeEvent)){event.preventDefault();if(!event.repeat&&!pending&&!sending)void send()}}:undefined}/>
      <div className="actions">
        {models&&defaultModel&&model?<HomeModelControls models={allowedModels} picked={model!==requestedModel?model:draft.modelId??''} defaultModel={localOnly&&!isLocal(defaultModel)?'auto':defaultModel} effort={model!==requestedModel?undefined:draft.effort} disabled={!ready||pending||sending||conflict} change={selection=>editDraft(current=>({...selection,onDevice:current.onDevice||localOnly}))}/>:<span className="muted" role="status">{t('Chat model')}: {model?friendly(model):t('Loading…')}</span>}
        {localOnly&&<span className="muted">{t('Only on this computer')}</span>}
        <button type="submit" className="btn primary" disabled={!ready||!available||needsYes||pending||sending||conflict||!!(snapshot?.active&&snapshot.active.phase!=='interrupted')||!!snapshot?.queue.length||!draft.value.trim()}>{t('Ask')}</button>
      </div>
      {models&&model&&!available&&<p className="muted" role="status">{t(model==='solum-local'?'Connect a language model to ask your assistant. See Help under “Connect a model”.':!draft.modelId&&model===defaultModel?'The default model from Settings is not available now. Choose another one here, or change it in Settings → Models. What you wrote stays.':'This model is not available now. Choose another one here. What you wrote stays.')}</p>}
      {model&&available&&needsYes&&<p className="muted" role="status">{t('{model} may learn from what you send. Choose it in Home first, where you can agree to that. What you wrote stays.',{model:friendly(model)})}</p>}
      {(web||tools)&&<p className="muted">{t('As on Home, the model may also look on the web and use your tools, as far as your settings allow.')}</p>}
      {modelError&&<p role="alert">{modelError}</p>}
      {saving&&<span role="status" className="muted">{t('Saving…')}</span>}
      {(failure||error)&&<p role="alert">{failure||error}</p>}
    </form>
  return <section className="timeline-conversation" data-timeline-conversation data-has-exchange={!!(snapshot?.active||currentExchange||snapshot?.queue.length)||undefined} aria-label={t('Home')}>
    {!quickAsk&&<header className="timeline-conversation-header"><strong className="flex items-center gap-2"><AssistantAvatar icon={identity?.assistantIcon} size={20}/><span dir="auto">{identity?.assistantName||t('Home')}</span></strong><button className="btn" type="button" onClick={()=>void expand()}>{t('Home')} <kbd>{timelineHomeKeys()}</kbd></button></header>}
    {quickAsk?<>{compose}{exchange}</>:<>{exchange}{compose}</>}
  </section>
}
