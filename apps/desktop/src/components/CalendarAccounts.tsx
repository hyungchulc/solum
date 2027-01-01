import { useEffect, useId, useState, type ReactNode } from 'react'
import { CalendarSync, X } from 'lucide-react'
import { type CalendarAccountInfo, type GoogleAccountDto, type MacCalendarInfo, type TaskListChange, type TaskListInfo, type TaskPlace } from '../api'
import { errorText } from '../i18n/said'
import { useApi } from '../workspace'
import { useLedHere } from '../openedConnection'
import { useI18n } from '../i18n'
import type { MessageKey } from '../i18n/locales/en'
import { usesManagedDaemon } from '../daemonConnection'
import { AppleConnections } from './AppleConnections'
import { GoogleAccountsPanel } from './GoogleAccountsPanel'
import { Disclosure } from './ui'
import { CalendarChanges } from './CalendarChange'
import { StatusPill, Toggle, errorMessage, stamp, useAction } from './ui'

/** How often the app looks while a calendar is being read. */
const LOOK_MS = 1500
/** So long the page of Google can stay open. */
const CONSENT_MS = 10*60_000
/** How many deleted tasks or events are asked about at once. Each has its own answer. */
const ASKED = 5
/** How many events that could not be read are named. */
const NAMED = 5

const MAC_CALENDARS = ['calendar','reminders'] as const

function AddCalendar({added,mac,workspaceKey}:{added:(account:CalendarAccountInfo)=>void; mac:boolean;workspaceKey:string}) {
  const api = useApi(), {t} = useI18n(), group = useId()
  const [open,setOpen] = useState(false), [kind,setKind] = useState<'ics'|'caldav'|'google'|'mac'>('ics'), [googles,setGoogles] = useState<GoogleAccountDto[]>(), [google,setGoogle] = useState('')
  const [address,setAddress] = useState(''), [username,setUsername] = useState(''), [password,setPassword] = useState('')
  const {busy,error,run,clear} = useAction(), account = kind==='caldav', signedIn = kind==='google', own = kind==='mac'
  // A saved Google account may have granted access to neither Calendar nor Tasks.
  const look = () => void run('look',async()=>{ const list = (await api.googleAccounts()).accounts.filter(({services})=>services.some(one=>['calendar','tasks'].includes(one.serviceId)&&one.enabled.read&&['authenticated','connected','error'].includes(one.state)));setGoogles(list);setGoogle(list[0]?.accountId??'') })
  if (!open) return <div><button className="btn" onClick={()=>setOpen(true)}>{t('Add a calendar')}</button></div>
  const close = () => { setAddress('');setUsername('');setPassword('');clear();setOpen(false) }
  return <div className="card space-y-3">
    <h3>{t('Add a calendar')}</h3>
    <fieldset className="flex gap-4 flex-wrap" disabled={!!busy}>
      {(['ics','caldav','google',...(mac?['mac'] as const:[])] as const).map(value=><label key={value} className="flex items-center gap-2"><input type="radio" name={group} checked={kind===value} onChange={()=>{ setKind(value);setPassword('');clear();if (value==='google') look() }}/>{t(value==='ics'?'A calendar by its address':value==='mac'?'Calendar and Reminders on this Mac':value==='google'?'A Google account':'An account with calendars')}</label>)}
    </fieldset>
    {signedIn && !!googles?.length && <label className="block space-y-1"><span>{t('Google account')}</span><select className="field" value={google} disabled={!!busy} onChange={e=>setGoogle(e.target.value)}>{googles.map(one=><option key={one.accountId} value={one.accountId}>{one.account?.account??one.accountId}</option>)}</select></label>}
    {signedIn && <div className="space-y-2">
      <GoogleAccountsPanel workspaceKey={workspaceKey} managed={usesManagedDaemon()} inline={!!googles&&!googles.length} initialService="calendar"/>
      <button type="button" className="btn" disabled={!!busy} onClick={look}>{t('Refresh accounts')}</button>
    </div>}
    {own && <AppleConnections services={MAC_CALENDARS}/>}
    <form className="space-y-3" aria-label={t('Add a calendar')} onSubmit={e=>{ e.preventDefault();void run('add',async()=>{
    const {account:made} = await api.addCalendar(kind==='mac'?{kind}:kind==='google'?{kind,accountId:google}:{kind,address:address.trim(),...(account&&{username:username.trim(),password})})
    close();added(made)
  }) }}>
    {!signedIn && !own && <label className="block space-y-1"><span>{t(account?'Server or mail address':'Address of the calendar')}</span>
      <input className="field" required spellCheck={false} autoComplete="off" value={address} disabled={!!busy} placeholder={account?'caldav.icloud.com':'https://example.com/calendar.ics'} onChange={e=>setAddress(e.target.value)}/></label>}
    {account && <>
      <label className="block space-y-1"><span>{t('Name at the server')}</span><input className="field" required spellCheck={false} autoComplete="off" value={username} disabled={!!busy} onChange={e=>setUsername(e.target.value)}/></label>
      <label className="block space-y-1"><span>{t('Password for apps')}</span><input className="field" required type="password" autoComplete="off" value={password} disabled={!!busy} onChange={e=>setPassword(e.target.value)}/></label>
    </>}
    <p className="muted">{t(own?'Allow access, then choose which calendars and reminder lists to read. You can turn on writing for each one separately.':signedIn?'Solum uses the sign-in that you made under Google Workspace. You choose each calendar and task list that it reads. Before it changes something there, Google asks you again.':account?'For iCloud, write caldav.icloud.com, for Fastmail caldav.fastmail.com, and for Nextcloud the address of your server. Make a password for one app there, and do not use your main one. Solum keeps it apart from your data and sends it only to this server.'
      :'Google, Outlook and many other calendars have an address that ends in .ics or begins with webcal. Whoever has it can read the calendar, so Solum keeps it like a password.')}</p>
    <div className="actions"><button type="button" className="btn" disabled={!!busy} onClick={close}>{t('Cancel')}</button>
      <button type="submit" className="btn" disabled={!!busy||(own?false:signedIn?!google:!address.trim())||(account&&(!username.trim()||!password))}>{t(busy?'Looking':'Connect')}</button></div>
    {error && <p role="alert">{error}</p>}
    </form>
  </div>
}

