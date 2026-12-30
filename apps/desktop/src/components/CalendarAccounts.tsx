import { useEffect, useId, useState } from 'react'
import { CalendarSync } from 'lucide-react'
import { type CalendarAccountInfo, type TaskListChange, type TaskListInfo } from '../api'
import { errorText } from '../i18n/said'
import { useApi } from '../workspace'
import { useI18n } from '../i18n'
import { StatusPill, Toggle, errorMessage, stamp, useAction } from './ui'

/** How often the app looks while a calendar is being read. */
const LOOK_MS = 1500
/** How many deleted tasks are asked about at once. Each has its own answer. */
const ASKED = 5

function AddCalendar({added}:{added:(account:CalendarAccountInfo)=>void}) {
  const api = useApi(), {t} = useI18n(), group = useId()
  const [open,setOpen] = useState(false), [kind,setKind] = useState<'ics'|'caldav'>('ics')
  const [address,setAddress] = useState(''), [username,setUsername] = useState(''), [password,setPassword] = useState('')
  const {busy,error,run,clear} = useAction(), account = kind==='caldav'
  if (!open) return <div><button className="btn" onClick={()=>setOpen(true)}>{t('Add a calendar')}</button></div>
  const close = () => { setAddress('');setUsername('');setPassword('');clear();setOpen(false) }
  return <form className="card space-y-3" aria-label={t('Add a calendar')} onSubmit={e=>{ e.preventDefault();void run('add',async()=>{
    const {account:made} = await api.addCalendar({kind,address:address.trim(),...(account&&{username:username.trim(),password})})
    close();added(made)
  }) }}>
    <h3>{t('Add a calendar')}</h3>
    <fieldset className="flex gap-4 flex-wrap" disabled={!!busy}>
      {(['ics','caldav'] as const).map(value=><label key={value} className="flex items-center gap-2"><input type="radio" name={group} checked={kind===value} onChange={()=>{ setKind(value);setPassword('');clear() }}/>{t(value==='ics'?'A calendar by its address':'An account with calendars')}</label>)}
    </fieldset>
    <label className="block space-y-1"><span>{t(account?'Server or mail address':'Address of the calendar')}</span>
      <input className="field" required spellCheck={false} autoComplete="off" value={address} disabled={!!busy} placeholder={account?'caldav.icloud.com':'https://example.com/calendar.ics'} onChange={e=>setAddress(e.target.value)}/></label>
    {account && <>
      <label className="block space-y-1"><span>{t('Name at the server')}</span><input className="field" required spellCheck={false} autoComplete="off" value={username} disabled={!!busy} onChange={e=>setUsername(e.target.value)}/></label>
      <label className="block space-y-1"><span>{t('Password for apps')}</span><input className="field" required type="password" autoComplete="off" value={password} disabled={!!busy} onChange={e=>setPassword(e.target.value)}/></label>
    </>}
    <p className="muted">{t(account?'For iCloud, write caldav.icloud.com, for Fastmail caldav.fastmail.com, and for Nextcloud the address of your server. Make a password for one app there, and do not use your main one. Solum keeps it apart from your data and sends it only to this server.'
      :'Google, Outlook and many other calendars have an address that ends in .ics or begins with webcal. Whoever has it can read the calendar, so Solum keeps it like a password.')}</p>
    <div className="actions"><button type="button" className="btn" disabled={!!busy} onClick={close}>{t('Cancel')}</button>
      <button className="btn" disabled={!!busy||!address.trim()||(account&&(!username.trim()||!password))}>{t(busy?'Looking':'Connect')}</button></div>
    {error && <p role="alert">{error}</p>}
  </form>
}

