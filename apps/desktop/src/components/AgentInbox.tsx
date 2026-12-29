import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from 'react'
import { Cloud, Inbox } from 'lucide-react'
import type { InboxKind, InboxState, InboxTask, TunnelCheck } from '../api'
import { useApi } from '../workspace'
import { formatNumber, useI18n, type MessageKey } from '../i18n'
import { errorText } from '../i18n/said'
import { INBOX_SECRET, setupText, tunnelCommands } from '../../../../packages/core/src/adapters/agentInboxSetup'
import { SheetNotes, SheetPart, sheetPill } from './AgentSheet'
import { DirectiveWarning } from './DirectiveWarning'
import { CopyText, Disclosure, StatusPill, Toggle, errorMessage, stamp, useAction, type StatusTone } from './ui'

type Agent = InboxState['agents'][number]
type Door = InboxState['door']
/** Shows what solumd has answered. */
type Shown = (state:InboxState) => void
/** The same for an answer that may have a new token or secret in it. */
type Made = (answer:InboxState&{id:string;token?:string;secret?:string}) => void

const LOOK_MS = 5_000
/** An agent comes every 5 minutes, and one of its visits can fail. */
const LATE_MS = 15 * 60_000
const SHOWN = 5, LONG = 600, MOST = 8_000

/** The apps whose own ways in Solum knows. `fallback` is the next one when the first does not work. */
const APPS = {
  pickle: { name: 'Pickle', about: 'Pickle, the personal agent for calls, bookings and errands. A scheduled task there looks into the inbox.' },
  muse: { name: 'Meta Muse', about: 'Muse, the personal agent of Meta. A custom connector there reaches the inbox.' },
} as const satisfies Record<Exclude<InboxKind,'other'>,{name:string;about:MessageKey}>
const ROUTES: Record<InboxKind,{first:MessageKey;next:MessageKey}> = {
  pickle: { first:'A scheduled task that asks the inbox over HTTPS', next:'A Google Sheet of yours, without a public address' },
  muse: { first:'A custom connector to the inbox over MCP', next:'A schedule that asks the inbox over HTTPS. After that, a Google Sheet of yours.' },
  other: { first:'The inbox over HTTPS or MCP', next:'A Google Sheet of yours, without a public address' },
}
const USED = { http:'The inbox over HTTPS', mcp:'The inbox over MCP', sheet:'A Google Sheet of yours' } as const satisfies Record<string,MessageKey>

const STATES: Record<InboxTask['state'],{label:MessageKey;tone:StatusTone}> = {
  waiting: { label:'Waits for the agent', tone:'neutral' }, claimed: { label:'Picked up', tone:'info' }, done: { label:'Answered', tone:'success' },
  failed: { label:'Did not work', tone:'destructive' }, cancelled: { label:'Cancelled', tone:'neutral' },
}

/** Only what is known: a task that was picked up can be half done, whatever became of it. */
function outcome({state,reason,claims}:InboxTask):MessageKey|undefined {
  if (state==='waiting') return claims ? 'It was picked up before, and no answer came in time. Something may be done already.' : undefined
  if (state!=='failed' && state!=='cancelled') return undefined
  if (reason==='agent') return 'The agent says that it did not work.'
  if (reason==='restored') return 'Taken back when a backup was restored, because it can have been done since then.'
  if (claims) return state==='cancelled' ? 'The agent had it already, so a part of it can be done.' : 'It was picked up, but no answer came. Something may be done already, so look before you send it again.'
  return state==='failed' ? 'Nobody picked it up within 7 days.' : undefined
}

function LongText({text}:{text:string}) {
  const {t} = useI18n(), [all,setAll] = useState(false)
  return <div className="space-y-1"><p className="whitespace-pre-wrap break-words" dir="auto">{all||text.length<=LONG?text:text.slice(0,LONG)+'…'}</p>
    {text.length>LONG && <button type="button" className="underline" aria-expanded={all} onClick={()=>setAll(!all)}>{t(all?'Show less':'Show all of it')}</button>}</div>
}

