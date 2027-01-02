import {localWidgetPlan} from '../../../packages/core/src/widgets/local'
import {useCallback,useEffect,useRef,useState} from 'react'
import {useApi} from './workspace'
import {isUsedUp} from '../../../packages/core/src/models/limits'
import type {Api,Bootstrap,Effort,HomeActive,HomeLive,HomeNext} from './api'
import {homeDecision,isAlways,type Decision} from './components/ChatTools'
import {turnCount,type HomeSnapshot,type SharedHomeDraft,type useCanonicalHome} from './useCanonicalHome'
import {useI18n,type MessageKey} from './i18n'
import {homeError} from './homeError'
import {anotherThan} from './limits'

/** What Home, Timeline and Quick Ask do in the same way: send, also while an answer is made, show it while it is written, and
 * handle the messages that wait. */
type Canonical=ReturnType<typeof useCanonicalHome>
type Active=HomeSnapshot['active']
export const isRunning=(active:Active):active is NonNullable<Active>=>!!active&&active.phase!=='interrupted'
/** All that is being answered, or was left without an answer: what goes on beside the newest question, and that one last. */
export const homeTurns=(snapshot:Pick<HomeSnapshot,'active'|'beside'>|undefined):HomeActive[]=>[...(snapshot?.beside??[]),...(snapshot?.active?[snapshot.active]:[])]
const statusOf=(problem:unknown)=>(problem as {status?:number}|undefined)?.status

/** Why Send cannot work. `quiet`: another line says it already, so this one comes only when the user tries it all the same. */
export type Why={key:MessageKey;quiet?:boolean}
/** Counts the tries to send what cannot be sent, so that each one is answered, also for a screen reader. */
export function useTries(why:Why|undefined) {
  const [tried,setTried]=useState(0),[of,setOf]=useState(why?.key)
  // Not in an effect: that runs after the new reason is on the screen, and would take back a try that came right then.
  if(of!==why?.key){setOf(why?.key);setTried(0)}
  return {tried,tell:useCallback(()=>setTried(count=>count+1),[])}
}

type Ask=Parameters<Api['askHome']>[0]
/** Hands the shared draft to solumd. It is asked for until the daemon has taken it, which is long before the answer is there, and
 * while another answer is made, too. */