/** One list of tasks. That Solum reads it, that it writes to it, and that new tasks go there are three choices, and each is off at first. */
function TaskList({list,busy,change}:{list:TaskListInfo; busy:boolean; change:(what:TaskListChange)=>void}) {
  const {t} = useI18n(), {name} = list
  const tick = (label:string,checked:boolean,set:(on:boolean)=>void,off=false) => <label className="flex items-center gap-2 ml-6"><input type="checkbox" checked={checked} disabled={off} onChange={e=>set(e.target.checked)}/><span className="break-words min-w-0">{label}</span></label>
  return <div className="space-y-1" role="group" aria-label={name}>
    <label className="flex items-center gap-2"><input type="checkbox" checked={list.chosen} disabled={busy} onChange={e=>change({chosen:e.target.checked})}/>
      <span className="break-words min-w-0">{name}</span>{!!list.tasks && <span className="muted">{t('Tasks: {count}',{count:list.tasks})}</span>}</label>
    {list.chosen && <>
      {tick(t('Write my changes to this list'),list.writes&&!list.readonly,writes=>change({writes}),busy||list.readonly)}
      {list.readonly && <p className="muted ml-6">{t('The server only lets you read this list.')}</p>}
      {list.writes && !list.readonly && tick(t('Put new tasks into this list'),list.takesNew,takesNew=>change({takesNew}),busy)}
      {!!list.onlyRead && <p className="muted">{t('Tasks that Solum only reads, such as ones that repeat: {count}. What you change in them stays here.',{count:list.onlyRead})}</p>}
      {!!list.unread && <p className="muted">{t('Tasks that Solum could not read: {count}. What was here of them stays as it was.',{count:list.unread})}</p>}
      {!!list.withheld && <p className="muted">{t('Tasks that your exclusion rules keep out, or whose notes they keep out: {count}',{count:list.withheld})}</p>}
      {!!list.refused && <p className="muted">{t('Changes that the server did not accept: {count}. They stay here.',{count:list.refused})}</p>}
      {!!list.missing && <div role="status" className="warning rounded-lg p-3 space-y-2"><p>{t('{count} tasks are missing at the server all at once. Solum has changed nothing here and writes nothing there until you say what to do, or until they are there again.',{count:list.missing})}</p>
        <div className="actions"><button type="button" className="btn" disabled={busy} onClick={()=>change({missing:'keep'})}>{t('Keep them here')}</button>
          <button type="button" className="btn" disabled={busy} onClick={()=>change({missing:'trash'})}>{t('Move them to the trash')}</button></div></div>}
      {list.asks.slice(0,ASKED).map(({id,title})=><div key={id} role="group" aria-label={title} className="space-y-1"><p className="break-words">{t('You deleted “{title}” here. It is still in this list.',{title})}</p>
        <div className="actions"><button type="button" className="btn" disabled={busy} onClick={()=>change({task:id,there:'keep'})}>{t('Leave it there')}</button>
          <button type="button" className="btn danger" disabled={busy} onClick={()=>change({task:id,there:'delete'})}>{t('Delete it there too')}</button></div></div>)}
      {list.asks.length>ASKED && <p className="muted">{t('And {count} more',{count:list.asks.length-ASKED})}</p>}
    </>}
  </div>
}

