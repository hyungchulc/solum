import { onWindowFocus } from '../windowFocus'
import { useEffect, useRef, useState } from 'react'
import { BookOpen, Search } from 'lucide-react'
import type { SkillFinds, SkillPreview, SkillRequest, SkillResult, SkillSource, SkillsState } from '../api'
import { useI18n, type MessageKey } from '../i18n'
import { errorText } from '../i18n/said'
import { useApi } from '../workspace'
import { formatBytes } from './StoragePanel'
import { Disclosure, EmptyState, SegmentedControl, StatusPill, errorMessage, useAction, type StatusTone } from './ui'

type Item = SkillsState['items'][number]
type Place = Item['places'][number]
type Folder = SkillsState['folders'][number]
type Planned = SkillPreview['changes'][number]
type Difference = NonNullable<SkillPreview['differences']>[number]
type About = NonNullable<SkillPreview['about']>
type Changed = {results:SkillResult[]; state:SkillsState}
/** What the user has asked for. `again` fetches it once more, when Solum does not have it any more. */
type Wanted = {request:SkillRequest; again?:()=>Promise<string|null>}

/** For an answer to a button that could not be pressed meanwhile, and has lost the focus by that. */
const focusOnce = (element:HTMLElement|null) => element?.focus()
const useSaid = () => { const {locale} = useI18n(); return ({message,text}:NonNullable<Place['problem']>) => errorText(message,text,locale) }

function Source({source}:{source:SkillSource}) {
  const {t} = useI18n(), {type,ref,path,commit} = source
  if (type!=='github') return <span className="wrap-anywhere">{t(type==='found'?'Found in {place}':'Folder {place}',{place:[ref,path].filter(Boolean).join('/')})}</span>
  const page = `https://github.com/${ref}/tree/${commit}${path&&'/'}${path.split('/').map(encodeURIComponent).join('/')}`
  return <a className="text-accent break-words" href={page} target="_blank" rel="noreferrer">{t('{place}, commit {commit}',{place:[ref,path].filter(Boolean).join('/'),commit:commit!.slice(0,10)})}</a>
}

const KINDS:Record<Difference['change'],[MessageKey,StatusTone]> = {added:['New','success'],removed:['Goes away','destructive'],changed:['Changed','warning']}

function Differences({title,all}:{title:string; all:Difference[]}) {
  const {t} = useI18n()
  return <div className="space-y-2"><p>{title}</p>{all.map(({path,change,lines,executable,secret})=><div key={path} className="space-y-1">
    <div className="flex items-center gap-2 flex-wrap"><code className="break-all">{path}</code><StatusPill tone={KINDS[change][1]}>{t(KINDS[change][0])}</StatusPill>{executable!==undefined && <span className="muted">{t(executable?'It can be started now.':'It cannot be started any more.')}</span>}</div>
    {lines ? <pre className="extension-diff" role="group" tabIndex={0} aria-label={t('Lines that change in {file}',{file:path})}>{lines.map((line,index)=>line ? <span key={index} className={line[0]==='+'?'put':line[0]==='-'?'taken':undefined}>{line[0]+' '+line[1]+'\n'}</span> : <span key={index} className="muted">{'…\n'}</span>)}</pre>
      : (secret||executable===undefined) && <p className="muted">{t(secret?'It is a file for secrets, so it is not shown here.':'It is no text, or too long to be compared here.')}</p>}</div>)}</div>
}