/** What an agent has written. It is text for the user and nothing else. */
function Written({text,flag}:{text:string;flag:boolean}) {
  return <>{flag && <DirectiveWarning text={text}/>}<LongText text={text}/></>
}

function Task({task,name,sheet,flag,shown}:{task:InboxTask;name:string;/** Whether texts can stand in a sheet too. */ sheet:boolean;flag:boolean;shown:Shown}) {
  const api = useApi(), {t,locale} = useI18n(), {busy,error,run} = useAction()
  const [sure,setSure] = useState(false)
  const {state,answer,notes,noteCount,late} = task, over = state!=='waiting' && state!=='claimed', why = outcome(task)
  return <li className="py-3 space-y-2">
    <div className="flex items-center gap-2 flex-wrap"><StatusPill tone={STATES[state].tone}>{t(STATES[state].label)}</StatusPill><time className="muted" dateTime={task.createdAt}>{stamp(task.createdAt,locale)}</time>
      <button className="btn ml-auto" disabled={!!busy} aria-label={t(over?'Delete the task: {task}':'Cancel the task: {task}',{task:task.text.slice(0,60)})}
        onClick={()=>{ if (over) setSure(true); else void run('end',async()=>shown(await api.cancelInboxTask(task.id))) }}>{t(over?'Delete':'Cancel')}</button></div>
    {/* The task can end, and the button change, while the user is about to press Cancel. So the answer goes only after a second yes. */}
    {over && sure && <div role="group" aria-label={t('Delete for good')} className="space-y-2"><p>{t('This deletes the task for good, with everything that the agent wrote about it.')}{sheet && ' '+t('In the sheet, its texts stay until you clear them there.')}</p>
      <div className="actions"><button className="btn" autoFocus disabled={!!busy} onClick={()=>setSure(false)}>{t('Cancel')}</button>
        <button className="btn danger" disabled={!!busy} onClick={()=>void run('end',async()=>shown(await api.deleteInboxTask(task.id)))}>{t('Delete for good')}</button></div></div>}
    <LongText text={task.text}/>
    {why && <p className={over&&!task.claims?'muted':'warning rounded-lg p-2'}>{t(why)}</p>}
    {state==='claimed' && <p className="muted">{t('{name} has it until {time}, and longer when it says how it goes.',{name,time:stamp(task.leaseUntil!,locale)})}</p>}
    {!!notes.length && <Disclosure title={t('How it goes: {count}',{count:formatNumber(locale,noteCount)})} defaultOpen={state==='claimed'}>
      {noteCount>notes.length && <p className="muted">{t('Only the newest ones are shown.')}</p>}
      <ul className="space-y-2">{notes.map((note,index)=><li key={note.at+index}><time className="muted" dateTime={note.at}>{stamp(note.at,locale)}</time><Written text={note.text} flag={flag}/></li>)}</ul></Disclosure>}
    {answer && <div className="border-t pt-2 space-y-1"><p className="muted">{t('Answer of {name}, {time}',{name,time:stamp(answer.at,locale)})}</p><Written text={answer.text} flag={flag}/></div>}
    <SheetNotes task={task} name={name} show={text=><Written text={text} flag={flag}/>}/>
    {late.map((one,index)=><div key={one.at+index} className="warning rounded-lg p-2 space-y-1"><p>{t(state==='cancelled'?'This came after the task was cancelled, {time}:':'This came from an earlier try, {time}. The work can have been done twice:',{time:stamp(one.at,locale)})}</p>
      <div className="text-[color:var(--label-primary)]"><Written text={one.text} flag={flag}/></div></div>)}
    {error && <p role="alert">{error}</p>}
  </li>
}

