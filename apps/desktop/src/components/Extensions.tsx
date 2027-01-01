import { onWindowFocus } from '../windowFocus'
import { useEffect, useId, useRef, useState } from 'react'
import { Blocks, Search } from 'lucide-react'
import { type ExtensionPreview, type ExtensionRequest, type ExtensionResult, type ExtensionsState, type ExtensionTarget, type ShownDraft } from '../api'
import { useI18n, type MessageKey } from '../i18n'
import { errorText } from '../i18n/said'
import { useApi } from '../workspace'
import { SkillsPanel } from './Skills'
import { Disclosure, EmptyState, SegmentedControl, StatusPill, Toggle, errorMessage, useAction, type StatusTone } from './ui'

type Item = ExtensionsState['items'][number]
type Place = Item['places'][number]
type Said = NonNullable<Place['problem']>
type Changed = {results:ExtensionResult[]; state:ExtensionsState}

const useSaid = () => { const {locale} = useI18n(); return ({message,text}:Said) => errorText(message,text,locale) }
const Code = ({children}:{children:string}) => <code className="break-all">{children}</code>

const ORIGINS = {address:'From an address',command:'From a command',npm:'From npm',registry:'From the MCP Registry',found:'Found in {place}'} as const

const CHANGES:Record<ExtensionPreview['changes'][number]['change'],[MessageKey,StatusTone]> = {add:['To be added','success'],replace:['To be replaced','warning'],remove:['To be taken out','destructive'],none:['Stays as it is','neutral']}