/** Everything that the user can know before the yes. With `folded` its files wait behind a line, and what is special about it does not. */
function AboutSkill({about,source,folded}:{about:About; source:SkillSource; folded:boolean}) {
  const {t,locale} = useI18n(), list = (all:string[]) => all.map(one=><div key={one}><code className="break-all">{one}</code></div>)
  const settings = (all:About['rights']) => all.map(({name,value})=><div key={name}><code className="break-words whitespace-pre-wrap">{name+(value.includes('\n')||/^\s/.test(value)?':\n':': ')+value}</code></div>)
  const files = <>
    <div className="space-y-1"><h4 id="skill-text">SKILL.md</h4><pre className="extension-diff" role="group" tabIndex={0} aria-labelledby="skill-text">{about.text}</pre></div>
    <div className="space-y-1"><h4>{t('{count} files, {size}',{count:about.files.length,size:formatBytes(locale,about.bytes)})}</h4>
      <ul className="divide-y">{about.files.map(({path,size,executable,program,text})=>{
        const line = <><code className="break-all">{path}</code> <span className="muted">{formatBytes(locale,size)}</span> {program && <span className="chip">{t(executable?'Program, can be started':'Program')}</span>}</>
        return <li key={path} className="py-1.5">{text!==undefined ? <details><summary>{line}</summary><pre className="extension-diff mt-1" role="group" tabIndex={0} aria-label={path}>{text}</pre></details> : <>{line}{path!=='SKILL.md' && <p className="muted">{t('It is no text, or too long to be shown here.')}</p>}</>}</li>
      })}</ul></div>
  </>
  return <div className="space-y-4">
    <p>{about.description}</p>
    <p className="warning rounded-lg p-3">{t('A skill tells an AI what to do, and the AI does it with your rights on this computer. Read all of it, and install only one that you trust.')}</p>
    <dl className="extension-facts skill-facts">
      <dt>{t('Where it is from')}</dt><dd><Source source={source}/></dd>
      <dt>{t('Rights it asks for')}</dt><dd>{about.rights.length ? settings(about.rights) : t('None by name. It can still have the AI use every tool that the CLI allows.')}</dd>
      {!!about.commands.length && <><dt>{t('Claude Code runs by itself')}</dt><dd>{list(about.commands)}</dd></>}
      {!!about.hosts.length && <><dt>{t('Addresses in its files')}</dt><dd><code className="break-all">{about.hosts.join(', ')}</code><p className="muted">{t('It can reach others too.')}</p></dd></>}
      {!!about.others.length && <><dt>{t('Other settings')}</dt><dd>{settings(about.others)}</dd></>}
    </dl>
    {!!about.secrets.length && <p className="warning rounded-lg p-3">{t('There seems to be a key or a password in these files. Solum would keep it in its list and its backups, and write it into every folder that you choose: {files}',{files:about.secrets.join(', ')})}</p>}
    {!!about.more.length && <p className="warning rounded-lg p-3">{t('These files make more of it than a skill. A CLI can load programs or servers that they name: {files}',{files:about.more.join(', ')})}</p>}
    {!!about.inner.length && <p className="warning rounded-lg p-3">{t('There are more skills inside, and some CLIs load them too: {files}',{files:about.inner.join(', ')})}</p>}
    {about.hidden && <p className="warning rounded-lg p-3">{t('There are letters in it that cannot be seen. They are shown as ‹U+…› here.')}</p>}
    {about.loose && <p className="muted">{t('Its name or description has a colon without quotes. Some CLIs may not read it.')}</p>}
    {about.long && <p className="muted">{t('Its description is longer than the 1024 characters that the format allows. Some CLIs may cut it, or leave the skill out.')}</p>}
    {!!about.orders.length && <div className="warning rounded-lg p-3 space-y-1"><p>{t('Look closely at these places. A skill without such places is not safe for that reason.')}</p>
      <ul className="list-disc pl-5 break-words">{about.orders.map(({file,words},index)=><li key={index}>{t('{name}: {reason}',{name:file,reason:words})}</li>)}</ul></div>}
    {folded ? <Disclosure title={t('All of the skill')}><div className="space-y-4">{files}</div></Disclosure> : files}
  </div>
}

const CHANGES:Record<Planned['change'],[MessageKey,StatusTone]> = {add:['To be added','success'],replace:['To be replaced','warning'],remove:['To be taken out','destructive'],none:['Stays as it is','neutral']}

