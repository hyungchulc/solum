import { onWindowFocus } from './windowFocus'
import { useCallback, useEffect, useRef, useState } from 'react'
import { apiOf } from './api'
import type {QuotaStatus} from '../../../packages/core/src/models/quotaStatus'
import { errorMessage } from './components/ui'

export const QUOTA_FOREGROUND_COOLDOWN_MS = 5 * 60_000
type State = {scope:string;results:QuotaStatus[];busy:boolean;error:string}
const unknown = (ids:string[]):QuotaStatus[] => ids.map(model=>({model,at:new Date().toISOString(),signedIn:null,readings:[],supported:true}))

/** `supported` only says for which programs a row waits here. solumd asks every one that is installed.
 * A workspace-scoped owner shared by the sidebar and Usage. No disk cache: the
 * CLI can change accounts outside Solum and does not expose a bound identity. */
export function useSubscriptionQuotas(workspace:string|undefined, completed:boolean, supported:string[],accounts?:string){
  const ids=[...supported].sort().join(',')
  const scope=completed&&workspace?JSON.stringify([workspace,ids,accounts]):''
  const [state,setState]=useState<State>()
  const owner=useRef<{scope:string;lastAttempt:number;pending?:AbortController;automatic?:boolean;results:QuotaStatus[]}|undefined>(undefined)
  const check=useCallback(async(automatic:boolean)=>{
    const current=owner.current
    if(!workspace||!scope||current?.scope!==scope)return
    if(current.pending){
      if(automatic||!current.automatic)return
      current.pending.abort()
    }
    if(automatic&&Date.now()-current.lastAttempt<QUOTA_FOREGROUND_COOLDOWN_MS)return
    const controller=new AbortController()
    current.pending=controller;current.automatic=automatic;current.lastAttempt=Date.now()
    const before=current.results
    const retainedBlocks=before.filter(x=>!x.supported&&x.signedIn!==true)
    const placeholders=[...unknown(ids?ids.split(','):[]),...retainedBlocks]
    // These readings are for presentation only. solumd checks sign-in,
    // identity and reset times independently when it routes an answer.
    if(!automatic||!before.some(row=>row.readings.length))setState({scope,results:before,busy:true,error:''})
    try {
      const results=await apiOf(workspace).subscriptionQuotas(controller.signal,automatic)
      if(controller.signal.aborted||owner.current!==current)return
      const checked=results.map(next=>{
        const old=before.find(row=>row.model===next.model)
        if(!automatic||!next.failed||next.signedIn===false||next.readings.length||
           !old?.readings.length||old.signedIn!==true||old.since!==next.since||
           old.name!==next.name||old.grokBuild!==next.grokBuild)return next
        return {...old,failed:true}
      })
      current.results=[...checked,...placeholders.filter(x=>!results.some(y=>y.model===x.model))]
      setState({scope,results:current.results,busy:false,error:''})
    }catch(failure){
      if(controller.signal.aborted||owner.current!==current)return
      current.results=automatic?before.map(row=>({...row,failed:true})):placeholders
      setState({scope,results:current.results,busy:false,error:automatic?'':errorMessage(failure)})
    }finally{
      if(owner.current===current&&current.pending===controller)current.pending=undefined
    }
  },[workspace,scope,ids])
  useEffect(()=>{
    if(!scope)return
    const current={scope,lastAttempt:-Infinity,results:unknown(ids?ids.split(','):[])}
    owner.current=current
    setState({scope,results:current.results,busy:false,error:''})
    const look=()=>{if(document.visibilityState!=='hidden')void check(true)}
    // StrictMode's discarded first mount must not start a second process.
    queueMicrotask(()=>{if(owner.current===current)look()})
    const stopFocus = onWindowFocus(look)
    document.addEventListener('visibilitychange',look)
    return()=>{
      if(owner.current===current){
        owner.current.pending?.abort();owner.current=undefined
      }
      stopFocus()
      document.removeEventListener('visibilitychange',look)
    }
  },[scope,ids,check])
  // The first render of a new scope must not expose the previous scope's figures.
  const visible=state?.scope===scope?state:undefined
  return {
    results:visible?.results??(scope?unknown(ids?ids.split(','):[]):undefined),
    busy:visible?.busy??false,error:visible?.error??'',
    refresh:()=>void check(false),
  }
}
