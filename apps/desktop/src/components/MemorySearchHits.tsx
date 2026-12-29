import { type MemoryHitScores, type MemorySearchHit } from '../api'
import { useI18n, type MessageKey } from '../i18n'
import { authorNames, layers } from './memoryLayers'
import { Disclosure } from './ui'

const parts = [['keyword','Words'],['vector','Meaning'],['hierarchy','Names and links'],['rerank','Words close together']] as const satisfies readonly (readonly [keyof MemoryHitScores,MessageKey])[]

function Score({hit}:{hit:MemorySearchHit}) {
  const {t} = useI18n()
  return <Disclosure title={t('Score details')}>
    <p className="muted">{hit.path} · {t('Line {line}',{line:hit.line})}</p>
    {hit.scores ? <dl className="score-parts">{parts.map(([part,label])=>{
      const value = hit.scores![part]
      return value!==undefined && <div key={part}><dt>{t(label)}</dt><dd><progress max={1} value={value} aria-label={t(label)}/><span className="tabular-nums">{Math.round(value*100)}</span></dd></div>
    })}</dl> : <p className="muted">{t('This memory ranks its pages itself.')}</p>}
    <p>{t('Total: {score}',{score:hit.scores ? Math.round(hit.score*100) : hit.score})}{hit.scores && <span className="muted"> · {t('The weights in Settings, Memory decide how much each part counts.')}</span>}</p>
  </Disclosure>
}

export function MemorySearchHits({hits,open,selected,onSelect}:{hits:MemorySearchHit[];open:(hit:MemorySearchHit)=>void;selected?:{path:string;line?:number};onSelect?:(hit:MemorySearchHit)=>void}) {
  const {t} = useI18n()
  return <ol className="search-hits">{hits.map((hit,i)=><li key={hit.path+':'+hit.line+':'+i} className="card space-y-1">
    <div className="flex items-center gap-2"><button type="button" className="memory-hit break-words" data-selected={selected?.path===hit.path&&selected.line===hit.line||undefined} onFocus={()=>onSelect?.(hit)} onClick={()=>open(hit)}><strong>{hit.title}</strong></button><span className="chip">{t(layers[hit.layer])}</span><span className="chip">{authorNames(hit.authors,t)}</span></div>
    <p className="break-words">{hit.excerpt}</p><Score hit={hit}/>
  </li>)}</ol>
}