/** A list of tasks and a calendar have the same choices, in words of their own. */
const WORDS = {
  tasks: {
    count:'Tasks: {count}',tells:'Tell me when its tasks are due',write:'Write my changes to this list',readonly:'The server only lets you read this list.',add:'Put new tasks into this list',
    onlyRead:'Tasks that Solum only reads, such as ones that repeat: {count}. What you change in them stays here.',refused:'Changes that the server did not accept: {count}. They stay here.',
    missing:'{count} tasks are missing at the server all at once. Solum has changed nothing here and writes nothing there until you say what to do, or until they are there again.',asked:'You deleted “{title}” here. It is still in this list.',leave:'Leave it there',remove:'Delete it there too',
  },
  events: {
    count:'Events: {count}',tells:'Tell me before its events begin',write:'Write my changes to this calendar',readonly:'The server only lets you read this calendar.',add:'Put new events into this calendar',
    onlyRead:'Events that Solum never changes there by itself: {count}. They repeat, have guests or an organizer, or have something that Solum does not know. When you change one here, Solum asks what to do in the calendar.',refused:'Changes and new events that could not be written there: {count}. They stay here.',
    missing:'{count} events are missing at the server all at once. Solum has not taken them away here and writes nothing there until you say what to do, or until they are there again.',asked:'You deleted “{title}” here. It is still in this calendar.',leave:'Leave it in the calendar',remove:'Delete it in the calendar too',
  },
} as const satisfies Record<string,Record<string,MessageKey>>
/** What there is to know of a calendar or list of this Mac before it is chosen. */
function MacPlace({mac,name}:{mac:MacCalendarInfo; name:string}) {
  const {t} = useI18n(), {source,special,twice} = mac
  return <div className="muted ml-6 space-y-1">
    {special ? <p>{t(special==='birthdays'?'macOS makes this one from the birthdays in Contacts. It can only be read.':'This is a subscription. It can only be read.')}</p> : source && source!==name && <p className="break-words">{t('From {source}',{source})}</p>}
    {twice && <p role="status" className="break-words">{t(twice.sure?'It also comes in as “{name}” from {account}, so everything in it is here twice. Switch one of the two off.':'This looks like “{name}” from {account}, which Solum reads already. With both, everything in it is here twice.',{name:twice.name,account:twice.account})}</p>}
  </div>
}

type Choice = {chosen:boolean}|{tells:boolean}|{writes:boolean}|{takesNew:boolean}|{missing:'trash'|'keep'}|{asked:string;there:'delete'|'keep'}

