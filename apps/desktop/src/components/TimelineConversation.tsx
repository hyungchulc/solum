import {useEffect,useRef,useState,type RefObject} from 'react'
import {createPortal} from 'react-dom'
import {Paperclip,Pencil,X} from 'lucide-react'
import {useApi} from '../workspace'
import type {AttachmentMeta,Bootstrap,Api} from '../api'
import type {Mark} from '../timelineDraw'
import {isChoosing} from '../../../../packages/core/src/settings/settings'
import {MODE_NAMES} from '../modelChoice'
import {HomeModelControls,availabilityOfChoice} from './HomeModelControls'
import {PrivateModeButton,PrivateModeNote} from './PrivateModeChoice'
import {pressed,timelineHomeKeys} from '../shortcuts'
import {isImeEvent} from '../commandPalette'
import {turnCount,useCanonicalHome} from '../useCanonicalHome'
import {newestAsked,useDecision,useHomeSend,useLiveAnswer,useNextMessages,useWentOutByItself,isRunning} from '../useHomeTurn'
import {useChatScroll} from '../useChatScroll'
import {useOverlayExchange} from '../useOverlayExchange'
import {noteOverlayAsk} from '../overlayPlace'
import {useI18n,type MessageKey} from '../i18n'
import {nativeTimelineWindow} from '../nativeTimelineWindow'
import {beginTimelineClose, holdTimelineDraft, takeTimelineDraft, timelineGeneration} from '../timelinePresentation'
import {AskedOn,HomeTurn,KeptMessages,NextMessages,WhyNotSent} from './HomeTurn'
import {useMyTools} from './ChatTools'
import {helpOf,offersTools,searchesWeb} from '../homeHelp'
import type {SourceDoor} from './ContextSources'
import {AssistantAvatar,type Identity} from './AssistantIdentity'
import {ChatAnswer,answerText} from './ChatAnswer'
import {MarkAnswerCard} from './MarkAnswerCard'
import {errorMessage} from './ui'
import {ContextMenuArea} from '../contextMenu'
import {messageMenuItems,quoted,taskFromText} from '../contextMenus'

/** Presentation only. Both Home and Timeline edit the same daemon-owned
 * revisioned draft and read the same conversation. No automatic submit,
 * local storage, conversation creation, or prompt handoff. */
