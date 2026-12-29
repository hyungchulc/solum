import {useEffect,useRef,useState,type RefObject} from 'react'
import {useApi} from '../workspace'
import {useCanonicalHome} from '../useCanonicalHome'
import {useI18n} from '../i18n'
import {nativeTimelineWindow} from '../nativeTimelineWindow'
import {AllowCall,alwaysOf,ToolsUsed,type Decision} from './ChatTools'
import {Markdown} from './Markdown'
import {errorMessage} from './ui'

/** Presentation only. Both Home and Timeline edit the same daemon-owned
 * revisioned draft and read the same conversation. No automatic submit,
 * local storage, conversation creation, or prompt handoff. */
export function TimelineConversation({workspaceKey,onExpandHome,nativeOverlay,beforeClose}:{workspaceKey:string;onExpandHome:()=>void|Promise<void>;nativeOverlay:boolean;beforeClose:RefObject<(()=>Promise<boolean>)|undefined>}) {
  const api=useApi(),{t}=useI18n(),canonical=useCanonicalHome(workspaceKey)
  const {snapshot,draft,ready,conflict,saving,error,editDraft,flush,refresh,retryLocal,useRemote}=canonical
  const [pending,setPending]=useState(false),[sending,setSending]=useState(false),[failure,setFailure]=useState('')
  const operating=useRef(false),submitting=useRef(false),alive=useRef(true)
  useEffect(()=>{alive.current=true;return()=>{alive.current=false}},[])
  const latest=useRef(canonical);latest.current=canonical
  const syncBeforeClose=async()=>{
    const now=latest.current
    if(!now.ready)return true // no input was enabled yet
    const saved=await now.flush()
    if(!saved&&alive.current)setFailure(t('Sync the draft before closing Timeline.'))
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
      if(event.key==='Enter'&&(event.metaKey||event.ctrlKey)&&!event.isComposing){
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
    if(operating.current)return
    operating.current=true;setPending(true);setFailure('')
    try{await run()}catch(problem){if(alive.current)setFailure(errorMessage(problem))}
    finally{if(alive.current){await refresh();setPending(false)}operating.current=false}
  }
  const send=async()=>{
    if(submitting.current||!ready||conflict||snapshot?.active||snapshot?.queue.length||!draft.value.trim())return
    submitting.current=true;setSending(true);setFailure('')
    try {
      const accepted=await flush()
      if(!accepted||!accepted.value.trim())return
      await api.askHome({message:accepted.value,modelId:accepted.modelId,effort:accepted.effort,attachmentIds:accepted.attachmentIds,onDevice:accepted.onDevice,expectedRevision:accepted.revision})
    }catch(problem){if(alive.current)setFailure(errorMessage(problem))}
    finally{if(alive.current){await refresh();if(alive.current)setSending(false)}submitting.current=false}
  }
  const waiting=snapshot?.active?.phase==='waiting'?snapshot.active.waiting:undefined
  const decide=(choice:Decision)=>{
    if(!waiting)return
    void action(()=>api.decideHomeCall(waiting.id,choice!==false,...alwaysOf(waiting,choice)))
  }
  return <section className="timeline-conversation" data-timeline-conversation aria-label={t('Home')}>
    <header className="timeline-conversation-header"><strong>{t('Home')}</strong><button className="btn" type="button" onClick={()=>void expand()}>{t('Home')} <kbd>⌘↵</kbd></button></header>
    <div className="timeline-conversation-log" role="log" aria-label={t('Home')}>
      {!ready&&<p role="status">{t('Loading…')}</p>}
      {snapshot?.turns.map((turn,index)=><div key={turn.createdAt+':'+index} className="timeline-conversation-turn">
        <p className="message-user whitespace-pre-wrap">{turn.message}</p>
        <article className="message-assistant"><p className="muted">{turn.modelUsed}</p><Markdown text={turn.reply}/>{!!turn.tools?.length&&<ToolsUsed steps={turn.tools}/>}</article>
      </div>)}
      {snapshot?.queue.map(item=><p key={item.id} className="muted">{t('Waiting')}: {item.message}</p>)}
      {snapshot?.active&&<div><p className="message-user whitespace-pre-wrap">{snapshot.active.message}</p><p role="status">{t(snapshot.active.phase==='waiting'?'Waiting for your approval':snapshot.active.phase==='interrupted'?'Interrupted':snapshot.active.phase==='cancelling'?'Stopping…':'Running…')}</p>
        {waiting&&<AllowCall call={waiting} model={snapshot.conversation?.modelId??t('Home')} busy={pending} decide={decide}/>}
        {!waiting&&snapshot.active.phase!=='interrupted'&&<button type="button" className="btn" disabled={pending||snapshot.active.phase==='cancelling'} onClick={()=>void action(()=>api.cancelHome(snapshot.active!.id))}>{t('Stop')}</button>}
      </div>}
    </div>
    <form className="timeline-conversation-compose" onSubmit={event=>{event.preventDefault();void send()}}>
      {conflict&&<div role="alert"><p>{t('The draft changed in another window. Choose which version to keep.')}</p><button className="btn" type="button" disabled={saving} onClick={()=>void retryLocal()}>{t('Keep this draft')}</button><button className="btn" type="button" disabled={saving} onClick={()=>void useRemote()}>{t('Use shared draft')}</button></div>}
      {!!draft.attachmentIds.length&&<p className="muted">{t('Files: {count}',{count:draft.attachmentIds.length})} {draft.attachments.map(item=>item.name).join(' · ')}</p>}
      <textarea className="field" rows={3} maxLength={16000} aria-label={t('Message Solum')} placeholder={t('Ask Solum anything…')} disabled={!ready||pending||sending} value={draft.value} onChange={event=>editDraft({value:event.target.value})}/>
      <div className="actions"><label><input type="checkbox" checked={draft.onDevice||snapshot?.conversation?.onDevice===true} disabled={!ready||pending||sending||snapshot?.conversation?.onDevice===true} onChange={event=>editDraft({onDevice:event.target.checked})}/> {t('Only on this computer')}</label>
        <button type="submit" className="btn primary" disabled={!ready||pending||sending||conflict||!!snapshot?.active||!!snapshot?.queue.length||!draft.value.trim()}>{t('Ask')}</button>
      </div>
      {saving&&<span role="status" className="muted">{t('Saving…')}</span>}
      {(failure||error)&&<p role="alert">{failure||error}</p>}
    </form>
  </section>
}
