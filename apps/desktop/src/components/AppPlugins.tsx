import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Puzzle, Undo2 } from 'lucide-react'
import type { AppPluginInfo, AppPluginOffer, AppPluginPreview, OneDbRecord, PluginBlock, PluginField, PluginGap, PluginPermission, PluginView } from '../api'
import { useApi } from '../workspace'
import { formatNumber, useI18n, type MessageKey } from '../i18n'
import { errorText } from '../i18n/said'
import { jobSchedule } from '../../../../packages/core/src/appPlugins/jobs'
import { describeSchedule } from '../schedule'
import { HomeLookSwitch } from './HomeLook'
import { dialogPart } from './Part'
import { lastFailure } from '../runText'
import { PluginExport, PluginImport, PluginSearch, type PluginPoint } from './PluginPoints'
import { Disclosure, GuideLink, Modal, StatusPill, Toggle, errorMessage, stamp, useAction, type ViewProps } from './ui'

const permissions:Record<PluginPermission,{title:MessageKey;text:MessageKey}> = {
  'records.search':{title:'Find records',text:'It gets the title, the date and a part of the text of tasks, notes, events with their meetings, projects and artifacts that fit its search. It never gets captures of the screen.'},
  'records.create':{title:'Make records',text:'It can make tasks and notes, at most 20 at a time. Each one says which plugin has made it.'},
  'jobs.run':{title:'Run by itself',text:'Solum starts its jobs at their times, also when you do nothing. You can change the time of each one in the Scheduler, or switch it off there.'},
  'files.import':{title:'Read a file that you pick',text:'It gets the name and the content of a file each time that you pick one, and not where it is. Solum shows you what would be added, and adds it only after your yes.'},
  'records.export':{title:'Make a file from records',text:'It gets the whole text of the records that you choose each time, without captures of the screen and what you exclude. You save the file yourself.'},
  'connectors.search':{title:'Look things up',text:'It gets what you search for on its card, and in Home once you let Home look there. Solum fetches for it only from the addresses that are named here, and keeps no text of what it finds.'},
}
const titles = (list:{title:string}[]) => list.map(({title})=>title).join(', ')

function Adds({contributes:{commands,panels,importers,exporters,connectors}}:Pick<AppPluginInfo,'contributes'>) {
  const {t} = useI18n()
  return <>
    {!!commands.length && <p className="break-words">{t('In the command palette: {names}',{names:titles(commands)})}</p>}
    {!!panels.length && <p className="break-words">{t('Panels: {names}',{names:titles(panels)})}</p>}
    {!!importers.length && <p className="break-words">{t('Brings in files: {names}',{names:importers.map(({title,files})=>`${title} (${files.join(', ')})`).join(', ')})}</p>}
    {!!exporters.length && <p className="break-words">{t('Makes files: {names}',{names:exporters.map(({title,file})=>`${title} (${file})`).join(', ')})}</p>}
    {!!connectors.length && <p className="break-words">{t('Looks things up: {names}',{names:connectors.map(({title,hosts})=>`${title} (${hosts.join(', ')})`).join(', ')})}</p>}
  </>
}

/** Those that come with Solum, in the language of the app. Another one says itself what it is. */
const INCLUDED:Record<string,{name:MessageKey;text:MessageKey}> = {
  wikipedia:{name:'Wikipedia',text:'Looks for an article in the English Wikipedia and shows its beginning. Needs the internet.'},
  'csv-tasks':{name:'Tasks from a table',text:'Makes tasks from a CSV file with the columns title, notes, due, done, tags and id. Only title has to be there.'},
  'csv-table':{name:'Records as a table',text:'Makes a CSV file for a spreadsheet, with one row for each record that you choose.'},
}
function Included({offers,busy,look}:{offers:AppPluginOffer[];busy:boolean;look:(dir:string)=>void}) {
  const {t} = useI18n()
  if (!offers.length) return null
  return <section className="card space-y-3" aria-label={t('Comes with Solum')}>
    <h3>{t('Comes with Solum')}</h3>
    <p className="muted">{t('These are here already and off. Each shows you what it is and may do before you switch it on, and is updated with Solum.')}</p>
    <ul className="divide-y">{offers.map(({id,name,description,dir})=>{ const own = INCLUDED[id], title = own?t(own.name):name; return <li key={id} className="flex items-start gap-3 py-2">
      <div className="min-w-0 flex-1 break-words"><strong>{title}</strong><p className="muted">{own?t(own.text):description}</p></div>
      <button type="button" className="btn" disabled={busy} aria-label={t('Look at {name}',{name:title})} onClick={()=>look(dir)}>{t('Look at it')}</button></li> })}</ul>
  </section>
}

