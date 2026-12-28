import { Star } from 'lucide-react'
import { type OneDbRecord } from '../api'
import { useApi } from '../workspace'
import { useI18n } from '../i18n'

/** A bookmarked capture is also never deleted on its own. */
export function BookmarkButton({record,busy,run}:{
  record:Pick<OneDbRecord,'id'|'title'|'bookmarkedAt'>; busy:boolean; run:(key:string,action:()=>Promise<unknown>)=>Promise<boolean>
}) {
  const api=useApi()
  const {t}=useI18n()
  const on=!!record.bookmarkedAt
  return <button type="button" className={'icon '+(on?'text-accent!':'')} aria-pressed={on} disabled={busy} aria-label={t('Bookmark {title}',{title:record.title})}
    onClick={()=>void run('bookmark/'+record.id,()=>api.bookmark(record.id,!on))}><Star fill={on?'currentColor':'none'}/></button>
}