function Tasks({agent,flag,shown}:{agent:Agent;flag:boolean;shown:Shown}) {
  const api = useApi(), {t} = useI18n(), {busy,error,run} = useAction()
  const [text,setText] = useState(''), [most,setMost] = useState(SHOWN), [older,setOlder] = useState<{tasks:InboxTask[];next?:number}>()
  // The same for as long as the text is, so that a second try after a lost answer leaves one task.
  const key = useRef('')
  const field = useId(), sheet = agent.token==='sheet', active = sheet || agent.token==='active'
  const last = agent.tasks.at(-1)?.number ?? 0, all = [...agent.tasks,...(older?.tasks.filter(({number})=>number<last)??[])], next = older ? older.next : agent.next
  const send = (event:FormEvent) => {
    event.preventDefault()
    key.current ||= crypto.randomUUID()
    void run('send',async()=>{ shown(await api.postInboxTask(agent.id,text,key.current));key.current='';setText('')
      // The first page has moved on by one, and older ones would no longer follow it.
      setOlder(undefined) })
  }
  const more = () => {
    if (most<all.length) { setMost(most+10);return }
    void run('more',async()=>{ const page = await api.inboxTasks(agent.id,next!);setOlder(before=>({...page,tasks:[...before?.tasks??[],...page.tasks]}));setMost(most+10) })
  }
  return <div className="border-t pt-3 space-y-3">
    {active && <form className="space-y-2" onSubmit={send}>
      <label className="block" htmlFor={field}>{t('Task for {name}',{name:agent.name})}</label>
      <textarea id={field} className="field" rows={3} maxLength={MOST} value={text} disabled={busy==='send'} aria-describedby={field+'-note'} onChange={e=>{ setText(e.target.value);key.current='' }}/>
      <p className="muted" id={field+'-note'}>{t(sheet?'The text goes into your Google Sheet, and then it stands in the list under Usage. Write in it only what {name}, Google and everyone who can open the sheet may know.':'The text leaves this computer when {name} picks it up, and then it stands in the list under Usage. Write in it only what {name} may know.',{name:agent.name})}</p>
      <div className="actions"><button className="btn primary" disabled={!!busy||!text.trim()}>{t(sheet?'Leave it for the sheet':busy==='send'?'Leaving it in the inbox…':'Leave it in the inbox')}</button></div>
    </form>}
    {error && <p role="alert">{error}</p>}
    {all.length ? <ul className="divide-y" aria-label={t('Tasks of {name}',{name:agent.name})}>{all.slice(0,most).map(task=><Task key={task.id} task={task} name={agent.name} sheet={sheet||!!agent.sheetRowsLeft} flag={flag}
      shown={state=>{ shown(state);setOlder(now=>now && {...now,tasks:now.tasks.filter(({id})=>id!==task.id)}) }}/>)}</ul> : <p className="muted">{t('No tasks yet.')}</p>}
    {(most<all.length||next!==undefined) && <button className="btn" disabled={!!busy} onClick={more}>{t('Show more')}</button>}
  </div>
}

/** The one time that the token is there to see. */
function NewToken({agent,token,forget}:{agent:Agent;token:string;forget:()=>void}) {
  const {t} = useI18n(), box = useRef<HTMLDivElement>(null)
  useEffect(()=>box.current?.focus(),[token])
  return <div ref={box} tabIndex={-1} role="group" aria-label={t('Token of {name}',{name:agent.name})} className="warning rounded-lg p-3 space-y-2">
    <p>{t('This token is shown only now. Solum keeps no copy that could be shown again. When this view closes and you do not have it, make a new one.')}</p>
    <CopyText text={token}/>
    <p>{t('Put it only where {name} asks for a secret, never into its chat.',{name:agent.name})}</p>
    <div className="actions"><button className="btn" onClick={forget}>{t('I have put it there')}</button></div>
  </div>
}

