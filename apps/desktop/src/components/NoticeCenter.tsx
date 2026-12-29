import { useEffect, useRef, useState } from 'react'
import { Bell, X } from 'lucide-react'
import { type MemorySystemKind, type Notice, type NoticeList } from '../api'
import { useApi } from '../workspace'
import { formatCurrency, formatNumber, useI18n, type MessageKey } from '../i18n'
import { errorMessage, memoryNames, stamp } from './ui'
import { nativeNotices } from '../nativeNotices'
import { jobName } from '../i18n/jobLabels'
import { useOnline } from './OfflineNotice'

const EVERY = 60_000
export type NoticePage = 'Scheduler'|'Memory'|'Usage'
const pages = {job_failed:'Scheduler',eval_low:'Scheduler',proposal:'Memory',budget:'Usage'} as const satisfies Record<Notice['kind'],NoticePage>
const actions = {Scheduler:'Open Scheduler',Memory:'Open Memory',Usage:'Open Usage'} as const satisfies Record<NoticePage,MessageKey>

function useWords(memory:MemorySystemKind) {
  const {t,locale} = useI18n()
  return (notice:Notice):{title:string;detail:string} => {
    switch (notice.kind) {
      case 'job_failed': return {title:t('{job} failed',{job:jobName(notice.job.id,notice.job.type,notice.job.name,t)}),detail:notice.summary}
      case 'eval_low': return {title:t('{job} scored {score}%',{job:jobName(notice.job.id,notice.job.type,notice.job.name,t),score:formatNumber(locale,notice.score)}),detail:t('That is below your mark of {mark}%.',{mark:formatNumber(locale,notice.mark)})}
      case 'proposal': return {title:t('A memory page waits for your approval'),detail:t('{page} in {memory}, proposed by {author}',{page:notice.title,memory:memoryNames[notice.system],author:notice.author})
        +(notice.system===memory?'':' '+t('Memory shows {current} now. Choose {other} there to decide.',{current:memoryNames[memory],other:memoryNames[notice.system]}))}
      case 'budget': return {title:t(notice.usedUp?'This month’s budget is used up':'This month’s budget is running low'),
        detail:t('{spent} of {limit} reported so far.',{spent:formatCurrency(locale,notice.spentUsd),limit:formatCurrency(locale,notice.limitUsd)})}
    }
  }
}