/** That Solum reads it, that it tells when something in it is due, that it writes to it, and that new ones go there are choices of their own, and each is off at first. */
function Place({kind,place,count,busy,change,asks,children}:{kind:keyof typeof WORDS; /** Whether it can be written to is asked elsewhere on the card. */ asks?:boolean; place:Omit<TaskListInfo,'tasks'|'unread'|'withheld'|'places'>&{tells:boolean;mac?:MacCalendarInfo}; count:number; busy:boolean; change:(what:Choice)=>void; children?:ReactNode}) {
  const {t} = useI18n(), {name} = place, words = WORDS[kind]
  const tick = (label:string,checked:boolean,set:(on:boolean)=>void,off=false) => <label className="flex items-center gap-2 ml-6"><input type="checkbox" checked={checked} disabled={off} onChange={e=>set(e.target.checked)}/><span className="break-words min-w-0">{label}</span></label>
  return <div className="space-y-1" role="group" aria-label={name}>
    <label className="flex items-center gap-2"><input type="checkbox" checked={place.chosen} disabled={busy} onChange={e=>change({chosen:e.target.checked})}/>
      <span className="break-words min-w-0">{name}</span>{!!count && <span className="muted">{t(words.count,{count})}</span>}</label>
    {place.mac && <MacPlace mac={place.mac} name={name}/>}
    {place.chosen && <>
      {tick(t(words.tells),place.tells,tells=>change({tells}),busy)}
      {tick(t(words.write),place.writes&&!place.readonly,writes=>change({writes}),busy||place.readonly)}
      {place.readonly && !asks && !place.mac?.special && <p className="muted ml-6">{t(place.mac?'macOS only lets Solum read this one.':words.readonly)}</p>}
      {place.writes && !place.readonly && !place.mac && tick(t(words.add),place.takesNew,takesNew=>change({takesNew}),busy)}
      {!!place.onlyRead && <p className="muted">{t(words.onlyRead,{count:place.onlyRead})}</p>}
      {children}
      {!!place.refused && <p className="muted">{t(words.refused,{count:place.refused})}</p>}
      {!!place.missing && <div role="status" className="warning rounded-lg p-3 space-y-2"><p>{t(words.missing,{count:place.missing})}</p>
        <div className="actions"><button type="button" className="btn" disabled={busy} onClick={()=>change({missing:'keep'})}>{t('Keep them here')}</button>
          <button type="button" className="btn" disabled={busy} onClick={()=>change({missing:'trash'})}>{t('Move them to the trash')}</button></div></div>}
      {place.asks.slice(0,ASKED).map(({id,title})=><div key={id} role="group" aria-label={title} className="space-y-1"><p className="break-words">{t(words.asked,{title})}</p>
        <div className="actions"><button type="button" className="btn" disabled={busy} onClick={()=>change({asked:id,there:'keep'})}>{t(words.leave)}</button>
          <button type="button" className="btn danger" disabled={busy} onClick={()=>change({asked:id,there:'delete'})}>{t(words.remove)}</button></div></div>)}
      {place.asks.length>ASKED && <p className="muted">{t('And {count} more',{count:place.asks.length-ASKED})}</p>}
    </>}
  </div>
}

/** Which projects and saved views have their new tasks in this list, whichever list takes the others. */
function ListPlaces({list,places,busy,change}:{list:Pick<TaskListInfo,'places'>; places:TaskPlace[]; busy:boolean; change:(what:{place:string;on:boolean})=>void}) {
  const {t} = useI18n(), others = places.filter(one=>!list.places.some(({place})=>place===one.place)), name = ({kind,name}:TaskPlace) => t(kind==='project'?'Project: {name}':'View: {name}',{name})
  if (!others.length && !list.places.length) return null
  return <div className="ml-6 space-y-1">
    {!!others.length && <label className="block space-y-1"><span>{t('New tasks of these go here')}</span><select className="field" value="" disabled={busy} onChange={e=>change({place:e.target.value,on:true})}>
      <option value="">{t('Choose a project or a view…')}</option>{others.map(one=><option key={one.place} value={one.place}>{name(one)}</option>)}</select></label>}
    {!!list.places.length && <div className="flex flex-wrap gap-2">{list.places.map(one=><span key={one.place} className="chip break-words">{name(one)}<button type="button" disabled={busy} aria-label={t('Remove {name}',{name:one.name})} onClick={()=>change({place:one.place,on:false})}><X/></button></span>)}</div>}
  </div>
}

