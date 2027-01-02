import {useEffect,useRef,useState,type KeyboardEvent as ReactKeyboardEvent,type RefObject} from 'react'
import {createPortal} from 'react-dom'
import {nativeQuickAsk} from '../nativeQuickAsk'
import {useOverlaySearch} from './TimelineSearch'
import {ArrowUp,ArrowUpRight,Paperclip,Pencil,X} from 'lucide-react'
import {useApi} from '../workspace'
import type {AttachmentMeta,Bootstrap,Api,RecordSearchHit} from '../api'
import type {Mark} from '../timelineDraw'
import {isChoosing} from '../../../../packages/core/src/settings/settings'
import {MODE_NAMES} from '../modelChoice'
import {HomeModelControls,availabilityOfChoice} from './HomeModelControls'
import {brandNameOf} from './ProgramBrand'
import {PrivateModeButton,PrivateModeNote,privateNow} from './PrivateModeChoice'
import {DictateButton,type DictateControl} from './VoiceInput'
import type {VoiceHost} from './voiceParts'
import {pressed,timelineHomeKeys} from '../shortcuts'
import {isImeEvent} from '../commandPalette'
import {turnCount,useCanonicalHome} from '../useCanonicalHome'
import {homeTurns,newestAsked,useAnsweredBeside,useAskedHere,useDecision,useHomeSend,useLiveAnswer,useNextMessages,useWentOutByItself,isRunning} from '../useHomeTurn'
import {useChatScroll} from '../useChatScroll'
import {useOverlayExchange} from '../useOverlayExchange'
import {noteOverlayAsk} from '../overlayPlace'
import {useI18n,type MessageKey} from '../i18n'
import {nativeTimelineWindow} from '../nativeTimelineWindow'
import {beginTimelineClose, holdTimelineDraft, takeTimelineDraft, timelineGeneration} from '../timelinePresentation'
import {AskedOn,BesideTurns,HomeTurn,KeptMessages,NextMessages,WhyNotSent} from './HomeTurn'
import {useMyTools} from './ChatTools'
import {helpOf,offersTools,searchesWeb} from '../homeHelp'
import type {SourceDoor} from './ContextSources'
import {AssistantAvatar,type Identity} from './AssistantIdentity'
import {ChatAnswer,answerText} from './ChatAnswer'
import {MarkAnswerCard} from './MarkAnswerCard'
import {errorMessage} from './ui'
import {ContextMenuArea} from '../contextMenu'
import {messageMenuItems,quoted,taskFromText} from '../contextMenus'

/** Speaking into the question of the frozen screen (issue 954). It puts the words in the same draft and never sends by itself. */
export interface TimelineDictation { host: VoiceHost; control?: RefObject<DictateControl | undefined>; allowVoiceElsewhere?: boolean; refuseIncognito?: boolean; alive?: boolean }

/** Presentation only. Both Home and Timeline edit the same daemon-owned
 * revisioned draft and read the same conversation. No automatic submit,
 * local storage, conversation creation, or prompt handoff. */