/** The bell in the toolbar, and a small message when something new comes up while the app is open. `fresh` changes when the workspace was read again. */
export function NoticeCenter({fresh,popups,memory,go}:{fresh:unknown; popups:boolean; /** The one in use, which is what the Memory view shows. */ memory:MemorySystemKind; go:(page:NoticePage)=>void}) {
  const api = useApi()
  const {t,locale} = useI18n()
  const words = useWords(memory)
  const [notices,setNotices] = useState<Notice[]>([])
  const [unchecked,setUnchecked] = useState<NoticeList['unchecked']>([])
  const [open,setOpen] = useState(false)
  const [popup,setPopup] = useState<string[]>([])
  const [error,setError] = useState('')
  /** Whether the last look worked. Null before the first one. */
  const [read,setRead] = useState<boolean|null>(null)
  const known = useRef<Set<string>>(undefined)
  const asked = useRef(0)
  const mounted = useRef(true)
  const unread = useRef(new Set<string>())
  const root = useRef<HTMLDivElement>(null)
  const announce = useRef(popups)
  announce.current = popups
  const online = useOnline()
  const onlineNow = useRef(online); onlineNow.current = online
  const wasOnline = useRef(online)

  function take({notices:list,unchecked:away}:NoticeList) {
    // What was there when the app opened is behind the bell. Only what comes up later is announced.
    const before = known.current
    known.current = new Set([...before??[],...list.map(notice=>notice.id)])
    // While the user has these messages off, none is kept for later. The bell counts them all the same.
    const newlyFound = before ? list.filter(notice=>!notice.seen&&!before.has(notice.id)).map(notice=>notice.id) : []
    unread.current = new Set(list.filter(notice=>!notice.seen).map(notice=>notice.id))
    // Keep an in-flight native delivery eligible across routine refreshes; only a removed/seen notice or unmount cancels it.
    void nativeNotices.observe(newlyFound.length>0,locale,()=>mounted.current&&newlyFound.some(id=>unread.current.has(id)))
    const added = announce.current ? newlyFound : []
    setNotices(list); setUnchecked(away)
    setPopup(shown=>[...added,...shown].filter(id=>list.some(notice=>notice.id===id&&!notice.seen)))
  }
  async function load() {
    // Nothing is asked of a computer without a connection; the first look once it is back is the next one.
    if (!onlineNow.current) return
    const mine = ++asked.current
    // The app says itself when solumd is out of reach.
    try { const list = await api.notices(); if (asked.current===mine) { take(list); setRead(true) } } catch { if (asked.current===mine) setRead(false) }
  }
  async function see(ids:string[]) {
    const mine = ++asked.current
    setError('')
    try { const list = await api.seeNotices(ids); if (asked.current===mine) { take(list); setRead(true) } } catch (e) { setError(errorMessage(e)) }
  }
  useEffect(()=>{ if (!popups) setPopup([]) },[popups])
  useEffect(()=>{ void load() },[fresh])
  useEffect(()=>{ mounted.current=true; return ()=>{ mounted.current=false; ++asked.current } },[])
  // The check pauses while offline and starts again as soon as the connection is back.
  useEffect(()=>{
    if (online && !wasOnline.current) void load()
    wasOnline.current = online
    if (!online) return
    const timer = setInterval(()=>void load(),EVERY)
    return ()=>clearInterval(timer)
  },[online])
  useEffect(()=>{
    if (!open) return
    const outside = (event:PointerEvent) => { if (!root.current?.contains(event.target as Node)) setOpen(false) }
    const escape = (event:KeyboardEvent) => { if (event.key==='Escape') setOpen(false) }
    document.addEventListener('pointerdown',outside); document.addEventListener('keydown',escape)
    return ()=>{ document.removeEventListener('pointerdown',outside); document.removeEventListener('keydown',escape) }
  },[open])
  function follow(notice:Notice) {
    setOpen(false); setPopup([]); go(pages[notice.kind])
    // The Memory view does not show a page of another memory, so the user has not seen it by going there.
    if (!notice.seen&&!(notice.kind==='proposal'&&notice.system!==memory)) void see([notice.id])
  }

  const unseen = notices.filter(notice=>!notice.seen)
  const first = popups&&!open ? notices.find(notice=>notice.id===popup[0]) : undefined
  return <div className="notices" ref={root}>
    <button className="icon" aria-expanded={open} title={t('Notices')} aria-label={unseen.length?t('Notices, {count} new',{count:unseen.length}):t('Notices')} onClick={()=>{setOpen(!open);setPopup([])}}>
      <Bell/>{!!unseen.length && <span className="notice-count" aria-hidden="true">{unseen.length>99?'99+':unseen.length}</span>}</button>
    {open && <section className="notice-panel" aria-label={t('Notices')}>
      <header className="flex items-center gap-2"><h2 className="me-auto">{t('Notices')}</h2>
        {!!unseen.length && <button className="btn" onClick={()=>void see(unseen.map(notice=>notice.id))}>{t('Mark all as seen')}</button>}</header>
      {error && <p role="alert">{error}</p>}
      {!online ? <p className="muted">{t('Solum checks for notices again when you are back online.')}</p>
        : !read && <p className="muted">{t(read===null?'Loading…':notices.length?'Solum could not look again just now, so this can be out of date.':'Solum could not look for notices. It tries again in a minute.')}</p>}
      {!!unchecked.length && <p className="muted">{t('Not looked at, because it is out of reach: {memories}.',{memories:unchecked.map(kind=>memoryNames[kind]).join(', ')})}</p>}
      {notices.length ? <ul>{notices.map(notice=>{
        const {title,detail} = words(notice)
        return <li key={notice.id} data-seen={notice.seen}>
          <strong>{title}</strong><p className="break-words line-clamp-3">{detail}</p>
          <div className="flex items-center gap-2"><span className="muted me-auto">{stamp(notice.at,locale)}</span>
            {!notice.seen && <button className="btn" aria-label={t('Mark as seen: {title}',{title})} onClick={()=>void see([notice.id])}>{t('Mark as seen')}</button>}
            <button className="btn" onClick={()=>follow(notice)}>{t(actions[pages[notice.kind]])}</button></div>
        </li>
      })}</ul> : read && !unchecked.length && <p className="muted">{t('Nothing needs you.')}</p>}
    </section>}
    <div role="status">{first && <div className="notice-popup">
      <div className="min-w-0 flex-1"><strong>{words(first).title}</strong><p className="break-words line-clamp-3">{words(first).detail}</p>
        {popup.length>1 && <p className="muted">{t('And {count} more',{count:popup.length-1})}</p>}</div>
      <button className="btn" onClick={()=>follow(first)}>{t(actions[pages[first.kind]])}</button>
      <button className="icon" aria-label={t('Close')} onClick={()=>setPopup([])}><X/></button>
    </div>}</div>
  </div>
}