/** Exactly what would be written, and the yes to it. Nothing is written before. */
function Preview({wanted,cancel,done}:{wanted:ExtensionRequest; cancel:()=>void; done:(changed:Changed)=>void}) {
  const api = useApi(), {t} = useI18n(), said = useSaid(), title = useRef<HTMLHeadingElement>(null)
  const [preview,setPreview] = useState<ExtensionPreview>(), [values,setValues] = useState<Record<string,string>>({}), [stale,setStale] = useState(false)
  const {busy,error,run} = useAction()
  const look = () => run('look',async()=>{ setPreview((await api.previewExtension(wanted)).preview); setStale(false) })
  // It is made anew for each wish.
  useEffect(()=>{ void look() },[]) // eslint-disable-line react-hooks/exhaustive-deps
  const shown = !!preview
  useEffect(()=>{ if (shown) title.current?.focus() },[shown])
  const leaving = wanted.action==='remove', doing = preview?.changes.filter(({change,problem})=>change!=='none'&&!problem) ?? []
  // Out of the catalog also when it is nowhere any more.
  const can = !!doing.length || (leaving && !wanted.targets && !preview?.changes.some(({problem})=>problem))
  const inChat = !leaving && doing.some(({target})=>target==='solum'), writes = doing.some(({target})=>target!=='solum'), needed = inChat ? preview!.secrets : []
  const carryOut = () => run('apply',async()=>{
    try { const changed = await api.applyExtension(wanted,preview!.digest,Object.fromEntries(needed.map(({name})=>[name,values[name]??'']))); setValues({}); done(changed) }
    catch (failure) { if ((failure as {status?:number}).status===409) setStale(true); throw failure }
  })
  return <div role="group" aria-label={t('What would change')} className="space-y-4">
    {preview && <>
      <h3 ref={title} tabIndex={-1} className="outline-none">{t(leaving?'Take {name} out of these places?':'Write {name} into these places?',{name:preview.title})}</h3>
      {!leaving && <dl className="extension-facts">
        {/* Others can have the same title. This name belongs to one of them. */}
        {(preview.source.type==='registry'||preview.source.type==='npm') && preview.source.ref && <><dt>{t(ORIGINS[preview.source.type])}</dt><dd><Code>{preview.source.ref}</Code></dd></>}
        {preview.command!==undefined && <><dt>{t('It starts')}</dt><dd><Code>{preview.command}</Code></dd></>}
        {preview.url && <><dt>{t('Address')}</dt><dd><Code>{preview.url}</Code></dd></>}
        {!!Object.keys(preview.settings).length && <><dt>{t('Settings')}</dt><dd>{Object.entries(preview.settings).map(([name,value])=><div key={name}><Code>{name+'='+value}</Code></div>)}</dd></>}
        {!!preview.hosts.length && <><dt>{t(preview.url?'Reaches':'Is downloaded from')}</dt><dd><Code>{preview.hosts.join(', ')}</Code></dd></>}
        {!!preview.secrets.length && <><dt>{t('Secrets')}</dt><dd>{preview.secrets.map(({name,variable})=><div key={name}>{name===variable ? <Code>{name}</Code> : t('{name}, from the variable {variable}',{name,variable})}</div>)}</dd></>}
      </dl>}
      {!leaving && preview.command!==undefined && <p className="warning rounded-lg p-3">{t('Each CLI starts this program with all your rights, and it can reach any computer. Install only one that you trust.')}</p>}
      {!leaving && writes && !!preview.secrets.length && <p>{t('A CLI finds a secret only in its variable. Set these yourself where you start the CLI, such as in the profile of your shell: {names}',{names:preview.secrets.map(({variable})=>variable).join(', ')})}</p>}
      <ul className="divide-y">{preview.changes.map(({target,label,change,problem,notes,file,line,added,removed,commands})=>{
        const [word,tone] = CHANGES[change]
        return <li key={target} className="py-3 space-y-2">
          <div className="flex items-center gap-2 flex-wrap"><strong>{target==='solum'?t('Solum’s chat'):label}</strong><StatusPill tone={problem?'warning':tone}>{t(problem?'Not possible':word)}</StatusPill></div>
          {problem && <p>{said(problem)}</p>}
          {!problem && notes.map(note=><p key={note.message} className="muted">{said(note)}</p>)}
          {!problem && change!=='none' && file && <p className="muted break-all">{line===undefined?file:t('{file}, line {line}',{file,line})}</p>}
          {!!commands?.length && <><p className="muted">{t('Claude Code changes this file all the time, so its own command does it:')}</p><pre className="extension-diff">{commands.join('\n')}</pre></>}
          {(removed||added) && <pre className="extension-diff" role="group" tabIndex={0} aria-label={t('Lines that change in {file}',{file:file??label})}>
            {removed?.map((text,index)=><span key={'-'+index} className="taken">{'- '+text+'\n'}</span>)}{added?.map((text,index)=><span key={'+'+index} className="put">{'+ '+text+'\n'}</span>)}</pre>}
        </li>
      })}</ul>
      {writes && <p className="muted">{t('Solum keeps a copy of each file from before in the folder config-copies of your workspace.')}</p>}
      {needed.map(({name})=><label key={name} className="block space-y-1"><span>{t('{name}, for Solum’s own chat',{name})}</span>
        <input className="field" type="password" autoComplete="off" value={values[name]??''} disabled={!!busy} onChange={event=>setValues(now=>({...now,[name]:event.target.value}))}/></label>)}
      {!!needed.length && <p className="muted">{t('Solum keeps it where it keeps its passwords, and writes it into no file of a CLI.')}</p>}
      {!can ? <p>{t('There is nothing to do.')}</p> : !doing.length && <p>{t('It leaves the list in Solum, and no file changes.')}</p>}
    </>}
    {!preview && !error && <p className="muted" role="status">{t('Looking…')}</p>}
    {error && <p role="alert">{error}</p>}
    <div className="actions"><button type="button" className="btn" disabled={busy==='apply'} onClick={cancel}>{t(preview&&!can?'Close':'Cancel')}</button>
      {(stale || (error && !preview)) && <button type="button" className="btn" disabled={!!busy} onClick={()=>void look()}>{t('Look again')}</button>}
      {preview && can && !stale && <button type="button" className={leaving?'btn danger':'btn primary'} disabled={!!busy||needed.some(({name})=>!values[name]?.trim())} onClick={()=>void carryOut()}>{t(busy==='apply'?'Writing…':leaving?'Take it out':'Write it')}</button>}</div>
  </div>
}

