import type { ConversationTurn, OneDbRecord } from '../api'
import {useI18n} from '../i18n'
import {longDate,recordTypes} from './ui'

/** Historical receipts reflect records actually returned by the model's read
 * tool. A label is attribution by the model, not evidence of factual support. */
export function RecordContextSources({context,records,onOpenRecord}:{context:NonNullable<ConversationTurn['recordContext']>;records?:readonly OneDbRecord[];onOpenRecord?:(id:string)=>void|Promise<unknown>}) {
  const {t,locale}=useI18n()
  if(!context.sources.length)return null
  return <section className="mt-3 border-t pt-2 space-y-1">
    <h4>{t('Record sources supplied ({count})',{count:context.sources.length})}</h4>
    <p className="muted">{t('These records were returned by a read tool. Cited labels do not prove that the records support the answer.')}</p>
    <ul className="divide-y">{context.sources.map((source,index)=>{
      const current=records?.find(record=>record.id===source.recordId)
      return <li key={index} className="py-2 break-words" data-chat-citation={'[R'+(index+1)+']'} tabIndex={-1}><strong>[R{index+1}] {source.title}</strong>
        {current?.updatedAt===source.updatedAt&&onOpenRecord&&<button type="button" className="chat-citation ms-2" onClick={()=>void onOpenRecord(source.recordId)}>{t('Open the record')}</button>}
        <p className="muted">{t(recordTypes[source.type])} · {longDate(source.at,locale)}{source.cited&&<> · {t('Cited by the model')}</>}</p>
        {(!current||current.updatedAt!==source.updatedAt)&&<p className="muted" role="status">{t('Historical source (live revision not confirmed)')}</p>}
      </li>
    })}</ul>
  </section>
}