/** Each with when it runs, how the last run went, and why it failed. */
function Jobs({plugin:{jobs,note}}:{plugin:AppPluginInfo}) {
  const {t,locale} = useI18n()
  if (!jobs.length) return null
  return <ul className="space-y-1" aria-label={t('Run by itself')}>{jobs.map(({id,title,schedule,on,lastRunAt,lastStatus,lastSummary,lastProblems})=><li key={id} className="break-words">
    {title}<span className="muted">{[describeSchedule(schedule,locale,t),...(on?[]:[t('Off')]),lastRunAt?t('Last run: {date}',{date:stamp(lastRunAt,locale)}):t('No runs yet')].map(part=>' · '+part)}</span>
    {/* The note above says why in the language of the app, until the plugin has worked again. */}
    {lastStatus==='error' && <p role="alert" className="whitespace-pre-wrap">{t('Last run failed.')} {lastSummary!==note?.error && lastFailure({lastSummary,lastProblems},locale)}</p>}</li>)}</ul>
}

/** What the Node.js of this computer does not keep a plugin from. solumd has tried that out, and does not go by the version. */
function Gaps({gaps}:{gaps:PluginGap[]}) {
  const {t} = useI18n()
  return <p>{t(gaps.includes('network')
    ? 'Nothing keeps it from the network. So it can send away what it gets, and through the local address of Solum it could read and change everything here, whatever you allow. Add only a plugin that you trust.'
    : 'The Node.js of this computer also keeps it from the network. Add only a plugin that you trust all the same.')}</p>
}

/** What a yes would be for. The plugin has not run yet. */
function Consent({preview,cancel,added}:{preview:AppPluginPreview;cancel:()=>void;added:(plugin:AppPluginInfo)=>void}) {
  const api = useApi(), {t,locale} = useI18n(), {busy,error,run} = useAction(), heading = useRef<HTMLHeadingElement>(null), {jobs} = preview.contributes
  useEffect(()=>heading.current?.focus(),[])
  return <article className="card space-y-3" aria-label={t('Add {name}?',{name:preview.name})}>
    <h3 ref={heading} tabIndex={-1} className="outline-none break-words">{t('Add {name}?',{name:preview.name})}</h3>
    {preview.description && <p className="break-words">{preview.description}</p>}
    <p className="muted break-all">{preview.id} · {preview.version} · <code>{preview.dir}</code></p>
    <Adds {...preview}/>
    {!!jobs.length && <p className="break-words">{t('By itself: {names}',{names:jobs.map(job=>`${job.title} (${describeSchedule(jobSchedule(job),locale,t)})`).join(', ')})}</p>}
    <h4>{t('What it may do in Solum')}</h4>
    {preview.permissions.length ? <ul className="space-y-2">{preview.permissions.map(name=><li key={name}><strong>{t(permissions[name].title)}</strong><p className="muted">{t(permissions[name].text)}</p></li>)}</ul>
      : <p className="muted">{t('It asks for no permission. Every plugin can keep a little of its own in Solum.')}</p>}
    <div className="warning rounded-lg p-3 space-y-2">
      <p>{t('A plugin is a program. Solum runs it apart from itself, with a Node.js that keeps it from your files and from starting or ending other programs. That does not hold a program that is made to get out.')}</p>
      <Gaps gaps={preview.gaps}/>
    </div>
    <Disclosure title={t('Files: {count}',{count:preview.files.length})}>
      <ul className="space-y-1">{preview.files.map(({path,size})=><li key={path} className="flex gap-2 justify-between"><code className="break-all">{path}</code><span className="muted tabular-nums whitespace-nowrap">{(size/1024).toFixed(1)} KB</span></li>)}</ul>
      <p className="muted break-all mt-2">SHA-256: <code>{preview.digest}</code></p>
    </Disclosure>
    <p className="muted">{t('Your yes is for exactly these files. When one of them changes, the plugin is off until you have looked at it again.')}</p>
    <div className="actions"><button type="button" className="btn" disabled={!!busy} onClick={cancel}>{t('Cancel')}</button>
      <button type="button" className="btn primary" disabled={!!busy} onClick={()=>void run('add',async()=>added((await api.addAppPlugin(preview)).plugin))}>{t('Add and switch on')}</button></div>
    {error && <p role="alert">{error}</p>}
  </article>
}

