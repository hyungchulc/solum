import { useCallback, useEffect, useRef, useState, type CompositionEvent } from 'react'
import type { Api } from './api'
import { useApi } from './workspace'

export type HomeSnapshot = Awaited<ReturnType<Api['homeConversation']>>
export type SharedHomeDraft = HomeSnapshot['draft']
type LegacyDraft = {value:string;onDevice:boolean;consume?:()=>void}
type DraftEdit = Partial<Pick<SharedHomeDraft,'value'|'onDevice'|'attachmentIds'|'modelId'|'effort'|'privateMode'>>
/** What Home shows at first and how many older turns each step adds. */
export const HOME_TURNS=50
/** How long the conversation is, with what is not shown. */
export const turnCount=(snapshot:HomeSnapshot|undefined)=>(snapshot?.earlier?.count??0)+(snapshot?.turns.length??0)
const emptyDraft = (legacy?:LegacyDraft):SharedHomeDraft => ({
  value:legacy?.value??'',onDevice:legacy?.onDevice??false,attachmentIds:[],attachments:[],revision:0,
})
const same = (a:SharedHomeDraft,b:SharedHomeDraft) => a.value===b.value&&a.onDevice===b.onDevice&&!a.privateMode===!b.privateMode&&a.modelId===b.modelId&&a.effort===b.effort&&JSON.stringify(a.attachmentIds)===JSON.stringify(b.attachmentIds)
const message = (failure:unknown)=>failure instanceof Error?failure.message:String(failure)
const IDLE=300

// A poll returns new objects even for an unchanged history. Keep the rendered answers across
// draft revisions, while allowing edits to the same turn (e.g. ratings) to reach the view.
function reconcile(previous:HomeSnapshot|undefined,next:HomeSnapshot) {
  if(!previous||previous.turns.length!==next.turns.length)return next
  const {turns,...rest}=previous,{turns:incoming,...other}=next
  if(incoming.some((turn,index)=>JSON.stringify(turn)!==JSON.stringify(turns[index])))return next
  return JSON.stringify(rest)===JSON.stringify(other)?previous:{...next,turns}
}

/** One server-owned draft, with non-destructive optimistic edits. A stale
 * window never retries its write against another window's newer revision
 * without the user choosing to keep the local version. */
