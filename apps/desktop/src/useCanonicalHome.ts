import { useCallback, useEffect, useRef, useState } from 'react'
import type { Api } from './api'
import { useApi } from './workspace'

export type HomeSnapshot = Awaited<ReturnType<Api['homeConversation']>>
export type SharedHomeDraft = HomeSnapshot['draft']
type LegacyDraft = {value:string;onDevice:boolean;consume?:()=>void}
type DraftEdit = Partial<Pick<SharedHomeDraft,'value'|'onDevice'|'attachmentIds'|'modelId'|'effort'|'privateMode'>>
/** What Home shows of the one conversation at first, and what each step further back adds. It goes on for years, and each letter that is typed draws all that is shown. */
export const HOME_TURNS=50
/** How long the conversation is, with what is not shown. */
export const turnCount=(snapshot:HomeSnapshot|undefined)=>(snapshot?.earlier?.count??0)+(snapshot?.turns.length??0)
const emptyDraft = (legacy?:LegacyDraft):SharedHomeDraft => ({
  value:legacy?.value??'',onDevice:legacy?.onDevice??false,attachmentIds:[],attachments:[],revision:0,
})
const same = (a:SharedHomeDraft,b:SharedHomeDraft) => a.value===b.value&&a.onDevice===b.onDevice&&!a.privateMode===!b.privateMode&&a.modelId===b.modelId&&a.effort===b.effort&&JSON.stringify(a.attachmentIds)===JSON.stringify(b.attachmentIds)
const message = (failure:unknown)=>failure instanceof Error?failure.message:String(failure)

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
  const saveInFlight=useRef<Promise<SharedHomeDraft|undefined>|undefined>(undefined),readInFlight=useRef<Promise<HomeSnapshot|undefined>|undefined>(undefined)
  const flushNow=useRef<()=>Promise<SharedHomeDraft|undefined>>(async()=>undefined)
  const publish=useCallback((next:SharedHomeDraft)=>{own.current=next;setDraft(next)},[])
  const markConflict=useCallback((next:boolean)=>{clash.current=next;setConflict(next)},[])
  const editDraft=useCallback((patch:DraftEdit|((current:SharedHomeDraft)=>DraftEdit))=>{
    const next={...own.current,...(typeof patch==='function'?patch(own.current):patch)}
    if(same(next,own.current))return
    edited.current++;dirty.current=true;publish(next)
    if(remote.current&&!clash.current)queueMicrotask(()=>void flushNow.current())
  },[publish])

  const refresh=useCallback(async():Promise<HomeSnapshot|undefined>=>{
    if(!enabled||!workspaceKey||!alive.current)return
    if(readInFlight.current)return readInFlight.current
    const at=epoch.current
    const run=async()=>{
      try{
        const wanted=more.current,since=from.current
        const next=await api.homeConversation({last:HOME_TURNS,from:since,more:wanted||undefined},AbortSignal.timeout(8000))
        if(!alive.current||epoch.current!==at||next.workspaceKey!==workspaceKey)return
        setReadError('')
        if(remote.current&&next.draft.revision<remote.current.revision)return
        setSnapshot(next)
        // Unless the end alone was asked for meanwhile.
        if(from.current===since){from.current=next.turns[0]?.id;if(more.current===wanted)more.current=0}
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
            publish({...own.current,revision:base.current,modelId:next.draft.modelId,effort:next.draft.effort,...(next.draft.privateMode&&{privateMode:true})})
          }else {dirty.current=false;publish(next.draft);consumeLegacy()}
        }else if(!saveInFlight.current){
          if(dirty.current){
            if(next.draft.revision!==base.current)markConflict(true)
          }else {base.current=next.draft.revision;publish(next.draft)}
        }
        return next
      }catch(failure){if(alive.current&&epoch.current===at)setReadError(message(failure))}
    }
    const promise=run();readInFlight.current=promise
    try{return await promise}finally{if(readInFlight.current===promise)readInFlight.current=undefined}
  },[api,enabled,workspaceKey,publish,markConflict,consumeLegacy])
  /** What stands there after something was done. A read that was on its way before that does not know of it. */
  const look=useCallback(async()=>{await readInFlight.current;return refresh()},[refresh])

  const earlier=useCallback(async()=>{more.current=HOME_TURNS;await look()},[look])
  /** The next read brings only the end again. */
  const newest=useCallback(()=>{from.current=undefined;more.current=0},[])

  const flush=useCallback(async():Promise<SharedHomeDraft|undefined>=>{
    if(!alive.current||!remote.current||clash.current)return
    const at=epoch.current
    // Serialize this window's saves. The backend CAS handles other windows.
    for(let i=0;i<8;i++){
      if(!alive.current||epoch.current!==at||clash.current)return
      if(saveInFlight.current){if(!await saveInFlight.current)return;continue}
      if(!dirty.current)return own.current
      const sent=own.current,version=edited.current,expected=base.current
      setSaving(true);setError('')
      const run=async()=>{
        try{
          const {draft:accepted}=await api.saveHomeDraft(sent.value,sent.onDevice,sent.attachmentIds,expected,{modelId:sent.modelId,effort:sent.effort},!!sent.privateMode)
          if(!alive.current||epoch.current!==at)return
          if(remote.current&&remote.current.revision>accepted.revision){
            markConflict(true);return
          }
          remote.current=accepted;base.current=accepted.revision;consumeLegacy()
          if(edited.current===version){dirty.current=false;publish(accepted)}
          else publish({...own.current,revision:accepted.revision})
          return accepted
        }catch(failure){
          if(alive.current&&epoch.current===at){setError(message(failure));if((failure as {status?:number})?.status===409){markConflict(true);void refresh()}}
        }
      }
      const promise=run();saveInFlight.current=promise
      const accepted=await promise
      if(saveInFlight.current===promise)saveInFlight.current=undefined
      if(alive.current&&epoch.current===at)setSaving(false)
      if(!accepted)return
    }
  },[api,markConflict,publish,refresh,consumeLegacy])

  flushNow.current=flush

  useEffect(()=>{
    if(mountedKey.current!==workspaceKey){
      mountedKey.current=workspaceKey;legacyPending.current=legacy?.value?legacy.consume:undefined;remote.current=undefined;dirty.current=false;base.current=0;newest();markConflict(false)
      publish(emptyDraft(legacy));setSnapshot(undefined);setReady(false);setError('');setReadError('')
    }
    alive.current=true;const at=++epoch.current
    if(enabled){void refresh();const timer=setInterval(()=>void refresh(),1500);return()=>{clearInterval(timer);if(epoch.current===at){alive.current=false;epoch.current++;readInFlight.current=undefined;saveInFlight.current=undefined}}}
    return()=>{if(epoch.current===at){alive.current=false;epoch.current++;readInFlight.current=undefined;saveInFlight.current=undefined}}
  // legacy is only a migration source, not an input to an open workspace.
  },[workspaceKey,enabled,refresh,publish,markConflict,newest])

  useEffect(()=>{
    if(!enabled||!ready||conflict||!dirty.current)return
    const timer=setTimeout(()=>void flush(),100)
    return()=>clearTimeout(timer)
  },[draft,enabled,ready,conflict,flush])

  const retryLocal=async()=>{const current=await refresh();if(!current||!remote.current||!alive.current)return;base.current=remote.current.revision;dirty.current=true;markConflict(false);await flush()}
  const useRemote=async()=>{const current=await refresh();if(!current||!remote.current||!alive.current)return;base.current=remote.current.revision;dirty.current=false;edited.current++;markConflict(false);publish(remote.current);consumeLegacy();setError('')}
  return {snapshot,draft,ready,saving,conflict,error:error||readError,editDraft,flush,refresh,look,earlier,newest,retryLocal,useRemote}
}