/** Exactly what would be written, and the yes to it. Nothing is written before. */
function Preview({wanted,folders,cancel,done}:{wanted:Wanted; folders:Folder[]; cancel:()=>void; done:(changed:Changed)=>void}) {
  const api = useApi(), {t} = useI18n(), said = useSaid(), title = useRef<HTMLHeadingElement>(null), turn = useRef(0)
  const [request,setRequest] = useState(wanted.request), [preview,setPreview] = useState<SkillPreview>(), [looking,setLooking] = useState(true), [failed,setFailed] = useState(''), [stale,setStale] = useState(false)
  const {busy,error,run,clear} = useAction()
  // Only the answer to the last question counts.
  const look = async (next:SkillRequest,fresh=false) => {
    const mine = ++turn.current
    setLooking(true);setFailed('');clear()
    try {
      if (fresh && wanted.again && 'skill' in next) { const skill = await wanted.again(); if (!skill) return cancel(); next = {...next,skill} }
      const {preview} = await api.previewSkill(next)
      if (mine===turn.current) { setRequest(next);setPreview(preview);setStale(false) }
    } catch (problem) { if (mine===turn.current) setFailed(errorMessage(problem)) }
    finally { if (mine===turn.current) setLooking(false) }
  }
  const change = (next:SkillRequest) => { setRequest(next); void look(next) }
  useEffect(()=>{ void look(request); return ()=>{ turn.current++ } },[]) // eslint-disable-line react-hooks/exhaustive-deps
  const shown = !!preview
  useEffect(()=>{ if (shown) title.current?.focus() },[shown])
  const {action} = request, leaving = action==='remove', chosen = action==='install'||action==='write' ? request.folders : undefined, over = request.over ?? []
  const planned = new Map(preview?.changes.map(one=>[one.folder,one])), doing = preview?.changes.filter(({change,problem})=>change!=='none'&&!problem) ?? []
  const rows = chosen ? folders.filter(({id,same})=>!same||chosen.includes(id)) : folders.filter(({id})=>planned.has(id))
  // The list alone changes too: it leaves it, or is taken into it where a folder has the same already.
  const can = !!doing.length || (leaving && !request.folders) || action==='update' || (action==='install' && !!preview?.changes.some(({problem})=>!problem))
  const allow = (id:Folder['id'],on:boolean) => change({...request,over:on?[...over,id]:over.filter(one=>one!==id)})
  const carryOut = () => run('apply',async()=>{
    try { done(await api.applySkill(request,preview!.digest)) }
    catch (failure) { if ((failure as {status?:number}).status===409) setStale(true); throw failure }
  })
  return <div role="group" aria-label={t('What would change')} aria-busy={looking} className="space-y-4">
    {preview && <>
      <h3 ref={title} tabIndex={-1} className="outline-none break-words">{t(({install:'Install the skill {name}?',write:'Write the skill {name}?',update:'Update the skill {name}?',remove:'Remove the skill {name}?'} as const)[action],{name:preview.name})}</h3>
      {action==='update' && <Differences title={t('What is new in it')} all={preview.differences??[]}/>}
      {preview.about && <AboutSkill about={preview.about} source={preview.source} folded={action!=='install'}/>}
      <fieldset className="space-y-2" disabled={!!busy}><legend className="font-medium">{t(leaving?'Folders that it is in':'Where it goes')}</legend>
        <ul className="divide-y">{rows.map(({id,path,clis})=>{
          const one = planned.get(id), [word,tone] = CHANGES[one?.change ?? 'none'], file = one?.path ?? `${path}/${preview.name}`
          return <li key={id} className="py-3 space-y-2">
            <div className="flex items-center gap-2 flex-wrap">{chosen ? <label className="flex items-center gap-2 min-w-0"><input type="checkbox" checked={chosen.includes(id)} onChange={event=>change({...request,folders:event.target.checked?[...chosen,id]:chosen.filter(one=>one!==id)} as SkillRequest)}/><code className="break-all">{file}</code></label> : <code className="break-all">{file}</code>}
              {one && <StatusPill tone={one.problem?'warning':tone}>{t(one.problem?'Not possible':word)}</StatusPill>}</div>
            <p className="muted">{clis.length ? t('Read by {names}',{names:clis.join(', ')}) : t('No CLI that Solum has found here reads it.')}</p>
            {one?.problem && <p>{said(one.problem)}</p>}
            {one?.notes.map(note=><p key={note.message} className="muted">{said(note)}</p>)}
            {(one?.canAllow||over.includes(id)) && <label className="flex items-center gap-2"><input type="checkbox" checked={over.includes(id)} onChange={event=>allow(id,event.target.checked)}/>{t(leaving?'Take it out all the same, and keep a copy':'Replace what is there, and keep a copy')}</label>}
            {!!one?.differences?.length && <Differences title={t('What would be different there')} all={one.differences}/>}
          </li>
        })}</ul></fieldset>
      {preview.notes.map(note=><p key={note.message} className="muted">{said(note)}</p>)}
      {action==='install' && !chosen!.length ? <p>{t('Choose at least one folder.')}</p> : !can ? <p>{t('There is nothing to do.')}</p> : !doing.length && <p>{t('Only the list in Solum changes, and no folder.')}</p>}
    </>}
    {looking && <p className="muted" role="status">{t('Looking…')}</p>}
    {(failed||error) && <p role="alert">{failed||error}</p>}
    <div className="actions"><button type="button" className="btn" disabled={busy==='apply'} onClick={cancel}>{t(preview&&!can&&!chosen?'Close':'Cancel')}</button>
      {(stale||failed) && <button type="button" className="btn" disabled={!!busy||looking} onClick={()=>void look(request,true)}>{t('Look again')}</button>}
      {preview && can && !stale && !failed && <button type="button" className={leaving?'btn danger':'btn primary'} disabled={!!busy||looking} onClick={()=>void carryOut()}>{t(busy==='apply'?'Writing…':leaving?'Remove':action==='update'?'Update':'Write it')}</button>}</div>
  </div>
}