export function useCanonicalHome(workspaceKey:string,enabled=true,legacy?:LegacyDraft) {
  const api=useApi()
  const [snapshot,setSnapshot]=useState<HomeSnapshot>()
  const [draft,setDraft]=useState<SharedHomeDraft>(()=>emptyDraft(legacy))
  const [ready,setReady]=useState(false),[saving,setSaving]=useState(false),[conflict,setConflict]=useState(false),[error,setError]=useState(''),[readError,setReadError]=useState('')
  const legacyPending=useRef(legacy?.value?legacy.consume:undefined)
  const consumeLegacy=useCallback(()=>{const consume=legacyPending.current;legacyPending.current=undefined;consume?.()},[])
  const own=useRef(draft),remote=useRef<SharedHomeDraft|undefined>(undefined),base=useRef(0),edited=useRef(0),dirty=useRef(false),clash=useRef(false)
  /** The first turn that is here, and how many more before it the next read brings. */
  const from=useRef<number|undefined>(undefined),more=useRef(0)
  const alive=useRef(false),epoch=useRef(0),mountedKey=useRef(workspaceKey)
  const saveInFlight=useRef<{version:number;result:Promise<SharedHomeDraft|undefined>}|undefined>(undefined),readInFlight=useRef<Promise<HomeSnapshot|undefined>|undefined>(undefined)
  const composing=useRef(false),timer=useRef<ReturnType<typeof setTimeout>|undefined>(undefined)
  const peers=useRef<BroadcastChannel|undefined>(undefined)
  const flushNow=useRef<(automatic?:boolean)=>Promise<SharedHomeDraft|undefined>>(async()=>undefined)
  const publish=useCallback((next:SharedHomeDraft)=>{own.current=next;setDraft(next)},[])
  const markConflict=useCallback((next:boolean)=>{clash.current=next;setConflict(next)},[])
  const schedule=useCallback((delay=IDLE)=>{
    clearTimeout(timer.current)
    if(remote.current&&dirty.current&&!clash.current&&!composing.current)
      timer.current=setTimeout(()=>void flushNow.current(true),delay)
  },[])
  const editDraft=useCallback((patch:DraftEdit|((current:SharedHomeDraft)=>DraftEdit))=>{
    const next={...own.current,...(typeof patch==='function'?patch(own.current):patch)}
    if(same(next,own.current))return
    const typing=next.value!==own.current.value
    edited.current++
    dirty.current=!!saveInFlight.current||clash.current||!remote.current||!same(next,remote.current)
    publish(next)
    if(!dirty.current)setError('')
    schedule(typing?IDLE:0)
  },[publish,schedule])

  const refresh=useCallback(async():Promise<HomeSnapshot|undefined>=>{
    if(!enabled||!workspaceKey||!alive.current||mountedKey.current!==workspaceKey)return
    if(readInFlight.current)return readInFlight.current
    const at=epoch.current
    const run=async()=>{
      try{
        const wanted=more.current,since=from.current
        const next=await api.homeConversation({last:HOME_TURNS,from:since,more:wanted||undefined},AbortSignal.timeout(8000))
        if(!alive.current||epoch.current!==at||next.workspaceKey!==workspaceKey)return
        setReadError('')
        if(remote.current&&next.draft.revision<remote.current.revision)return
        setSnapshot(previous=>reconcile(previous,next))
        // Unless the end alone was asked for meanwhile.
        if(from.current===since){from.current=next.turns[0]?.id;if(more.current===wanted)more.current=0}
        // Replacing even a clean field between compositionstart and the first input
        // can discard marked text. The next read will reconcile it after compositionend.
        if(composing.current)return next
        const first=!remote.current
        remote.current=next.draft
        setReady(true)
        if(first){
          base.current=next.draft.revision
          if((dirty.current||own.current.value.trim()||own.current.attachmentIds.length)&&!same(own.current,next.draft)){
            // Keep an existing unsent local draft. Migrate into an empty server
            // draft, but require a choice when both windows have words.
            dirty.current=true
            if(next.draft.value.trim()||next.draft.attachmentIds.length)markConflict(true)
            publish({...own.current,revision:base.current,onDevice:own.current.onDevice||next.draft.onDevice,modelId:next.draft.modelId,effort:next.draft.effort,...(next.draft.privateMode&&{privateMode:true})})
            schedule()
          }else {dirty.current=false;publish(next.draft);consumeLegacy()}
        }else if(!saveInFlight.current){
          if(dirty.current){
            if(next.draft.revision!==base.current)markConflict(true)
          }else {
            base.current=next.draft.revision
            if(JSON.stringify(own.current)!==JSON.stringify(next.draft))publish(next.draft)
          }
        }
        return next
      }catch(failure){if(alive.current&&epoch.current===at)setReadError(message(failure))}
    }
    const promise=run();readInFlight.current=promise
    try{return await promise}finally{if(readInFlight.current===promise)readInFlight.current=undefined}
  },[api,enabled,workspaceKey,publish,markConflict,consumeLegacy,schedule])
  /** What stands there after something was done. A read that was on its way before that does not know of it. */
  const look=useCallback(async()=>{await readInFlight.current;return refresh()},[refresh])
  /** Another window would still show what was sent here, until its next poll. */
  const announce=useCallback(()=>{peers.current?.postMessage(null)},[])

  const earlier=useCallback(async()=>{more.current=HOME_TURNS;await look()},[look])
  /** The next read brings only the end again. */
  const newest=useCallback(()=>{from.current=undefined;more.current=0},[])

  const flush=useCallback(async(automatic=false):Promise<SharedHomeDraft|undefined>=>{
    if(!enabled||!remote.current||mountedKey.current!==workspaceKey)return
    clearTimeout(timer.current)
    const at=epoch.current,requested=edited.current
    // Only explicit Send and close drain later edits. A slow autosave cannot
    // bypass the idle time of the next edit or publish an unfinished syllable.
    for(;;){
      if(!alive.current||epoch.current!==at||clash.current||composing.current)return
      if(automatic&&edited.current!==requested)return
      const pending=saveInFlight.current
      if(pending){
        if(!await pending.result&&pending.version===requested)return
        continue
      }
      if(!dirty.current)return own.current
      const sent=own.current,version=edited.current,expected=base.current
      const progress=setTimeout(()=>{if(alive.current&&epoch.current===at)setSaving(true)},300)
      const run=async()=>{
        try{
          const {draft:accepted}=await api.saveHomeDraft(sent.value,sent.onDevice,sent.attachmentIds,expected,{modelId:sent.modelId,effort:sent.effort},!!sent.privateMode)
          if(!alive.current||epoch.current!==at)return
          announce()
          if(remote.current&&remote.current.revision>accepted.revision){
            markConflict(true);return
          }
          remote.current=accepted;base.current=accepted.revision;consumeLegacy();setError('')
          dirty.current=edited.current!==version&&!same(own.current,accepted)
          if(!dirty.current&&!composing.current)publish(accepted)
          else publish({...own.current,revision:accepted.revision,onDevice:own.current.onDevice||accepted.onDevice})
          return accepted
        }catch(failure){
          if(alive.current&&epoch.current===at){setError(message(failure));if((failure as {status?:number})?.status===409){markConflict(true);void look()}}
        }
      }
      const promise=run();saveInFlight.current={version,result:promise}
      const accepted=await promise
      clearTimeout(progress)
      if(saveInFlight.current?.result===promise)saveInFlight.current=undefined
      if(alive.current&&epoch.current===at)setSaving(false)
      if(!accepted||automatic)return accepted
    }
  },[api,enabled,workspaceKey,markConflict,publish,look,announce,consumeLegacy])

  flushNow.current=flush
  const composerEvents={
    onCompositionStart:()=>{composing.current=true;clearTimeout(timer.current)},
    onCompositionEnd:(event:CompositionEvent<HTMLTextAreaElement>)=>{
      composing.current=false
      editDraft({value:event.currentTarget.value})
      schedule()
      if(!remote.current)void look()
    },
    onBlur:()=>{void flush()},
  }

  useEffect(()=>{
    if(mountedKey.current!==workspaceKey){
      mountedKey.current=workspaceKey;legacyPending.current=legacy?.value?legacy.consume:undefined;remote.current=undefined;dirty.current=false;base.current=0;newest();markConflict(false)
      publish(emptyDraft(legacy));setSnapshot(undefined);setReady(false);setError('');setReadError('')
    }
    alive.current=true;const at=++epoch.current
    setSaving(false)
    const save=()=>{void flush()}
    const poll=enabled?setInterval(()=>void refresh(),1500):undefined
    if(enabled){
      void refresh()
      window.addEventListener('blur',save)
      window.addEventListener('pagehide',save)
      // Only invalidate a peer's read. The daemon remains the sole source of
      // content and revisions, including on webviews without this channel.
      if(typeof window.BroadcastChannel==='function'){
        peers.current=new window.BroadcastChannel('solum.home.'+workspaceKey)
        peers.current.onmessage=()=>{void look()}
      }
    }
    return()=>{
      clearInterval(poll);clearTimeout(timer.current)
      window.removeEventListener('blur',save)
      window.removeEventListener('pagehide',save)
      peers.current?.close();peers.current=undefined
      if(epoch.current===at){alive.current=false;epoch.current++;composing.current=false;readInFlight.current=undefined;saveInFlight.current=undefined}
    }
  // legacy is only a migration source, not an input to an open workspace.
  },[workspaceKey,enabled,refresh,look,flush,publish,markConflict,newest])

  // Restoring a failed overlay flush requires an explicit choice, even when
  // another window cleared the shared draft while the overlay was hidden.
  const unsyncedDraft = () => dirty.current ? own.current : undefined
  const recoverDraft = (saved: SharedHomeDraft) => {
    if (!remote.current || same(saved, remote.current)) return
    dirty.current = true
    markConflict(true)
    publish(saved)
  }
  const retryLocal=async()=>{
    const current=await look()
    if(!current||!remote.current||!alive.current)return
    base.current=remote.current.revision
    publish({...own.current,onDevice:own.current.onDevice||remote.current.onDevice,...(remote.current.privateMode&&{privateMode:true})})
    dirty.current=true;markConflict(false);await flush()
  }
  const useRemote=async()=>{const current=await look();if(!current||!remote.current||!alive.current)return;base.current=remote.current.revision;dirty.current=false;edited.current++;markConflict(false);publish(remote.current);consumeLegacy();setError('')}
  const current=workspaceKey===mountedKey.current
  return {workspaceKey,snapshot:current?snapshot:undefined,draft:current?draft:emptyDraft(legacy),ready:current&&ready,saving:current&&saving,conflict:current&&conflict,error:current?error||readError:'',composing,composerEvents,editDraft,flush,refresh,look,announce,earlier,newest,retryLocal,useRemote,recoverDraft,unsyncedDraft}
}