function AddPlugin({look,busy,error}:{look:(dir:string)=>Promise<boolean>;busy:boolean;error:string}) {
  const {t} = useI18n(), [dir,setDir] = useState('')
  return <form className="card space-y-3" aria-label={t('Add a plugin')} onSubmit={event=>{ event.preventDefault();void look(dir.trim()).then(found=>{ if (found) setDir('') }) }}>
    <h3>{t('Add a plugin')}</h3>
    <div className="flex gap-2 flex-wrap">
      <input className="field flex-1 !min-w-40" aria-label={t('Plugin folder')} placeholder={t('Absolute folder path')} spellCheck={false} value={dir} disabled={busy} onChange={event=>setDir(event.target.value)}/>
      <button className="btn" disabled={busy||!dir.trim()}>{t(busy?'Looking…':'Look at it')}</button>
    </div>
    <p className="muted">{t('Solum only reads the folder first, and shows you what it is. Nothing runs before your yes.')} <GuideLink file="plugins.md"/></p>
    {error && <p role="alert">{error}</p>}
  </form>
}

function PluginCard({plugin,safeMode,look,changed,removed,open,use}:{plugin:AppPluginInfo;safeMode:boolean;look:()=>void;changed:(plugin:AppPluginInfo)=>void;removed:()=>void;open:(panel:string)=>void;use:(point:PluginPoint)=>void}) {
  const api = useApi(), {t,locale} = useI18n(), {busy,error,run} = useAction()
  const [leaving,setLeaving] = useState(false)
  const {id,name,enabled,unread,note,imported,contributes} = plugin, [back,setBack] = useState<{undone:number;kept:number}>()
  const may = (permission:PluginPermission) => enabled && !safeMode && plugin.permissions.some(one=>one.name===permission&&one.allowed)
  return <article className="card space-y-3" aria-label={name}>
    <div className="flex items-center gap-2 flex-wrap"><Puzzle className="text-accent"/><h3 className="break-words min-w-0">{name}</h3>
      <StatusPill tone={unread?'warning':enabled&&!safeMode?'success':'neutral'}>{t(unread?'Needs another look':enabled?'On':'Off')}</StatusPill>
      {!unread && <span className="ml-auto"><Toggle label={t('Use the plugin {name}',{name})} checked={enabled} disabled={!!busy} onChange={on=>void run('switch',async()=>changed((await api.switchAppPlugin(id,on)).plugin))}/></span>}</div>
    {plugin.description && <p className="break-words">{plugin.description}</p>}
    <p className="muted break-all">{id} · {plugin.version} · {plugin.included ? t('Comes with Solum') : <code>{plugin.dir}</code>}</p>
    {note && <div className="warning rounded-lg p-3"><p className="break-words whitespace-pre-wrap">{errorText(note.error,note.text,locale)}</p><p className="muted">{stamp(note.at,locale)}</p></div>}
    {/* Also before it is switched on again, which asks nothing more. */}
    {!enabled && !unread && <div className="warning rounded-lg p-3"><Gaps gaps={plugin.gaps}/></div>}
    <Adds {...plugin}/><Jobs plugin={plugin}/>
    {imported ? <div className="flex flex-wrap items-center gap-2" role="status"><p className="min-w-0 flex-1 break-words">{t('Last import: {count} from {file}, {date}',{count:formatNumber(locale,imported.count),file:imported.file,date:stamp(imported.at,locale)})}</p>
        <button className="btn" disabled={!!busy} aria-label={t('Undo: {what}',{what:imported.file})} onClick={()=>void run('undo',async()=>{ const {plugin:now,...took} = await api.undoPluginImport(id);setBack(took);changed(now) })}><Undo2/>{t('Undo')}</button></div>
      : back && <p role="status">{t('In the trash now: {count}.',{count:formatNumber(locale,back.undone)})}{!!back.kept && ' '+t('Changed or used since, so they stay: {count}.',{count:formatNumber(locale,back.kept)})}</p>}
    {!!plugin.permissions.length && <ul className="space-y-2">{plugin.permissions.map(({name:permission,allowed})=><li key={permission} className="flex items-start gap-3">
      <div className="min-w-0 flex-1"><strong>{t(permissions[permission].title)}</strong><p className="muted">{t(permissions[permission].text)}</p></div>
      <Toggle label={t('{name}: {permission}',{name,permission:t(permissions[permission].title)})} checked={allowed} disabled={!!busy||unread} onChange={on=>void run('permission',async()=>changed((await api.allowAppPlugin(id,permission,on)).plugin))}/></li>)}</ul>}
    {contributes.connectors.map(one=>{ const on = plugin.home.includes(one.id); return (may('connectors.search')||on) && <HomeLookSwitch key={one.id} source={one} on={on} disabled={!!busy||!on&&!may('connectors.search')} change={next=>void run('home',async()=>changed((await api.letHomeLookInPlugin(id,one.id,next)).plugin))}/> })}
    {leaving ? <div role="group" aria-label={t('Remove {item}',{item:name})} className="space-y-2"><p>{t('Solum forgets this plugin and what it has kept in Solum. Its folder and the records that it has made stay.')}</p>
      <div className="actions"><button className="btn" disabled={!!busy} onClick={()=>setLeaving(false)}>{t('Cancel')}</button>
        <button className="btn danger" disabled={!!busy} onClick={()=>void run('remove',async()=>{ await api.removeAppPlugin(id);removed() })}>{t('Remove')}</button></div></div>
      : <div className="actions">{unread && <button className="btn primary" onClick={look}>{t('Look at it again')}</button>}
        {enabled && !safeMode && plugin.contributes.panels.map(panel=><button key={panel.id} className="btn" onClick={()=>open(panel.id)}>{t('Open {panel}',{panel:panel.title})}</button>)}
        {may('files.import') && contributes.importers.map(one=><button key={'i'+one.id} className="btn" onClick={()=>use({kind:'importers',id:one.id})}>{t('Import: {name}',{name:one.title})}</button>)}
        {may('records.export') && contributes.exporters.map(one=><button key={'e'+one.id} className="btn" onClick={()=>use({kind:'exporters',id:one.id})}>{t('Export: {name}',{name:one.title})}</button>)}
        {may('connectors.search') && contributes.connectors.map(one=><button key={'c'+one.id} className="btn" onClick={()=>use({kind:'connectors',id:one.id})}>{t('Search: {name}',{name:one.title})}</button>)}
        <button className="btn" disabled={!!busy} aria-label={t('Remove {item}',{item:name})} onClick={()=>setLeaving(true)}>{t('Remove')}</button></div>}
    {error && <p role="alert">{error}</p>}
  </article>
}

