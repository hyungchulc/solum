import { useEffect, useRef, useState } from 'react'
import { Bell, X } from 'lucide-react'
import { api, type Notice } from '../api'
import { formatCurrency, formatNumber, useI18n, type MessageKey } from '../i18n'
import { errorMessage, stamp } from './ui'

const EVERY = 60_000
export type NoticePage = 'Scheduler'|'Memory'|'Usage'
const pages = {job_failed:'Scheduler',eval_low:'Scheduler',proposal:'Memory',budget:'Usage'} as const satisfies Record<Notice['kind'],NoticePage>
const actions = {Scheduler:'Open Scheduler',Memory:'Open Memory',Usage:'Open Usage'} as const satisfies Record<NoticePage,MessageKey>

function useWords() {
  const {t,locale} = useI18n()
  return (notice:Notice):{title:string;detail:string} => {
    switch (notice.kind) {
      case 'job_failed': return {title:t('{job} failed',{job:notice.job.name}),detail:notice.summary}
      case 'eval_low': return {title:t('{job} scored {score}%',{job:notice.job.name,score:formatNumber(locale,notice.score)}),detail:t('That is below your mark of {mark}%.',{mark:formatNumber(locale,notice.mark)})}
      case 'proposal': return {title:t('A memory page waits for your approval'),detail:t('{page}, proposed by {author}',{page:notice.title,author:notice.author})}
      case 'budget': return {title:t(notice.usedUp?'This month’s budget is used up':'This month’s budget is running low'),
        detail:t('{spent} of {limit} reported so far.',{spent:formatCurrency(locale,notice.spentUsd),limit:formatCurrency(locale,notice.limitUsd)})}
    }
  }
}

/** The bell in the toolbar, and a small message when something new comes up while the app is open. `fresh` changes when the workspace was read again. */
export function NoticeCenter({fresh,popups,go}:{fresh:unknown; popups:boolean; go:(page:NoticePage)=>void}) {
  const {t,locale} = useI18n()
  const words = useWords()
  const [notices,setNotices] = useState<Notice[]>([])
  const [open,setOpen] = useState(false)
  const [popup,setPopup] = useState<string[]>([])
  const [error,setError] = useState('')
  const known = useRef<Set<string>>(undefined)
  const asked = useRef(0)
  const root = useRef<HTMLDivElement>(null)

  function take(list:Notice[]) {
    // What was there when the app opened is behind the bell. Only what comes up later is announced.
    const before = known.current
    known.current = new Set([...before??[],...list.map(notice=>notice.id)])
    const added = before ? list.filter(notice=>!notice.seen&&!before.has(notice.id)).map(notice=>notice.id) : []
    setNotices(list)
    setPopup(shown=>[...added,...shown].filter(id=>list.some(notice=>notice.id===id&&!notice.seen)))
  }
  async function load() {
    const mine = ++asked.current
    // The app says itself when solumd is out of reach.
    try { const {notices:list} = await api.notices(); if (asked.current===mine) take(list) } catch { /* The next try is a minute away. */ }
  }
  async function see(ids:string[]) {
    const mine = ++asked.current
    setError('')
    try { const {notices:list} = await api.seeNotices(ids); if (asked.current===mine) take(list) } catch (e) { setError(errorMessage(e)) }
  }
  useEffect(()=>{ void load() },[fresh])
  useEffect(()=>{ const timer = setInterval(()=>void load(),EVERY); return ()=>clearInterval(timer) },[])
  useEffect(()=>{
    if (!open) return
    const outside = (event:PointerEvent) => { if (!root.current?.contains(event.target as Node)) setOpen(false) }
    const escape = (event:KeyboardEvent) => { if (event.key==='Escape') setOpen(false) }
    document.addEventListener('pointerdown',outside); document.addEventListener('keydown',escape)
    return ()=>{ document.removeEventListener('pointerdown',outside); document.removeEventListener('keydown',escape) }
  },[open])
  function follow(notice:Notice) {
    setOpen(false); setPopup([]); go(pages[notice.kind])
    if (!notice.seen) void see([notice.id])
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
      {notices.length ? <ul>{notices.map(notice=>{
        const {title,detail} = words(notice)
        return <li key={notice.id} data-seen={notice.seen}>
          <strong>{title}</strong><p className="break-words line-clamp-3">{detail}</p>
          <div className="flex items-center gap-2"><span className="muted me-auto">{stamp(notice.at,locale)}</span>
            {!notice.seen && <button className="btn" aria-label={t('Mark as seen: {title}',{title})} onClick={()=>void see([notice.id])}>{t('Mark as seen')}</button>}
            <button className="btn" onClick={()=>follow(notice)}>{t(actions[pages[notice.kind]])}</button></div>
        </li>
      })}</ul> : <p className="muted">{t('Nothing needs you.')}</p>}
    </section>}
    <div role="status">{first && <div className="notice-popup">
      <div className="min-w-0 flex-1"><strong>{words(first).title}</strong><p className="break-words line-clamp-3">{words(first).detail}</p>
        {popup.length>1 && <p className="muted">{t('And {count} more',{count:popup.length-1})}</p>}</div>
      <button className="btn" onClick={()=>follow(first)}>{t(actions[pages[first.kind]])}</button>
      <button className="icon" aria-label={t('Close')} onClick={()=>setPopup([])}><X/></button>
    </div>}</div>
  </div>
}