function Results({results}:{results:ExtensionResult[]}) {
  const {t} = useI18n(), said = useSaid()
  if (!results.length) return null
  const label = ({target,label}:ExtensionResult) => target==='solum' ? t('Solum’s chat') : label
  const fine = results.filter(({ok})=>ok), copies = results.flatMap(({copy})=>copy??[])
  return <div role="status" className="card space-y-3">
    {!!fine.length && <p>{t('Done: {places}',{places:fine.map(label).join(', ')})}</p>}
    {fine.some(({target})=>target!=='solum') && <p className="muted">{t('A CLI that is running notices it when you start it again.')}</p>}
    {results.filter(({ok})=>!ok).map(result=><p key={result.target} className="warning rounded-lg p-3">{t('{cli}: {problem}',{cli:label(result),problem:result.problem?said(result.problem):t('Failed')})}</p>)}
    {!!copies.length && <Disclosure title={t('How the files were before')}><ul className="space-y-1">{copies.map(copy=><li key={copy} className="muted break-all">{copy}</li>)}</ul></Disclosure>}
  </div>
}

const STATES:Record<Place['state'],[MessageKey,StatusTone]> = {ok:['There','success'],gone:['Removed elsewhere','warning'],changed:['Changed elsewhere','warning'],failed:['Failed','destructive'],theirs:['There, not from Solum','neutral'],taken:['Name in use','neutral'],absent:['Not there','neutral'],unfit:['Not possible','neutral'],unknown:['Not known','warning']}

function Installed({item,state,ask,changed}:{item:Item; state:ExtensionsState; ask:(wanted:ExtensionRequest)=>void; changed:(state:ExtensionsState)=>void}) {
  const api = useApi(), {t} = useI18n(), said = useSaid()
  const {busy,error,run} = useAction(), {id,places,choices} = {...item,choices:state.choices}
  const label = (target:ExtensionTarget) => target==='solum' ? t('Solum’s chat') : state.clis.find(cli=>cli.id===target)?.name ?? target
  // It begins with what can be read on the button, for who says that.
  const nameOf = (text:MessageKey,target:ExtensionTarget) => `${t(text)}: ${item.title}, ${label(target)}`
  const release = (target:ExtensionTarget) => run('release',async()=>changed((await api.releaseExtension(id,target)).state))
  const missing = places.filter(({target,state:now})=>now==='absent' && target!=='solum' && choices.sync && !choices.out.includes(target)).map(({target})=>target)
  const odd = places.filter(({state:now,problem})=>['gone','changed','failed','unknown'].includes(now)||(problem&&now!=='unfit'))
  return <article className="card space-y-3" aria-label={item.title}>
    <div className="flex items-center gap-2 flex-wrap"><Blocks className="text-accent"/><h3>{item.title}</h3>{item.source.version && <span className="chip">{item.source.version}</span>}
      <span className="muted ml-auto">{t(ORIGINS[item.source.type],{place:item.source.ref??''})}</span></div>
    <p className="muted"><Code>{item.url ?? item.command ?? ''}</Code></p>
    {!!item.secrets.length && <p className="muted">{t('Variables with its secrets: {names}',{names:item.secrets.map(({variable})=>variable).join(', ')})}</p>}
    {item.leaving && <p className="warning rounded-lg p-3">{t('You have removed this, but it is still in some places.')}</p>}
    {odd.map(({target,state:now,file,problem,now:there})=><div key={target} className="warning rounded-lg p-3 space-y-2">
      <p>{now==='gone'&&!(problem&&target!=='solum')?t('{cli}: the entry is not in {file} any more.',{cli:label(target),file:file??t('the chat')}):now==='changed'?t('{cli}: somebody else has changed the entry in {file}.',{cli:label(target),file:file??''}):t('{cli}: {problem}',{cli:label(target),problem:problem?said(problem):t('Failed')})}</p>
      {there && <p className="break-all">{t('Now it says:')} <code>{there.url ?? there.command ?? '?'}</code>{[...Object.entries(there.settings).map(([name,value])=>name+'='+value),...there.secrets,...there.more].map(part=>' · '+part).join('')}</p>}
      <div className="actions">
        <button className="btn" disabled={!!busy} aria-label={nameOf('Leave it as it is',target)} onClick={()=>void release(target)}>{t('Leave it as it is')}</button>
        {!item.leaving && now!=='unknown' && <button className="btn" disabled={!!busy} aria-label={nameOf('Write it again',target)} onClick={()=>ask({action:'write',id,targets:[target]})}>{t('Write it again')}</button>}</div>
    </div>)}
    <Disclosure title={t('Where it is: {places}',{places:places.filter(({state:now})=>now==='ok'||now==='theirs').map(({target})=>label(target)).join(', ')||t('nowhere yet')})}>
      <ul className="divide-y">{places.map(({target,state:now,problem})=><li key={target} className="py-2 flex items-center gap-2 flex-wrap">{label(target)}<StatusPill tone={STATES[now][1]}>{t(STATES[now][0])}</StatusPill>
        {now==='absent' && !item.leaving && <button className="btn ml-auto" aria-label={nameOf('Add',target)} onClick={()=>ask({action:'write',id,targets:[target]})}>{t('Add')}</button>}
        {now==='ok' && <button className="btn ml-auto" aria-label={nameOf('Take out',target)} onClick={()=>ask({action:'remove',id,targets:[target]})}>{t('Take out')}</button>}
        {now==='unfit' && problem && <p className="muted basis-full">{said(problem)}</p>}
      </li>)}</ul>
    </Disclosure>
    {error && <p role="alert">{error}</p>}
    <div className="actions">
      <button className="btn" aria-label={t('Remove')+': '+item.title} onClick={()=>ask({action:'remove',id})}>{t('Remove')}</button>
      {!!missing.length && !item.leaving && <button className="btn" onClick={()=>ask({action:'write',id,targets:missing})}>{t('Add to {places}',{places:missing.map(label).join(', ')})}</button>}</div>
  </article>
}