export function useHomeSend(canonical:Canonical,{onDevice,modelId,effort,available,localCards=false,needsYes=false,uploading=false,more,before,after,failed}:{
  onDevice:boolean;modelId?:string;effort?:Effort
  /** Undefined while the models are not known yet. */
  available:boolean|undefined;localCards?:boolean;needsYes?:boolean;uploading?:boolean
  /** What this window allows on top. */
  more?:(accepted:SharedHomeDraft)=>Partial<Ask>
  before?:()=>void;after?:(result:Awaited<ReturnType<Api['askHome']>>)=>unknown;failed?:()=>void
}) {
  const api=useApi(),{t,locale}=useI18n(),{snapshot,draft,ready,conflict,editDraft,flush,look}=canonical
  const [sending,setSending]=useState(false),[error,setError]=useState('')
  const alive=useRef(false),going=useRef<{revision?:number}|undefined>(undefined),field=useRef<HTMLElement|undefined>(undefined),refused=useRef<string|undefined>(undefined)
  const workspace=useRef(0),attempt=useRef(0)
  useEffect(()=>{
    alive.current=true
    setSending(false);setError('')
    return()=>{alive.current=false;workspace.current++;going.current=undefined;field.current=undefined;refused.current=undefined}
  },[canonical.workspaceKey])
  const canAnswer=(message:string)=>available||(localCards&&!draft.attachmentIds.length&&!!localWidgetPlan(message))
  const why:Why|undefined=!ready||available===undefined?{key:'Loading…',quiet:true}
    :conflict?{key:'Choose which version of the draft to keep first.',quiet:true}
    :snapshot?.queue.length?{key:'A previous message is kept. New requests wait until it is resolved.'}
    :uploading?{key:'A file is still being uploaded. You can send when it is there.'}
    :!canAnswer(draft.value)?{key:'No model is available for this message. Choose another one.',quiet:true}
    :needsYes?{key:'Agree to this model in Home first.',quiet:true}
    :!draft.value.trim()&&draft.attachmentIds.length?{key:'Write something to go with the file.',quiet:true}:undefined
  const {tried,tell}=useTries(why)
  const finish=useCallback((mine:{revision?:number})=>{if(going.current===mine){going.current=undefined;if(alive.current)setSending(false)}},[])
  useEffect(()=>{
    // solumd has taken the draft. The answer can take minutes, and the next message does not wait for it.
    const mine=going.current
    if(mine?.revision!==undefined&&snapshot&&isRunning(snapshot.active)&&snapshot.draft.revision>mine.revision)finish(mine)
    // It was refused because of a turn that is over by now.
    if(refused.current&&snapshot?.active?.id!==refused.current){refused.current=undefined;setError('')}
  },[snapshot,finish])
  useEffect(()=>{
    // The field was off for a moment, which takes the focus away.
    if(sending||!field.current)return
    if(document.activeElement===document.body)field.current.focus()
    field.current=undefined
  },[sending])
  async function send(text=draft.value,attachmentIds=draft.attachmentIds) {
    const message=text.trim()
    if(going.current||canonical.composing.current)return
    if(why||!canAnswer(message)){if(message||attachmentIds.length)tell();return}
    if(!message)return
    const mine:{revision?:number}={},files=JSON.stringify(attachmentIds)
    const scope=workspace.current,request=++attempt.current
    const here=()=>alive.current&&workspace.current===scope
    going.current=mine;refused.current=undefined
    if(document.activeElement instanceof HTMLTextAreaElement)field.current=document.activeElement
    setSending(true);setError('')
    let soon:ReturnType<typeof setTimeout>|undefined
    try{
      // Flush this draft through its exact revision before the sole canonical
      // Ask route claims it. Never construct a conversation or send on a read.
      editDraft({value:text,attachmentIds,onDevice,modelId,effort})
      const accepted=await flush()
      if(!accepted||!here()||going.current!==mine)return
      // Another window may have edited the draft meanwhile. Never send a model, a message or files that differ from what
      // was visible when Send was pressed, and never lower its privacy.
      if(accepted.value.trim()!==message||accepted.modelId!==modelId||accepted.effort!==effort||JSON.stringify(accepted.attachmentIds)!==files){setError(t('The shared draft changed. Review it before sending.'));return}
      if(!!accepted.privateMode!==!!draft.privateMode){setError(t('The shared draft changed. Review it before sending.'));return}
      if(accepted.onDevice!==onDevice){setError(t('Home chat privacy settings changed. Nothing more was sent. Check Settings and try again.'));return}
      before?.()
      mine.revision=accepted.revision
      const asked=api.askHome({message,modelId:accepted.modelId,effort:accepted.effort,attachmentIds:accepted.attachmentIds,onDevice:accepted.onDevice,...(accepted.privateMode&&{privateMode:true}),expectedRevision:accepted.revision,...more?.(accepted)})
      // The message shows as soon as it is taken, and not with the next look.
      soon=setTimeout(()=>{if(here())void look()},150)
      const result=await asked
      if(here())await look()
      if(here())await after?.(result)
    }catch(problem){
      if(!here())return
      failed?.()
      const now=await look()
      if(!here()||request!==attempt.current)return
      // The interrupted turn already tells all windows what happened. Don't
      // announce it again under the draft, or replay a late failure over a newer ask.
      const before=homeTurns(snapshot).map(turn=>turn.id),shown=statusOf(problem)===502&&homeTurns(now).some(turn=>turn.phase==='interrupted'&&turn.problem&&turn.message===message&&!before.includes(turn.id))
      if(!shown)setError(homeError(problem,locale))
      if(statusOf(problem)===409&&isRunning(now?.active))refused.current=now.active.id
    }finally{clearTimeout(soon);finish(mine)}
  }
  return {send,sending,why,tried,error,setError}
}

/** For a message that got no answer because its program is at its limit: another one that can answer it. It is the choice of the chat
 * from then on, as if the user had picked it and sent the message again, which is back in the field. */