/** Programs that add something to the app. Tools for the models are in the section of the MCP servers. */
export function AppPluginsSection({refresh,records=[],flag=true}:Pick<ViewProps,'refresh'>&{records?:readonly OneDbRecord[];flag?:boolean}) {
  const api = useApi(), {t} = useI18n()
  const [state,setState] = useState<{plugins:AppPluginInfo[];included?:AppPluginOffer[];safeMode:boolean}>(), [failed,setFailed] = useState('')
  const [preview,setPreview] = useState<AppPluginPreview>(), [panel,setPanel] = useState<{plugin:string;panel:string}>(), [point,setPoint] = useState<PluginPoint&{plugin:string}>()
  const {busy,error,run,clear} = useAction()
  const load = ()=>api.appPlugins().then(now=>{ setState(now);setFailed('') },failure=>setFailed(errorMessage(failure)))
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(()=>{ void load() },[api])
  const look = (dir:string) => run('look',async()=>{ setPreview(undefined);setPreview((await api.previewAppPlugin(dir)).preview) })
  // The palette has them from the state of the app.
  const change = (next:(plugins:AppPluginInfo[])=>AppPluginInfo[]) => { setState(now=>now&&{...now,plugins:next(now.plugins)});void refresh() }
  const put = (plugin:AppPluginInfo) => change(plugins=>plugins.some(({id})=>id===plugin.id)?plugins.map(item=>item.id===plugin.id?plugin:item):[...plugins,plugin])
  const shown = state?.plugins.find(({id})=>id===panel?.plugin), used = state?.plugins.find(({id})=>id===point?.plugin), leave = () => { setPoint(undefined);void load() }
  return <section className="space-y-3">
    <h2>{t('App plugins')}</h2>
    <p className="muted">{t('A plugin can add commands to the command palette, panels that Solum draws, imports, exports and places to look things up. It is a folder with a program on this computer. A plugin that keeps your memory is something else, and is added in Memory.')}</p>
    {state?.safeMode && <p className="warning rounded-lg p-3">{t('Solum is in safe mode, so no plugin runs.')}</p>}
    {failed && <p role="alert">{failed}</p>}
    <div className="grid md:grid-cols-2 gap-4 items-start">
      {state?.plugins.map(plugin=><PluginCard key={plugin.id} plugin={plugin} safeMode={state.safeMode} look={()=>void look(plugin.dir)} changed={put} open={id=>setPanel({plugin:plugin.id,panel:id})} use={one=>setPoint({...one,plugin:plugin.id})}
        removed={()=>{ change(plugins=>plugins.filter(({id})=>id!==plugin.id))
          // One that comes with Solum can be added again.
          void api.appPlugins().then(({included})=>setState(now=>now&&{...now,included}),()=>{}) }}/>)}
      {!preview && <Included offers={(state?.included??[]).filter(({id})=>!state!.plugins.some(plugin=>plugin.id===id))} busy={!!busy} look={dir=>void look(dir)}/>}
      {preview ? <Consent key={preview.digest} preview={preview} cancel={()=>setPreview(undefined)} added={plugin=>{ setPreview(undefined);clear();put(plugin) }}/> : <AddPlugin look={look} busy={!!busy} error={error}/>}
    </div>
    {panel && shown && <PluginWindow plugin={shown} show={{panel:panel.panel}} refresh={refresh} close={()=>{ setPanel(undefined);void load() }}/>}
    {point?.kind==='importers' && used && <PluginImport plugin={used} id={point.id} close={leave} done={put}/>}
    {point?.kind==='exporters' && used && <PluginExport plugin={used} id={point.id} close={leave} records={records}/>}
    {point?.kind==='connectors' && used && <PluginSearch plugin={used} id={point.id} close={leave} flag={flag}/>}
  </section>
}