function Found({state,changed}:{state:ExtensionsState; changed:(state:ExtensionsState)=>void}) {
  const api = useApi(), {t} = useI18n(), said = useSaid(), {busy,error,run} = useAction()
  // The names that every CLI takes.
  const nameFor = (name:string) => /^[A-Za-z0-9][A-Za-z0-9_-]{0,62}$/.test(name) ? name : name.replace(/[^A-Za-z0-9]+/g,'-').replace(/^-+|-+$/g,'').slice(0,63) || 'server'
  return <Disclosure title={t('Servers that your CLIs have already: {count}',{count:state.found.length})}>
    <p className="muted">{t('Take one into Solum to bring it to your other CLIs. Where it is now, it stays yours, and Solum does not change it there. Values that look like secrets are not copied.')}</p>
    <ul className="divide-y">{state.found.map(({cli,name,url,command,settings,secrets,more,problem})=><li key={cli+' '+name} className="py-3 space-y-1">
      <div className="flex items-center gap-2 flex-wrap"><strong className="break-all">{name}</strong><span className="chip">{state.clis.find(({id})=>id===cli)?.name}</span>
        {!problem && <button className="btn ml-auto" disabled={!!busy} aria-label={t('Take it in')+': '+name} onClick={()=>void run('take',async()=>changed((await api.takeServer(cli,name,nameFor(name))).state))}>{t('Take it in')}</button>}</div>
      <p className="muted"><Code>{url ?? command ?? ''}</Code>{[...Object.entries(settings).map(([name,value])=>name+'='+value),...secrets,...more].map(part=>' · '+part).join('')}</p>
      {problem && <p className="muted">{said(problem)}</p>}
    </li>)}</ul>
    {error && <p role="alert">{error}</p>}
  </Disclosure>
}

type Setting = {key:number; name:string; use:boolean; secret:boolean; value:string; variable:string; prefix?:string; description?:string; required:boolean}
const blank = (key:number):Setting => ({key,name:'',use:true,secret:true,value:'',variable:'',required:false})