function AccountCard({account,changed,removed}:{account:CalendarAccountInfo; changed:(account:CalendarAccountInfo)=>void; removed:()=>void}) {
  const api = useApi(), {t,locale} = useI18n(), {busy,error,run} = useAction(), {problem,calendars,taskLists} = account
  const [leaving,setLeaving] = useState(false), [secret,setSecret] = useState<string>()
  const change = (key:string,what:Parameters<typeof api.changeCalendar>[1]) => run(key,async()=>changed((await api.changeCalendar(account.id,what)).account))
  const chosen = [...calendars,...taskLists].filter(one=>one.chosen), sum = (field:'events'|'unread'|'withheld') => calendars.reduce((all,one)=>all+one[field],0), subscription = account.kind==='ics'
  const remove = (records:'keep'|'trash') => run('remove',async()=>{ await api.removeCalendar(account.id,records);removed() })
  return <article className="card space-y-3" aria-label={account.name}>
    <div className="flex items-center gap-2 flex-wrap"><CalendarSync className="text-accent"/><h3 className="break-words min-w-0">{account.name}</h3>
      <StatusPill tone={!account.enabled?'neutral':problem?'destructive':'success'}>{t(!account.enabled?'Off':account.running?'Reading':problem?.signIn?'Sign-in needed':problem?'Did not answer':'Connected')}</StatusPill>
      <span className="ml-auto"><Toggle label={t('Read the calendars of {name}',{name:account.name})} checked={account.enabled} disabled={!!busy} onChange={enabled=>void change('switch',{enabled})}/></span></div>
    <p className="muted break-all">{[account.host,account.username].filter(Boolean).join(' · ')}</p>
    {problem && <div role="status" className="warning rounded-lg p-3 space-y-1"><p>{errorText(problem.error,problem.errorText,locale)}</p>
      {account.enabled && account.nextAt && <p>{t('Solum tries again at {time}.',{time:stamp(account.nextAt,locale)})}</p>}</div>}
    {!subscription && <fieldset className="space-y-1" disabled={!!busy}><legend className="mb-1">{t('Calendars that Solum reads')}</legend>
      {calendars.map(one=><label key={one.id} className="flex items-center gap-2"><input type="checkbox" checked={one.chosen} onChange={e=>void change('choose',{calendar:one.id,chosen:e.target.checked})}/>
        <span className="break-words min-w-0">{one.name}</span>{!!one.events && <span className="muted">{t('Events: {count}',{count:one.events})}</span>}</label>)}
      {!calendars.length && <p className="muted">{t('There is no calendar with events in this account.')}</p>}
    </fieldset>}
    {!!taskLists.length && <fieldset className="space-y-2"><legend className="mb-1">{t('Task lists')}</legend>
      {taskLists.map(list=><TaskList key={list.id} list={list} busy={!!busy} change={what=>void change('tasks',{taskList:list.id,...what})}/>)}
    </fieldset>}
    {subscription && <p className="muted">{t('Events: {count}',{count:sum('events')})}</p>}
    {!!sum('unread') && <p className="muted">{t('Events that Solum could not read in full: {count}. What was here of them stays as it was.',{count:sum('unread')})}</p>}
    {!!sum('withheld') && <p className="muted">{t('Events that your exclusion rules keep out, or whose notes they keep out: {count}',{count:sum('withheld')})}</p>}
    {!!chosen.length && <p className="muted">{account.lastOk?t('Last read {time}',{time:stamp(account.lastOk,locale)}):t('Not read yet.')}</p>}
    {secret!==undefined && <form className="flex gap-2 flex-wrap" onSubmit={e=>{ e.preventDefault();void change('secret',subscription?{address:secret.trim()}:{password:secret}).then(ok=>{ if (ok) setSecret(undefined) }) }}>
      <input className="field" autoFocus required type={subscription?'text':'password'} spellCheck={false} autoComplete="off" aria-label={t(subscription?'Address of the calendar':'Password for apps')} value={secret} disabled={!!busy} onChange={e=>setSecret(e.target.value)}/>
      <button className="btn" disabled={!!busy||!secret.trim()}>{t('Save')}</button><button type="button" className="btn" disabled={!!busy} onClick={()=>setSecret(undefined)}>{t('Cancel')}</button></form>}
    {leaving ? <div role="group" aria-label={t('Remove {item}',{item:account.name})} className="space-y-2"><p>{t('Solum forgets this connection and its password. Nothing changes in the calendar itself. What should happen to the events and tasks that came from it?')}</p>
      <div className="actions"><button className="btn" disabled={!!busy} onClick={()=>setLeaving(false)}>{t('Cancel')}</button>
        <button className="btn" disabled={!!busy} onClick={()=>void remove('keep')}>{t('Keep them here')}</button>
        <button className="btn danger" disabled={!!busy} onClick={()=>void remove('trash')}>{t('Move them to the trash')}</button></div></div>
      : <div className="actions"><button className="btn" disabled={!!busy||!account.enabled||account.running||!chosen.length} onClick={()=>void run('sync',async()=>changed((await api.syncCalendar(account.id)).account))}>{t(account.running?'Reading':'Read now')}</button>
        {!subscription && <button className="btn" disabled={!!busy} onClick={()=>void run('look',async()=>changed((await api.lookForCalendars(account.id)).account))}>{t('Look for new calendars')}</button>}
        <button className="btn" disabled={!!busy} onClick={()=>setSecret('')}>{t(subscription?'Change the address':'Change the password')}</button>
        <button className="btn" disabled={!!busy} aria-label={t('Remove {item}',{item:account.name})} onClick={()=>setLeaving(true)}>{t('Remove')}</button></div>}
    {error && <p role="alert">{error}</p>}
  </article>
}

/** Calendars of other programs that Solum reads into One DB. */
export function CalendarAccounts() {
  const api = useApi(), {t} = useI18n()
  const [accounts,setAccounts] = useState<CalendarAccountInfo[]>(), [error,setError] = useState('')
  const reading = !!accounts?.some(({running})=>running)
  useEffect(()=>{
    let here = true
    const look = () => void api.calendars().then(({accounts})=>{ if (here) { setAccounts(accounts);setError('') } },failure=>{ if (here) setError(errorMessage(failure)) })
    look()
    // It ends by itself, and then the effect runs once more and the last look is the result.
    const timer = reading ? setInterval(look,LOOK_MS) : undefined
    return ()=>{ here = false;clearInterval(timer) }
  },[api,reading])
  const changed = (next:CalendarAccountInfo) => setAccounts(list=>list?.map(item=>item.id===next.id?next:item))
  return <section className="space-y-3">
    <h2>{t('Calendars')}</h2>
    <p className="muted">{t('Events of your other calendars come into One DB and stay up to date. Solum only reads them: what you change or delete here is not changed there.')}</p>
    <p className="muted">{t('An account can have task lists too. They come in as tasks. Solum changes something there only in a list where you have allowed it.')}</p>
    {error && <p role="alert">{error}</p>}
    <div className="grid md:grid-cols-2 gap-4 items-start">
      {accounts?.map(account=><AccountCard key={account.id} account={account} changed={changed} removed={()=>setAccounts(list=>list?.filter(({id})=>id!==account.id))}/>)}
      <AddCalendar added={account=>setAccounts(list=>[...list??[],account])}/>
    </div>
  </section>
}