function Results({results}:{results:SkillResult[]}) {
  const {t} = useI18n(), said = useSaid(), fine = results.filter(({ok})=>ok), copies = results.flatMap(({copy})=>copy??[])
  const box = useRef<HTMLDivElement>(null)
  // The long preview is gone by now, and with it the place on the page.
  useEffect(()=>{ if (results.length) box.current?.focus() },[results])
  if (!results.length) return null
  return <div ref={box} tabIndex={-1} role="status" className="card space-y-3 outline-none">
    {!!fine.length && <><p className="wrap-anywhere">{t('Done: {places}',{places:fine.map(({path})=>path).join(', ')})}</p><p className="muted">{t('A CLI that is running may notice it only when you start it again.')}</p></>}
    {results.filter(({ok})=>!ok).map(({folder,path,problem})=><p key={folder} className="warning rounded-lg p-3 break-words">{problem?said(problem):path}</p>)}
    {copies.map(copy=><p key={copy} className="muted wrap-anywhere">{t('What was there before: {folder}',{folder:copy})}</p>)}
  </div>
}

const STATES:Record<Place['state'],[MessageKey,StatusTone]> = {ok:['There','success'],old:['An older one','warning'],gone:['Removed elsewhere','warning'],changed:['Changed elsewhere','warning'],failed:['Failed','destructive'],theirs:['There, not from Solum','neutral'],taken:['Name in use','neutral'],absent:['Not there','neutral']}