/** All of it can be changed, because what the registry or a page says about a server can be wrong. */
function Install({draft,state,cancel,installed}:{draft:ShownDraft; state:ExtensionsState; cancel:()=>void; installed:(changed:Changed)=>void}) {
  const api = useApi(), {t} = useI18n(), said = useSaid(), group = useId(), {sync,out} = state.choices
  const [name,setName] = useState(draft.name), [kind,setKind] = useState<'url'|'command'>(draft.url!==undefined?'url':'command'), [place,setPlace] = useState(draft.url ?? draft.command ?? '')
  const [settings,setSettings] = useState<Setting[]>(()=>draft.settings.map(({name,secret,required,description,value='',variable='',prefix},key)=>({key,name,secret,required,description,value,variable,prefix,use:required||!!value})))
  const here = state.clis.filter(({here})=>here), [targets,setTargets] = useState<ExtensionTarget[]>(()=>['solum',...here.filter(({id,problem})=>sync&&!problem&&!out.includes(id)).map(({id})=>id)])
  const [wanted,setWanted] = useState<ExtensionRequest>(), {busy,error,run} = useAction(), title = useRef<HTMLHeadingElement>(null)
  // What was pressed to come here is gone.
  useEffect(()=>{ if (!wanted) title.current?.focus() },[wanted])
  const program = kind==='command', change = (key:number,next:Partial<Setting>) => setSettings(list=>list.map(one=>one.key===key?{...one,...next}:one))
  const used = settings.filter(({use,name})=>use&&name.trim())
  const isToken = (header:string) => /^authorization$/i.test(header.trim())
  // The same as the one that comes with a server of the registry.
  const variableFor = (header:string) => program ? header.trim() : `${name.trim()||'server'}_${isToken(header)?'':header.trim()+'_'}auth`.toUpperCase().replace(/[^A-Z0-9]+/g,'_').replace(/^(?=\d)/,'_')
  const show = () => run('show',async()=>{
    const same = place.trim()===(draft.url ?? draft.command), next:ExtensionRequest = {action:'install',targets,server:{
      name:name.trim(),title:draft.source.type==='registry'&&draft.title!==draft.source.ref?draft.title:name.trim(),[kind]:place.trim(),source:same||draft.source.type==='registry'?draft.source:{type:program?'command':'address'},
      settings:Object.fromEntries(used.filter(({secret})=>!secret).map(({name,value})=>[name.trim(),value])),
      secrets:used.filter(({secret})=>secret).map(one=>{ const prefix = one.prefix ?? (isToken(one.name)?'Bearer ':undefined); return {name:one.name.trim(),variable:one.variable.trim()||variableFor(one.name),...(!program&&prefix&&{prefix})} }),
    }}
    // Said here, while the form can still be changed.
    await api.previewExtension(next); setWanted(next)
  })
  if (wanted) return <div className="card"><Preview wanted={wanted} cancel={()=>setWanted(undefined)} done={installed}/></div>
  return <form className="card space-y-4" aria-label={t('Install {name}',{name:draft.title})} onSubmit={event=>{ event.preventDefault(); void show() }}>
    <h3 ref={title} tabIndex={-1} className="outline-none break-words">{draft.title}</h3>
    {draft.description && <p>{draft.description}</p>}
    {draft.repository && <p><a className="text-accent break-all" href={draft.repository} target="_blank" rel="noreferrer">{draft.repository}</a></p>}
    {draft.deprecated && <p className="warning rounded-lg p-3">{t('The registry says that this server should not be used any more.')}</p>}
    {draft.problem && <p className="warning rounded-lg p-3">{said(draft.problem)}</p>}
    <label className="block space-y-1"><span>{t('Name in the CLIs')}</span><input className="field" required maxLength={63} spellCheck={false} value={name} disabled={!!busy} onChange={event=>setName(event.target.value)}/></label>
    <fieldset className="flex gap-4 flex-wrap" disabled={!!busy}>
      {(['url','command'] as const).map(value=><label key={value} className="flex items-center gap-2"><input type="radio" name={group} checked={kind===value} onChange={()=>setKind(value)}/>{t(value==='url'?'An address':'A program on this computer')}</label>)}</fieldset>
    <label className="block space-y-1"><span>{t(program?'Command that starts it':'Address of the server')}</span><input className="field font-mono" required spellCheck={false} value={place} disabled={!!busy} placeholder={program?'npx -y some-mcp-server':'https://example.com/mcp'} onChange={event=>setPlace(event.target.value)}/></label>
    {/<[^<>]+>|\{[^{}]+\}/.test(place) && <p className="muted">{t('Fill in what stands between < > or { } first.')}</p>}
    <fieldset className="space-y-3" disabled={!!busy}><legend className="font-medium">{t(program?'Variables for the program':'Headers for the address')}</legend>
      {settings.map(one=><div key={one.key} className="space-y-1">
        <label className="flex items-center gap-2"><input type="checkbox" checked={one.use} aria-label={t('Use {name}',{name:one.name||t('this one')})} onChange={event=>change(one.key,{use:event.target.checked})}/><code className="break-all">{one.key<draft.settings.length?one.name:t('A setting of your own')}</code>{one.required && <span className="chip">{t('Required')}</span>}</label>
        {one.description && <p className="muted">{one.description}</p>}
        {one.use && <div className="flex gap-2 flex-wrap items-end">
          {one.key>=draft.settings.length && <label className="flex-1 min-w-32"><span className="muted">{t('Name')}</span><input className="field" spellCheck={false} value={one.name} onChange={event=>change(one.key,{name:event.target.value})}/></label>}
          {one.secret ? <label className="flex-1 min-w-32"><span className="muted">{t('Variable that holds the secret')}</span><input className="field" spellCheck={false} placeholder={one.name.trim()?variableFor(one.name):''} value={one.variable} onChange={event=>change(one.key,{variable:event.target.value})}/></label>
            : <label className="flex-1 min-w-32"><span className="muted">{t('Value')}</span><input className="field" spellCheck={false} value={one.value} onChange={event=>change(one.key,{value:event.target.value})}/></label>}
          <label className="flex items-center gap-2 py-1.5"><input type="checkbox" checked={one.secret} onChange={event=>change(one.key,{secret:event.target.checked,value:''})}/>{t('Secret')}</label>
        </div>}
      </div>)}
      {used.some(({secret})=>secret) && <p className="muted">{t('For a secret, write only the name of a variable here. Its value comes into no file.')}</p>}
      <button type="button" className="btn" onClick={()=>setSettings(list=>[...list,blank(Math.max(draft.settings.length-1,...list.map(({key})=>key))+1)])}>{t(program?'Add a variable':'Add a header')}</button>
    </fieldset>
    <fieldset className="space-y-2" disabled={!!busy}><legend className="font-medium">{t('Where it goes')}</legend>
      {[{id:'solum' as const,name:t('Solum’s chat'),problem:undefined},...here].map(({id,name,problem})=><div key={id}><label className="flex items-center gap-2"><input type="checkbox" checked={targets.includes(id)} disabled={!!problem} onChange={event=>setTargets(list=>event.target.checked?[...list,id]:list.filter(one=>one!==id))}/>{name}</label>
        {problem && <p className="muted">{said(problem)}</p>}</div>)}
      {here.some(({id})=>id==='grok') && !targets.includes('grok') && targets.some(id=>id==='claude'||id==='cursor') && <p className="muted">{t('Grok also reads the servers of Claude Code and Cursor.')}</p>}
    </fieldset>
    {error && <p role="alert">{error}</p>}
    <div className="actions"><button type="button" className="btn" disabled={!!busy} onClick={cancel}>{t('Cancel')}</button>
      <button className="btn primary" disabled={!!busy||!name.trim()||!place.trim()||!targets.length}>{t(busy?'Looking…':'Show what would change')}</button></div>
  </form>
}

