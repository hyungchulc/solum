import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { AppWindow, ArrowUpRight, FileText, History, Search } from 'lucide-react'
import type { RecordSearchHit } from '../api'
import { isImeEvent } from '../commandPalette'
import { useI18n } from '../i18n'
import { nativeQuickAsk, type QuickAskApp } from '../nativeQuickAsk'
import { useApi } from '../workspace'
import { StillIndexing } from './StillIndexing'
import { errorMessage } from './ui'

type Result = QuickAskApp | RecordSearchHit
type Typed = { text:string; /** The last letters are still being made, as a Korean syllable is. */ composing?:boolean }
type Results = { rows:Result[]; indexing?:number; failure?:string }
type OverlaySearch = {
  go?:(hit:RecordSearchHit)=>void
  openRecord?:(id:string,signal:AbortSignal)=>Promise<void>
  launch?:(id:string,signal:AbortSignal)=>Promise<void>
}

/** It never asks for less room while somebody types on, and goes away with the last result. */
function Found({children}:{children:ReactNode}) {
  const box=useRef<HTMLDivElement>(null),most=useRef(0)
  useLayoutEffect(()=>{
    const node=box.current!
    node.style.flexBasis=''
    most.current=Math.max(most.current,node.offsetHeight)
    node.style.flexBasis=most.current+'px'
  })
  return <div ref={box} className="timeline-lookup-list">{children}</div>
}

/** Only typing starts a lookup. Restoring a draft or receiving one from another
 * window never searches it. The native Timeline may read captures only.
 * What was found last stays until the next answer is there, so nothing jumps with every letter. */