function AgentCard({agent,door,token,flag,shown,made,forget}:{agent:Agent;door:Door;token?:string;flag:boolean;shown:Shown;made:Made;forget:()=>void}) {
  const api = useApi(), {t,locale} = useI18n(), {busy,error,run} = useAction()
  const [asking,setAsking] = useState<'renew'|'revoke'|'remove'|'toSheet'|'toInbox'|'leave'|'removeSheet'>()
  const {name,kind,lastSeenAt,lastRoute} = agent, active = agent.token==='active', viaSheet = agent.token==='sheet'
  const late = !!lastSeenAt && Date.now()-Date.parse(lastSeenAt)>LATE_MS
  const pill:{label:MessageKey;tone:StatusTone} = viaSheet ? sheetPill(agent.sheet,door.agentsOff) : !active ? {label:'No good token',tone:'warning'} : !door.open||door.agentsOff ? {label:'Cannot come in now',tone:'neutral'} : !lastSeenAt ? {label:'No check-in yet',tone:'neutral'} : late ? {label:'No check-in lately',tone:'warning'} : {label:'Checks in',tone:'success'}
  const change = {
    renew: { ask:'The token of now stops working at once. {name} gets nothing until you have put the new one there. Open tasks stay.', yes:'Make a new token', go:async()=>made(await api.renewInboxToken(agent.id)) },
    revoke: { ask:'{name} gets nothing more from its next request on. Its open tasks are cancelled. What it has begun already, it can still finish on its own.', yes:'Revoke', go:async()=>{ forget();shown(await api.revokeInboxToken(agent.id)) } },
    remove: { ask:'Solum forgets {name}, its tasks and all answers. The token stops working at once. The scheduled task or connector in the other app stays there until you delete it.', yes:'Remove', go:async()=>{ forget();shown(await api.removeInboxAgent(agent.id)) } },
    toSheet: { ask:'The token of {name} stops working at once, and its open tasks are cancelled. Then you connect a Google Sheet here.', yes:'Use a Google Sheet', go:async()=>made(await api.chooseSheet(agent.id)) },
    toInbox: { ask:'Solum cancels the open tasks and tries once to take all its texts out of the sheet. Then {name} gets a token for the inbox, which needs a public address.', yes:'Use the inbox', go:async()=>made(await api.renewInboxToken(agent.id)) },
    leave: { ask:'Solum cancels the open tasks, tries once to take all its texts out of the sheet, and deletes the secret. The sheet, the script and the schedule of {name} stay until you delete them at Google and in the other app.', yes:'Disconnect the sheet', go:async()=>{ forget();shown(await api.leaveSheet(agent.id)) } },
    removeSheet: { ask:'Solum forgets {name}, its tasks and all answers, and tries once to take its texts out of the sheet. The sheet, the script and the schedule of {name} stay until you delete them at Google and in the other app.', yes:'Remove', go:async()=>{ forget();shown(await api.removeInboxAgent(agent.id)) } },
  } as const
  const wanted = asking && change[asking]
  return <article className="card space-y-3" aria-label={name}>
    <div className="flex items-center gap-2 flex-wrap"><Cloud className="text-accent"/><h3>{name}</h3><span className="ml-auto"><StatusPill tone={pill.tone}>{t(pill.label)}</StatusPill></span></div>
    <dl className="space-y-1">
      <div><dt className="inline muted">{t('Way in:')} </dt><dd className="inline">{t(viaSheet ? USED.sheet : lastRoute && lastRoute!=='sheet' ? USED[lastRoute] : ROUTES[kind].first)}{(viaSheet ? lastRoute!=='sheet' : !lastRoute||lastRoute==='sheet') && ' '+t('(not used yet)')}</dd></div>
      <div><dt className="inline muted">{t('If that does not work:')} </dt><dd className="inline">{t(viaSheet ? 'The inbox, with a public address' : kind==='muse'&&lastRoute==='http' ? ROUTES.pickle.next : ROUTES[kind].next)}</dd></div>
      <div><dt className="inline muted">{t(viaSheet?'Last time that it wrote something:':'Last check-in:')} </dt><dd className="inline">{lastSeenAt ? stamp(lastSeenAt,locale) : t('Never')}</dd></div>
    </dl>
    {agent.token==='restored' && <p className="warning rounded-lg p-2">{t('A backup was restored, so the token from before is no longer good. Make a new one.')}</p>}
    {active && !door.open && <p className="warning rounded-lg p-2">{t('The inbox is closed, so {name} cannot come in. Open it above.',{name})}</p>}
    {(viaSheet||!!agent.sheetRowsLeft) && <SheetPart key={agent.sheet?.link} agent={agent} secret={token} shown={shown} made={made} forget={forget}/>}
    {active && token && <NewToken agent={agent} token={token} forget={forget}/>}
    {active && <Disclosure title={t('Set up {name}',{name})} defaultOpen={!lastSeenAt}>
      {door.url ? <div className="space-y-2">
        <p>{t(kind==='muse'?'Copy this text into the chat with {name}. When it opens its secure prompt, put the token there.':kind==='pickle'?'Copy this text into the chat with {name}. When it shows its secret card, put the token there.':'Copy this text to {name}. Put the token only where it keeps secrets.',{name})}</p>
        <CopyText text={setupText(kind,locale,door.url)}/>
        <p className="muted">{t('The token is not in the text, only the name {secret}.',{secret:INBOX_SECRET})}</p>
        <p className="muted">{t(kind==='other'?'Nobody has tried this with a real agent yet.':'Nobody has tried this text with a real {name} account yet. It follows what others have written about it, so the app can answer differently.',{name})}</p>
      </div> : <p>{t('First give the public address of the inbox above. The text for {name} needs it.',{name})}</p>}
    </Disclosure>}
    <Tasks agent={agent} flag={flag} shown={shown}/>
    {wanted ? <div role="group" aria-label={t(wanted.yes)} className="border-t pt-3 space-y-2"><p>{t(wanted.ask,{name})}</p>
      <div className="actions"><button className="btn" autoFocus disabled={!!busy} onClick={()=>setAsking(undefined)}>{t('Cancel')}</button>
        <button className={asking==='renew'||asking==='toSheet'||asking==='toInbox'?'btn':'btn danger'} disabled={!!busy} onClick={()=>void run('change',async()=>{ await wanted.go();setAsking(undefined) })}>{t(wanted.yes)}</button></div></div>
      : viaSheet ? <div className="actions border-t pt-3">
        <button className="btn" disabled={!!busy} onClick={()=>setAsking('toInbox')}>{t('Use the inbox instead')}</button>
        {agent.sheet && <button className="btn" disabled={!!busy} onClick={()=>setAsking('leave')}>{t('Disconnect the sheet')}</button>}
        <button className="btn" disabled={!!busy} aria-label={t('Remove {item}',{item:name})} onClick={()=>setAsking('removeSheet')}>{t('Remove')}</button></div>
      : <div className="actions border-t pt-3">
        <button className="btn" disabled={!!busy} onClick={()=>active?setAsking('renew'):void run('change',change.renew.go)}>{t('New token')}</button>
        {active && <button className="btn" disabled={!!busy} onClick={()=>setAsking('revoke')}>{t('Revoke')}</button>}
        <button className="btn" disabled={!!busy} onClick={()=>setAsking('toSheet')}>{t('Use a Google Sheet instead')}</button>
        <button className="btn" disabled={!!busy} aria-label={t('Remove {item}',{item:name})} onClick={()=>setAsking('remove')}>{t('Remove')}</button></div>}
    {error && <p role="alert">{error}</p>}
  </article>
}

