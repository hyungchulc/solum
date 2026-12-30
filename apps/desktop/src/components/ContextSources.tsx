import type { ConversationTurn } from '../api'
import {clockOf} from '../../../../packages/core/src/meetings/transcript'
import {placeOfRecord,useSourceStates,type AnswerPlace,type SourceState} from '../answerSources'
import {useI18n,type MessageKey} from '../i18n'
import {longDate,recordTypes} from './ui'

export interface SourceDoor {
  open:(place:AnswerPlace)=>void|Promise<unknown>
  /** Whether this window can go there itself. Otherwise it goes to Home, which can. */
  here?:(place:AnswerPlace)=>boolean
}
const STATES:Partial<Record<SourceState['is'],MessageKey>>={changed:'Changed since this answer.',gone:'Deleted since this answer.',unknown:'Historical source (live revision not confirmed)'}

/** Historical receipts reflect what the read tools of the model actually returned. A label is
 * attribution by the model, not evidence of factual support. */
export function ContextSources({turn,shown,door}:{turn:Pick<ConversationTurn,'recordContext'|'memoryContext'|'context'|'modelUsed'>;shown:boolean;door?:SourceDoor}) {
  const {t,locale}=useI18n(),records=turn.recordContext?.sources??[],pages=turn.memoryContext?.sources??[]
  const states=useSourceStates(shown,records,pages,turn.context)
  const link=(place:AnswerPlace,label:string)=>door&&<button type="button" className="chat-citation ms-2" onClick={()=>void door.open(place)}>{door.here?.(place)===false?t('Show on Home'):label}</button>
  const status=(key?:MessageKey)=>key&&<p className="muted" role="status">{t(key)}</p>
  return <>
    {!!records.length&&<section className="mt-3 border-t pt-2 space-y-1">
      <h4>{t('Record sources supplied ({count})',{count:records.length})}</h4>
      <p className="muted">{t('These records were returned by a read tool. Cited labels do not prove that the records support the answer.')}</p>
      <ul className="divide-y">{records.map((source,index)=>{
        const place=placeOfRecord(source),{is}=states.records[index]!
        return <li key={index} className="py-2 break-words" data-chat-citation={'[R'+(index+1)+']'} tabIndex={-1}><strong>[R{index+1}] {source.title}</strong>
          {is!=='gone'&&link(place,place.kind==='meeting'?t('Open at {time}',{time:clockOf(place.ms)}):t(place.kind==='capture'?'Show on the timeline':'Open the record'))}
          <p className="muted">{t(recordTypes[source.type])} · {longDate(source.at,locale)}{source.line!==undefined&&<> · {t('Line {line}',{line:source.line})}</>}{source.cited&&<> · {t('Cited by the model')}</>}</p>
          {status(STATES[is])}
        </li>
      })}</ul>
    </section>}
    {!!pages.length&&<section className="mt-3 border-t pt-2 space-y-1"><h4>{t('Memory sources supplied ({count})',{count:pages.length})}</h4>
      <p className="muted">{t(turn.modelUsed==='solum-local'?'These are the memory passages quoted in this answer.':'These memory passages were supplied with the request. They do not prove which claims the model used.')}</p>
      <ul className="divide-y">{pages.map((source,index)=>{
        const {is,line=source.line}=states.pages[index]!
        return <li key={index} data-chat-citation={'[M'+(index+1)+']'} tabIndex={-1} className="py-2 break-words"><strong>[M{index+1}] {source.title}</strong>
          {is!=='gone'&&link({kind:'memory',instance:source.instance,path:source.path,line},t('Open the page'))}
          <p className="muted">{source.system} · {source.path} · {t('Line {line}',{line})}</p>
          {status(is==='changed'?'What this line said is no longer on the page.':STATES[is])}
        </li>
      })}</ul>
    </section>}
  </>
}