export function useAnotherProgram({snapshot,draft,editDraft}:Canonical,data:Bootstrap,model:string,send:()=>unknown):{name:string;ask:()=>void}|undefined {
  const [chosen,setChosen]=useState<string>(),active=snapshot?.active
  // What goes along depends on the model, so it is sent with the first picture that has the new one, and never later.
  useEffect(()=>{if(!chosen)return;setChosen(undefined);if(chosen===model)void send()},[chosen])
  if(active?.phase!=='interrupted'||!active.problem||!isUsedUp(active.problem)||draft.onDevice||data.settings.privacy.homeLocalOnly)return
  if(draft.value.trim()!==[active.message,...(active.additions??[]).map(item=>item.message)].join('\n\n').trim())return
  const other=anotherThan(active.modelId??'',data)
  return other&&{name:other.name,ask:()=>{editDraft({modelId:other.id,effort:undefined});setChosen(other.id)}}
}

/** solumd answers as often as there is a new word, and this is as often as the text is drawn. */
const PAUSE=100,AGAIN=1500,LONGEST=30_000
/** The text of the running answer and what goes on before it. A window that nobody sees does not ask, and a solumd that does not
 * have the route is asked once a turn. Then it is what the usual look at the conversation brings. */
export function useLiveAnswer({snapshot,look}:Canonical,visible=true):Pick<HomeLive,'doing'>&{partial?:string} {
  const api=useApi(),active=snapshot?.active
  const [live,setLive]=useState<HomeLive>(),[seen,setSeen]=useState(()=>document.visibilityState!=='hidden')
  const last=useRef<{turn:string;at:number}|undefined>(undefined),done=useRef<string|undefined>(undefined)
  useEffect(()=>{
    const change=()=>setSeen(document.visibilityState!=='hidden')
    document.addEventListener('visibilitychange',change)
    return()=>document.removeEventListener('visibilitychange',change)
  },[])
  const turn=active&&(active.phase==='running'||active.phase==='cancelling')&&visible&&seen?active.id:undefined
  useEffect(()=>{
    if(!turn||done.current===turn)return
    let request:AbortController|undefined,timer:ReturnType<typeof setTimeout>|undefined,on=true
    const later=(run:()=>void,after:number)=>{timer=setTimeout(run,after)}
    const ask=async()=>{
      const mine=request=new AbortController(),end=setTimeout(()=>mine.abort(),LONGEST)
      try{
        const next=await api.homeLive(turn,last.current?.turn===turn?last.current.at:0,mine.signal)
        if(!on)return
        if(next.turn!==turn){void look();later(ask,AGAIN);return}
        last.current=next;setLive(next)
        if(next.ended){done.current=turn;void look()}
        else later(ask,PAUSE)
      }catch(problem){
        if(!on)return
        setLive(undefined)
        if(statusOf(problem)===404)done.current=turn
        else later(ask,AGAIN)
      }finally{clearTimeout(end)}
    }
    void ask()
    return()=>{on=false;request?.abort();clearTimeout(timer)}
  },[api,turn,look])
  // What an ended turn has left is only what solumd has kept of it.
  const newest=isRunning(active)&&live?.turn===active.id?live:active
  return {partial:newest?.partial||undefined,doing:newest?.doing}
}

/** What the user decides about a call of a tool. Only that call is locked: the rest of the answer comes with the reply, and until
 * then the turn can be stopped and the next message can be written. Each turn has a question of its own. */