const PROGRAMS = { tailscale:'Tailscale', cloudflared:'cloudflared' } as const
const FOUND: Record<TunnelCheck['state'],MessageKey> = {
  missing: '{program}: not found on this computer.', signed_out: '{program}: installed, but not signed in.', stopped: '{program}: signed in, but switched off.', ready: '{program}: installed and signed in.',
  unclear: '{program}: installed, but it gave no clear answer. It may not be running, or there is no network.',
}

function Tunnel({door,take}:{door:Door;take:(address:string)=>void}) {
  const api = useApi(), {t} = useI18n(), {busy,error,run} = useAction()
  const [found,setFound] = useState<TunnelCheck[]>()
  const {tailscale,cloudflared} = tunnelCommands(door.port,door.url)
  return <Disclosure title={t('Open a tunnel to the inbox')}>
    <div className="space-y-3">
      <p>{t('Solum opens no tunnel. You run one of these in a terminal, with an account of your own. It has to go to port {port}, never to the port of the app.',{port:door.port})}</p>
      <button className="btn" disabled={!!busy} onClick={()=>void run('look',async()=>setFound((await api.inboxTunnels()).tunnels))}>{t(busy?'Looking…':'Look for Tailscale and cloudflared')}</button>
      <p className="muted">{t('This starts the two programs once to ask whether they are signed in, and changes nothing. cloudflared asks Cloudflare for that.')}</p>
      {found && <ul role="status" className="space-y-1">{found.map(({program,state,address})=><li key={program} className="flex items-center gap-2 flex-wrap">{t(FOUND[state],{program:PROGRAMS[program]})}
        {address && address!==door.url && <button className="btn" onClick={()=>take(address)}>{t('Take {address}',{address:address.replace('https://','')})}</button>}</li>)}</ul>}
      {error && <p role="alert">{error}</p>}
      <h4>Tailscale Funnel</h4>
      <p className="muted">{t('Gives this computer a public address that ends in ts.net. Tailscale says that it cannot read what goes through. Funnel is a beta, and on a Mac it needs the open source variant of Tailscale.')}</p>
      <CopyText text={tailscale.on}/>
      <p className="muted">{t('To close it again:')}</p>
      <CopyText text={tailscale.off}/>
      <h4>Cloudflare Tunnel</h4>
      <p className="muted">{t('Needs a domain of your own at Cloudflare. Cloudflare can read what goes through. Do not use a quick tunnel, because its address changes each time.')}</p>
      <CopyText text={cloudflared}/>
      <p className="muted">{t('The last command has to go on running. Stop it to close the tunnel.')}</p>
    </div>
  </Disclosure>
}

