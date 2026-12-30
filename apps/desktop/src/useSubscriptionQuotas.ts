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
export function useSubscriptionQuotas(workspace:string|undefined, completed:boolean, supported:string[]){
  const ids=[...supported].sort().join(',')
  const scope=completed&&workspace?JSON.stringify([workspace,ids]):''
  const [state,setState]=useState<State>()
  const owner=useRef<{scope:string;lastAttempt:number;pending?:AbortController;results:QuotaStatus[]}|undefined>(undefined)
  const check=useCallback(async(automatic:boolean)=>{
    const current=owner.current
    if(!workspace||!scope||current?.scope!==scope||current.pending)return
    if(automatic&&Date.now()-current.lastAttempt<QUOTA_FOREGROUND_COOLDOWN_MS)return
    const controller=new AbortController()
    current.pending=controller;current.lastAttempt=Date.now()
    // Do not use a previous account's measurements while the current account is being checked.
    const retainedBlocks=current.results.filter(x=>!x.supported&&x.signedIn!==true)
    const placeholders=[...unknown(ids?ids.split(','):[]),...retainedBlocks]
    current.results=placeholders
    setState({scope,results:placeholders,busy:true,error:''})
    try {
      const results=await apiOf(workspace).subscriptionQuotas(controller.signal,automatic)
      if(controller.signal.aborted||owner.current!==current)return
      // Missing/removed/failed supported CLI remains unknown; no fallback to its old readings.
      current.results=[...results,...placeholders.filter(x=>!results.some(y=>y.model===x.model))]
      setState({scope,results:current.results,busy:false,error:''})
    }catch(failure){
      if(controller.signal.aborted||owner.current!==current)return
      setState({scope,results:placeholders,busy:false,error:automatic?'':errorMessage(failure)})
    }finally{
      if(owner.current===current)current.pending=undefined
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
    window.addEventListener('focus',look)
    document.addEventListener('visibilitychange',look)
    return()=>{
      if(owner.current===current){
        owner.current.pending?.abort();owner.current=undefined
      }
      window.removeEventListener('focus',look)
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
