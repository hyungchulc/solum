import { useState } from 'react'
import { ArrowDown, ArrowUp, Pencil, Pin, PinOff, Plus, Save, SlidersHorizontal, Trash2, X } from 'lucide-react'
import { type OneDbRecord, type SavedView } from '../api'
import { useApi } from '../workspace'
import { DEFAULT_VIEW, propertyText, RECORD_SOURCES, VIEW_DUE, VIEW_GROUPS, type RecordViewSpec, type SortField } from '../../../../packages/core/src/db/recordViews'
import { isOwnPropertyOf } from '../../../../packages/core/src/db/ownProperties'
import { alarmsIn } from '../../../../packages/core/src/calendar/alarmTimes'
import { useI18n, type MessageKey } from '../i18n'
import { isImeEvent } from '../commandPalette'
import { sourceNames } from '../recordSources'
import { priorities, statuses, type useAction } from './ui'

export const fields={title:'Title',type:'Type',status:'Status',priority:'Priority',dueAt:'Due date',tags:'Tags',attachments:'Files',source:'Made by'} satisfies Record<string,MessageKey>
const dues={any:'Any date',overdue:'Overdue',today:'Today',week:'Next 7 days',none:'No date'} satisfies Record<RecordViewSpec['due'],MessageKey>
const groups={status:'Status',priority:'Priority',type:'Type'} satisfies Record<RecordViewSpec['group'],MessageKey>
export const sortName=(field:SortField)=>field.startsWith('property:')?field.slice('property:'.length):undefined

/** How many filters are set in the panel, which is closed most of the time. */
export const hiddenFilters=(view:RecordViewSpec)=>[view.status,view.priority,view.source,view.due!=='any',...view.tags,...view.properties].filter(Boolean).length

function Filters({view,change,records}:{view:RecordViewSpec;change:(patch:Partial<RecordViewSpec>)=>void;records:OneDbRecord[]}) {
  const {t}=useI18n()
  // What is typed has commas and spaces that the list of tags does not keep.
  const [tags,setTags]=useState(view.tags.join(', '))
  const [property,setProperty]=useState({name:'',value:''})
  /** What a person sees as a property: not what Solum keeps for itself, and not the alarms of a task or an event. */
  const shown=(record:OneDbRecord,name:string,value:unknown)=>!isOwnPropertyOf(record,name)&&!(name==='alarms'&&alarmsIn(value).length>0)
  const names=[...new Set(records.flatMap(record=>Object.entries(record.properties).filter(([name,value])=>shown(record,name,value)).map(([name])=>name)))].filter(name=>name.length<=200).sort()
  const values=[...new Set(records.filter(record=>shown(record,property.name,record.properties[property.name])).map(record=>propertyText(record.properties[property.name])))].filter(value=>value&&value.length<=60).slice(0,100)
  function add() {
    const name=property.name.trim()
    if(!name) return
    change({properties:[...view.properties.filter(item=>item.name!==name),{name,value:property.value.trim()}]})
    setProperty({name:'',value:''})
  }
  const sort=view.sort
  return <section className="card space-y-4" aria-label={t('Filters and order')}>
    <div className="grid gap-4 grid-cols-2 lg:grid-cols-4">
      <label>{t('Status')}<select className="field" value={view.status} onChange={e=>change({status:e.target.value as RecordViewSpec['status']})}><option value="">{t('Any')}</option>{Object.entries(statuses).map(([key,text])=><option key={key} value={key}>{t(text)}</option>)}</select></label>
      <label>{t('Priority')}<select className="field" value={view.priority} onChange={e=>change({priority:e.target.value as RecordViewSpec['priority']})}><option value="">{t('Any')}</option>{Object.entries(priorities).map(([key,text])=><option key={key} value={key}>{t(text)}</option>)}</select></label>
      <label>{t('Due')}<select className="field" value={view.due} onChange={e=>change({due:e.target.value as RecordViewSpec['due']})}>{VIEW_DUE.map(key=><option key={key} value={key}>{t(dues[key])}</option>)}</select></label>
      <label>{t('Made by')}<select className="field" value={view.source} onChange={e=>change({source:e.target.value as RecordViewSpec['source']})}><option value="">{t('Any')}</option>{RECORD_SOURCES.map(key=><option key={key} value={key}>{t(sourceNames[key])}</option>)}</select></label>
      <label>{t('Tags')}<input className="field" maxLength={200} placeholder={t('Separate with commas')} value={tags} onChange={e=>{setTags(e.target.value);change({tags:[...new Set(e.target.value.split(',').map(tag=>tag.trim()).filter(Boolean))].slice(0,20)})}}/></label>
      <label>{t('Sort by')}<select className="field" value={sort?.field??''} onChange={e=>change({sort:e.target.value?{field:e.target.value as SortField,direction:sort?.direction??1}:null})}>
        <option value="">{t('Last change')}</option>{Object.entries(fields).map(([key,text])=><option key={key} value={key}>{t(text)}</option>)}
        {[...new Set([...names,...(sort&&sortName(sort.field)&&names.includes(sortName(sort.field)!)?[sortName(sort.field)!]:[])])].map(name=><option key={'property:'+name} value={'property:'+name}>{name}</option>)}
      </select></label>
      <label>{t('Board columns')}<select className="field" value={view.group} onChange={e=>change({group:e.target.value as RecordViewSpec['group']})}>{VIEW_GROUPS.map(key=><option key={key} value={key}>{t(groups[key])}</option>)}</select></label>
      {sort&&<button className="btn self-end" onClick={()=>change({sort:{...sort,direction:sort.direction===1?-1:1}})}>{sort.direction===1?<ArrowUp/>:<ArrowDown/>}{t(sort.direction===1?'Ascending':'Descending')}</button>}
    </div>
    <div className="flex flex-wrap gap-2 items-end">
      <label>{t('Property')}<input className="field" list="property-names" maxLength={200} value={property.name} onChange={e=>setProperty({...property,name:e.target.value})} onKeyDown={e=>{if(e.key==='Enter'&&!isImeEvent(e)) add()}}/></label><datalist id="property-names">{names.map(name=><option key={name} value={name}/>)}</datalist>
      <label>{t('Value')}<input className="field" list="property-values" maxLength={200} placeholder={t('Any value')} value={property.value} onChange={e=>setProperty({...property,value:e.target.value})} onKeyDown={e=>{if(e.key==='Enter'&&!isImeEvent(e)) add()}}/></label><datalist id="property-values">{values.map(value=><option key={value} value={value}/>)}</datalist>
      <button className="btn" disabled={!property.name.trim()||view.properties.length>=20} onClick={add}><Plus/>{t('Add filter')}</button>
      {view.properties.map(({name,value})=><span key={name} className="chip">{name}: {value||t('Any value')}<button aria-label={t('Remove the filter {name}',{name})} onClick={()=>change({properties:view.properties.filter(item=>item.name!==name)})}><X/></button></span>)}
    </div>
    <button className="btn" onClick={()=>{setTags('');change({...DEFAULT_VIEW,mode:view.mode})}}>{t('Clear all filters')}</button>
  </section>
}

