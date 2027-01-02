import { useState } from 'react'
import { type AddedEntry, type Place, type PlaceKind, type RemovalStep, type StoredPlaces, type TakenEntry } from '../api'
import { useApi } from '../workspace'
import { formatNumber, useI18n, type MessageKey } from '../i18n'
import { errorText } from '../i18n/said'
import { EXPORT_FIELD } from './ExportPanel'
import { formatBytes } from './StoragePanel'
import { CopyText, Disclosure, memoryNames, useAction } from './ui'

const kinds: Record<PlaceKind,MessageKey> = {
  workspace:'The workspace, with everything that you have in Solum',
  other_workspace:'Another workspace of Solum. Open it in Solum to see what belongs to it.',
  backups:'Backups of this workspace',
  unfinished_backups:'Backups that were cut off. Keep them while another Solum could be writing one.',
  app_data:'What the system keeps for the app, such as its window, its cache and its preferences',
  ai_accounts:'Folders of the {count} accounts that you have added for your AI programs, with their logins. Every workspace of yours uses them. Remove them in Settings under Models first, so that each program signs out.',
  temporary:'Temporary folders',
  memory_notes:'Notes of Solum in the memory folder {name}: proposals, and what pages were before. The pages stay. Keep this when another Solum uses the folder.',
  memory:'Your memory folder {name}',
  plugin:'The folder of the plugin {name}',
  forest_agent:'Solum is an agent of this forest, with the name {name}. What it has brought there stays.',
  keychain:'Passwords of messengers and tool servers in this keychain: {count}. Disconnecting them in Connections deletes them. What is left is in Keychain Access under com.solum.credentials, after you have quit Solum.',
  extension_file:'A file or folder of another program that Solum has added an extension to. Your own settings in it stay. What Solum has added there is in the list of its own above.',
  sync:'The files of this device in the sync folder. Your other devices read them there. Better turn sync off in Settings first, which can remove them.',
  app_before:'What an update has left beside the app, such as the version from before. It is only for the way back.',
  program:'The program that runs now. Remove the app, or the folder that you have installed it from, in the way that you have put it there.',
}
const parts: Record<NonNullable<Place['parts']>[number]['kind'],MessageKey> = {
  database:'Records, chats, settings and logs', files:'Attached files and recordings', memory:'Memory in the workspace', passwords:'Passwords and tokens of messengers and tool servers',
  before_restore:'What a restore has set aside, or has ready', upkeep:"Files for Solum's own work",
}
const byHand = (platform:string):MessageKey => platform==='darwin' ? 'In Finder, press Shift+Command+G to open a folder by its path, and Shift+Command+Period to see names that begin with a dot.'
  : platform==='win32' ? 'In Explorer, paste the path of a folder into the address bar to open it.' : 'In most file managers, Ctrl+L opens a folder by its path, and Ctrl+H shows names that begin with a dot.'

/** A name can have a line break in it, and would add a line of its own to the plan. */
const inOneLine = (text:string) => text.replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu,'\ufffd')

/** What this window has stored itself. solumd cannot see it. */
function ofThisWindow() {
  try {
    const own = Object.keys(window.localStorage).filter(key=>key.startsWith('solum.'))
    return {count:own.length,bytes:own.reduce((sum,key)=>sum+key.length+(window.localStorage.getItem(key)?.length??0),0)}
  } catch { return {count:0,bytes:0} }
}

