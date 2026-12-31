import { useState } from 'react'
import { Plus, X } from 'lucide-react'
import type { OneDbRecord } from '../api'
import { propertyText } from '../../../../packages/core/src/db/recordViews'
import { isOwnPropertyOf } from '../../../../packages/core/src/db/ownProperties'
import { useI18n, type MessageKey } from '../i18n'
import { isImeEvent } from '../commandPalette'

const kinds={text:'Text',number:'Number',date:'Date',choice:'Yes or no'} satisfies Record<string,MessageKey>
type Kind=keyof typeof kinds
const empty:Record<Kind,unknown>={text:'',number:0,date:'',choice:false}

/** A list or a group of values has no kind. It is shown, and kept as it is. */
function kindOf(value:unknown):Kind|undefined {
  if(typeof value==='number') return 'number'
  if(typeof value==='boolean') return 'choice'
  if(typeof value!=='string') return undefined
  return /^\d{4}-\d\d-\d\d$/.test(value)?'date':'text'
}

/** Values of the user's own. Those of a capture belong to what made it, which finds its captures by them. */
export function RecordProperties({values,change,records,fixed,reserved=[]}:{values:Record<string,unknown>;change:(values:Record<string,unknown>)=>void;records:OneDbRecord[];fixed:boolean;reserved?:readonly string[]}) {
  const {t}=useI18n()
  const [name,setName]=useState('')
  const [kind,setKind]=useState<Kind>('text')
  /** An empty date looks like an empty text, so what was chosen for a new one is kept while the form is open. */
  const [chosen,setChosen]=useState<Record<string,Kind>>({})
  // A name that Solum keeps for itself on some record is none to suggest: the person can still write one of their own.
  const names=[...new Set(records.filter(({type})=>type!=='capture').flatMap(record=>Object.keys(record.properties).filter(name=>!isOwnPropertyOf(record,name))))].filter(item=>!Object.hasOwn(values,item)&&!reserved.includes(item)).sort()
  const free=!!name.trim()&&!Object.hasOwn(values,name.trim())&&!reserved.includes(name.trim())
  const set=(key:string,value:unknown)=>change(Object.fromEntries([...Object.entries(values).map(([own,old])=>[own,own===key?value:old]),...(Object.hasOwn(values,key)?[]:[[key,value]])]))
  function add() {
    if(!free) return
    setChosen({...chosen,[name.trim()]:kind}); set(name.trim(),empty[kind]); setName('')
  }
  function field(key:string,value:unknown) {
    const type=(Object.hasOwn(chosen,key)?chosen[key]:undefined)??kindOf(value)
    if(fixed||!type) return <span className="break-words">{propertyText(value)||'—'}</span>
    if(type==='choice') return <input type="checkbox" aria-label={key} checked={value===true} onChange={e=>set(key,e.target.checked)}/>
    // A number field is empty while a minus sign is typed. The last number stays until there is a new one.
    if(type==='number') return <input type="number" step="any" className="field" aria-label={key} defaultValue={String(value)} onChange={e=>{if(e.target.value!==''&&Number.isFinite(e.target.valueAsNumber)) set(key,e.target.valueAsNumber)}}/>
    const others=type==='text'?[...new Set(records.map(record=>record.properties[key]))].filter((other):other is string=>typeof other==='string'&&!!other&&other.length<=60&&other!==value).slice(0,50):[]
    return <><input type={type} className="field" aria-label={key} list={others.length?'values-of-'+key:undefined} value={String(value)} onChange={e=>set(key,e.target.value)}/>{!!others.length&&<datalist id={'values-of-'+key}>{others.map(other=><option key={other} value={other}/>)}</datalist>}</>
  }
  const own=Object.entries(values)
  if(fixed&&!own.length) return null
  return <details className="disclosure"><summary>{own.length?t('Properties: {count}',{count:own.length}):t('Properties')}</summary><div className="space-y-2 pt-2">
    {own.map(([key,value])=><div key={key} className="grid grid-cols-[minmax(80px,1fr)_2fr_auto] gap-2 items-center"><span className="muted break-words">{key}</span>{field(key,value)}
      {fixed?<span/>:<button type="button" className="icon" aria-label={t('Remove {name}',{name:key})} onClick={()=>{const {[key]:_,...rest}=values;change(rest)}}><X/></button>}</div>)}
    {!fixed&&<div className="flex flex-wrap gap-2"><input className="field !w-auto flex-1" list="new-property-names" maxLength={200} aria-label={t('Name of a new property')} placeholder={t('Name of a new property')} value={name} onChange={e=>setName(e.target.value)}
        onKeyDown={e=>{if(e.key==='Enter') {e.preventDefault();if(!isImeEvent(e)) add()}}}/><datalist id="new-property-names">{names.map(item=><option key={item} value={item}/>)}</datalist>
      <select className="field !w-auto" aria-label={t('Kind of the new property')} value={kind} onChange={e=>setKind(e.target.value as Kind)}>{Object.entries(kinds).map(([key,text])=><option key={key} value={key}>{t(text)}</option>)}</select>
      <button type="button" className="btn" disabled={!free} onClick={add}><Plus/>{t('Add')}</button></div>}
  </div></details>
}