export function TimelineConversation({workspaceKey,onExpandHome,nativeOverlay,beforeClose,identity,policyLocalOnly=false,modelChoices,modelDefault,pictureChoice='',quickAsk=false,openSource,moment,drawing=false,onDraw,takeMark}:{workspaceKey:string;onExpandHome:()=>void|Promise<void>;nativeOverlay:boolean;beforeClose:RefObject<(()=>Promise<boolean>)|undefined>;identity?:Identity;policyLocalOnly?:boolean;modelChoices?:Bootstrap["models"];modelDefault?:string;/** What the user chose about a picture of the screen going to a model outside this computer. */pictureChoice?:import('../../../../packages/core/src/types').PictureOutsideChoice;quickAsk?:boolean;openSource?:SourceDoor;moment?:{id:string;name:string;text:boolean;picture?:boolean};drawing?:boolean;onDraw?:(on:boolean)=>void;takeMark?:RefObject<((mark?:Mark)=>Promise<boolean>)|undefined>}) {
  const api=useApi(),{t,locale}=useI18n(),canonical=useCanonicalHome(workspaceKey)
  const {snapshot,draft,ready,conflict,saving,error,editDraft,refresh,retryLocal,useRemote}=canonical
  const live=useLiveAnswer(canonical),next=useNextMessages(canonical),byItself=useWentOutByItself(snapshot)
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
  // What the model gets of the marked part, as the choice in Settings stands now.
  const pictureNote: MessageKey = pictureChoice==='always' ? 'The model gets the text of the whole screen and where the marked part is. A model that can see pictures also gets the picture of the marked part, on this computer and outside it.'
    : pictureChoice==='text_only' ? 'The model gets only the text of the whole screen and where the marked part is. The picture of the marked part is not sent.'
    : pictureChoice==='local_only' ? 'The model gets the text of the whole screen and where the marked part is. Only a model on this computer that can see pictures gets the picture of the marked part; a model outside this computer gets nothing of it.'
    : pictureChoice==='never' ? 'The model gets the text of the whole screen and where the marked part is. No model gets the picture of the marked part.'
    : "The model gets the text of the whole screen and where the marked part is. A model on this computer that can see pictures gets the picture of the marked part. A model outside this computer, such as an official API model whose company’s model list says it takes images, asks you first."
  const friendly=(id:string)=>isChoosing(id)?t(MODE_NAMES[id]):models?.find(item=>item.id===id)?.name??({claude:'Claude',codex:'Codex',agy:'Gemini',grok:'Grok',opencode:'OpenCode','solum-local':'Solum Local'} as Record<string,string>)[id]??(id.startsWith('ollama/')?id.slice(7)+' (Ollama)':id)
  // The same help as on Home. solumd leaves the web out when that is off in the settings.
  const mine=useMyTools('chat',true,true)
  const web=!localOnly&&!!model&&searchesWeb(models??[],model),tools=!localOnly&&!!model&&offersTools(model,mine)
  const same=model===requestedModel
  // No per-window privacy switch. An already-private draft or the workspace
  // policy remains private; never lower privacy for this submission.
  const {send,sending,why,tried,error:failure,setError:setFailure}=useHomeSend(canonical,{onDevice:localOnly,modelId:same?draft.modelId:model,effort:same?draft.effort:undefined,available:models||modelError?available:undefined,needsYes,
    more:accepted=>({...(model?helpOf(accepted.onDevice,model,web,tools?mine.grant:undefined):{}),...(quickAsk&&{quick:true})}),failed:()=>mine.look(),
    // Before the request, because the window can be gone when it is answered.
    before:()=>{
      const now=latest.current.snapshot
      noteOverlayAsk(workspaceKey,now?.conversation?.id??null,turnCount(now),(isRunning(now?.active)?1:0)+(now?.next?.length??0))
    }})
  const [pending,setPending]=useState(false)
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
  /** The marked part the answer beside the picture belongs to (#954), and the question that was asked about it. */
  const [beside,setBeside]=useState<{mark:Mark;momentId:string;files:string[];asked?:{base:number;activeAt?:string;seq:number;private:boolean;question:string}}>(),[besideClosed,setBesideClosed]=useState(false)
  const askSeq=useRef(0)
  useEffect(()=>{setBeside(undefined);setBesideClosed(false)},[moment?.id])
  const has=!!moment&&draft.attachmentIds.includes(taken[moment.id]?.[0]??'')
  const field=useRef<HTMLTextAreaElement>(null),drawButton=useRef<HTMLButtonElement>(null),marked=useRef(false)
  const take=async(mark?:Mark)=>{
    if(!moment||has&&!mark||!ready||conflict||sending)return false
    const {id}=moment,before=taken[id]??[]
    let markedFiles:string[]=[]
    const done=await action(async()=>{
      const {attachment,picture}=await api.homeMoment(id,...(mark?[mark]:[])),files=[attachment,...(picture?[picture]:[])],ids=files.map(file=>file.id)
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
  /** Sends the question, and remembers that this one is about the marked part when its files are still attached. */
  const askWithMark=()=>{
    const ids=draft.attachmentIds
    setBeside(now=>now&&{...now,asked:now.files.length>0&&now.files.every(file=>ids.includes(file))?{base:turnCount(snapshot),activeAt:snapshot?.active?.id,seq:++askSeq.current,private:!!draft.privateMode||!!snapshot?.privateMode,question:draft.value.trim()}:undefined})
    void send()
  }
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
  const waiting=snapshot?.active?.phase==='waiting'?snapshot.active.waiting:undefined
  const {deciding,decide}=useDecision(canonical,setFailure)
  // The answer that has just come is read from its start, so only one that is written here is followed.
  const asked=useRef<string|undefined>(undefined);asked.current=snapshot&&newestAsked(snapshot)||asked.current
  const scroll=useChatScroll(true,asked.current,live.partial?snapshot?.active?.id+' '+live.partial.length:'')
  const exchange=<div ref={scroll.ref} onScroll={scroll.onScroll} className="timeline-conversation-log" role="log" aria-label={t('Home')}>
      {!ready&&<p role="status">{t('Loading…')}</p>}
      {(!snapshot?.active||byItself)&&currentExchange&&<div key={currentExchange.createdAt+':'+turnCount(snapshot)} className="timeline-conversation-turn">
        {!!(currentExchange.message||currentExchange.files.length)&&<ContextMenuArea className="message-user whitespace-pre-wrap" items={()=>messageMenu(currentExchange.message)}>{currentExchange.message}{currentExchange.files.map((file,index)=><div key={index} className="muted mt-1">{file.name}</div>)}<AskedOn device={currentExchange.device}/></ContextMenuArea>}
        <ChatAnswer answer={currentExchange} identity={identity} modelName={friendly} models={models} onReviewHome={expand} openSource={openSource??{open:expand,here:()=>false}} menu={messageMenu}/>
      </div>}
      {snapshot?.queue.map(item=><p key={item.id} className="muted">{t('Waiting')}: {item.message}</p>)}
      {snapshot?.active&&<div className="timeline-conversation-turn"><HomeTurn active={snapshot.active} live={live} several={!!next.items.length} identity={identity} nameOf={friendly} model={snapshot.active.modelId?friendly(snapshot.active.modelId):snapshot.conversation?.modelId?friendly(snapshot.conversation.modelId):t('Home')}
        deciding={deciding} decide={decision=>void decide(decision)} stopping={pending} cancel={()=>void action(()=>api.cancelHome(snapshot.active!.id))} stop={t(waiting?'Cancel':'Stop')} onReviewHome={expand} messageMenu={messageMenu}/></div>}
      <NextMessages next={next} nameOf={friendly}/>
    </div>
  const compose=<form className="timeline-conversation-compose" onSubmit={event=>{event.preventDefault();askWithMark()}}>
      <KeptMessages next={next}/>
      {conflict&&<div role="alert"><p>{t('The draft changed in another window. Choose which version to keep.')}</p><button className="btn" type="button" disabled={saving} onClick={()=>void retryLocal()}>{t('Keep this draft')}</button><button className="btn" type="button" disabled={saving} onClick={()=>void useRemote()}>{t('Use shared draft')}</button></div>}
      {!!draft.attachmentIds.length&&<ul className="flex flex-wrap gap-1" aria-label={t('Files: {count}',{count:draft.attachmentIds.length})}>{draft.attachmentIds.map(id=><li key={id} className="chip"><span dir="auto">{fileNames(id)}</span>
        <button type="button" aria-label={t('Remove {name}',{name:fileNames(id)})} title={t('Remove {name}',{name:fileNames(id)})} onClick={()=>editDraft(now=>({attachmentIds:now.attachmentIds.filter(item=>item!==id)}))}><X/></button></li>)}</ul>}
      {moment?.text&&!has&&<button type="button" className="btn justify-self-start" disabled={!ready||pending||conflict} title={t('Adds the text on this screen to your question. It is sent only when you ask.')} onClick={()=>void take()}><Paperclip size={14} aria-hidden="true"/>{t('Ask about this moment: {moment}',{moment:moment.name})}</button>}
      {onDraw&&moment?.text&&moment.picture&&<button ref={drawButton} type="button" className="btn justify-self-start" aria-pressed={drawing} disabled={!ready||pending||conflict} title={t('Draw around a part of the picture to ask about it. It is sent only when you ask.')} onClick={()=>onDraw(!drawing)}><Pencil size={14} aria-hidden="true"/>{t('Draw to ask')}</button>}
      {(drawing||withPart)&&<p className="muted">{t(pictureNote)}</p>}
      <textarea ref={field} {...canonical.composerEvents} className="field" rows={3} maxLength={16000} aria-label={identity?.assistantName?t('Message {assistant}',{assistant:identity.assistantName}):t('Message Solum')} placeholder={identity?.assistantName?t('Ask {assistant} anything…',{assistant:identity.assistantName}):t('Ask Solum anything…')} disabled={!ready||pending||sending} value={draft.value} onChange={event=>editDraft({value:event.target.value,...(localOnly&&{onDevice:true})})} onKeyDown={quickAsk?event=>{if(event.key==='Enter'&&!event.shiftKey&&!event.altKey&&!event.ctrlKey&&!event.metaKey&&!canonical.composing.current&&!isImeEvent(event.nativeEvent)){event.preventDefault();if(!event.repeat&&!pending&&!sending)askWithMark()}}:undefined}/>
      <div className="actions">
        {models&&defaultModel&&model?<HomeModelControls models={allowedModels} picked={model!==requestedModel?model:draft.modelId??''} defaultModel={localOnly&&!isLocal(defaultModel)?'auto':defaultModel} effort={model!==requestedModel?undefined:draft.effort} disabled={!ready||pending||sending||conflict} change={selection=>editDraft(current=>({...selection,onDevice:current.onDevice||localOnly}))}/>:<span className="muted" role="status">{t('Chat model')}: {model?friendly(model):t('Loading…')}</span>}
        <PrivateModeButton canonical={canonical} disabled={!ready||pending||sending||conflict}/>
        {localOnly&&<span className="muted">{t('Only on this computer')}</span>}
        <button type="submit" className="btn primary" disabled={!!why||pending||sending||!draft.value.trim()} title={why&&t(why.key)}>{t('Ask')}</button>
      </div>
      <WhyNotSent why={why} tried={tried} words={!!draft.value.trim()}/>
      {snapshot?.privateMode!=='settings'&&<PrivateModeNote canonical={canonical}/>}
      {models&&model&&!available&&<p className="muted" role="status">{t(model==='solum-local'?'Connect a language model to ask your assistant. See Help under “Connect a model”.':!draft.modelId&&model===defaultModel?'The default model from Settings is not available now. Choose another one here, or change it in Settings → Models. What you wrote stays.':'This model is not available now. Choose another one here. What you wrote stays.')}</p>}
      {model&&available&&needsYes&&<p className="muted" role="status">{t('{model} may learn from what you send. Choose it in Home first, where you can agree to that. What you wrote stays.',{model:friendly(model)})}</p>}
      {(web||tools)&&<p className="muted">{t('As on Home, the model may also look on the web and use your tools, as far as your settings allow.')}</p>}
      {modelError&&<p role="alert">{modelError}</p>}
      {saving&&<span role="status" className="muted">{t('Saving…')}</span>}
      {(failure||error)&&<p role="alert">{failure||error}</p>}
    </form>
  // The answer to the marked part, beside the mark on the picture (#954). It shows only while this window is still looking at that moment and the question was sent with that mark.
  const markAsked=beside&&moment&&beside.momentId===moment.id&&!besideClosed&&!drawing?beside.asked:undefined
  // Only the answer to this question belongs beside the mark; a turn that was already running or that another window asked does not.
  const answersMark=(message:string)=>!!markAsked&&message.trim()===markAsked.question
  const activeForMark=markAsked&&snapshot?.active&&snapshot.active.id!==markAsked.activeAt&&answersMark(snapshot.active.message)?snapshot.active:undefined
  const finished=markAsked&&turnCount(snapshot)>markAsked.base?(currentExchange??snapshot?.turns.at(-1)):undefined
  const finishedForMark=finished&&answersMark(finished.message)?finished:undefined
  const pictureHost=markAsked&&(activeForMark||finishedForMark)&&typeof document!=='undefined'?document.querySelector('.timeline-picture'):null
  const activePartial=activeForMark?(live.partial??activeForMark.partial??''):''
  const activeStatus=activeForMark?(activeForMark.phase==='waiting'?t('Waiting for your approval'):activeForMark.phase==='cancelling'?t('Stopping…'):activeForMark.phase==='interrupted'?t('Interrupted'):activePartial?t('Answering…'):t('Thinking…')):undefined
  const privateMark=!!markAsked&&(markAsked.private||!!snapshot?.privateMode||!!activeForMark?.privateMode||!!finishedForMark?.privateMode)
  const besideCard=!pictureHost||!beside||!markAsked?null
    :activeForMark?<MarkAnswerCard key={'mark-ask-'+markAsked.seq} mark={beside.mark.region} question={activeForMark.message} text={activePartial} running={activeForMark.phase!=='interrupted'} incomplete={activeForMark.phase==='interrupted'} status={activeStatus} modelName={activeForMark.modelId?friendly(activeForMark.modelId):undefined} identity={identity} nextDisabled allowNote={!privateMark} onClose={()=>setBesideClosed(true)} onNextQuestion={()=>take(beside.mark)}/>
    :finishedForMark?<MarkAnswerCard key={'mark-ask-'+markAsked.seq} mark={beside.mark.region} question={finishedForMark.message} text={answerText(finishedForMark,t,locale)} incomplete={!!finishedForMark.unfinished} modelName={finishedForMark.modelUsed?friendly(finishedForMark.modelUsed):undefined} identity={identity} nextDisabled={!ready||pending||sending||conflict} allowNote={!privateMark} onClose={()=>setBesideClosed(true)} onNextQuestion={()=>take(beside.mark)}/>
    :null
  return <section className="timeline-conversation" data-timeline-conversation data-has-exchange={!!(snapshot?.active||currentExchange||snapshot?.queue.length||next.items.length)||undefined} aria-label={t('Home')}>
    {!quickAsk&&<header className="timeline-conversation-header"><strong className="flex items-center gap-2"><AssistantAvatar icon={identity?.assistantIcon} size={20}/><span dir="auto">{identity?.assistantName||t('Home')}</span></strong><button className="btn" type="button" onClick={()=>void expand()}>{t('Home')} <kbd>{timelineHomeKeys()}</kbd></button></header>}
    {quickAsk?<>{compose}{exchange}</>:<>{exchange}{compose}</>}
    {besideCard&&pictureHost&&createPortal(besideCard,pictureHost)}
  </section>
}