export function TimelineConversation({workspaceKey,onExpandHome,nativeOverlay,beforeClose,identity,policyLocalOnly=false,modelChoices,modelDefault,pictureChoice='',quickAsk=false,visible=true,onClose,go,openRecord,openSource,moment,drawing=false,onDraw,takeMark,dictation,onAsking}:{workspaceKey:string;onExpandHome:()=>void|Promise<void>;nativeOverlay:boolean;beforeClose:RefObject<(()=>Promise<boolean>)|undefined>;identity?:Identity;policyLocalOnly?:boolean;modelChoices?:Bootstrap["models"];modelDefault?:string;/** What the user chose about a picture of the screen going to a model outside this computer. */pictureChoice?:import('../../../../packages/core/src/types').PictureOutsideChoice;quickAsk?:boolean;visible?:boolean;onClose?:()=>void;go?:(hit:RecordSearchHit)=>void;openRecord?:(id:string)=>void;openSource?:SourceDoor;moment?:{id:string;name:string;text:boolean;picture?:boolean};drawing?:boolean;onDraw?:(on:boolean)=>void;takeMark?:RefObject<((mark?:Mark)=>Promise<boolean>)|undefined>;dictation?:TimelineDictation;/** Told whether an answer is on its way, so the Timeline can glow while it waits. */onAsking?:(asking:boolean)=>void}) {
  const api=useApi(),{t,locale}=useI18n(),canonical=useCanonicalHome(workspaceKey)
  const {snapshot,draft,ready,conflict,saving,error,editDraft,refresh,retryLocal,useRemote}=canonical
  const live=useLiveAnswer(canonical),allNext=useNextMessages(canonical)
  // Quick Ask opens with nothing but its field, and then shows the answers to what was asked in it. All else belongs to Home.
  const askedHere=useAskedHere(snapshot),isOurs=(item:Parameters<typeof askedHere.has>[0])=>!quickAsk||askedHere.has(item)
  const active=snapshot?.active&&isOurs(snapshot.active)?snapshot.active:undefined,others=snapshot?.beside?.filter(isOurs),turns=homeTurns({active,beside:others})
  const next={...allNext,items:allNext.items.filter(isOurs)},queue=snapshot?.queue.filter(isOurs)??[]
  // The newest answer is no older than the question below it.
  const wentByItself=useWentOutByItself(snapshot),cameBeside=useAnsweredBeside(snapshot),isNew=wentByItself||cameBeside
  const newest=useOverlayExchange(workspaceKey,snapshot,!quickAsk),answer=newest&&isOurs(newest)?newest:undefined
  const [dismissed,setDismissed]=useState<string>()
  const exchangeId=answer&&JSON.stringify([snapshot?.conversation?.id,turnCount(snapshot),answer.createdAt])
  const currentExchange=dismissed===exchangeId?undefined:answer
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
  const model=requestedModel&&localOnly&&!isLocal(requestedModel)?'quota':requestedModel
  const available=!!model&&availabilityOfChoice(models??[],model)&&(!localOnly||isLocal(model))
  // Only what the daemon said for this window: Home asks for the yes itself, and there it can be given.
  const unasked=(id:string)=>currentInventory?.models.find(item=>item.id===id)?.learns===true
  const needsYes=!!model&&unasked(model)
  const allowedModels=(models??[]).filter(item=>!localOnly||isLocal(item.id))
  // What the model gets of the marked part, as the choice in Settings stands now.
  const pictureNote: MessageKey = pictureChoice==='always' ? 'The model gets the text of the whole screen and where the marked part is. A model that can see pictures also gets the picture of the marked part, on this computer and outside it.'
    : pictureChoice==='text_only' ? 'The model gets only the text of the whole screen and where the marked part is. The picture of the marked part is not sent.'
    : pictureChoice==='local_only' ? 'The model gets the text of the whole screen and where the marked part is. Only a model on this computer that can see pictures gets the picture of the marked part; a model outside this computer gets nothing of it.'
    : pictureChoice==='never' ? 'The model gets the text of the whole screen and where the marked part is. No model gets the picture of the marked part.'
    : "The model gets the text of the whole screen and where the marked part is. A model on this computer that can see pictures gets the picture of the marked part. A model outside this computer, such as an official API model whose company’s model list says it takes images, asks you first."
  const friendly=(id:string)=>isChoosing(id)?t(MODE_NAMES[id]):models?.find(item=>item.id===id)?.name??(id.startsWith('ollama/')?id.slice(7)+' (Ollama)':brandNameOf(id))
  // The same help as on Home. solumd leaves the web out when that is off in the settings.
  const mine=useMyTools('chat',true,true)
  const web=!localOnly&&!!model&&searchesWeb(models??[],model),tools=!localOnly&&!!model&&offersTools(model,mine)
  const same=model===requestedModel
  // No per-window privacy switch. An already-private draft or the workspace
  // policy remains private; never lower privacy for this submission.
  const {send,sending,why,tried,error:failure,setError:setFailure}=useHomeSend(canonical,{onDevice:localOnly,modelId:same?draft.modelId:model,effort:same?draft.effort:undefined,available:models||modelError?available:undefined,localCards:!conflict,needsYes,
    more:accepted=>({...(model?helpOf(accepted.onDevice,model,web,tools?mine.grant:undefined):{}),...(quickAsk&&{quick:true})}),failed:()=>mine.look(),
    // Before the request, because the window can be gone when it is answered.
    before:()=>{
      const now=latest.current.snapshot
      if(!quickAsk)noteOverlayAsk(workspaceKey,now?.conversation?.id??null,turnCount(now),homeTurns(now).filter(isRunning).length+(now?.next?.length??0))
    }})
  const [pending,setPending]=useState(false)
  /** An answer is on its way: the conversation was just handed a question, or a turn is running. */
  const asking=isRunning(active)||sending
  const askingReport=useRef(onAsking);askingReport.current=onAsking
  useEffect(()=>{askingReport.current?.(asking)},[asking])
  useEffect(()=>()=>{askingReport.current?.(false)},[])
  const operating=useRef(false),alive=useRef(true)
  useEffect(()=>{alive.current=true;return()=>{alive.current=false}},[])
  const latest=useRef(canonical);latest.current=canonical
  useEffect(() => {
    if (!nativeOverlay || !ready || !timelineGeneration()) return
    const saved = takeTimelineDraft(workspaceKey)
    if (saved) latest.current.recoverDraft(saved)
  }, [nativeOverlay, ready, workspaceKey])
  const syncBeforeClose=async()=>{
    const now=latest.current
    if(!now.ready)return true // no input was enabled yet
    next.putAll()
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
      if(!latest.current.composing.current&&!isImeEvent(event)&&pressed(event,'timelineHome')){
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
      if (!beginTimelineClose(ticket)) return
      const flush = guard.current()
      const draft = latest.current.unsyncedDraft()
      if (timelineGeneration() && draft) holdTimelineDraft(workspaceKey, draft)
      void flush.then(flushed=>{if(live)return nativeTimelineWindow.finishClose(ticket,flushed)}).catch(()=>{})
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
  // Only a press takes a moment along, and only the one that is on the screen then. It is a file of the draft from there on.
  // With a part that was marked, it is two, and they take the place of what was taken of this moment before.
  const [taken,setTaken]=useState<Record<string,string[]>>({}),[added,setAdded]=useState<AttachmentMeta[]>([])
  /** The marked part the answer beside the picture belongs to (issue 954), and the question that was asked about it. */
  const [beside,setBeside]=useState<{mark:Mark;momentId:string;files:string[];asked?:{base:number;before:string[];seq:number;private:boolean;question:string}}>(),[besideClosed,setBesideClosed]=useState(false)
  const askSeq=useRef(0)
  useEffect(()=>{setBeside(undefined);setBesideClosed(false)},[moment?.id])
  const has=!!moment&&draft.attachmentIds.includes(taken[moment.id]?.[0]??'')
  const field=useRef<HTMLTextAreaElement>(null),drawButton=useRef<HTMLButtonElement>(null),marked=useRef(false)
  const [options,setOptions]=useState(false)
  const launching=useRef(false)
  const leaveFor=(open:(id:string)=>void|Promise<void>)=>async(id:string,signal:AbortSignal)=>{
    if(launching.current||sending||pending||canonical.composing.current)return
    launching.current=true
    try{
      if(await guard.current()&&alive.current&&!signal.aborted)await open(id)
    }finally{launching.current=false}
  }
  const search=useOverlaySearch(visible&&!drawing?draft.value:'',{
    go,openRecord:openRecord&&leaveFor(openRecord),launch:quickAsk&&nativeOverlay?leaveFor(nativeQuickAsk.launch):undefined
  })
  useEffect(()=>{
    if(visible&&ready)field.current?.focus()
    if(!visible)setOptions(false)
  },[visible,ready])
  const ask=()=>{
    if(launching.current||pending||sending||canonical.composing.current)return
    // Remember that this question is about the marked part when its files are still attached (issue 954).
    const ids=draft.attachmentIds
    setBeside(now=>now&&{...now,asked:now.files.length>0&&now.files.every(file=>ids.includes(file))?{base:turnCount(snapshot),before:turns.map(turn=>turn.id),seq:++askSeq.current,private:!!draft.privateMode||!!snapshot?.privateMode,question:draft.value.trim()}:undefined})
    if(!why){search.dismiss();setOptions(false)}
    askedHere.add(draft.value)
    void send()
  }
  const take=async(mark?:Mark)=>{
    if(!moment||has&&!mark||!ready||conflict||sending)return false
    const {id}=moment,before=taken[id]??[]
    let markedFiles:string[]=[]
    const done=await action(async()=>{
      const {attachment,picture,whole}=await api.homeMoment(id,...(mark?[mark]:[])),files=[attachment,...(picture?[picture]:[]),...(whole?[whole]:[])],ids=files.map(file=>file.id)
      markedFiles=ids
      setTaken(all=>({...all,[id]:ids}));setAdded(all=>[...all,...files])
      editDraft(now=>({attachmentIds:[...new Set([...now.attachmentIds.filter(file=>!mark||!before.includes(file)),...ids])],
        ...(mark&&!now.value.trim()&&{value:t('Explain the part that I marked.'),...(localOnly&&{onDevice:true})})}))
      marked.current=!!mark
    })
    if(done&&mark){setBeside({mark,momentId:id,files:markedFiles});setBesideClosed(false)}
    return done
  }
  useEffect(()=>{if(takeMark)takeMark.current=take;return()=>{if(takeMark)takeMark.current=undefined}})
  // On to the question, which cannot have the focus while the files are added.
  useEffect(()=>{if(!pending&&marked.current){marked.current=false;field.current?.focus();field.current?.select()}},[pending])
  /** Reply puts the message in the field as a quote, and sends nothing before the user sends it. */
  const replyTo=(text:string)=>{
    editDraft(now=>({value:now.value.trimEnd()?now.value.trimEnd()+'\n\n'+quoted(text)+'\n\n':quoted(text)+'\n\n',...(localOnly&&{onDevice:true})}))
    field.current?.focus()
  }
  const makeTaskOf=(text:string)=>{
    const record=taskFromText(text)
    if(!record)return
    void api.create(record).then(()=>refresh(),problem=>{if(alive.current)setFailure(errorMessage(problem))})
  }
  const messageMenu=(text:string)=>messageMenuItems({t,text,onReply:replyTo,onMakeTask:makeTaskOf})
  const drew=useRef(false)
  useEffect(()=>{if(drew.current&&!drawing&&document.activeElement===document.body)drawButton.current?.focus();drew.current=drawing},[drawing])
  const fileOf=(id:string)=>[...draft.attachments,...added].find(item=>item.id===id),fileNames=(id:string)=>fileOf(id)?.name??t('Attachment')
  // The two files of a mark have the same name but for the ending.
  const names=new Set(draft.attachmentIds.map(id=>fileOf(id)?.name)),withPart=draft.attachmentIds.some(id=>{const file=fileOf(id);return file?.kind==='image'&&names.has(file.name.replace(/jpg$/,'txt'))})
  const waiting=active?.phase==='waiting'?active.waiting:undefined
  const decision=useDecision(canonical,setFailure),stop=({id}:{id:string})=>action(()=>api.cancelHome(id))
  // The answer that has just come is read from its start, so only one that is written here is followed.
  const asked=useRef<string|undefined>(undefined);asked.current=snapshot&&newestAsked(snapshot)||asked.current
  const scroll=useChatScroll(true,asked.current,live.partial?active?.id+' '+live.partial.length:'',undefined,turnCount(snapshot))
  const exchange=<div ref={scroll.ref} onScroll={scroll.onScroll} className="timeline-conversation-log" role="log" aria-label={t('Home')}>
      {(!active||isNew)&&currentExchange&&<div key={currentExchange.createdAt+':'+turnCount(snapshot)} className="timeline-conversation-turn">
        {!quickAsk&&!!(currentExchange.message||currentExchange.files.length)&&<ContextMenuArea className="message-user whitespace-pre-wrap" items={()=>messageMenu(currentExchange.message)}>{currentExchange.message}{currentExchange.files.map((file,index)=><div key={index} className="muted mt-1">{file.name}</div>)}<AskedOn device={currentExchange.device}/></ContextMenuArea>}
        <ChatAnswer answer={currentExchange} identity={identity} modelName={friendly} models={models} onReviewHome={expand} openSource={openSource??{open:expand,here:()=>false}} menu={messageMenu}/>
      </div>}
      {queue.map(item=><p key={item.id} className="muted">{t('Waiting')}: {item.message}</p>)}
      {active&&<div className="timeline-conversation-turn"><HomeTurn active={active} answerOnly={quickAsk} live={live} several={!!next.items.length||turns.length>1} identity={identity} nameOf={friendly} model={active.modelId?friendly(active.modelId):snapshot?.conversation?.modelId?friendly(snapshot.conversation.modelId):t('Home')}
        deciding={decision.deciding(active)} decide={chosen=>void decision.decide(active,chosen)} stopping={pending} cancel={()=>void stop(active)} stop={t(waiting?'Cancel':'Stop')} onReviewHome={expand} messageMenu={messageMenu}/></div>}
      <NextMessages next={next} nameOf={friendly}/>
    </div>
  const details=options||search.editing
  const collapse=()=>{
    setOptions(false);search.dismiss()
    if(currentExchange)setDismissed(exchangeId)
  }
  const onKeyDown=(event:ReactKeyboardEvent<HTMLTextAreaElement>)=>{
    if(canonical.composing.current||isImeEvent(event)){event.stopPropagation();return}
    if(event.shiftKey||event.altKey||event.ctrlKey||event.metaKey)return
    if(event.key==='Escape'&&!drawing&&(details||currentExchange)){
      event.preventDefault();event.stopPropagation()
      if(!event.repeat)collapse()
    }else if(search.keyDown(event))return
    else if(event.key==='Enter'){
      event.preventDefault()
      if(!event.repeat)ask()
    }else if(event.key==='ArrowUp'&&!draft.value){
      event.preventDefault()
      if(!event.repeat)void expand()
    }
  }
  const compose=<form className="timeline-conversation-compose" onSubmit={event=>{event.preventDefault();ask()}}>
      <div className="overlay-field">
        <button type="button" className="icon" aria-label={identity?.assistantName?t('Ask {assistant}',{assistant:identity.assistantName}):t('Options')} aria-expanded={details} title={[t('Options'),model&&friendly(model)].filter(Boolean).join(' · ')} onClick={()=>details?collapse():setOptions(true)}><AssistantAvatar icon={identity?.assistantIcon} size={20}/></button>
        <textarea ref={field} {...canonical.composerEvents} rows={1} maxLength={16000} spellCheck={false}
          aria-label={identity?.assistantName?t('Message {assistant}',{assistant:identity.assistantName}):t('Message Solum')}
          placeholder={go?t('Find a moment'):identity?.assistantName?t('Ask {assistant} anything…',{assistant:identity.assistantName}):t('Ask Solum anything…')}
          disabled={!ready||pending||sending} value={draft.value} {...search.fieldProps}
          onCompositionStart={()=>{canonical.composerEvents.onCompositionStart();search.dismiss()}}
          onCompositionEnd={event=>{canonical.composerEvents.onCompositionEnd(event);search.change(event.currentTarget.value)}}
          onChange={event=>{
            const value=event.target.value
            if(!canonical.composing.current)search.change(value)
            if(!value.trim())setOptions(false)
            if(currentExchange)setDismissed(exchangeId)
            editDraft({value,...(localOnly&&{onDevice:true})})
          }}
          onKeyDown={onKeyDown}/>
        {moment?.text&&!has&&<button type="button" className="icon" aria-label={t('Ask about this moment: {moment}',{moment:moment.name})} disabled={!ready||pending||conflict} title={t('Adds the text on this screen to your question. It is sent only when you ask.')} onClick={()=>void take()}><Paperclip aria-hidden="true"/></button>}
        {onDraw&&moment?.text&&moment.picture&&<button ref={drawButton} type="button" className="icon" aria-label={t('Draw to ask')} aria-pressed={drawing} disabled={!ready||pending||conflict} title={t('Draw around a part of the picture to ask about it. It is sent only when you ask.')} onClick={()=>onDraw(!drawing)}><Pencil aria-hidden="true"/></button>}
        <PrivateModeButton canonical={canonical} disabled={!ready||pending||sending||conflict}/>
        {dictation&&<DictateButton host={dictation.host} control={dictation.control} allowVoiceElsewhere={dictation.allowVoiceElsewhere} refuseIncognito={dictation.refuseIncognito} alive={dictation.alive}
          field={field} draft={draft.value} setDraft={value=>editDraft(now=>({value,...(localOnly&&{onDevice:true})}))}
          visible={visible} disabled={!ready||pending||sending||conflict} onDevice={localOnly||!!privateNow(canonical)}/>}
        {(!quickAsk||onClose)&&<button className="icon" type="button" aria-label={t('Home')} title={t('Continue in Home chat')+' ('+timelineHomeKeys()+')'} onClick={()=>void expand()}><ArrowUpRight aria-hidden="true"/></button>}
        <button type="submit" className="icon primary" disabled={!!why||pending||sending||!draft.value.trim()} aria-label={t('Ask')} title={why?t(why.key):t('Ask')}><ArrowUp aria-hidden="true"/></button>
        {onClose&&<button type="button" className="icon" aria-label={t('Close')} title={t('Close')} onClick={onClose}><X aria-hidden="true"/></button>}
      </div>
      {(drawing||withPart)&&<p className="muted">{t(pictureNote)}</p>}
      <KeptMessages next={next}/>
      {conflict&&<div role="alert"><p>{t('The draft changed in another window. Choose which version to keep.')}</p><button className="btn" type="button" disabled={saving} onClick={()=>void retryLocal()}>{t('Keep this draft')}</button><button className="btn" type="button" disabled={saving} onClick={()=>void useRemote()}>{t('Use shared draft')}</button></div>}
      {!!draft.attachmentIds.length&&<ul className="flex flex-wrap gap-1" aria-label={t('Files: {count}',{count:draft.attachmentIds.length})}>{draft.attachmentIds.map(id=><li key={id} className="chip"><span dir="auto">{fileNames(id)}</span>
        <button type="button" aria-label={t('Remove {name}',{name:fileNames(id)})} title={t('Remove {name}',{name:fileNames(id)})} onClick={()=>editDraft(now=>({attachmentIds:now.attachmentIds.filter(item=>item!==id)}))}><X/></button></li>)}</ul>}
      {details&&<div className="actions">
        {!!draft.value.trim()&&<span role="status" className="muted"><kbd>↵</kbd> {search.selected?t('Open the result'):t('Ask')}</span>}
        {models&&defaultModel&&model?<HomeModelControls needsConsentInHome={unasked} models={allowedModels} picked={model!==requestedModel?model:draft.modelId??''} defaultModel={localOnly&&!isLocal(defaultModel)?'quota':defaultModel} effort={model!==requestedModel?undefined:draft.effort} defaultEffort={currentInventory?.defaultEffort} disabled={!ready||pending||sending||conflict} change={selection=>editDraft(current=>({...selection,onDevice:current.onDevice||localOnly}))} onDevice={localOnly}/>:<span className="muted" role="status">{t('Answer model')}: {model?friendly(model):t('Loading…')}</span>}
        {localOnly&&!isChoosing(model??'')&&<span className="muted">{t('Only on this computer')}</span>}
      </div>}
      <WhyNotSent why={why} tried={tried} words={!!draft.value.trim()}/>
      {snapshot?.privateMode!=='settings'&&<PrivateModeNote canonical={canonical}/>}
      {(details||draft.value.trim())&&models&&model&&!available&&<p className="muted" role="status">{t(model==='solum-local'?'Connect a language model to ask your assistant. See Help under “Connect a model”.':!draft.modelId&&model===defaultModel?'The default model from Settings is not available now. Choose another one here, or change it in Settings → Models. What you wrote stays.':'This model is not available now. Choose another one here. What you wrote stays.')}</p>}
      {(details||draft.value.trim())&&model&&available&&needsYes&&<p className="muted" role="status">{t('{model} may learn from what you send. Choose it in Home first, where you can agree to that. What you wrote stays.',{model:friendly(model)})}</p>}
      {details&&(web||tools)&&<p className="muted">{t('As on Home, the model may also look on the web and use your tools, as far as your settings allow.')}</p>}
      {modelError&&<p role="alert">{modelError}</p>}
      {saving&&<span role="status" className="sr-only">{t('Saving…')}</span>}
      {(failure||error)&&<p role="alert">{failure||error}</p>}
    </form>
  // The answer to the marked part, beside the mark on the picture (issue 954). It shows only while this window is still looking at that moment and the question was sent with that mark.
  const markAsked=beside&&moment&&beside.momentId===moment.id&&!besideClosed&&!drawing?beside.asked:undefined
  // Only the answer to this question belongs beside the mark; a turn that was already running or that another window asked does not.
  const answersMark=(message:string)=>!!markAsked&&message.trim()===markAsked.question
  const activeForMark=markAsked&&turns.findLast(turn=>!markAsked.before.includes(turn.id)&&answersMark(turn.message))
  const finishedForMark=markAsked&&snapshot?.turns.slice(Math.max(0,markAsked.base-(snapshot.earlier?.count??0))).findLast(turn=>answersMark(turn.message))
  const pictureHost=markAsked&&(activeForMark||finishedForMark)&&typeof document!=='undefined'?document.querySelector('.timeline-picture'):null
  const activePartial=(activeForMark===active?live.partial:undefined)??activeForMark?.partial??''
  const activeStatus=activeForMark?(activeForMark.phase==='waiting'?t('Waiting for your approval'):activeForMark.phase==='cancelling'?t('Stopping…'):activeForMark.phase==='interrupted'?t(activeForMark.end==='stopped'?'Stopped':'Interrupted'):activePartial?t('Answering…'):t('Thinking…')):undefined
  const privateMark=!!markAsked&&(markAsked.private||!!snapshot?.privateMode||!!activeForMark?.privateMode||!!finishedForMark?.privateMode)
  const besideCard=!pictureHost||!beside||!markAsked?null
    :activeForMark?<MarkAnswerCard key={'mark-ask-'+markAsked.seq} mark={beside.mark.region} question={activeForMark.message} text={activePartial} running={activeForMark.phase!=='interrupted'} incomplete={activeForMark.phase==='interrupted'&&activeForMark.end!=='stopped'} status={activeStatus} modelName={activeForMark.modelId?friendly(activeForMark.modelId):undefined} identity={identity} nextDisabled allowNote={!privateMark} onClose={()=>setBesideClosed(true)} onNextQuestion={()=>take(beside.mark)}/>
    :finishedForMark?<MarkAnswerCard key={'mark-ask-'+markAsked.seq} mark={beside.mark.region} question={finishedForMark.message} text={answerText(finishedForMark,t,locale)} status={finishedForMark.unfinished==='stopped'?t('Stopped'):undefined} incomplete={finishedForMark.unfinished==='interrupted'} modelName={finishedForMark.modelUsed?friendly(finishedForMark.modelUsed):undefined} identity={identity} nextDisabled={!ready||pending||sending||conflict} allowNote={!privateMark} onClose={()=>setBesideClosed(true)} onNextQuestion={()=>take(beside.mark)}/>
    :null
  return <section className="timeline-conversation" data-timeline-conversation data-drawing={drawing||undefined} data-has-results={!!search.results||undefined} data-has-exchange={!!(turns.length||currentExchange||queue.length||next.items.length)||undefined} aria-label={t('Home')}>
    {compose}
    <BesideTurns turns={others} decision={decision} stop={stop} stopping={pending} next={next} identity={identity} nameOf={friendly} model={friendly('auto')} onReviewHome={expand}/>
    {search.results}
    {exchange}
    {besideCard&&pictureHost&&createPortal(besideCard,pictureHost)}
  </section>
}