function DoorCard({door,shown}:{door:Door;shown:Shown}) {
  const api = useApi(), {t,locale} = useI18n(), {busy,error,run} = useAction()
  const [asking,setAsking] = useState(false), [port,setPort] = useState(String(door.port)), [address,setAddress] = useState(door.url)
  const change = (what:Parameters<typeof api.changeInbox>[0]) => run('door',async()=>shown(await api.changeInbox(what)))
  const portNumber = Number(port)
  return <article className="card space-y-3" aria-label={t('Inbox for agents in the cloud')}>
    <div className="flex items-center gap-2 flex-wrap"><Inbox className="text-accent"/><h3>{t('Inbox for agents in the cloud')}</h3>
      <span className="ml-auto flex items-center gap-2"><StatusPill tone={door.open?'success':door.enabled?'destructive':'neutral'}>{t(door.open?'The inbox is open':door.enabled?'Could not be opened':'The inbox is closed')}</StatusPill>
        <Toggle label={t('Open the inbox for agents')} checked={door.enabled} disabled={!!busy} onChange={on=>{ if (on) setAsking(true); else { setAsking(false);void change({enabled:false}) } }}/></span></div>
    <p>{t('Pickle and Muse run in the cloud and cannot reach this computer. You leave a task for them here. They look into this inbox by themselves, take the task and leave their answer.')}</p>
    {!door.enabled && <p className="muted">{t('For the inbox, this computer needs a public address. If you want none, connect the agent through a Google Sheet of yours below.')}</p>}
    {door.problem && <p role="alert">{errorText(door.problem.error,door.problem.text,locale)}</p>}
    {door.agentsOff && <p className="warning rounded-lg p-2">{t('The MCP server is off in Settings, under Connections. That shuts out every agent, also here.')}</p>}
    {asking && !door.enabled && <form role="group" aria-label={t('Open the inbox?')} className="warning rounded-lg p-3 space-y-2" onSubmit={e=>{ e.preventDefault();void change({enabled:true,port:portNumber}).then(done=>{ if (done) setAsking(false) }) }}>
      <p>{t('Solum then takes requests on a second port of this computer. Only this inbox is there. Your notes, chats, memory and the app are not.')}</p>
      <p>{t('Whoever has the token of an agent can take the tasks that you leave for that agent, and answer them. Without a token there is nothing to see.')}</p>
      <p>{t('It is on the internet only once you open a tunnel to this port.')}</p>
      <label className="block space-y-1"><span>{t('Port on this computer')}</span><input className="field" autoFocus inputMode="numeric" required pattern="[0-9]{4,5}" value={port} disabled={!!busy} onChange={e=>setPort(e.target.value)}/></label>
      <div className="actions"><button type="button" className="btn" disabled={!!busy} onClick={()=>setAsking(false)}>{t('Cancel')}</button><button className="btn primary" disabled={!!busy||!/^\d{4,5}$/.test(port)}>{t('Open the inbox')}</button></div>
    </form>}
    {door.enabled && <>
      <p className="muted">{t('Port {port} on this computer.',{port:door.port})}{door.refused>0 && ' '+t('Requests without a good token since Solum started: {count}. Programs that try out addresses find every public one, so some are normal.',{count:formatNumber(locale,door.refused)})}</p>
      <Tunnel door={door} take={url=>{ setAddress(url);void change({url}) }}/>
      <form className="space-y-1" onSubmit={e=>{ e.preventDefault();void change({url:address.trim()}) }}>
        <label className="block space-y-1"><span>{t('Public address that your tunnel shows')}</span>
          <span className="flex gap-2"><input className="field" type="url" spellCheck={false} placeholder="https://my-mac.tail1234.ts.net" value={address} disabled={!!busy} onChange={e=>setAddress(e.target.value)}/>
            <button className="btn" disabled={!!busy||address.trim()===door.url}>{t('Save')}</button></span></label>
        <p className="muted">{t('It goes only into the texts for the agents. Solum does not check whether it leads here.')}</p>
      </form>
    </>}
    {error && <p role="alert">{error}</p>}
  </article>
}