/** An address, a package with an "@" or "npm:", or a command. All else is a search. */
const isDefinite = (text:string) => /^(https?:\/\/|@[^\s/]+\/|npm:|(npx|uvx|bunx|node|python3?|docker|deno|env)\s)/i.test(text) || /\s-{1,2}\w/.test(text)

function Add({state,installed}:{state:ExtensionsState; installed:(changed:Changed)=>void}) {
  const api = useApi(), {t} = useI18n(), {busy,error,run} = useAction()
  const [text,setText] = useState(''), [found,setFound] = useState<ShownDraft[]>(), [draft,setDraft] = useState<ShownDraft>(), [back,setBack] = useState(false)
  const definite = isDefinite(text.trim())
  const look = () => run('look',async()=>{
    setFound(undefined)
    if (definite) setDraft((await api.resolveServer(text.trim())).draft); else setFound((await api.searchServers(text.trim())).drafts)
  })
  if (draft) return <Install draft={draft} state={state} cancel={()=>{ setBack(true);setDraft(undefined) }} installed={installed}/>
  return <div className="space-y-3">
    <form className="flex gap-2 flex-wrap" role="search" onSubmit={event=>{ event.preventDefault(); void look() }}>
      <input className="field flex-1 min-w-52" autoFocus={back} aria-label={t('Search for a server, or paste one')} placeholder={t('Name, address, @package or command')} spellCheck={false} value={text} disabled={!!busy} onChange={event=>setText(event.target.value)}/>
      <button className="btn" disabled={!!busy||!text.trim()}><Search/>{t(busy?'Looking…':definite?'Continue':'Search')}</button></form>
    <p className="muted">{t('A name is looked up in the MCP Registry, and @package or npm:name at npm. Only these words go there. Anybody can list a server in the registry, and Solum does not check them.')}</p>
    <div><button type="button" className="btn" disabled={!!busy} onClick={()=>setDraft({name:'',title:t('A server of your own'),source:{type:'address'},url:'',settings:[]})}>{t('Fill it in by hand')}</button></div>
    {error && <p role="alert">{error}</p>}
    {found && <div role="status">{found.length ? <ul className="card divide-y">{found.map(one=><li key={one.source.ref} className="py-3 flex items-start gap-3">
      <div className="min-w-0 flex-1 space-y-1"><strong className="break-words">{one.title}</strong> {one.source.version && <span className="chip">{one.source.version}</span>}
        {one.title!==one.source.ref && <p className="muted break-all">{one.source.ref}</p>}{one.description && <p>{one.description}</p>}
        {one.deprecated && <p className="muted">{t('The registry says that this server should not be used any more.')}</p>}</div>
      <button type="button" className="btn" aria-label={t('Choose {item}',{item:one.title})} onClick={()=>setDraft(one)}>{t('Choose')}</button></li>)}</ul> : <p className="muted">{t('The registry has no server with this in its name.')}</p>}</div>}
  </div>
}

