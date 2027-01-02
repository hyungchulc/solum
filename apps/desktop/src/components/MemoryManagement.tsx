import {useEffect,useRef,useState} from 'react'
import {ArrowRightLeft,BookOpen,FolderOpen,Plug,RefreshCw,Trash2,Trees} from 'lucide-react'
import type {MemoryCopyPreview,MemoryPluginLook,MemorySystemKind} from '../api'
import {includedIn,MARKDOWN_PLUGIN,placeOfSource} from '../../../../packages/core/src/pluginSource'
import {memoryLocation,useMemoryReview} from './MemoryChoice'
import {MemoryServices} from './MemoryServices'
import {useApi} from '../workspace'
import {useI18n,type MessageKey} from '../i18n'
import {ForestPanel} from './ForestPanel'
import {MemoryAbout} from './MemoryAbout'
import {Disclosure,GuideLink,StatusPill,memoryNames,useAction,type ViewProps} from './ui'

type Notice = {key: MessageKey; params: Record<string,string|number>}

const isPlugin = (kind:MemorySystemKind) => kind.startsWith('custom:')
/** Adding a plugin runs its code, so that takes a second step which says so. Before it, Solum only reads what the plugin says of itself. */
export function AddPlugin({busy,add,mode}:{busy:boolean; add:(dirPath:string,digest:string,name:string)=>Promise<boolean>;mode?:'markdown'|'custom'}) {
  const api=useApi(),{t} = useI18n()
  const [path,setPath] = useState('')
  const [asked,setAsked] = useState<{path:string;plugin:MemoryPluginLook}>()
  const {busy:looking,error,run,clear} = useAction(), latest=useRef('')
  const change=(next:string)=>{latest.current=next.trim();setPath(next);setAsked(undefined);clear()}
  // The one that comes with Solum needs only the folder of the user, so it is asked for that and not for its own.
  const [included,setIncluded] = useState<{source:string;id:string;name:string}[]>(mode==='markdown'?[{source:MARKDOWN_PLUGIN,id:'markdown-folder',name:'Markdown'}]:[]), [notes,setNotes] = useState('')
  useEffect(()=>{if(mode)return;let here=true;void api.includedMemoryPlugins().then(all=>{if(here)setIncluded(all)},()=>{/* The rest works without them. */});return()=>{here=false}},[api,mode])
  const look=(source:string)=>{latest.current=source;setAsked(undefined);void run('look',async()=>{const plugin=await api.lookAtMemoryPlugin(source);if(latest.current===source)setAsked({path:source,plugin})})}
  const question = asked && <div role="group" aria-label={t('Run this plugin?')} className="warning rounded-lg p-3 space-y-2">
      <p>{t(includedIn(asked.path)?'This plugin comes with Solum. It runs with all the rights you have on this computer, and reads and changes the notes in this folder where they are.':'A plugin is a program. Solum runs it with all the rights you have on this computer, so add only one that you trust.')}</p>
      <h4>{asked.plugin.name} <span className="muted">{asked.plugin.id}</span></h4>
      <p className="font-mono break-all">{placeOfSource(asked.path)}</p>
      {asked.plugin.replaces!==undefined&&<p>{t('It takes the place of the plugin with the same name in {folder}.',{folder:placeOfSource(asked.plugin.replaces)})}</p>}
      <MemoryAbout about={asked.plugin.about} label={t('What {name} can do',{name:asked.plugin.name})}/>
      <div className="actions"><button type="button" className="btn" disabled={busy} onClick={()=>setAsked(undefined)}>{t('Cancel')}</button>
        <button type="button" className="btn primary" disabled={busy} onClick={async()=>{if (await add(asked.path,asked.plugin.digest,asked.plugin.name)) {setPath('');setNotes('')} setAsked(undefined)}}>{t('Run and add')}</button></div>
    </div>
  return <>
  {included.map(({source,id,name})=>{const mine=!!asked&&includedIn(asked.path)?.name===includedIn(source)?.name;return <form key={id} className="card space-y-3" aria-label={name} onSubmit={e=>{e.preventDefault();look(`${source}#${notes.trim()}`)}}>
    {!mode&&<><h3 className="flex items-center gap-2"><FolderOpen className="text-accent"/>{id==='markdown-folder'?t('A folder of Markdown notes'):name}</h3>
    <p className="muted">{t('Comes with Solum. It uses the notes that you have, such as those of Obsidian or Logseq, where they are. Nothing is moved or copied.')}</p></>}
    <div className="flex gap-2">
      <input className="field" aria-label={t('Folder with your notes')} placeholder={t('Absolute folder path')} spellCheck={false} value={notes} disabled={busy} onChange={e=>{latest.current='';setNotes(e.target.value);setAsked(undefined);clear()}}/>
      <button className="btn" disabled={busy||!!looking||!notes.trim()||mine}>{t(looking?'Looking…':'Add')}</button>
    </div>
    {mine&&question}
    {error&&includedIn(latest.current)&&<p role="alert">{error}</p>}
  </form>})}
  {mode!=='markdown'&&<form className="card space-y-3" onSubmit={e=>{e.preventDefault();look(path.trim())}}>
    {!mode&&<h3 className="flex items-center gap-2"><Plug className="text-accent"/>{t('Add another memory')}</h3>}
    <p className="muted">{t('A memory plugin is a folder with a solum-memory.json file.')} <GuideLink file="memory-plugins.md"/></p>
    <div className="flex gap-2">
      <input className="field" aria-label={t('Plugin folder')} placeholder={t('Absolute folder path')} value={path} disabled={busy} onChange={e=>change(e.target.value)}/>
      <button className="btn" disabled={busy||!!looking||!path.trim()||!!asked&&!includedIn(asked.path)}>{t(looking?'Looking…':'Add')}</button>
    </div>
    {asked&&!includedIn(asked.path)&&question}
    {error&&!includedIn(latest.current)&&<p role="alert">{error}</p>}
  </form>}</>
}