export function useOverlaySearch(value:string,{go,openRecord,launch}:OverlaySearch) {
  const api=useApi(), {t,locale}=useI18n(), list=useId()
  const [typed,setTyped]=useState<Typed>({text:''}),[found,setFound]=useState<Results&{of:Typed}>()
  const [active,setActive]=useState(-1)
  const request=useRef<AbortController>(undefined)
  const words=typed.text===value?typed.text.trim():'', apps=!!launch, records=!!openRecord
  // A letter that has not become a syllable yet is in no text.
  const whole=typed.composing?words.replace(/[\u3131-\u318e]+$/,'').trim():words
  const term=apps ? /^[^\p{Cc}]{2,80}$/u.test(whole)?whole:'' : go&&whole.length<=1024?whole:''
  const change=(text:string,composing=false)=>{
    request.current?.abort()
    setTyped({text,composing});setActive(-1)
    if(!text.trim())setFound(undefined)
  }
  const dismiss=()=>change('')
  useEffect(()=>{
    if(typed.text!==value&&typed.text){dismiss();return}
    if(!term)return
    const mine=request.current=new AbortController()
    const find=async():Promise<Results>=>{
      if(apps)return {rows:await nativeQuickAsk.apps(term)}
      const {hits,indexing}=await api.searchWords(term,records?{}:{type:'capture'},mine.signal)
      const rows=hits.filter(hit=>hit.type==='capture'?Number.isFinite(Date.parse(hit.at)):records)
      if(records)rows.sort((a,b)=>Number(b.type==='capture')-Number(a.type==='capture'))
      return {rows,indexing}
    }
    const timer=setTimeout(()=>void find().then(next=>{
      // That nothing has a word which is only half written says nothing.
      if(!mine.signal.aborted&&(next.rows.length||!typed.composing))setFound({...next,of:typed})
    },error=>{
      if(!mine.signal.aborted)setFound({rows:[],failure:errorMessage(error),of:typed})
    }),45)
    return()=>{clearTimeout(timer);mine.abort()}
  },[api,apps,records,term,typed,value])
  const rows=term&&found?found.rows:[], selected=rows[active]
  const optionId=(i:number)=>list+'-'+i
  useEffect(()=>{if(selected)document.getElementById(optionId(active))?.scrollIntoView?.({block:'nearest'})},[active,selected])
  const choose=(item:Result)=>{
    const signal=request.current?.signal
    if(!signal||signal.aborted||!rows.includes(item))return
    if('recordId' in item&&item.type==='capture'){
      dismiss();go?.(item)
      return
    }
    const opening='recordId' in item?openRecord?.(item.recordId,signal):launch?.(item.id,signal)
    void opening?.catch(error=>{
      if(!signal.aborted)setFound({rows:[],failure:errorMessage(error),of:typed})
    })
  }
  const keyDown=(event:KeyboardEvent)=>{
    if(isImeEvent(event)||event.metaKey||event.ctrlKey||event.altKey||event.shiftKey)return false
    if(event.key==='Escape'&&term){
      event.preventDefault();event.stopPropagation()
      if(!event.repeat)dismiss()
    }else if(event.key==='Enter'&&selected){
      event.preventDefault()
      if(!event.repeat)choose(selected)
    }else if(rows.length&&found?.of===typed&&(event.key==='ArrowDown'||event.key==='ArrowUp'&&active>=0)){
      event.preventDefault()
      setActive(Math.min(rows.length-1,active+(event.key==='ArrowDown'?1:-1)))
    }else return false
    return true
  }
  const time=useMemo(()=>new Intl.DateTimeFormat(locale,{dateStyle:'medium',timeStyle:'short'}),[locale])
  // Most of what is written in Quick Ask is a question, and no name of an app.
  const results=term&&found&&(!apps||rows.length||found.failure)?<Found>
    {found.failure?<p role="alert">{found.failure}</p>:<>
      <StillIndexing count={found.indexing}/>
      {!rows.length&&<p role="status">{records?t('No matching records'):t('No capture has “{query}”.',{query:term})}</p>}
      {!!rows.length&&<div id={list} role="listbox" aria-label={apps?t('Apps'):t('Find a moment')}>
        {rows.map((item,index)=>{
          const hit='recordId' in item?item:undefined
          const Icon=!hit?AppWindow:hit.type==='capture'?History:FileText
          return <div key={'recordId' in item?item.recordId:item.id} id={optionId(index)} role="option" aria-selected={index===active}
            className="timeline-lookup-hit" onMouseDown={event=>event.preventDefault()} onClick={()=>choose(item)}>
            <Icon aria-hidden="true"/>
            <div><strong dir="auto">{'name' in item?item.name:item.title}</strong>
              {hit&&<><span className="muted">{[Number.isFinite(Date.parse(hit.at))&&time.format(Date.parse(hit.at)),hit.app,hit.spoken&&t('What was said')].filter(Boolean).join(' · ')}</span><span dir="auto">{hit.excerpt}</span></>}
            </div>
            <ArrowUpRight aria-hidden="true"/>
          </div>
        })}
      </div>}
    </>}
  </Found>:null
  return {change,dismiss,keyDown,results,selected,editing:!!whole,fieldProps:{
    'aria-autocomplete':'list' as const,
    'aria-controls':rows.length?list:undefined,
    'aria-activedescendant':selected?optionId(active):undefined
  }}
}

/** A read-only Timeline has no workspace or conversation composer. */
export function TimelineSearch({go}:{go:(hit:RecordSearchHit)=>void}) {
  const {t}=useI18n()
  const [query,setQuery]=useState('')
  const search=useOverlaySearch(query,{go})
  const field=useRef<HTMLInputElement>(null),composing=useRef(false)
  useEffect(()=>{field.current?.focus()},[])
  return <section className="timeline-conversation" data-timeline-search data-has-results={!!search.results||undefined} aria-label={t('Find a moment')}>
    <form className="timeline-conversation-compose" onSubmit={event=>{event.preventDefault();if(!composing.current)search.change(query)}}>
      <div className="overlay-field"><Search aria-hidden="true"/>
        <input ref={field} type="search" maxLength={1024} aria-label={t('Words that were on the screen or were said')} placeholder={t('Words that were on the screen or were said')}
          {...search.fieldProps} value={query}
          onCompositionStart={()=>{composing.current=true}}
          onCompositionEnd={event=>{composing.current=false;search.change(event.currentTarget.value)}}
          onChange={event=>{setQuery(event.target.value);search.change(event.target.value,composing.current)}}
          onKeyDown={event=>{if(composing.current||isImeEvent(event))event.stopPropagation();else search.keyDown(event)}}/>
      </div>
    </form>
    {search.results}
  </section>
}