/** One list for every CLI on this computer, of servers and of skills. */
export function ExtensionsSection({chatChanged}:{chatChanged?:()=>void}={}) {
  const {t} = useI18n(), [kind,setKind] = useState<'servers'|'skills'>('servers'), title = useRef<HTMLHeadingElement>(null), focus = (options?:FocusOptions) => title.current?.focus(options)
  return <section className="space-y-3">
    <h2 ref={title} tabIndex={-1} className="outline-none">{t('Extensions')}</h2>
    <SegmentedControl label={t('Kind of extension')} value={kind} options={[{value:'servers',label:t('MCP servers')},{value:'skills',label:t('Skills')}] as const} onChange={setKind}/>
    {kind==='skills' ? <SkillsPanel focus={focus}/> : <ServersPanel chatChanged={chatChanged} focus={focus}/>}
  </section>
}

function ServersPanel({chatChanged,focus}:{chatChanged?:()=>void; focus:(options?:FocusOptions)=>void}) {
  const api = useApi(), {t} = useI18n(), said = useSaid()
  const [state,setState] = useState<ExtensionsState>(), [failed,setFailed] = useState(''), [tab,setTab] = useState<'installed'|'add'>('installed')
  const [wanted,setWanted] = useState<ExtensionRequest>(), [results,setResults] = useState<ExtensionResult[]>([]), {busy,error,run} = useAction()
  // What was pressed is gone after it, and a keyboard would start at the top of the window again.
  const close = (then:()=>void,options?:FocusOptions) => { then();focus(options) }
  useEffect(()=>{
    let here = true
    const read = () => api.extensions().then(({state})=>{ if (here) { setState(state); setFailed('') } },failure=>{ if (here) setFailed(errorMessage(failure)) })
    void read()
    // The files can be changed elsewhere while this is open.
    const stopFocus = onWindowFocus(read)
    return ()=>{ here = false;stopFocus() }
  },[api])
  const done = ({results,state}:Changed) => close(()=>{ setState(state);setResults(results);setWanted(undefined);setTab('installed'); if (results.some(({target})=>target==='solum')) chatChanged?.() })
  const changed = (next:ExtensionsState) => close(()=>{ setState(next);setResults([]) },{preventScroll:true})
  const choose = (change:Partial<ExtensionsState['choices']>) => run('choose',async()=>setState((await api.chooseClis(change)).state))
  const here = state?.clis.filter(({here})=>here) ?? []
  return <>
    <p className="muted">{t('Install an MCP server once, for all CLIs on this computer and for Solum’s own chat. You see every change to a file before it is written.')}</p>
    {failed && <p role="alert">{failed}</p>}
    {state && <>
      <div className="flex items-center gap-3 flex-wrap">
        <SegmentedControl label={t('Extensions')} value={tab} options={[{value:'installed',label:t('Installed')},{value:'add',label:t('Add')}] as const} onChange={next=>{ setTab(next);setWanted(undefined);setResults([]) }}/>
        <span className="ml-auto flex items-center gap-2">{t('Keep CLIs in sync with Solum')}<Toggle label={t('Keep CLIs in sync with Solum')} checked={state.choices.sync} disabled={!!busy} onChange={sync=>void choose({sync})}/></span></div>
      {error && <p role="alert">{error}</p>}
      <Results results={results}/>
      {tab==='add' ? <Add state={state} installed={done}/> : wanted ? <div className="card"><Preview key={JSON.stringify(wanted)} wanted={wanted} cancel={()=>close(()=>setWanted(undefined))} done={done}/></div> : <>
        {state.items.length ? <div className="grid md:grid-cols-2 gap-4 items-start">{state.items.map(item=><Installed key={item.id} item={item} state={state} ask={next=>{ setResults([]);setWanted(next) }} changed={changed}/>)}</div>
          : <EmptyState icon={<Blocks/>} title={t('Nothing installed yet')} description={t('Search for a server, or paste its address.')} action={<button className="btn" onClick={()=>close(()=>setTab('add'))}>{t('Add a server')}</button>}/>}
        {!!state.found.length && <Found state={state} changed={changed}/>}
        <Disclosure title={t('CLIs on this computer: {names}',{names:here.map(({name})=>name).join(', ')||t('none found')})}>
          <p className="muted">{t('New servers are meant for each CLI that is on here, and Solum tells you when one is missing there. It still asks before it writes.')}</p>
          <ul className="divide-y">{here.map(({id,name,file,problem})=><li key={id} className="py-2 space-y-1"><div className="flex items-center gap-2">{name}
            <span className="ml-auto"><Toggle label={t('Keep {cli} in sync',{cli:name})} checked={state.choices.sync&&!state.choices.out.includes(id)} disabled={!!busy||!state.choices.sync} onChange={on=>void choose({out:on?state.choices.out.filter(one=>one!==id):[...state.choices.out,id]})}/></span></div>
            <p className="muted break-all">{file}</p>{problem && <p className="warning rounded-lg p-2">{said(problem)}</p>}</li>)}</ul>
        </Disclosure>
      </>}
    </>}
  </>
}