export function useDecision({look}:Canonical,setError:(error:string)=>void,always?:()=>void) {
  const api=useApi(),{locale}=useI18n(),[deciding,setDeciding]=useState<readonly string[]>([]),going=useRef(new Set<string>())
  return {deciding:({waiting}:HomeActive)=>!!waiting&&deciding.includes(waiting.id),decide:async({id,phase,waiting:call}:HomeActive,decision:Decision)=>{
    if(phase!=='waiting'||!call||going.current.has(call.id))return
    going.current.add(call.id);setDeciding([...going.current]);setError('')
    const soon=setTimeout(()=>void look(),150)
    let failed:unknown
    try{await api.decideHomeCall(...homeDecision(call,decision));if(isAlways(decision))always?.()}
    catch(problem){failed=problem}
    finally{
      clearTimeout(soon)
      const now=await look()
      if(failed&&(statusOf(failed)!==502||!homeTurns(now).some(turn=>turn.id===id&&turn.problem)))setError(homeError(failed,locale))
      going.current.delete(call.id);setDeciding([...going.current])
    }
  }}
}
export type DecisionOf=ReturnType<typeof useDecision>

/** The last thing that the user has asked. It stays the same when a message that waited goes out by itself, so that the view does
 * not jump away from someone who reads further up. */
export const newestAsked=({active,next}:Pick<HomeSnapshot,'active'|'next'>)=>[...(active?[active,...(active.additions??[])]:[]),...(next??[])].at(-1)?.message

/** Whether the running message is one that has waited. Then the answer before it has only just come, and stays in view. */
export function useWentOutByItself(snapshot:HomeSnapshot|undefined) {
  const waited=useRef<string[]>([]),active=snapshot?.active
  if(snapshot?.next?.length)waited.current=snapshot.next.flatMap(item=>[item.id,item.message])
  return !!active&&(waited.current.includes(active.id)||waited.current.includes(active.message))
}

/** Whether an answer has come while the running message was already there. It is the one to an earlier question, and new. */
export function useAnsweredBeside(snapshot:HomeSnapshot|undefined) {
  const began=useRef<{id:string;turns:number}|undefined>(undefined),id=snapshot?.active?.id,turns=turnCount(snapshot)
  if(id!==began.current?.id)began.current=id===undefined?undefined:{id,turns}
  return !!began.current&&turns>began.current.turns
}

type Asked={id?:string|number;message:string;additions?:{message:string}[]}
const paragraphs=(text:string)=>'\n\n'+text.trim()+'\n\n'
/** What was asked in this opening of a window, out of all that the shared conversation has. It is known by its words until it has an
 * id, and then by both, so one that is changed while it waits is still there. */
export function useAskedHere(snapshot:Pick<HomeSnapshot,'active'|'beside'|'next'>|undefined) {
  const words=useRef(new Set<string>()),ids=useRef(new Set<string>())
  const add=(message:string)=>{if(message.trim())words.current.add(paragraphs(message))}
  // What was added to a message stands in the same turn, as a paragraph of its own.
  const has=({id,message,additions=[]}:Asked)=>typeof id==='string'&&ids.current.has(id)||[message,...additions.map(item=>item.message)].some(text=>[...words.current].some(one=>paragraphs(text).includes(one)))
  for(const item of [...homeTurns(snapshot),...(snapshot?.next??[])])if(has(item)){ids.current.add(item.id);add(item.message)}
  return {add,has}
}