/** Shows where Solum has something and what the user can do about it. Nothing in here, or in solumd behind it, removes any of that. Only what Solum has put into other programs goes, with a button of its own. */
export function RemovalPanel({workspace}:{workspace:string}) {
  const api = useApi()
  const {t,locale} = useI18n(), because = ({message,text}:AddedEntry['notes'][number]) => errorText(message,text,locale)
  const [list,setList] = useState<StoredPlaces>()
  const [chosen,setChosen] = useState<string[]>([])
  const [steps,setSteps] = useState<RemovalStep[]>()
  const [taken,setTaken] = useState<TakenEntry[]>()
  const {run,busy,error} = useAction()
  const count = (value:number) => formatNumber(locale,value), size = (value:number) => formatBytes(locale,value), names = (all:string[]) => all.map(inOneLine).join(', ')
  const can = ({owner,items}:Place) => owner==='solum'&&items.length>0
  const window_ = ofThisWindow(), inApp = '__TAURI_INTERNALS__' in window

  const load = async() => {
    // A choice was for the list that it was made in.
    setList(undefined); setChosen([]); setSteps(undefined)
    setList(await api.places())
  }
  const look = () => run('look',async()=>{ setTaken(undefined); await load() })
  const takeOut = () => run('take',async()=>{
    setTaken(undefined)
    try { setTaken(await api.takeOutAdded(workspace,list!.added.digest)) }
    // The yes was for another list. This is the one of now, for a new one.
    catch (failure) { if ((failure as {status?:number}).status===409) await load(); throw failure }
    await load()
  })
  const plan = () => run('plan',async()=>{ setSteps(undefined); setSteps(await api.planRemoval(workspace,list!.digest,list!.places.map(({id})=>id).filter(id=>chosen.includes(id)))) })
  const toExport = () => {
    const field = document.getElementById(EXPORT_FIELD)
    field?.scrollIntoView?.({block:'center'}); field?.focus()
  }

  const title = ({kind,name,count:saved}:Place) => t(kinds[kind],saved!==undefined?{count:count(saved)}:name===undefined?undefined:{name:kind==='memory'||kind==='memory_notes'?memoryNames[name as keyof typeof memoryNames]:name})
  const heading = (place:Place) => <>{title(place)}{place.bytes>0 && <span className="muted"> · {size(place.bytes)}</span>}</>
  const about = (place:Place) => <>
    <p className="muted break-all">{place.path}</p>
    {place.leadsTo && <p className="muted wrap-anywhere">{t('It is a link to {path}.',{path:place.leadsTo})}</p>}
    {!place.there && <p className="muted">{t('It is not there now, such as on a disk that is not connected.')}</p>}
    {place.parts && <ul className="muted">{place.parts.map(part=><li key={part.kind}>{t(parts[part.kind])}: {size(part.bytes)}</li>)}</ul>}
    {place.kind==='backups' && place.items.length>0 && <p className="muted break-all">{names(place.items.map(({path})=>path.split(/[\\/]/).pop()!))}</p>}
    {!!place.encrypted && <p>{t('Encrypted ones among them: {count}. Each opens only with the passphrase that was set when it was made. Without that, nobody can open it, and Solum cannot either.',{count:count(place.encrypted)})}</p>}
    {place.stays && <p className="wrap-anywhere">{t("Not Solum's, or connected by you, so it stays: {names}",{names:names(place.stays)})}</p>}
    {place.unsure && <p className="wrap-anywhere">{t('Not sure whose, so it stays: {names}',{names:names(place.unsure)})}</p>}
    {!!place.others && <p className="muted">{t('Backups of other workspaces or that cannot be read, which stay: {count}',{count:count(place.others)})}</p>}
  </>

  const going = list?.added.entries.filter(({goes})=>goes)??[], staying = list?.added.entries.filter(({goes})=>!goes)??[]
  const called = ({kind,name,programs}:Pick<AddedEntry,'kind'|'name'|'programs'>) => kind==='server' ? t('MCP server {name} in {programs}',{name,programs:programs.join(', ')})
    : programs.length ? t('Skill {name}, which these read: {programs}',{name,programs:programs.join(', ')}) : t('Skill {name}. No program on this computer reads it now.',{name})
  const added = (entry:AddedEntry) => <li key={entry.kind+entry.file+entry.name} className="space-y-1"><p className="break-words">{called(entry)}</p><p className="muted break-all">{entry.file}</p>
    {entry.commands?.map(command=><p key={command} className="muted wrap-anywhere">{t('Solum runs this for it: {command}',{command})}</p>)}
    {entry.notes.map(note=><p key={note.message} className="break-words">{because(note)}</p>)}</li>

  /** In the order in which they have to happen. */
  const said = steps && list ? [
    {text:t('Make sure that you have an export or a backup of what you want to keep, outside of these folders, and that you can open it.')},
    // Also when they stay: the plan can take everything else, and then they are all that is left.
    ...(list.places.some(({encrypted})=>encrypted) ? [{text:t('If you count on an encrypted backup, make sure that you have the passphrase that was set when it was made. Without that, nobody can open it, and Solum cannot either.')}] : []),
    ...(steps.some(({kind})=>kind==='workspace')&&list.places[0]?.parts?.some(({kind})=>kind==='passwords')
      ? [{text:t('Disconnect messengers and remove tool servers in Connections. That deletes their saved passwords. At the service itself, a password or token still works until you change it there.')}] : []),
    ...(going.length ? [{text:t('Take out what Solum has added to other programs, with the button here. Without this workspace, nothing tells the entries of Solum from yours.')}] : []),
    {text:t('Quit Solum, solumd, and the agents that use solum-mcp.')},
    ...steps.flatMap(({folders,stays:left=[],unsure=[],commands})=>{ const stays = [...left,...unsure]; return folders.map(({from,names:all},index)=>({
      text:t('Open {folder} and move this to the trash:',{folder:inOneLine(from)}), names:all.map(inOneLine),
      ...(index===0&&stays.length&&{stays:t('Leave this where it is: {names}',{names:names(stays)})}), ...(index===0&&commands&&{commands}),
    })) }),
    {text:t('Look into the trash, and empty it when you are sure. Until then, your text and the passwords are still in it.')},
  ] as {text:string;names?:string[];stays?:string;commands?:string[]}[] : undefined
  const asText = said && [...said.map(({text,names:all,stays,commands},index)=>[`${index+1}. ${text}`,...(all??[]).map(name=>`   - ${name}`),...(stays?[`   ${stays}`]:[]),...(commands?[`   ${t('Or with this command, which moves it to the trash too:')}`,...commands.map(command=>`   ${command}`)]:[])].join('\n')),
    '',t(byHand(list!.platform))].join('\n')

  return <div className="space-y-3 p-4">
    <p>{t('Shows every place on this computer where this Solum has stored something, and how to remove it. Solum deletes none of that. You move things to the trash yourself, after you have quit Solum. Only what it has added to other programs, it takes out itself when you say so.')}</p>
    <div className="flex flex-wrap items-center gap-3"><span>{t('Take your data with you first.')}</span><button type="button" className="btn" onClick={toExport}>{t('Go to the export')}</button></div>
    <div className="actions"><button type="button" className="btn" disabled={!!busy} onClick={()=>void look()}>{t(busy==='look'?'Looking…':list?'Look again':'Look for everything')}</button></div>
    {error && <p role="alert">{error}</p>}
    {taken && <div role="status" className="space-y-2">
      {taken.some(({ok})=>ok) && <p className="break-words">{t('Taken out: {names}',{names:taken.filter(({ok})=>ok).map(called).join('; ')})}</p>}
      {taken.filter(({ok})=>!ok).map(entry=><p key={entry.kind+entry.file+entry.name} className="warning rounded-lg p-3 break-words">{t('Not taken out: {entry}. {reason}',{entry:called(entry),reason:entry.problem?because(entry.problem):t('Failed')})}</p>)}
      {taken.some(({copy})=>copy) && <Disclosure title={t('How the files were before')}><ul className="space-y-1">{taken.flatMap(({copy})=>copy??[]).map(copy=><li key={copy} className="muted break-all">{copy}</li>)}</ul></Disclosure>}</div>}
    {list && <>
      {list.added.entries.length>0 && <section aria-label={t('What Solum has added to other programs')} className="space-y-2">
        <p>{t('What Solum has added to other programs')}</p>
        {going.length>0 && <><ul className="space-y-2">{going.map(added)}</ul>
          <p className="muted">{t('The button takes out exactly these. Everything else in the files stays as it is, and Solum keeps its own list and a copy of each settings file in the workspace.')}</p>
          <div className="actions"><button type="button" className="btn" disabled={!!busy} onClick={()=>void takeOut()}>{t(busy==='take'?'Taking them out…':'Take all of these out')}</button></div></>}
        {staying.length>0 && <><p>{t('Solum does not touch these, for the reason that is given:')}</p><ul className="space-y-2">{staying.map(added)}</ul></>}</section>}
      <fieldset className="space-y-3" disabled={!!busy}><legend>{t('From Solum. Choose what you want to remove.')}</legend>
        {list.places.filter(can).map((place,index)=><div key={place.id}>
          <label className="flex items-start gap-2"><input type="checkbox" className="mt-1" checked={chosen.includes(place.id)} aria-describedby={`removal-place-${index}`}
            onChange={event=>{ setSteps(undefined); setChosen(event.target.checked?[...chosen,place.id]:chosen.filter(id=>id!==place.id)) }}/><span className="min-w-0">{heading(place)}</span></label>
          <div id={`removal-place-${index}`} className="ps-6 space-y-1">{about(place)}</div></div>)}</fieldset>
      {window_.count>0 && <p>{inApp ? t('This window: {count} settings such as the language and the colors, {size}. They are in the folders of the app.',{count:count(window_.count),size:size(window_.bytes)})
        : t('This browser: {count} settings such as the language and the colors, {size}. To remove them, delete the data of {address} in the settings of the browser.',{count:count(window_.count),size:size(window_.bytes),address:location.origin})}</p>}
      {list.places.some(place=>!can(place)) && <section aria-label={t('Yours, or not for this list to remove. All of this stays.')} className="space-y-2">
        <p>{t('Yours, or not for this list to remove. All of this stays.')}</p>
        <ul className="space-y-2">{list.places.filter(place=>!can(place)).map(place=><li key={place.id} className="space-y-1"><p>{heading(place)}</p>{about(place)}</li>)}</ul></section>}
      <p>{t('Solum is a login item only if you turned on Launch at login in Settings, General; turn it off there first. It has changed no configuration of other programs except when you added or removed an extension; the files it has written are listed here. A shortcut that works in every app is there only if you turned it on, and only while Solum runs.')}</p>
      <p className="muted">{t('What Solum cannot know: exports and copies that you have saved elsewhere, backups in a folder that you have used before, other programs in which you have entered Solum yourself, such as with its address {address}, what programs that Solum has started keep for themselves, such as Claude Code, Codex or tool servers, and what you have allowed Solum in the settings of the system, such as the microphone.',{address:list.mcp})}</p>
      <div className="actions"><button type="button" className="btn primary" disabled={!!busy||!chosen.length} onClick={()=>void plan()}>{t('Show the plan')}</button></div>
    </>}
    {said && <section className="card space-y-3" aria-label={t('Prepare to remove Solum')}>
      <p role="status">{t('Your plan. Solum does none of this. Copy it, because you need it when Solum is closed.')}</p>
      <ol className="list-decimal ps-5 space-y-2">{said.map(({text,names:all,stays,commands},index)=><li key={index} className="break-words">{text}
        {all && <ul className="break-all">{all.map(name=><li key={name}><code>{name}</code></li>)}</ul>}
        {stays && <p>{stays}</p>}
        {commands && <><p className="muted">{t('Or with this command, which moves it to the trash too:')}</p>{commands.map(command=><CopyText key={command} text={command}/>)}</>}</li>)}</ol>
      <p className="muted">{t(byHand(list!.platform))}</p>
      <h4>{t('The whole plan as text')}</h4>
      <CopyText words text={asText!}/>
    </section>}
  </div>
}