function Field({field,value,change,disabled}:{field:PluginField;value:string|boolean;change:(value:string|boolean)=>void;disabled:boolean}) {
  const {t} = useI18n()
  if (field.type==='checkbox') return <label className="flex items-center gap-2"><input type="checkbox" checked={value===true} disabled={disabled} onChange={event=>change(event.target.checked)}/><span className="break-words min-w-0">{field.label}</span></label>
  const common = {className:'field',required:field.required,disabled,value:String(value)}
  return <label className="block space-y-1"><span className="break-words">{field.label}</span>
    {field.type==='choice' ? <select {...common} onChange={event=>change(event.target.value)}>
        {!field.options?.some(option=>option.value===value) && <option value="">{t('Choose…')}</option>}
        {field.options?.map(option=><option key={option.value} value={option.value}>{option.label}</option>)}</select>
      : field.type==='multiline' ? <textarea {...common} rows={4} maxLength={10000} onChange={event=>change(event.target.value)}/>
      : <input {...common} type={field.type} step={field.type==='number'?'any':undefined} maxLength={field.type==='text'?10000:undefined} autoComplete="off" onChange={event=>change(event.target.value)}/>}
  </label>
}

function PluginForm({form,busy,send}:{form:Extract<PluginBlock,{type:'form'}>;busy:boolean;send:(values:Record<string,string|number|boolean>)=>void}) {
  const [values,setValues] = useState<Record<string,string|boolean>>(()=>Object.fromEntries(form.fields.map(({name,type,value})=>[name,type==='checkbox'?value===true:String(value??'')])))
  const submit = (event:FormEvent) => {
    event.preventDefault()
    // An empty number is none, and not 0.
    send(Object.fromEntries(form.fields.flatMap(({name,type}):[string,string|number|boolean][]=>type!=='number'?[[name,values[name]]]:values[name]===''?[]:[[name,Number(values[name])]])))
  }
  return <form className="space-y-3" onSubmit={submit}>
    {form.fields.map(field=><Field key={field.name} field={field} value={values[field.name]} disabled={busy} change={value=>setValues(now=>({...now,[field.name]:value}))}/>)}
    <button className="btn" data-block={form.id} disabled={busy}>{form.submit}</button>
  </form>
}