function Connect({kind,shown}:{kind:'pickle'|'muse';shown:Made}) {
  const api = useApi(), {t} = useI18n(), {busy,error,run} = useAction(), {name,about} = APPS[kind]
  return <article className="card space-y-3" aria-label={name}>
    <div className="flex items-center gap-2 flex-wrap"><Cloud className="text-accent"/><h3>{name}</h3><span className="ml-auto"><StatusPill>{t('Disconnected')}</StatusPill></span></div>
    <p>{t(about)}</p>
    <p className="muted">{t('Way in:')} {t(ROUTES[kind].first)}</p>
    <div className="actions"><button className="btn" disabled={!!busy} aria-label={t('Connect {name}',{name})} onClick={()=>void run('add',async()=>shown(await api.addInboxAgent(kind,name)))}>{t('Connect')}</button>
      <button className="btn" disabled={!!busy} aria-label={t('Connect {name} through a Google Sheet',{name})} onClick={()=>void run('add',async()=>shown(await api.addInboxAgent(kind,name,'sheet')))}>{t('Through a Google Sheet')}</button></div>
    {error && <p role="alert">{error}</p>}
  </article>
}

function AddAgent({shown}:{shown:Made}) {
  const api = useApi(), {t} = useI18n(), {busy,error,run} = useAction()
  const [open,setOpen] = useState(false), [kind,setKind] = useState<InboxKind>('other'), [name,setName] = useState(''), [way,setWay] = useState<'inbox'|'sheet'>('inbox')
  if (!open) return <div><button className="btn" onClick={()=>setOpen(true)}>{t('Connect another agent')}</button></div>
  return <form className="card space-y-3" aria-label={t('Connect another agent')} onSubmit={e=>{ e.preventDefault();void run('add',async()=>{ shown(await api.addInboxAgent(kind,name.trim(),way));setOpen(false);setName('') }) }}>
    <h3>{t('Connect another agent')}</h3>
    <p className="muted">{t('For a second Pickle or Muse, or any agent that can send HTTPS requests or edit a Google Sheet by itself.')}</p>
    <label className="block space-y-1"><span>{t('App')}</span><select className="field" value={kind} disabled={!!busy} onChange={e=>setKind(e.target.value as InboxKind)}>
      <option value="other">{t('Another one')}</option><option value="pickle">{APPS.pickle.name}</option><option value="muse">{APPS.muse.name}</option></select></label>
    <label className="block space-y-1"><span>{t('Way in')}</span><select className="field" value={way} disabled={!!busy} onChange={e=>setWay(e.target.value as 'inbox'|'sheet')}>
      <option value="inbox">{t('The inbox, with a public address')}</option><option value="sheet">{t('A Google Sheet of yours')}</option></select></label>
    <label className="block space-y-1"><span>{t('Name')}</span><input className="field" autoFocus required maxLength={60} value={name} disabled={!!busy} onChange={e=>setName(e.target.value)}/></label>
    <div className="actions"><button type="button" className="btn" disabled={!!busy} onClick={()=>setOpen(false)}>{t('Cancel')}</button><button className="btn primary" disabled={!!busy||!name.trim()}>{t('Connect')}</button></div>
    {error && <p role="alert">{error}</p>}
  </form>
}