/** The saved views, and the filters that are not always in sight. */
export function ViewBar({view,change,saved,current,open,busy,run,records}:{
  view:RecordViewSpec; change:(patch:Partial<RecordViewSpec>)=>void
  saved:SavedView[]; current?:SavedView; open:(view?:SavedView)=>void
  busy:boolean; run:ReturnType<typeof useAction>['run']; records:OneDbRecord[]
}) {
  const api=useApi()
  const {t}=useI18n()
  const [filters,setFilters]=useState(false)
  const [naming,setNaming]=useState<'new'|'rename'>()
  const [deleting,setDeleting]=useState(false)
  const [name,setName]=useState('')
  const changed=current&&JSON.stringify(current.view)!==JSON.stringify(view)
  const count=hiddenFilters(view)
  async function save() {
    if(!name.trim()) return
    let made:SavedView|undefined
    const ok=await run('view',async()=>{
      if(naming==='rename'&&current) await api.updateView(current.id,{name})
      else made=(await api.createView(name,view)).view
    })
    if(!ok) return
    setNaming(undefined)
    if(made) open(made)
  }
  return <div className="space-y-3">
    <div className="flex flex-wrap gap-2 items-stretch">
      <select className="field !w-auto max-w-60" aria-label={t('Saved view')} value={current?.id??''} disabled={busy} onChange={e=>{setNaming(undefined);setDeleting(false);open(saved.find(({id})=>id===e.target.value))}}>
        <option value="">{t('All records')}</option>{saved.map(item=><option key={item.id} value={item.id}>{item.name}</option>)}
      </select>
      {current&&<>
        {changed&&<button className="btn" disabled={busy} onClick={()=>void run('view',()=>api.updateView(current.id,{view}))}><Save/>{t('Save changes')}</button>}
        <button className="icon" disabled={busy} aria-label={t(current.pinned?'Remove from the sidebar':'Show in the sidebar')} title={t(current.pinned?'Remove from the sidebar':'Show in the sidebar')} onClick={()=>void run('view',()=>api.updateView(current.id,{pinned:!current.pinned}))}>{current.pinned?<PinOff/>:<Pin/>}</button>
        <button className="icon" disabled={busy} aria-label={t('Rename the view')} title={t('Rename the view')} onClick={()=>{setName(current.name);setNaming('rename')}}><Pencil/></button>
        <button className="icon" disabled={busy} aria-label={t('Delete the view')} title={t('Delete the view')} onClick={()=>setDeleting(true)}><Trash2/></button>
      </>}
      <button className="btn" disabled={busy} onClick={()=>{setName('');setNaming('new')}}><Plus/>{t('Save as a view')}</button>
      <button className="btn ml-auto" aria-expanded={filters} onClick={()=>setFilters(!filters)}><SlidersHorizontal/>{count?t('Filters: {count}',{count}):t('Filters')}</button>
    </div>
    {naming&&<form className="flex flex-wrap gap-2 items-stretch" onSubmit={e=>{e.preventDefault();void save()}}>
      <input autoFocus required maxLength={80} className="field !w-auto" aria-label={t('Name of the view')} placeholder={t('Name of the view')} value={name} onChange={e=>setName(e.target.value)}/>
      <button className="btn primary" disabled={busy||!name.trim()}>{t('Save')}</button><button type="button" className="btn" disabled={busy} onClick={()=>setNaming(undefined)}>{t('Cancel')}</button>
    </form>}
    {deleting&&current&&<div className="flex flex-wrap gap-2 items-center"><p>{t('Delete the view “{name}”? Its records stay.',{name:current.name})}</p>
      <button className="btn text-destructive" disabled={busy} onClick={async()=>{if(await run('view',()=>api.deleteView(current.id))) {setDeleting(false);open()}}}>{t('Delete')}</button>
      <button className="btn" disabled={busy} onClick={()=>setDeleting(false)}>{t('Cancel')}</button></div>}
    {filters&&<Filters key={current?.id} view={view} change={change} records={records}/>}
  </div>
}
