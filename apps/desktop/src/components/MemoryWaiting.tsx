import { useEffect, useMemo, useRef, useState, type MouseEvent } from 'react'
import { Brain, ChevronLeft, ChevronRight } from 'lucide-react'
import type { Bootstrap, MemoryPage } from '../api'
import { lineDiff } from '../../../../packages/core/src/memory/lineDiff'
import { proposedChange, proposedText } from '../../../../packages/core/src/memory/proposedChange'
import { useApi } from '../workspace'
import { useI18n } from '../i18n'
import { readable, takeApart } from '../memoryText'
import { DirectiveWarning } from './DirectiveWarning'
import { Markdown } from './Markdown'
import { askedBy, sentBy, wishes } from './memoryLayers'
import { ChangedText, Disclosure, errorMessage, stamp, useAction } from './ui'

type Proposal = Bootstrap['memoryProposals'][number]

/** What is wanted with which page, and what would be new in it. */
function changeOf(proposal:Proposal,page:MemoryPage|null) {
  const before = page&&page.content.replace(/\r\n/g,'\n'), after = proposedText({...proposal,content:proposal.content.replace(/\r\n/g,'\n')},before), wish = proposedChange(before,after)
  if (wish==='new') {
    const {title,text} = takeApart(after)
    return {wish,title:title||proposal.path.split('/').pop()!.replace(/\.md$/,''),text:<Markdown text={readable(text)}/>}
  }
  return {wish,title:page!.title,text:wish==='add'?<Markdown text={after.slice(before!.length)}/>:<ChangedText diff={lineDiff(before!,after)}/>}
}

/** What others want to write into the memory, one after the other. Nothing of it is there before somebody says so, and nothing is drawn when nothing waits. */
export function MemoryWaiting({instance,proposals,assistant,warn,saved,refresh}:{
  instance:string; proposals:Proposal[]
  /** What the assistant is called here. */
  assistant:string
  /** Points out text that reads like orders to an AI. */
  warn:boolean
  saved:(change:{path:string;title:string;revision:string})=>void
  refresh:()=>Promise<void>
}) {
  const api = useApi()
  const {t,locale} = useI18n()
  const [at,setAt] = useState(0)
  /** Decided here, while the workspace still lists them. */
  const [decided,setDecided] = useState<ReadonlySet<string>>(new Set())
  const waiting = proposals.filter(({id})=>!decided.has(id)), index = Math.min(at,waiting.length-1), proposal = waiting[index]
  const [found,setFound] = useState<{id:string; page?:MemoryPage|null; error?:string}>()
  const {busy,error,run,clear} = useAction()
  useEffect(()=>{
    if (!proposal) return
    let gone = false
    const {id,path} = proposal, done = (result:Omit<NonNullable<typeof found>,'id'>) => { if (!gone) setFound({id,...result}) }
    api.memoryPage(instance,path).then(page=>done({page}),failure=>done((failure as {status?:number}).status===404?{page:null}:{error:errorMessage(failure)}))
    return ()=>{ gone = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[api,instance,proposal?.id,proposal?.stale])
  // The one before stays until the next one is read, so that nothing jumps.
  const shown = waiting.find(({id})=>id===found?.id), text = useRef<HTMLDivElement>(null)
  const change = useMemo(()=>shown&&found?.page!==undefined?changeOf(shown,found.page):undefined,[shown,found])
  // Whoever decides with the keys goes on with the next one, and comes to its text before its buttons.
  useEffect(()=>{ if (decided.size&&document.activeElement===document.body) text.current?.focus({preventScroll:true}) },[decided,shown?.id])
  if (!shown||!found) return null

  const decide = (key:string,action:()=>Promise<unknown>) => ({detail}:MouseEvent) => {
    // The second press of a double click is meant for the one before.
    if (detail>1) return
    void run(key,async()=>{
      try { await action();setDecided(new Set([...decided,shown.id])) }
      finally { void refresh() }
    })
  }
  const go = (to:number) => { clear();setAt(to) }
  return <section className="memory-waiting" aria-label={t('Waiting for your approval')}>
    <div className="memory-waiting-head">
      <Brain aria-hidden="true"/>
      <h2>{t(wishes[change?.wish??'change'],{name:askedBy(shown,assistant)||t('An agent'),page:change?.title??shown.path})}</h2>
      {waiting.length>1&&<div className="memory-waiting-pager">
        <button type="button" className="icon" aria-label={t('Previous')} disabled={!index} onClick={()=>go(index-1)}><ChevronLeft/></button>
        <span>{t('{number} of {count}',{number:index+1,count:waiting.length})}</span>
        <button type="button" className="icon" aria-label={t('Next')} disabled={index===waiting.length-1} onClick={()=>go(index+1)}><ChevronRight/></button></div>}
    </div>
    <div ref={text} className="memory-waiting-text" tabIndex={0} role="group" aria-label={t('What would be saved')}>
      {change?change.text:<p role="alert">{found.error}</p>}
      {warn&&shown.provenance!=='user_direct'&&<DirectiveWarning text={shown.content}/>}
    </div>
    {shown.stale&&<p className="muted">{t('The page has changed since then, so this cannot be saved any more.')}</p>}
    {error&&<p role="alert">{error}</p>}
    <div className="memory-waiting-foot">
      <button type="button" className="btn primary" disabled={!!busy||shown.stale||!change} onClick={decide('save',async()=>{
        const {path,revisionId} = await api.commit(shown.id)
        saved({path,title:change!.title,revision:revisionId})
      })}>{t(busy==='save'?'Saving…':'Save it')}</button>
      <button type="button" className="btn" disabled={!!busy} onClick={decide('leave',()=>api.reject(shown.id))}>{t('Don’t save')}</button>
      <Disclosure key={shown.id} title={t('Details')}>
        <p className="wrap-anywhere">{[shown.path,stamp(shown.createdAt,locale),...sentBy(shown),shown.session&&t('Session {id}',{id:shown.session})].filter(Boolean).join(' · ')}</p>
        {shown.evidenceRefs.map(ref=><p key={ref} className="wrap-anywhere">{ref}</p>)}
      </Disclosure>
    </div>
  </section>
}