function Installed({item,state,ask,changed}:{item:Item; state:SkillsState; ask:(wanted:Wanted)=>void; changed:(state:SkillsState)=>void}) {
  const api = useApi(), {t} = useI18n(), said = useSaid(), {busy,error,run} = useAction(), [newest,setNewest] = useState(false)
  const {id,name,places,leaving,source} = item, clis = (folder:Folder['id']) => state.folders.find(one=>one.id===folder)?.clis.join(', ')
  // What one sees comes first, so that it can be said to press it.
  const nameOf = (words:MessageKey,path:string) => t(words)+': '+path
  const write = (folders:Folder['id'][],over=false) => ask({request:{action:'write',id,folders,...(over&&{over:folders})}})
  const check = async () => (await api.checkSkill(id)).skill
  const missing = places.filter(({folder,state:now})=>now==='absent' && state.folders.find(one=>one.id===folder)?.chosen).map(({folder})=>folder)
  const odd = places.filter(({state:now,problem})=>['old','gone','changed','failed'].includes(now)||(problem&&now==='ok'))
  const words = ({state:now,path,problem}:Place) => now==='gone'?t('The skill is not in {folder} any more.',{folder:path}):now==='changed'?t('Somebody else has changed {folder}.',{folder:path}):now==='old'?t('{folder} has an older one.',{folder:path}):t('{name}: {reason}',{name:path,reason:problem?said(problem):t('Failed')})
  return <article className="card space-y-3" aria-label={name}>
    <div className="flex items-center gap-2 flex-wrap"><BookOpen className="text-accent"/><h3 className="break-all">{name}</h3></div>
    <p>{item.description}</p>
    <p className="muted"><Source source={source}/></p>
    {leaving && <p className="warning rounded-lg p-3">{t('You have removed this, but it is still in some places.')}</p>}
    {odd.map(place=><div key={place.folder} className="warning rounded-lg p-3 space-y-2"><p className="break-words">{words(place)}</p>
      <div className="actions"><button className="btn" disabled={!!busy} aria-label={nameOf('Leave it as it is',place.path)} onClick={()=>void run('release',async()=>changed((await api.releaseSkill(id,place.folder)).state))}>{t('Leave it as it is')}</button>
        {!leaving && <button className="btn" disabled={!!busy} aria-label={nameOf('Write it again',place.path)} onClick={()=>write([place.folder],place.state==='changed')}>{t('Write it again')}</button>}</div></div>)}
    <Disclosure title={t('Where it is: {places}',{places:places.filter(({state:now})=>now==='ok'||now==='theirs').map(({path})=>path).join(', ')||t('nowhere yet')})}>
      <ul className="divide-y">{places.map(({folder,path,state:now})=><li key={folder} className="py-2 space-y-1"><div className="flex items-center gap-2 flex-wrap"><code className="break-all">{path}</code><StatusPill tone={STATES[now][1]}>{t(STATES[now][0])}</StatusPill>
        {(now==='absent'||now==='taken') && !leaving && <button className="btn ml-auto" aria-label={nameOf('Add',path)} onClick={()=>write([folder])}>{t('Add')}</button>}
        {now==='ok' && <button className="btn ml-auto" aria-label={nameOf('Take out',path)} onClick={()=>ask({request:{action:'remove',id,folders:[folder]}})}>{t('Take out')}</button>}</div>
        {clis(folder) && <p className="muted">{t('Read by {names}',{names:clis(folder)!})}</p>}</li>)}</ul>
      {item.notes.map(note=><p key={note.message} className="muted">{said(note)}</p>)}
    </Disclosure>
    {newest && <p ref={focusOnce} tabIndex={-1} role="status" className="outline-none">{t('There is nothing newer.')}</p>}
    {error && <p role="alert">{error}</p>}
    <div className="actions">
      <button className="btn" disabled={!!busy} aria-label={t('Remove')+': '+name} onClick={()=>ask({request:{action:'remove',id}})}>{t('Remove')}</button>
      {!leaving && <button className="btn" disabled={!!busy} aria-label={t('Look for an update')+': '+name} onClick={()=>void run('check',async()=>{ setNewest(false); const skill = await check(); if (skill) ask({request:{action:'update',id,skill},again:check}); else setNewest(true) })}>{t(busy==='check'?'Looking…':'Look for an update')}</button>}
      {!!missing.length && !leaving && <button className="btn" disabled={!!busy} onClick={()=>write(missing)}>{t('Add to {places}',{places:missing.map(folder=>clis(folder)).join(', ')})}</button>}</div>
  </article>
}

function Found({state,changed}:{state:SkillsState; changed:(state:SkillsState)=>void}) {
  const api = useApi(), {t} = useI18n(), said = useSaid(), {busy,error,run} = useAction()
  return <Disclosure title={t('Skills that your CLIs have already: {count}',{count:state.found.length})}>
    <p className="muted">{t('Take one into Solum to bring it to your other CLIs. Where it is now, it stays yours, and Solum does not change it there.')}</p>
    <ul className="divide-y">{state.found.map(({path,name,description,also,clis,problem})=><li key={path} className="py-3 space-y-1">
      <div className="flex items-center gap-2 flex-wrap"><strong className="break-all">{name}</strong><span className="muted">{clis.join(', ')}</span>
        {!problem && <button className="btn ml-auto" disabled={!!busy} aria-label={t('Take it in')+': '+name} onClick={()=>void run('take',async()=>changed((await api.takeSkill(path)).state))}>{t('Take it in')}</button>}</div>
      {description && <p>{description}</p>}{[path,...also].map(one=><p key={one} className="muted break-all">{one}</p>)}{problem && <p className="muted">{said(problem)}</p>}
    </li>)}</ul>
    {error && <p role="alert">{error}</p>}
  </Disclosure>
}

