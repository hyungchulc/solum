import { useEffect, useRef, useState } from 'react'
import { type TrashItem, type TrashList } from '../api'
import { useApi } from '../workspace'
import { formatNumber, useI18n } from '../i18n'
import { dialogPart } from './Part'
import { errorMessage, Modal, recordTypes, stamp, useAction, type ViewProps } from './ui'

const PAGE=100, MOST=500

/** Deleted records. They come back whole, or go for good after the user has said so. */
export const TrashView = dialogPart(function TrashView({close,refresh}:{close:()=>void;refresh:ViewProps['refresh']}) {
  const api=useApi()
  const {t,locale}=useI18n()
  const [trash,setTrash]=useState<TrashList>()
  const [failure,setFailure]=useState('')
  /** What the open question is about, as it was when it was asked. */
  const [asking,setAsking]=useState<TrashItem|Pick<TrashList,'total'|'through'>>()
  const [loading,setLoading]=useState(true)
  const [done,setDone]=useState('')
  const {run,busy,error}=useAction(refresh)
  // Nothing can be pressed while the list on the screen may be about to change.
  const locked=!!busy||loading
  const [query,setQuery]=useState('')
  // Only the newest question counts, so a slow answer to an earlier search is not shown.
  const asked=useRef(0)
  async function load(next=query,limit=PAGE) {
    const mine=++asked.current
    setLoading(true);setAsking(undefined)
    try {
      const found=await api.trash({query:next,limit})
      if(asked.current===mine) { setTrash(found); setFailure('') }
    } catch(e) { if(asked.current===mine) { setTrash(undefined); setFailure(errorMessage(e)) } }
    finally { if(asked.current===mine) setLoading(false) }
  }
  /** `through` and the total stay the ones of the first page, so emptying does not reach what was deleted after that. */
  async function more(shown:TrashList) {
    const mine=++asked.current
    setLoading(true);setAsking(undefined)
    try {
      const {items}=await api.trash({query,before:shown.items.at(-1)!.id,limit:PAGE})
      if(asked.current===mine) setTrash({...shown,items:[...shown.items,...items],found:items.length?shown.found:shown.items.length})
    } catch(e) { if(asked.current===mine) setFailure(errorMessage(e)) }
    finally { if(asked.current===mine) setLoading(false) }
  }
  useEffect(()=>{ void load() },[])
  // Another window may have changed the trash, so the list is read again after a failure too.
  const act=async(key:string,action:()=>Promise<unknown>)=>{ setDone(''); setAsking(undefined); await run(key,action); await load(query,Math.min(MOST,Math.max(PAGE,trash?.items.length??0))) }
  const purge=(what:NonNullable<typeof asking>)=>act('purge',async()=>{
    const {removed,filesLeft}=await ('through' in what?api.emptyTrash(what.through):api.purge(what.id))
    setDone(t('Removed for good: {count}.',{count:formatNumber(locale,removed)})
      +(filesLeft?' '+t('Files that could not be removed yet: {count}. The next cleanup tries again.',{count:formatNumber(locale,filesLeft)}):''))
  })

  return <Modal title={t('Trash')} close={close} busy={!!busy}>
    <div className="space-y-4">
      {(failure||error)&&<p role="alert">{failure||error}</p>}
      {done&&<p role="status">{done}</p>}
      {(!!trash?.total||query)&&<input className="field" type="search" aria-label={t('Search the trash')} placeholder={t('Search the trash')} value={query} onChange={e=>{setQuery(e.target.value);void load(e.target.value)}}/>}
      {!trash?!failure&&<p role="status">{t('Loading…')}</p>:!trash.total?<p className="muted">{t('The trash is empty.')}</p>:<>
        {!trash.found&&<p className="muted">{t('Nothing in the trash fits this search.')}</p>}
        <ul className="space-y-2" aria-label={t('Deleted records')}>{trash.items.map(item=><li key={item.id} className="card !p-3 flex flex-wrap items-center gap-2">
          <div className="flex-1 min-w-40 break-words"><p className="font-medium">{item.record.title}</p>
            <p className="muted">{t(recordTypes[item.record.type])} · {t('Deleted {date}',{date:stamp(item.deletedAt,locale)})}{!!item.attachments.length&&' · '+t('Files: {count}',{count:formatNumber(locale,item.attachments.length)})}</p></div>
          <button className="btn" disabled={locked} aria-label={t('Restore {title}',{title:item.record.title})} onClick={()=>void act('restore',()=>api.restore(item.id))}>{t('Restore')}</button>
          <button className="btn danger" disabled={locked} aria-label={t('Delete {title} for good',{title:item.record.title})} onClick={()=>setAsking(item)}>{t('Delete for good')}</button>
        </li>)}</ul>
        {trash.found>trash.items.length&&<button className="btn" disabled={locked} onClick={()=>void more(trash)}>{t('Show more')}</button>}
        {asking?<div role="group" aria-label={t('Delete for good')} className="card space-y-3">
          <p>{'through' in asking?t('Delete everything in the trash for good, with its files? Records: {count}.',{count:formatNumber(locale,asking.total)}):t('Delete “{title}” for good, with its files and history?',{title:asking.record.title})}</p>
          <div className="actions"><button className="btn" disabled={locked} onClick={()=>setAsking(undefined)}>{t('Cancel')}</button>
            <button className="btn danger" disabled={locked} onClick={()=>void purge(asking)}>{t('Yes, delete for good')}</button></div>
        </div>:!query.trim()&&<div className="actions"><button className="btn danger" disabled={locked} onClick={()=>setAsking({total:trash.total,through:trash.through})}>{t('Empty Trash')}</button></div>}
      </>}
      <p className="muted">{t('Deleted pages of the memory are not here. They are in Memory, under “Deleted pages and earlier versions”.')}</p>
    </div>
  </Modal>
})