function Block({block,busy,act}:{block:PluginBlock;busy:boolean;act:(id:string,values:Record<string,string|number|boolean>)=>void}) {
  switch (block.type) {
    case 'text': return block.style==='heading' ? <h3 className="break-words">{block.text}</h3> : <p className={'whitespace-pre-wrap break-words'+(block.style==='muted'?' muted':'')}>{block.text}</p>
    case 'list': return <ul className="divide-y">{block.items.map((item,index)=><li key={index} className="py-2"><strong className="break-words">{item.title}</strong>{item.detail && <p className="muted whitespace-pre-wrap break-words">{item.detail}</p>}</li>)}</ul>
    case 'table': return <div className="table-wrap" tabIndex={0} role="region" aria-label={block.columns.join(', ')}><table><thead><tr>{block.columns.map((column,index)=><th key={index} scope="col" className="!text-start">{column}</th>)}</tr></thead>
      <tbody>{block.rows.map((row,index)=><tr key={index}>{row.map((cell,at)=><td key={at} className={typeof cell==='number'?'tabular-nums':undefined}>{cell}</td>)}</tr>)}</tbody></table></div>
    case 'form': return <PluginForm form={block} busy={busy} send={values=>act(block.id,values)}/>
    case 'button': return <button type="button" className="btn" data-block={block.id} disabled={busy} onClick={()=>act(block.id,{})}>{block.label}</button>
  }
}

/** What a plugin shows, drawn by Solum. It always says whose it is, because a plugin could write anything into it. */
export const PluginWindow = dialogPart(function PluginWindow({plugin,show,refresh,close}:{plugin:Pick<AppPluginInfo,'id'|'name'|'contributes'>;show:{panel:string}|{command:string;message?:string};refresh:()=>Promise<void>;close:()=>void}) {
  const api = useApi(), {t} = useI18n(), {busy,error,run} = useAction()
  const [view,setView] = useState<{shown:PluginView;count:number}>(), body = useRef<HTMLDivElement>(null), here = useRef(true), pressed = useRef<string>(undefined)
  const panel = 'panel' in show ? show.panel : undefined
  const ask = (action?:{id:string;values:Record<string,string|number|boolean>}) => run('ask',async()=>{
    const {view:shown} = await api.openPluginPanel(plugin.id,panel!,action)
    if (!here.current) return
    setView(now=>({shown,count:(now?.count??0)+1}))
    if (action) { pressed.current = action.id;void refresh() }
  })
  // The button that was pressed is a new one now, or it was off while the plugin was at work.
  useEffect(()=>{
    if (busy || pressed.current===undefined) return
    const button = [...body.current!.querySelectorAll<HTMLElement>('[data-block]')].find(item=>item.dataset.block===pressed.current)
    pressed.current = undefined
    ;(button ?? body.current!).focus()
  },[busy,view])
  useEffect(()=>{
    here.current = true
    if (panel!==undefined) void ask()
    return ()=>{ here.current = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[api,plugin.id,panel])
  const title = 'panel' in show ? plugin.contributes.panels.find(({id})=>id===show.panel)?.title : plugin.contributes.commands.find(({id})=>id===show.command)?.title
  return <Modal title={title??plugin.name} close={close}>
    <div ref={body} tabIndex={-1} className="space-y-4 outline-none" aria-busy={!!busy}>
      <p className="muted flex items-center gap-2"><Puzzle className="shrink-0"/><span className="break-words min-w-0">{t('From the plugin {name}. Write no passwords here.',{name:plugin.name})}</span></p>
      {error && <p role="alert" className="whitespace-pre-wrap break-words">{error}</p>}
      {'command' in show && <p role="status" className="whitespace-pre-wrap break-words">{show.message || t('Done')}</p>}
      {!view && busy && <p role="status">{t('Running…')}</p>}
      {view && !view.shown.blocks.length && <p className="muted">{t('Nothing to show yet.')}</p>}
      {view?.shown.blocks.map((block,index)=><Block key={view.count+' '+index} block={block} busy={!!busy} act={(id,values)=>void ask({id,values})}/>)}
    </div>
  </Modal>
})