function TaskList({list,places,busy,change,asks}:{asks:boolean; list:CalendarAccountInfo['taskLists'][number]; places:TaskPlace[]; busy:boolean; change:(what:TaskListChange|{tells:boolean})=>void}) {
  const {t} = useI18n()
  return <Place kind="tasks" place={list} count={list.tasks} busy={busy} asks={asks} change={what=>change('asked' in what?{task:what.asked,there:what.there}:what)}>
    {list.writes && !list.readonly && !list.mac && <ListPlaces list={list} places={places} busy={busy} change={change}/>}
    {!!list.unread && <p className="muted">{t('Tasks that Solum could not read: {count}. What was here of them stays as it was.',{count:list.unread})}</p>}
    {!!list.withheld && <p className="muted">{t('Tasks that your exclusion rules keep out, or whose notes they keep out: {count}',{count:list.withheld})}</p>}
  </Place>
}

/** Reading at Google and changing something there are two consents. This is the second one, for the calendars or for the task lists, and it can be taken back here. */
function GoogleChanges({account,what,changed}:{account:CalendarAccountInfo; what:'events'|'tasks'; changed:(account:CalendarAccountInfo)=>void}) {
  const api = useApi(), {t,locale} = useI18n(), {busy,error,run} = useAction(), [waiting,setWaiting] = useState(false), {accountId='',[what]:on=false} = account.google??{}, service = what==='events'?'calendar':'tasks'
  useEffect(()=>{
    if (!waiting) return
    let here = true
    const end = Date.now()+CONSENT_MS, timer = setInterval(()=>void api.calendars().then(async({accounts})=>{
      if (!here) return
      if (!accounts.find(({id})=>id===account.id)?.google?.[what]) { if (Date.now()>end) setWaiting(false);return }
      here = false;clearInterval(timer)
      // Google has said yes. Which of them can be changed is asked once more.
      changed((await api.lookForCalendars(account.id)).account);setWaiting(false)
    }).catch(()=>{}),LOOK_MS)
    return ()=>{ here = false;clearInterval(timer) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[api,waiting,account.id,what])
  const ask = () => run('ask',async()=>{
    const {signIn:{address}} = await api.askGoogleForChanges(accountId,service)
    if (address && !await api.openDesktopLink(address,locale)) throw new Error(t('Solum could not open the page of Google.'))
    setWaiting(true)
  })
  const stop = () => run('stop',async()=>{ await api.endGoogleChanges(accountId,service);changed((await api.lookForCalendars(account.id)).account) })
  return <div className="space-y-1">
    <p className="muted">{t(what==='events'?(on?'Solum may change events at Google, where you allow it below. It changes only events that do not repeat.':'Solum may only read these calendars. Google asks you before it lets Solum change events.')
      :on?'Solum may change tasks at Google, where you allow it below. Google keeps only the day and no priority, so the time and the priority stay in Solum.':'Solum may only read these task lists. Google asks you before it lets Solum change tasks.')}</p>
    <div className="actions">{on?<button type="button" className="btn" disabled={!!busy} onClick={()=>void stop()}>{t(what==='events'?'Stop changing events at Google':'Stop changing tasks at Google')}</button>
      :<button type="button" className="btn" disabled={!!busy} onClick={()=>void ask()}>{t(what==='events'?'Ask Google to let Solum change events':'Ask Google to let Solum change tasks')}</button>}</div>
    {waiting && !on && <p role="status">{t('Say yes on the page of Google that has opened. Solum waits for it.')}</p>}
    {error && <p role="alert">{error}</p>}
  </div>
}

function AccountCard({account,places,changed,removed}:{account:CalendarAccountInfo; places:TaskPlace[]; changed:(account:CalendarAccountInfo)=>void; removed:()=>void}) {
  const api = useApi(), {t,locale} = useI18n(), {busy,error,run} = useAction(), {problem,calendars,taskLists} = account
  const [leaving,setLeaving] = useState(false), [secret,setSecret] = useState<string>()
  const change = (key:string,what:Parameters<typeof api.changeCalendar>[1]) => run(key,async()=>changed((await api.changeCalendar(account.id,what)).account))
  const chosen = [...calendars,...taskLists].filter(one=>one.chosen), sum = (field:'events'|'unread'|'withheld') => calendars.reduce((all,one)=>all+one[field],0), subscription = account.kind==='ics', mac = account.kind==='mac', called = mac?t('Calendar and Reminders on this Mac'):account.name
  // Some of them, so that the user can find them in the calendar.
  const unread = calendars.flatMap(one=>one.unreadNames).slice(0,NAMED)
  const remove = (records:'keep'|'trash') => run('remove',async()=>{ await api.removeCalendar(account.id,records);removed() })
  const led = useLedHere('calendar',account.id)
  return <article className="card space-y-3" aria-label={called} ref={led} tabIndex={-1}>
    <div className="flex items-center gap-2 flex-wrap"><CalendarSync className="text-accent"/><h3 className="break-words min-w-0">{called}</h3>
      <StatusPill tone={!account.enabled?'neutral':problem?'destructive':'success'}>{t(!account.enabled?'Off':account.running?'Reading':problem?.signIn?'Sign-in needed':problem?'Did not answer':'Connected')}</StatusPill>
      <span className="ml-auto"><Toggle label={t('Read the calendars of {name}',{name:called})} checked={account.enabled} disabled={!!busy} onChange={enabled=>void change('switch',{enabled})}/></span></div>
    {!mac && <p className="muted break-all">{[account.host,account.username].filter(Boolean).join(' · ')}</p>}
    {mac && <Disclosure title={t('Permissions')}><AppleConnections services={MAC_CALENDARS}/></Disclosure>}
    {mac && <p className="muted">{t('Solum changes what is there where you allow it below, and makes nothing new there. What repeats or has guests is only read.')}</p>}
    {problem && <div role="status" className="warning rounded-lg p-3 space-y-1"><p>{errorText(problem.error,problem.errorText,locale)}</p>
      {account.enabled && account.nextAt && <p>{t('Solum tries again at {time}.',{time:stamp(account.nextAt,locale)})}</p>}</div>}
    {!subscription && <fieldset className="space-y-2"><legend className="mb-1">{t('Calendars that Solum reads')}</legend>
      {account.google && !!calendars.length && <GoogleChanges account={account} what="events" changed={changed}/>}
      {calendars.map(one=><Place key={one.id} kind="events" place={one} count={one.events} busy={!!busy} asks={!!account.google&&!account.google.events} change={what=>void change('choose',{calendar:one.id,...('asked' in what?{event:what.asked,there:what.there}:what)})}>
        <CalendarChanges changes={one.changes} refresh={()=>void run('changes',async()=>{ const next = (await api.calendars()).accounts.find(({id})=>id===account.id);if (next) changed(next) })}/></Place>)}
      {!calendars.length && <p className="muted">{t('There is no calendar with events in this account.')}</p>}
    </fieldset>}
    {!!taskLists.length && <fieldset className="space-y-2"><legend className="mb-1">{t('Task lists')}</legend>
      {account.google && <GoogleChanges account={account} what="tasks" changed={changed}/>}
      {taskLists.map(list=><TaskList key={list.id} list={list} places={places} busy={!!busy} asks={!!account.google&&!account.google.tasks} change={what=>void change('tasks',{taskList:list.id,...what})}/>)}
    </fieldset>}
    {subscription && <p className="muted">{t('Events: {count}',{count:sum('events')})}</p>}
    {subscription && calendars.filter(one=>one.chosen).map(one=><label key={one.id} className="flex items-center gap-2"><input type="checkbox" checked={one.tells} disabled={!!busy} onChange={e=>void change('choose',{calendar:one.id,tells:e.target.checked})}/><span>{t(WORDS.events.tells)}</span></label>)}
    {!!sum('unread') && <p className="muted">{t('Events that Solum could not read in full: {count}. What was here of them stays as it was.',{count:sum('unread')})}</p>}
    {!!unread.length && <p className="muted break-words">{t('Such as: {list}',{list:unread.map(({title,date})=>[title&&`“${title}”`,date].filter(Boolean).join(' ')).join(', ')})}</p>}
    {!!sum('withheld') && <p className="muted">{t('Events that your exclusion rules keep out, or whose notes they keep out: {count}',{count:sum('withheld')})}</p>}
    {!!chosen.length && <p className="muted">{account.lastOk?t('Last read {time}',{time:stamp(account.lastOk,locale)}):t('Not read yet.')}</p>}
    {secret!==undefined && <form className="flex gap-2 flex-wrap" onSubmit={e=>{ e.preventDefault();void change('secret',subscription?{address:secret.trim()}:{password:secret}).then(ok=>{ if (ok) setSecret(undefined) }) }}>
      <input className="field" autoFocus required type={subscription?'text':'password'} spellCheck={false} autoComplete="off" aria-label={t(subscription?'Address of the calendar':'Password for apps')} value={secret} disabled={!!busy} onChange={e=>setSecret(e.target.value)}/>
      <button className="btn" disabled={!!busy||!secret.trim()}>{t('Save')}</button><button type="button" className="btn" disabled={!!busy} onClick={()=>setSecret(undefined)}>{t('Cancel')}</button></form>}
    {leaving ? <div role="group" aria-label={t('Remove {item}',{item:called})} className="space-y-2"><p>{t(mac?'Solum forgets which calendars and lists you have chosen. Nothing changes in Calendar and Reminders. What should happen to the events and tasks that came from there?':account.google?'Solum forgets these calendars and task lists. The sign-in at Google stays, and nothing changes there. What should happen to the events and tasks that came from it?':'Solum forgets this connection and its password. Nothing changes in the calendar itself. What should happen to the events and tasks that came from it?')}</p>
      <div className="actions"><button className="btn" disabled={!!busy} onClick={()=>setLeaving(false)}>{t('Cancel')}</button>
        <button className="btn" disabled={!!busy} onClick={()=>void remove('keep')}>{t('Keep them here')}</button>
        <button className="btn danger" disabled={!!busy} onClick={()=>void remove('trash')}>{t('Move them to the trash')}</button></div></div>
      : <div className="actions"><button className="btn" disabled={!!busy||!account.enabled||account.running||!chosen.length} onClick={()=>void run('sync',async()=>changed((await api.syncCalendar(account.id)).account))}>{t(account.running?'Reading':'Read now')}</button>
        {!subscription && <button className="btn" disabled={!!busy} onClick={()=>void run('look',async()=>changed((await api.lookForCalendars(account.id)).account))}>{t('Look for new calendars')}</button>}
        {!account.google && !mac && <button className="btn" disabled={!!busy} onClick={()=>setSecret('')}>{t(subscription?'Change the address':'Change the password')}</button>}
        <button className="btn" disabled={!!busy} aria-label={t('Remove {item}',{item:called})} onClick={()=>setLeaving(true)}>{t('Remove')}</button></div>}
    {error && <p role="alert">{error}</p>}
  </article>
}

/** Calendars of other programs that Solum reads into One DB, and writes to where the user has allowed it. */
export function CalendarAccounts({workspaceKey=''}:{workspaceKey?:string}) {
  const api = useApi(), {t} = useI18n()
  const [accounts,setAccounts] = useState<CalendarAccountInfo[]>(), [places,setPlaces] = useState<TaskPlace[]>([]), [error,setError] = useState(''), [mac,setMac] = useState(false)
  const put = (account:CalendarAccountInfo) => setAccounts(list=>[...(list??[]).filter(({id})=>id!==account.id),account])
  const reading = !!accounts?.some(({running})=>running)
  useEffect(()=>{
    let here = true
    const look = () => void api.calendars().then(({accounts,places=[],mac=false})=>{ if (here) { setAccounts(accounts);setPlaces(places);setMac(mac);setError('') } },failure=>{ if (here) setError(errorMessage(failure)) })
    look()
    // It ends by itself, and then the effect runs once more and the last look is the result.
    const timer = reading ? setInterval(look,LOOK_MS) : undefined
    return ()=>{ here = false;clearInterval(timer) }
  },[api,reading])
  // Each project and view has one list, so one that has it now takes it from the others.
  const changed = (next:CalendarAccountInfo) => { const taken = new Set(next.taskLists.flatMap(({places})=>places.map(({place})=>place)))
    setAccounts(list=>list?.map(item=>item.id===next.id?next:{...item,taskLists:item.taskLists.map(one=>({...one,places:one.places.filter(({place})=>!taken.has(place))}))})) }
  return <section className="space-y-3">
    <h2>{t('Calendars')}</h2>
    <p className="muted">{t('Events of your other calendars come into One DB and stay up to date. While Solum only reads a calendar, what you change in an event stays here, and is replaced once that very thing changes there. In an account, you can let Solum write your changes to a calendar, also the ones that you have made before.')}</p>
    <p className="muted">{t('An account can have task lists too. They come in as tasks. Solum changes something there only in a list where you have allowed it.')}</p>
    {error && <p role="alert">{error}</p>}
    <div className="grid md:grid-cols-2 gap-4 items-start">
      {accounts?.map(account=><AccountCard key={account.id} account={account} places={places} changed={changed} removed={()=>setAccounts(list=>list?.filter(({id})=>id!==account.id))}/>)}
      <AddCalendar workspaceKey={workspaceKey} added={put} mac={mac&&!accounts?.some(({kind})=>kind==='mac')}/>
    </div>
  </section>
}