/** The agents that come to the inbox of solumd for their tasks. `flag` is whether the user wants text marked that reads like orders. */
export function AgentInbox({flag}:{flag:boolean}) {
  const api = useApi(), {t} = useI18n()
  const [state,setState] = useState<InboxState>(), [error,setError] = useState('')
  // Only here, and only until the user has it or this view closes.
  const [tokens,setTokens] = useState<Record<string,string>>({})
  /** What the user has done last wins over a look that was on its way. */
  const turn = useRef(0)
  const shown = useCallback((next:InboxState) => { turn.current++;setState({door:next.door,agents:next.agents});setError('') },[])
  useEffect(()=>{
    let here = true
    const look = () => {
      if (document.hidden) return
      const mine = ++turn.current
      api.inbox().then(next=>{ if (here && turn.current===mine) { setState(next);setError('') } },failure=>{ if (here && turn.current===mine) setError(errorMessage(failure)) })
    }
    look()
    const timer = setInterval(look,LOOK_MS)
    document.addEventListener('visibilitychange',look)
    return ()=>{ here = false;clearInterval(timer);document.removeEventListener('visibilitychange',look) }
  },[api])
  const made:Made = next => { setTokens(({[next.id]:_,...rest})=>{ const secret = next.token ?? next.secret;return secret ? {...rest,[next.id]:secret} : rest });shown(next) }
  const forget = (agent:string) => setTokens(({[agent]:_,...rest})=>rest)
  if (!state) return error ? <p role="alert">{error}</p> : null
  const {door,agents} = state
  return <div className="space-y-3">
    {error && <p role="alert">{error}</p>}
    <DoorCard door={door} shown={shown}/>
    <div className="grid md:grid-cols-2 gap-4 items-start">
      {agents.map(agent=><AgentCard key={agent.id} agent={agent} door={door} token={tokens[agent.id]} flag={flag} shown={shown} made={made} forget={()=>forget(agent.id)}/>)}
      {(['pickle','muse'] as const).filter(kind=>!agents.some(agent=>agent.kind===kind)).map(kind=><Connect key={kind} kind={kind} shown={made}/>)}
      <AddAgent shown={made}/>
    </div>
    <p className="muted">{t('What an agent writes is only shown to you. It starts nothing in Solum, and it goes into no memory and to no model by itself.')}</p>
  </div>
}
