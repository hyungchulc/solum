import {useEffect,useRef,useState} from 'react'
import {ArrowUpRight,AppWindow,Search,X} from 'lucide-react'
import {useI18n} from '../i18n'
import {isImeEvent} from '../commandPalette'
import {nativeQuickAsk,type QuickAskApp} from '../nativeQuickAsk'
import {nativeTimelineWindow} from '../nativeTimelineWindow'
import {timelineHomeKeys} from '../shortcuts'
import {TimelineConversation} from './TimelineConversation'
import {AssistantAvatar,type Identity} from './AssistantIdentity'
import {errorMessage} from './ui'

/** Compact presentation of the shared conversation, not a separate chat or
 * an application search performed with the chat text. Only explicit Apps
 * mode queries the bounded native app search, never an external model. */
export function QuickAskOverlay({workspaceKey,identity,policyLocalOnly,modelDefault,pictureChoice,close}:{workspaceKey:string;identity?:Identity;policyLocalOnly:boolean;modelDefault:string;pictureChoice?:import('../../../../packages/core/src/types').PictureOutsideChoice;close:()=>void}) {
  const {t}=useI18n()
  const [mode,setMode]=useState<'ask'|'apps'>('ask')
  const modeNow=useRef(mode);modeNow.current=mode
  const [query,setQuery]=useState(''),queryNow=useRef('')
  const [result,setResult]=useState<{query:string;apps:QuickAskApp[]}>()
  const [active,setActive]=useState(0),[busy,setBusy]=useState(false),[searching,setSearching]=useState(false),[failure,setFailure]=useState('')
  const operation=useRef(false),alive=useRef(true)
  const beforeClose=useRef<(()=>Promise<boolean>)|undefined>(undefined)
  const ask=useRef<HTMLDivElement>(null),appsInput=useRef<HTMLInputElement>(null),list=useRef<HTMLDivElement>(null)
  const visibleApps=mode==='apps'&&result?.query===query.trim()?result.apps:[]
  const selected=visibleApps[active]
  useEffect(()=>{alive.current=true;return()=>{alive.current=false}},[])
  useEffect(()=>{
    // A newly opened quick panel starts at its ready composer. Wait for the
    // scoped draft read to enable the field, without polling or typing.
    if(mode==='apps'){appsInput.current?.focus();return}
    const root=ask.current
    if(!root)return
    const focus=()=>{const field=root.querySelector<HTMLTextAreaElement>('textarea');if(field&&!field.disabled){field.focus();return true}return false}
    if(focus())return
    const observer=new MutationObserver(()=>{if(focus())observer.disconnect()})
    observer.observe(root,{subtree:true,childList:true,attributes:true,attributeFilter:['disabled']})
    return()=>observer.disconnect()
  },[mode])
  useEffect(()=>{
    if(mode!=='apps'||query.trim().length<2||query.trim().length>80){setSearching(false);return}
    const term=query.trim()
    let current=true
    setSearching(true);setFailure('')
    const timer=setTimeout(()=>void nativeQuickAsk.apps(term).then(next=>{
      if(current&&alive.current&&modeNow.current==='apps'&&queryNow.current.trim()===term){setResult({query:term,apps:next});setActive(0)}
    }).catch(problem=>{if(current&&alive.current&&modeNow.current==='apps'&&queryNow.current.trim()===term)setFailure(errorMessage(problem))}).finally(()=>{
      if(current&&alive.current&&modeNow.current==='apps'&&queryNow.current.trim()===term)setSearching(false)
    }),120)
    return()=>{current=false;clearTimeout(timer)}
  },[mode,query])
  const safeToLeave=async()=>!beforeClose.current||await beforeClose.current()
  async function finish(action:()=>void|Promise<void>){
    if(operation.current)return
    operation.current=true;setBusy(true);setFailure('')
    try{if(!await safeToLeave()){if(alive.current)setFailure(t('Sync the draft before closing Quick Ask.'));return}await action()}
    catch(problem){if(alive.current)setFailure(errorMessage(problem))}
    finally{operation.current=false;if(alive.current)setBusy(false)}
  }
  const closeNow=useRef(()=>{});closeNow.current=()=>void finish(close)
  useEffect(()=>{
    const key=(event:KeyboardEvent)=>{if(!event.defaultPrevented&&!isImeEvent(event)&&event.key==='Escape'){event.preventDefault();event.stopPropagation();if(!event.repeat)closeNow.current()}}
    document.addEventListener('keydown',key)
    return()=>document.removeEventListener('keydown',key)
  },[])
  function switchMode(next:'ask'|'apps'){
    if(operation.current||next===modeNow.current)return
    modeNow.current=next;setMode(next);setFailure('');setResult(undefined);setActive(0)
  }
  function launch(app:QuickAskApp){
    const term=queryNow.current.trim()
    if(modeNow.current!=='apps'||!term||result?.query!==term||!result.apps.some(item=>item.id===app.id))return
    void finish(async()=>{
      // A flush might suspend. Never activate a result belonging to a
      // different query or mode, even if the user already selected it once.
      if(!alive.current||modeNow.current!=='apps'||queryNow.current.trim()!==term)return
      await nativeQuickAsk.launch(app.id)
    })
  }
  const optionId=(i:number)=>'quick-ask-app-'+i
  useEffect(()=>{if(selected)list.current?.querySelector('#'+optionId(active))?.scrollIntoView?.({block:'nearest'})},[active,selected])
  return <section className="quick-ask-panel" aria-label={t('Quick Ask')}>
    <header className="quick-ask-header">
      <div role="group" aria-label={t('Quick Ask mode')} className="quick-ask-modes">
        <button type="button" className="btn" aria-pressed={mode==='ask'} disabled={busy} onClick={()=>switchMode('ask')}><AssistantAvatar icon={identity?.assistantIcon} size={15}/><span dir="auto">{identity?.assistantName?t('Ask {assistant}',{assistant:identity.assistantName}):t('Ask assistant')}</span></button>
        <button type="button" className="btn" aria-pressed={mode==='apps'} disabled={busy} onClick={()=>switchMode('apps')}><AppWindow aria-hidden="true"/>{t('Apps')}</button>
      </div>
      <button type="button" className="btn quick-ask-home" disabled={busy} onClick={()=>void finish(()=>nativeTimelineWindow.expandHome(workspaceKey))}>{t('Home')} <kbd>{timelineHomeKeys()}</kbd></button>
      <button type="button" className="icon" aria-label={t('Close')} title={t('Close')} disabled={busy} onClick={()=>closeNow.current()}><X/></button>
    </header>
    {/* Keep the canonical owner mounted while browsing local apps. This
        retains its save/close guard and any active assistant exchange. */}
    <div className="quick-ask-assistant" ref={ask} hidden={mode!=='ask'}>
      <TimelineConversation workspaceKey={workspaceKey} identity={identity} policyLocalOnly={policyLocalOnly} modelDefault={modelDefault} pictureChoice={pictureChoice}
        nativeOverlay quickAsk beforeClose={beforeClose} onExpandHome={()=>nativeTimelineWindow.expandHome(workspaceKey)}/>
    </div>
    {mode==='apps'&&<div className="quick-ask-apps">
      <div className="quick-ask-app-field"><Search aria-hidden="true"/><input ref={appsInput} type="search" aria-label={t('Find an app')} placeholder={t('Find an app')} role="combobox" aria-expanded={visibleApps.length>0}
        aria-controls="quick-ask-app-list" aria-autocomplete="list" aria-activedescendant={selected?optionId(active):undefined} maxLength={80} spellCheck={false} value={query} disabled={busy}
        onChange={event=>{queryNow.current=event.target.value;setQuery(event.target.value);setResult(undefined);setActive(0);setFailure('')}}
        onKeyDown={event=>{
          if(isImeEvent(event)||event.metaKey||event.ctrlKey||event.altKey||event.shiftKey||busy)return
          if(event.key==='ArrowDown'||event.key==='ArrowUp'){if(!visibleApps.length)return;event.preventDefault();setActive(value=>(value+(event.key==='ArrowDown'?1:-1)+visibleApps.length)%visibleApps.length)}
          else if(event.key==='Enter'&&selected){event.preventDefault();if(!event.repeat)launch(selected)}
        }}/></div>
      <div id="quick-ask-app-list" ref={list} role="listbox" aria-label={t('Apps')} hidden={!visibleApps.length} className="quick-ask-app-list">
        {visibleApps.map((app,index)=><div key={app.id} id={optionId(index)} role="option" aria-selected={index===active} className="quick-ask-app-result"
          onMouseMove={()=>setActive(index)} onMouseDown={event=>event.preventDefault()} onClick={()=>{if(!busy)launch(app)}}><AppWindow aria-hidden="true"/><span>{app.name}</span><ArrowUpRight aria-hidden="true"/></div>)}
      </div>
      {query.trim().length<2&&<p className="muted">{t('Type an app name to find it on this computer.')}</p>}
      {searching&&<p role="status" className="muted">{t('Finding apps…')}</p>}
      {!searching&&query.trim()&&result?.query===query.trim()&&!visibleApps.length&&<p role="status" className="muted">{t('No matching apps')}</p>}
    </div>}
    {failure&&<p role="alert" className="quick-ask-error">{failure}</p>}
  </section>
}
