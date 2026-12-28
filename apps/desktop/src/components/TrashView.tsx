import { useEffect, useState } from 'react'
import { api, type TrashItem, type TrashList } from '../api'
import { formatNumber, useI18n } from '../i18n'
import { errorMessage, Modal, recordTypes, stamp, useAction, type ViewProps } from './ui'

/** Deleted records. They come back whole, or go for good after the user has said so. */
export function TrashView({close,refresh}:{close:()=>void;refresh:ViewProps['refresh']}) {
  const {t,locale}=useI18n()
  const [trash,setTrash]=useState<TrashList>()
  const [failure,setFailure]=useState('')
  const [asking,setAsking]=useState<TrashItem|'all'>()
  const [done,setDone]=useState('')
  const {run,busy,error}=useAction(refresh)
  const load=async()=>{ try { setTrash(await api.trash()); setFailure('') } catch(e) { setFailure(errorMessage(e)) } }
  useEffect(()=>{ void load() },[])
  // Another window may have changed the trash, so the list is read again after a failure too.
  const act=async(key:string,action:()=>Promise<unknown>)=>{ setDone(''); setAsking(undefined); await run(key,action); await load() }
  const purge=(what:TrashItem|'all')=>act('purge',async()=>{
    const {removed,filesLeft}=await (what==='all'?api.emptyTrash(trash!.through):api.purge(what.id))
    setDone(t('Removed for good: {count}.',{count:formatNumber(locale,removed)})
      +(filesLeft?' '+t('Files that could not be removed yet: {count}. The next cleanup tries again.',{count:formatNumber(locale,filesLeft)}):''))
  })

  return <Modal title={t('Trash')} close={close} busy={!!busy}>
    <div className="space-y-4">
      {(failure||error)&&<p role="alert">{failure||error}</p>}
      {done&&<p role="status">{done}</p>}
      {!trash?!failure&&<p role="status">{t('Loading…')}</p>:!trash.total?<p className="muted">{t('The trash is empty.')}</p>:<>
        <ul className="space-y-2" aria-label={t('Deleted records')}>{trash.items.map(item=><li key={item.id} className="card !p-3 flex flex-wrap items-center gap-2">
          <div className="flex-1 min-w-40 break-words"><p className="font-medium">{item.record.title}</p>
            <p className="muted">{t(recordTypes[item.record.type])} · {t('Deleted {date}',{date:stamp(item.deletedAt,locale)})}{!!item.attachments.length&&' · '+t('Files: {count}',{count:formatNumber(locale,item.attachments.length)})}</p></div>
          <button className="btn" disabled={!!busy} aria-label={t('Restore {title}',{title:item.record.title})} onClick={()=>void act('restore',()=>api.restore(item.id))}>{t('Restore')}</button>
          <button className="btn danger" disabled={!!busy} aria-label={t('Delete {title} for good',{title:item.record.title})} onClick={()=>setAsking(item)}>{t('Delete for good')}</button>
        </li>)}</ul>
        {trash.total>trash.items.length&&<p className="muted">{t('{count} older ones are not listed.',{count:formatNumber(locale,trash.total-trash.items.length)})}</p>}
        {asking?<div role="group" aria-label={t('Delete for good')} className="card space-y-3">
          <p>{asking==='all'?t('Delete everything in the trash for good, with its files? Records: {count}.',{count:formatNumber(locale,trash.total)}):t('Delete “{title}” for good, with its files and history?',{title:asking.record.title})}</p>
          <div className="actions"><button className="btn" disabled={!!busy} onClick={()=>setAsking(undefined)}>{t('Cancel')}</button>
            <button className="btn danger" disabled={!!busy} onClick={()=>void purge(asking)}>{t('Yes, delete for good')}</button></div>
        </div>:<div className="actions"><button className="btn danger" disabled={!!busy} onClick={()=>setAsking('all')}>{t('Empty Trash')}</button></div>}
      </>}
    </div>
  </Modal>
}