/** Settings also offers migration and external Forest management. */
export function MemoryManagement({data,refresh}:ViewProps) {
  const api=useApi(),{t}=useI18n()
  const {activeMemorySystem:active,memoryStatuses} = data
  const current = memoryStatuses.find(s=>s.kind===active&&s.connected!==false)
  const names = Object.fromEntries(memoryStatuses.map(({kind,name})=>[kind,name??memoryNames[kind]])) as Record<MemorySystemKind,string>
  const nameOf = (kind:MemorySystemKind) => names[kind]??memoryNames[kind]
  // solumd copies neither from nor to a memory that is out of reach.
  const targets = !current||current.unavailableDir||current.problem ? [] :
    memoryStatuses.filter(({kind,readOnly,problem,unavailableDir})=>kind!==active&&!readOnly&&!problem&&!unavailableDir).map(({kind})=>kind)
  const [picked,setPicked] = useState<MemorySystemKind>()
  // Once the picked one is gone, the user picks again. Another one never takes its place.
  const destination = picked ? targets.find(kind=>kind===picked) : targets.length===1 ? targets[0] : undefined
  /** What copying would do, and between which connections. Another one is another copy. */
  const [copy,setCopy] = useState<{key:string;to:MemorySystemKind;preview:MemoryCopyPreview}>()
  const copyKey = JSON.stringify([active,current?.instance,current?.rootDir,destination,memoryStatuses.find(({kind})=>kind===destination)?.instance])
  const asked = copy?.key===copyKey ? copy : undefined
  const [message,setMessage] = useState<Notice>()
  const [removing,setRemoving] = useState<MemorySystemKind>()
  const {busy,error,run} = useAction(refresh)
  const act = (key:string,action:()=>Promise<Notice|void>) => run(key,async()=>{setMessage(undefined);setMessage(await action()??undefined)})
  const {request,review}=useMemoryReview(current,memoryStatuses,!!busy)
  const addPlugin = (dirPath:string,reload?:MemorySystemKind,digest?:string,name?:string) => request(name??(reload?nameOf(reload):t('Memory')),placeOfSource(dirPath),replace=>act('plugin',async()=>{
    const {kind,status} = await api.addMemoryPlugin(dirPath,reload,digest,replace).catch(async e=>{
      // The folder may have changed in another window, so show where it is now.
      if (reload) await refresh()
      throw e
    })
    return {key:'Connected {name}.',params:{name:status.name??memoryNames[kind]}}
  }))

  return <div className="settings-disclosures">
      <Disclosure title={t('Memory folders, plugins and migration')}>
        <p className="muted mb-3">{t('Only the connected memory receives new notes and searches.')}</p>
        {review}
        <fieldset disabled={!!review} className="space-y-3">
        <MemoryServices memoryStatuses={memoryStatuses} busy={!!busy} register={(job,name,place)=>request(name,place,replace=>act('plugin',async()=>{await job(replace)}))}/>
        <div className="memory-management-grid">
          {memoryStatuses.map(({kind,instance,rootDir,fileCount,pendingProposals,readOnly,unavailableDir,problem,pluginDir,about})=>{
            const selected = kind===current?.kind, name = nameOf(kind)
            const Icon = kind==='memory-forest' ? Trees : isPlugin(kind) ? Plug : BookOpen
            return <article key={kind} className="card space-y-4 memory-system-card" data-active-memory={selected||undefined}>
              <div className="flex items-center gap-2 flex-wrap">
                <Icon className="text-accent"/><h2>{name}</h2>{readOnly && <span className="chip">{t('Read only')}</span>}
                {selected ? <span className="ml-auto"><StatusPill tone="success">{t('Active')}</StatusPill></span> :
                  <button className="btn ml-auto py-1" aria-label={t('Connect {name}',{name})} disabled={!!busy||!!problem||!!unavailableDir} onClick={()=>void request(name,memoryLocation(memoryStatuses.find(s=>s.kind===kind)!),replace=>act(kind,async()=>{await api.switchMemory(kind,instance,replace)}))}>{t('Connect')}</button>}
              </div>
              {selected&&!unavailableDir&&!problem && <p>{t('Pages: {pages} · Pending: {pending}',{pages:fileCount,pending:pendingProposals})}</p>}
              {(problem||unavailableDir)&&<p role="alert">{t('{name} is out of reach.',{name})} {problem??t('Its folder {folder} cannot be opened.',{folder:placeOfSource(unavailableDir!)})}</p>}
              <Disclosure title={t('What {name} can do',{name})}><MemoryAbout about={about} label={t('What {name} can do',{name})}/></Disclosure>
              <p className="muted font-mono break-all">{isPlugin(kind) ? pluginDir&&placeOfSource(pluginDir) : unavailableDir??rootDir}</p>
              {isPlugin(kind) ? removing===kind ? <div role="group" aria-label={t('Remove {item}',{item:name})} className="space-y-2">
                <p>{t('Solum forgets this plugin. Its pages stay where they are, and you can add it again.')}</p>
                <div className="actions"><button className="btn" disabled={!!busy} onClick={()=>setRemoving(undefined)}>{t('Cancel')}</button>
                  <button className="btn danger" disabled={!!busy} onClick={()=>void act('remove',async()=>{
                    await api.removeMemoryPlugin(kind); setRemoving(undefined)
                    return {key:'Removed {name}.',params:{name}}
                  })}>{t('Remove')}</button></div>
              </div> : <div className="flex flex-wrap gap-2">
                <button className="btn" disabled={!!busy||!pluginDir} title={pluginDir&&includedIn(pluginDir)?undefined:t('After you changed its files')} onClick={()=>void addPlugin(pluginDir!,kind)}><RefreshCw/>{t('Load again')}</button>
                <button className="btn" disabled={!!busy||selected} title={selected?t('Switch to another memory first'):undefined} aria-label={t('Remove {item}',{item:name})} onClick={()=>setRemoving(kind)}><Trash2/>{t('Remove')}</button>
              </div> : <form className="flex gap-2" onSubmit={e=>{
                e.preventDefault()
                const form = e.currentTarget
                const path = String(new FormData(form).get('path')).trim()
                if (path) void request(name,path,replace=>act('connect',async()=>{
                  await api.connect(kind,path,replace)
                  form.reset()
                  return {key:'Connected {name}.',params:{name}}
                }))
              }}>
                <input className="field" name="path" aria-label={t('Existing folder of {name}',{name})} required placeholder={t('Absolute folder path')}/>
                <button className="btn" disabled={!!busy} title={t('Connect and activate this folder')}><FolderOpen/>{t('Connect')}</button>
              </form>}
            </article>
          })}
          <AddPlugin busy={!!busy} add={(dirPath,digest,name)=>addPlugin(dirPath,undefined,digest,name)}/>
        </div>
        </fieldset>
        {!!targets.length && <div className="flex flex-wrap gap-3 items-center mt-4">
          <p className="muted flex-1 min-w-52">{t('Migration copies the pages of {name} and leaves it active.',{name:nameOf(active)})}</p>
          <label className="flex items-center gap-2">{t('Copy to')}<select className="field w-auto!" value={destination??''} disabled={!!busy} onChange={e=>setPicked(e.target.value as MemorySystemKind)}>
            {!destination && <option value="" disabled>{t('Choose a memory')}</option>}
            {targets.map(kind=><option key={kind} value={kind}>{nameOf(kind)}</option>)}</select></label>
          <button className="btn" disabled={!!busy||!destination||!!asked} onClick={()=>void act('look',async()=>{
            const to=destination!
            setCopy({key:copyKey,to,preview:await api.previewMigration(active,to)})
          })}><ArrowRightLeft/>{t(busy==='look'?'Looking…':'Copy pages')}</button>
        </div>}
        {asked&&<div role="group" aria-label={t('What copying would do')} className="card space-y-2 mt-4">
          <p>{t('From {from} to {to}. New pages: {added}. There already with the same text: {same}.',{from:nameOf(active),to:nameOf(asked.to),added:asked.preview.pages-asked.preview.same,same:asked.preview.same})}</p>
          {asked.preview.renamed>0&&<p>{t('Another page has the name already, so these get a number: {count}',{count:asked.preview.renamed})}</p>}
          <p className="muted">{t('No page that is there changes. What waits for your yes is not copied.')}</p>
          {(()=>{const to=memoryStatuses.find(({kind})=>kind===asked.to)?.about?.outside;return typeof to==='object'&&to.says&&<p>{t('What leaves this computer, in its own words: {text}',{text:to.says})}</p>})()}
          <div className="actions"><button className="btn" disabled={!!busy} onClick={()=>setCopy(undefined)}>{t('Cancel')}</button>
            <button className="btn primary" disabled={!!busy||asked.preview.pages===asked.preview.same} onClick={()=>void act('migrate',async()=>{
              setCopy(undefined)
              const result = await api.migrate(active,asked.to,asked.preview.digest)
              return {key:'Pages copied to {name}: {count}.',params:{name:nameOf(result.to),count:result.migrated}}
            })}>{t(busy==='migrate'?'Copying…':'Copy now')}</button></div>
        </div>}
      </Disclosure>
      {current?.kind==='memory-forest'&&<ForestPanel key={current.instance} current={current} refresh={refresh}/>}
      {error&&<p role="alert">{error}</p>}
      {message&&<p role="status" className="text-accent">{t(message.key,message.params)}</p>}
  </div>
}