function Add({state,done}:{state:SkillsState; done:(changed:Changed)=>void}) {
  const api = useApi(), {t} = useI18n(), {busy,error,run} = useAction(), [text,setText] = useState(''), [found,setFound] = useState<SkillFinds>(), [wanted,setWanted] = useState<Wanted>(), [back,setBack] = useState(false)
  const look = async (source:SkillSource) => { const again = async () => (await api.lookAtSkill(source)).skill; setWanted({request:{action:'install',skill:await again(),folders:state.folders.filter(({chosen,same})=>chosen&&!same).map(({id})=>id)},again}) }
  const find = () => run('find',async()=>{
    setFound(undefined)
    const {found} = await api.findSkills(text.trim())
    // The path from the top of the repository, or from the folder.
    if (found.paths.length===1) await look({...found.source,path:found.paths[0]}); else setFound(found)
  })
  if (wanted) return <div className="card"><Preview wanted={wanted} folders={state.folders} cancel={()=>{ setBack(true);setWanted(undefined) }} done={done}/></div>
  return <div className="space-y-3">
    <form className="flex gap-2 flex-wrap" onSubmit={event=>{ event.preventDefault(); void find() }}>
      <input className="field flex-1 min-w-52" autoFocus={back} aria-label={t('Address on GitHub, or a folder on this computer')} placeholder={'https://github.com/owner/skills'} spellCheck={false} value={text} readOnly={!!busy} onChange={event=>setText(event.target.value)}/>
      <button className="btn" disabled={!!busy||!text.trim()}><Search/>{t(busy?'Looking…':'Continue')}</button></form>
    <p className="muted">{t('The address of a repository, of a folder in it or of a SKILL.md, or the whole path of a folder on this computer. Solum asks GitHub without a sign-in, so only for what is public. Nobody has checked what others publish there.')}</p>
    {error && <p role="alert">{error}</p>}
    {found && <div className="space-y-2"><p ref={focusOnce} tabIndex={-1} role="status" className="outline-none">{t('There are several skills. Choose one.')} {found.more && t('Only the first {count} are listed.',{count:found.paths.length})}</p>
      <ul className="card divide-y">{found.paths.map(path=>{ const name = path||found.source.ref; return <li key={path} className="py-2 flex items-center gap-3"><code className="min-w-0 flex-1 break-all">{name}</code>
        <button type="button" className="btn" disabled={!!busy} aria-label={t('Choose {item}',{item:name})} onClick={()=>void run('look',()=>look({...found.source,path}))}>{t('Choose')}</button></li> })}</ul></div>}
  </div>
}

/** One list of skills for every CLI on this computer. */
export function SkillsPanel({focus}:{focus:(options?:FocusOptions)=>void}) {
  const api = useApi(), {t} = useI18n()
  const [state,setState] = useState<SkillsState>(), [failed,setFailed] = useState(''), [tab,setTab] = useState<'installed'|'add'>('installed'), [wanted,setWanted] = useState<Wanted>(), [results,setResults] = useState<SkillResult[]>([])
  useEffect(()=>{
    let here = true
    const read = () => api.skills().then(({state})=>{ if (here) { setState(state); setFailed('') } },failure=>{ if (here) setFailed(errorMessage(failure)) })
    void read()
    // The folders can be changed elsewhere while this is open.
    const stopFocus = onWindowFocus(read)
    return ()=>{ here = false;stopFocus() }
  },[api])
  const done = ({results,state}:Changed) => { setState(state);setResults(results);setWanted(undefined);setTab('installed') }
  // What was pressed is gone after it, and a keyboard would start at the top of the window again.
  const changed = (next:SkillsState) => { setState(next);setResults([]);focus({preventScroll:true}) }
  return <>
    <p className="muted">{t('Install a skill once, for all CLIs on this computer. A skill is a folder with instructions for an AI, and some have programs in it. Solum’s own chat does not use skills yet.')}</p>
    {failed && <p role="alert">{failed}</p>}
    {state && <>
      <SegmentedControl label={t('Skills')} value={tab} options={[{value:'installed',label:t('Installed')},{value:'add',label:t('Add')}] as const} onChange={next=>{ setTab(next);setWanted(undefined);setResults([]) }}/>
      <Results results={results}/>
      {tab==='add' ? <Add state={state} done={done}/> : wanted ? <div className="card"><Preview key={JSON.stringify(wanted.request)} wanted={wanted} folders={state.folders} cancel={()=>{ setWanted(undefined);focus() }} done={done}/></div> : <>
        {state.items.length ? <div className="grid md:grid-cols-2 gap-4 items-start">{state.items.map(item=><Installed key={item.id} item={item} state={state} ask={next=>{ setResults([]);setWanted(next) }} changed={changed}/>)}</div>
          : <EmptyState icon={<BookOpen/>} title={t('No skills installed yet')} description={t('Paste the address of a skill on GitHub, or give a folder.')} action={<button className="btn" onClick={()=>{ setTab('add');focus() }}>{t('Add a skill')}</button>}/>}
        {!!state.found.length && <Found state={state} changed={changed}/>}
      </>}
    </>}
  </>
}