/** Words that no longer go out, for as long as the field has others. */
export type KeptWords={message:string;onDevice:boolean;files:string[];privateMode?:true}
type Editing={id:string;text:string;before:string;revision:number;onDevice:boolean}
const GONE='This message has gone out already.'
export function useNextMessages({snapshot,ready,conflict,editDraft,look}:Canonical) {
  const api=useApi(),{t,locale}=useI18n(),items=snapshot?.next
  const [editing,setEditing]=useState<Editing>(),[kept,setKept]=useState<KeptWords[]>([]),[busy,setBusy]=useState(''),[error,setError]=useState('')
  const acting=useRef(false)
  const workspace=snapshot?.workspaceKey
  // Only what belongs to another workspace is dropped. Before the first one is known there is nothing, and a quick click on Edit must not be lost to it.
  useEffect(()=>workspace?()=>{setEditing(undefined);setKept([]);setError('')}:undefined,[workspace])
  const keep=(words:KeptWords)=>setKept(list=>[...list,words])
  useEffect(()=>{
    // It went out, or another window took it back, while its words were changed here. What was written stays.
    if(!editing||busy||!snapshot||items?.some(item=>item.id===editing.id&&item.state!=='joining'))return
    setEditing(undefined)
    if(!editing.text.trim()||editing.text===editing.before)return
    keep({message:editing.text,onDevice:editing.onDevice,files:[]});setError(t('This message no longer waits, so your change was not saved.'))
  },[snapshot,items,editing,busy,t])
  /** Behind what is in the field, so that nothing is lost. */
  const put=(...words:KeptWords[])=>words.length>0&&editDraft(now=>({
    value:[now.value.trimEnd(),...words.map(item=>item.message)].filter(Boolean).join('\n\n'),
    attachmentIds:[...new Set([...now.attachmentIds,...words.flatMap(item=>item.files)])],onDevice:now.onDevice||words.some(item=>item.onDevice),...(words.some(item=>item.privateMode)&&{privateMode:true})}))
  async function act(item:HomeNext,run:()=>Promise<unknown>):Promise<boolean> {
    if(acting.current)return false
    acting.current=true;setBusy(item.id);setError('')
    try{await run();return true}
    catch(problem){
      const now=await look(),there=now?.next?.find(other=>other.id===item.id)
      const changed=statusOf(problem)===409&&there&&there.state!=='joining'&&there.revision!==item.revision
      if(changed)setEditing(mine=>mine?.id===item.id?{...mine,revision:there.revision}:mine)
      setError(changed?t('This message was changed in another window. Save again to keep your version.'):statusOf(problem)===409&&!(there&&there.state!=='joining')?t(GONE):homeError(problem,locale))
      return false
    }finally{await look();acting.current=false;setBusy('')}
  }
  return {
    items:items??[],editing,kept,busy,error,
    edit:(item:HomeNext)=>{setError('');setEditing({id:item.id,text:item.message,before:item.message,revision:item.revision,onDevice:item.onDevice})},
    change:(text:string)=>setEditing(mine=>mine&&{...mine,text}),
    stopEditing:()=>setEditing(undefined),
    save:async(item:HomeNext)=>{
      const mine=editing
      if(!mine?.text.trim()||mine.id!==item.id)return false
      if(mine.text===item.message){setEditing(undefined);return true}
      if(!await act({...item,revision:mine.revision},()=>api.changeHomeNext(item.id,mine.text.trim(),mine.revision)))return false
      setEditing(undefined);return true
    },
    takeBack:(item:HomeNext)=>act(item,async()=>{
      const answer=await api.takeBackHomeNext(item.id) as {message?:unknown}|null
      const words={message:typeof answer?.message==='string'?answer.message:item.message,onDevice:item.onDevice,files:item.files.map(file=>file.id),...(item.privateMode&&{privateMode:true as const})}
      setEditing(mine=>mine?.id===item.id?undefined:mine)
      let empty=false
      if(ready&&!conflict)editDraft(now=>{empty=!now.value.trim()&&!now.attachmentIds.length;return empty?{value:words.message,attachmentIds:words.files,onDevice:now.onDevice||words.onDevice,...(words.privateMode&&{privateMode:true})}:{}})
      if(!empty)keep(words)
    }),
    sendAgain:(item:HomeNext)=>act(item,()=>api.sendHomeNext(item.id)),
    use:(words:KeptWords)=>{put(words);setKept(list=>list.filter(item=>item!==words));setError('')},
    /** A question without an answer, with all that was added to it. Nothing is sent before the user sends it. */
    askAgain:({message,additions=[],onDevice,files=[],privateMode}:HomeActive)=>put({message:[message,...additions.map(item=>item.message)].join('\n\n'),onDevice,files:files.map(file=>file.id),...(privateMode&&{privateMode})}),
    drop:(words:KeptWords)=>{setKept(list=>list.filter(item=>item!==words));setError('')},
    /** Before the window goes away, because only the draft outlives it. */
    putAll:()=>{
      put(...kept,...(editing&&editing.text.trim()&&editing.text!==editing.before?[{message:editing.text,onDevice:editing.onDevice,files:[]}]:[]))
      setKept([]);setEditing(undefined)
    },
  }
}
export type NextMessagesOf=ReturnType<typeof useNextMessages>
